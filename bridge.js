/**
 * Host-side bridge between live Session facts and the Windows status helper.
 *
 * The helper is a small .NET Framework executable under native/. It owns the
 * taskbar integration available to a plugin: a single ITaskbarList3 metadata
 * tooltip plus the pill overlay window. The Host remains the source of truth for
 * Sessions, pending interactions, and titles.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BackgroundStatusTracker,
  isRootSession,
} from './status.js'

const HELPER_PATH = fileURLToPath(new URL('./native/status-companion.exe', import.meta.url))
const ASSETS_DIR = fileURLToPath(new URL('./assets', import.meta.url))
const HELPER_RETRY_MS = 5000
const HELPER_RETRY_MAX_MS = 60000
const HELPER_STDERR_LIMIT = 4096
const HELPER_STDOUT_LINE_LIMIT = 64 * 1024
const HELPER_STAGE_DIR = join(tmpdir(), 'dsh-prompt-notifications')

function readLiveBoolean(field, fallback) {
  if (field === undefined || field === null) return fallback
  if (typeof field.get === 'function') {
    try {
      const value = field.get()
      return value === undefined || value === null ? fallback : value === true
    } catch {
      return fallback
    }
  }
  return field === true
}

/** Whether this Host runs inside the Windows Desktop application. */
function isWindowsDesktop(env = process.env, platform = process.platform, versions = process.versions) {
  if (platform !== 'win32') return false
  if (env.DSH_PROMPT_NOTIFICATIONS_FORCE_STATUS === '1') return true
  // Desktop's Node-mode Host does not currently export DSH_PROFILE, so
  // Electron is the reliable marker. A plain web/CLI profile stays out, and
  // the helper additionally requires the target window to belong to this
  // Host's parent Electron process, so a web Host cannot attach to a Desktop
  // window by title.
  if (env.DSH_PROFILE === 'web' || env.DSH_PROFILE === 'cli') return false
  return Boolean(versions?.electron) || env.DSH_PROFILE === 'desktop'
}

/** Build the helper's state command from a tracker snapshot. */
export function stateCommand(snapshot) {
  return {
    type: 'state',
    status: snapshot.status,
    title: snapshot.title,
    statusLabel: snapshot.statusLabel,
    shortLabel: snapshot.shortLabel ?? snapshot.statusLabel,
    detail: snapshot.detail,
    more: snapshot.more ?? 0,
  }
}

/**
 * Copy the helper to a local executable path before launching it.
 *
 * Windows denies cross-process taskbar overlay/tooltip calls when the helper
 * runs straight from the E: workspace/junction path, while the identical
 * binary staged in the local temp directory succeeds. Hash the filename so a
 * changed build never collides with a still-running older copy.
 */
export function stageHelperExecutable(helperPath, stageDir = HELPER_STAGE_DIR) {
  const bytes = readFileSync(helperPath)
  const hash = createHash('sha256').update(bytes).digest('hex')
  const stagedPath = join(stageDir, `status-companion-${hash.slice(0, 16)}.exe`)
  let staged = null
  try { staged = readFileSync(stagedPath) } catch {}
  if (!staged || !staged.equals(bytes)) {
    mkdirSync(stageDir, { recursive: true })
    copyFileSync(helperPath, stagedPath)
  }
  return stagedPath
}

export class BackgroundStatusBridge {
  constructor(ctx, config = {}, options = {}) {
    this.ctx = ctx
    this.config = config
    this.platform = options.platform ?? process.platform
    this.env = options.env ?? process.env
    this.versions = options.versions ?? process.versions
    this.helperPath = options.helperPath ?? HELPER_PATH
    this.assetsDir = options.assetsDir ?? ASSETS_DIR
    this.parentPid = options.parentPid ?? process.ppid
    this.spawnImpl = options.spawnImpl ?? spawn
    this.stageHelper = options.stageHelper ?? true
    this.stageDir = options.stageDir ?? HELPER_STAGE_DIR
    this.retryMs = options.retryMs ?? HELPER_RETRY_MS
    this.desktop = options.desktop ?? isWindowsDesktop(this.env, this.platform, this.versions)

    this.tracker = new BackgroundStatusTracker({
      now: options.clock ?? (() => Date.now()),
      getTitle: (sessionId) => this.titleFor(sessionId),
    })
    this.child = null
    this.retiringChild = null
    this.lastSent = null
    this.disposers = []
    this.retryTimer = null
    this.retryAttempt = 0
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    this.stderrText = ''
    this.lastHelperError = null
    this.reportedErrors = new Set()
    this.started = false
    this.stopping = false
    this.available = Boolean(this.desktop && existsSync(this.helperPath))
    if (this.desktop && !this.available) {
      this.noteHelperError(`Missing status helper: ${this.helperPath}`)
    }
  }

  /**
   * Install live listeners and begin mirroring status.
   * @returns cleanup for the plugin effect.
   */
  start() {
    if (this.started || !this.available) return () => {}
    this.started = true
    this.stopping = false

    const on = (event, listener, options) => {
      const dispose = this.ctx.on(event, listener, options)
      if (typeof dispose === 'function') this.disposers.push(dispose)
    }

    on('agent/created', ({ agent }) => {
      this.tracker.agentCreated(agent)
      this.refresh()
    })
    on('agent/disposed', ({ agent }) => {
      this.tracker.agentDisposed(agent.id)
      this.refresh()
    })
    on('agent/status', ({ agent, status }) => {
      this.tracker.agentStatus(agent.id, status, agent)
      this.refresh()
    })
    on('session/event', (session, event) => {
      if (!isRootSession(session)) return
      if (event?.type === 'session/title') {
        // Titles often arrive a beat after the run starts; keep the tooltip current.
        this.refresh()
        return
      }
      if (event?.type !== 'turn/end') return
      this.tracker.turnEnd(session.id, event.data?.reason)
      this.refresh()
    })
    on('approval/request', (request, next) => this.observeInteraction('approval', request, next), { prepend: true })
    on('user-questions/request', (request, next) => this.observeInteraction('question', request, next), { prepend: true })
    on('loader/volatile-update', () => { this.refresh() })

    try {
      this.tracker.syncAgents(this.service('agents')?.list?.() ?? [])
    } catch (error) {
      this.noteHelperError(error instanceof Error ? error.message : String(error))
    }
    this.refresh()
    return () => { this.stop() }
  }

  stop() {
    this.stopping = true
    this.started = false
    for (const dispose of this.disposers.splice(0)) {
      try { dispose() } catch {}
    }
    this.clearRetry()
    this.stopHelper()
  }

  enabled() {
    return readLiveBoolean(this.config?.enabled, true)
      && readLiveBoolean(this.config?.backgroundStatus, true)
  }

  /** Services are injected, but title lookup keeps working across re-provisioning. */
  service(name) {
    try {
      return this.ctx.get?.(name) ?? this.ctx[name]
    } catch {
      return undefined
    }
  }

  titleFor(sessionId) {
    try {
      const agent = this.service('agents')?.get?.(sessionId)
      const session = agent?.session ?? this.service('sessions')?.get?.(sessionId)
      if (!session) return ''
      const snapshot = this.service('sessionTitle')?.get?.(session)
      if (snapshot && typeof snapshot.title === 'string') return snapshot.title
    } catch {
      // A title is presentation only; a stale or absent title must not block status.
    }
    return ''
  }

  observeInteraction(kind, request, next) {
    const agent = request?.agent
    const sessionId = agent?.id ?? agent?.session?.id
    let key = null
    if (sessionId) {
      key = this.tracker.beginPending({
        sessionId,
        root: isRootSession(agent.session),
        kind,
        toolName: typeof request?.toolName === 'string' ? request.toolName : '',
        reason: typeof request?.reason === 'string' ? request.reason : '',
        question: typeof request?.questions?.[0]?.question === 'string'
          ? request.questions[0].question
          : '',
      })
      if (key) this.refresh()
    }
    let pending
    try {
      pending = next()
    } catch (error) {
      this.endInteraction(key)
      throw error
    }
    return Promise.resolve(pending).finally(() => { this.endInteraction(key) })
  }

  endInteraction(key) {
    if (key === null) return
    this.tracker.endPending(key)
    this.refresh()
  }

  refresh(force = false) {
    if (!this.started) return
    if (!this.enabled()) {
      // Background status is off. Forget finished alerts so re-enabling does
      // not replay a completion or error the user never saw in this mode.
      this.tracker.acknowledge()
      this.stopHelper()
      return
    }
    this.ensureHelper()
    if (!this.child) return
    const payload = stateCommand(this.tracker.snapshot())
    const line = JSON.stringify(payload)
    if (!force && line === this.lastSent) return
    if (this.write(payload)) this.lastSent = line
  }

  ensureHelper() {
    // A retiring helper may still be clearing its old overlay. Wait for it to exit so
    // its final clear cannot race a newly spawned helper's first overlay apply.
    if (this.child || this.retiringChild || this.retryTimer || !this.desktop || this.stopping) return
    if (!existsSync(this.helperPath)) {
      this.noteHelperError(`Missing status helper: ${this.helperPath}`)
      return
    }
    let child
    try {
      let executable = this.helperPath
      if (this.stageHelper) {
        try {
          executable = stageHelperExecutable(this.helperPath, this.stageDir)
        } catch (error) {
          // Still try the original path; the retry loop will try staging again.
          this.noteHelperError(`Could not stage status helper: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      child = this.spawnImpl(executable, [
        '--parent-pid', String(this.parentPid ?? 0),
        '--assets', this.assetsDir,
      ], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      this.noteHelperError(error instanceof Error ? error.message : String(error))
      this.scheduleRetry()
      return
    }
    this.child = child
    this.lastSent = null
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    this.stderrText = ''
    child.stdout?.setEncoding?.('utf8')
    child.stderr?.setEncoding?.('utf8')
    child.stdout?.on('data', chunk => { this.handleStdout(chunk) })
    child.stderr?.on('data', chunk => {
      this.handleStderr(chunk)
    })
    child.stdin?.on?.('error', () => {})
    child.on?.('error', (error) => {
      this.noteHelperError(error instanceof Error ? error.message : String(error))
      if (this.child === child) {
        this.child = null
        this.lastSent = null
        this.scheduleRetry()
      }
    })
    child.on?.('exit', () => {
      if (this.retiringChild === child) {
        this.retiringChild = null
        if (this.started && this.enabled()) this.refresh(true)
      }
      if (this.child !== child) return
      this.child = null
      this.lastSent = null
      if (!this.stopping) this.scheduleRetry()
    })
  }

  handleStdout(chunk) {
    this.stdoutBuffer += chunk
    if (this.stdoutBuffer.length > HELPER_STDOUT_LINE_LIMIT && this.stdoutBuffer.indexOf('\n') < 0) {
      this.stdoutBuffer = ''
      this.noteHelperError('Discarded an oversized line from the status helper')
    }
    let newline
    while ((newline = this.stdoutBuffer.indexOf('\n')) >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      if (line && line.length <= HELPER_STDOUT_LINE_LIMIT) this.handleHelperEvent(line)
    }
  }

  handleStderr(chunk) {
    this.stderrText = `${this.stderrText}${chunk}`.slice(-HELPER_STDERR_LIMIT)
    this.stderrBuffer += chunk
    let newline
    while ((newline = this.stderrBuffer.indexOf('\n')) >= 0) {
      const line = this.stderrBuffer.slice(0, newline).trim()
      this.stderrBuffer = this.stderrBuffer.slice(newline + 1)
      this.noteTaskbarDiagnostic(line)
    }
    if (this.stderrBuffer.length > HELPER_STDERR_LIMIT) this.stderrBuffer = ''
  }

  noteTaskbarDiagnostic(line) {
    if (!line) return
    const plain = line.replace(/^\[companion[^\]]*\]\s*/i, '').trim()
    if (!/(failed|giving up|succeeded after retry|threw|unavailable)/i.test(plain)) return
    this.noteHelperError(plain)
  }

  handleHelperEvent(line) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    if (event?.type === 'ready') {
      // The helper may have missed an update while it was locating the window.
      this.retryAttempt = 0
      this.lastSent = null
      this.refresh(true)
    } else if (event?.type === 'foreground') {
      // Returning focus to DSH acknowledges a green completion pill. Running and
      // attention states are unaffected, so the overlay keeps showing them.
      if (this.tracker.acknowledgeCompleted()) this.refresh()
    } else if (event?.type === 'error') {
      this.noteHelperError(typeof event.message === 'string' ? event.message : 'Status helper error')
    }
  }

  write(payload) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed || this.child.stdin.writableEnded) {
      return false
    }
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`)
      return true
    } catch {
      return false
    }
  }

  stopHelper() {
    this.clearRetry()
    const child = this.child
    this.child = null
    this.lastSent = null
    this.retryAttempt = 0
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    if (!child) return
    this.retiringChild = child
    try {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify({ type: 'shutdown' })}\n`)
        child.stdin.end()
      }
    } catch {}
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill() } catch {}
      }
    }, 1200)
    timer.unref?.()
  }

  scheduleRetry() {
    if (this.retryTimer || !this.started || this.stopping) return
    const delay = Math.min(this.retryMs * (2 ** Math.min(this.retryAttempt, 6)), HELPER_RETRY_MAX_MS)
    this.retryAttempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.refresh()
    }, delay)
    this.retryTimer.unref?.()
  }

  noteHelperError(message) {
    const text = String(message || 'Status helper error')
    this.lastHelperError = text
    if (this.reportedErrors.has(text) || this.reportedErrors.size >= 20) return
    this.reportedErrors.add(text)
    try {
      console.warn(`[prompt-notifications] taskbar overlay helper: ${text}`)
    } catch {
      // Logging must never stop status updates.
    }
  }

  clearRetry() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }
}

export { isWindowsDesktop, readLiveBoolean, HELPER_PATH, ASSETS_DIR }
