window.__ModuleLoader__.load({
  id: '@local/prompt-notifications',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React

    const ENTRY_ID = 'prompt-notifications'
    const NS = 'promptNotifications'
    const NOTICE_DURATION_MS = 4500

    const DEFAULTS = Object.freeze({
      enabled: true,
      desktop: true,
      sound: true,
      soundStyle: 'chime',
      onlyWhenUnfocused: true,
      soundWhenFocused: true,
      notifyOnError: true,
      backgroundStatus: true,
    })
    const SOUND_STYLES = Object.freeze(['chime', 'bell', 'ping'])

    const EN = {
      title: 'Prompt notifications',
      description: 'Get notified when a prompt finishes or fails. Desktop alerts are skipped while DSH is focused unless you change that below; sound has its own focused option. This master switch also controls the taskbar overlay.',
      typesLabel: 'Notification types',
      behaviorLabel: 'Behavior',
      loading: 'Loading notification preferences…',
      unavailable: 'Notification preferences are unavailable in this profile.',
      readOnly: 'These preferences are read-only in this profile.',
      desktopLabel: 'Desktop notification',
      desktopDescription: 'Show a native system notification with the Session name.',
      desktopUnsupported: 'Desktop notifications are not supported in this window.',
      desktopPermissionDefault: 'Desktop notifications need your permission.',
      desktopPermissionDenied: 'Desktop notifications are blocked. Allow them for DSH in system settings.',
      allow: 'Allow',
      soundLabel: 'Sound',
      soundDescription: 'Play a short chime when a prompt finishes.',
      soundStyleLabel: 'Sound style',
      soundChime: 'Soft chime',
      soundBell: 'Bright bell',
      soundPing: 'Low ping',
      onlyWhenUnfocusedLabel: 'Only when DSH is in the background',
      onlyWhenUnfocusedDescription: 'Skip desktop notifications while the window is focused and visible. Sound follows its own switch.',
      soundWhenFocusedLabel: 'Play sound while DSH is focused',
      soundWhenFocusedDescription: 'Keep the sound when “Only when DSH is in the background” is on. The desktop notification stays muted while DSH is focused.',
      notifyOnErrorLabel: 'Notify when a prompt fails',
      notifyOnErrorDescription: 'Show a separate desktop or sound notification when a prompt fails. When off, the red taskbar overlay bar is still shown.',
      backgroundStatusLabel: 'Taskbar overlay',
      backgroundStatusTitle: 'Show status on the DSH taskbar icon',
      backgroundStatusDescription: 'Show the current task on the Windows taskbar pill under DeepSeek Harness’s icon, even while DSH is focused. Running is a gently breathing blue pill, waiting for approval is amber, errors are red, and a normally completed task is a green pill that clears when you focus DSH again.',
      backgroundStatusNote: 'Windows 11 desktop app only. No status card, badge icon, or scrolling line. The green pill clears when you focus DSH again, start a new task, or turn the overlay off. Amber and red pills stay until work changes or the overlay is turned off.',
      backgroundStatusNeedsMaster: 'Turn on Prompt notifications to use the taskbar overlay.',
      statusStylesLabel: 'Overlay key · shown as the taskbar pill under the DSH icon',
      statusRunningLabel: 'Running / Thinking',
      statusRunningDescription: 'Blue pill · slight breathing glow',
      statusAwaitingLabel: 'Awaiting Approval / Prompting',
      statusAwaitingDescription: 'Amber pill · action needed',
      statusErrorLabel: 'Blocked / Build Error',
      statusErrorDescription: 'Red pill · error, blocked, or output limit',
      statusCompletedLabel: 'Task Completed',
      statusCompletedDescription: 'Green pill · completed normally',
      testLabel: 'Send a test notification',
      testDescription: 'Preview the desktop notification and sound you selected right now. Tests ignore the background-only filter; the taskbar overlay follows real task activity.',
      test: 'Send test',
      saveFailed: 'Could not save that change. Try again.',
      testSent: 'Test notification sent.',
      testNoChannels: 'Select at least one notification type first.',
      testDesktopBlocked: 'Allow desktop notifications first (or unblock them in system settings), or select another notification type.',
      testDesktopUnsupported: 'Desktop notifications are not supported in this window. Select another notification type.',
      testDisabled: 'Turn on prompt notifications first.',
      'notify.finished': 'Prompt finished',
      'notify.failed': 'Prompt failed',
      'notify.finishedBody': 'Your prompt is ready.',
      'notify.failedBody': 'Your prompt ended with an error.',
      'notify.finishedNamed': '{title} is ready.',
      'notify.failedNamed': '{title} ended with an error.',
      'notify.testTitle': 'Test notification',
      'notify.testBody': 'Prompt notifications are working. You can dismiss this preview.',
    }

    const SOUND_PATTERNS = {
      chime: {
        success: [
          { frequency: 659.25, delay: 0, duration: 0.28, gain: 0.18 },
          { frequency: 987.77, delay: 0.14, duration: 0.42, gain: 0.16 },
        ],
        failed: [
          { frequency: 440, delay: 0, duration: 0.3, gain: 0.17 },
          { frequency: 329.63, delay: 0.16, duration: 0.42, gain: 0.15 },
        ],
      },
      bell: {
        success: [
          { frequency: 1046.5, delay: 0, duration: 0.5, gain: 0.16 },
          { frequency: 1567.98, delay: 0.04, duration: 0.35, gain: 0.06 },
        ],
        failed: [
          { frequency: 523.25, delay: 0, duration: 0.5, gain: 0.16 },
          { frequency: 392, delay: 0.08, duration: 0.45, gain: 0.08 },
        ],
      },
      ping: {
        success: [
          { frequency: 880, delay: 0, duration: 0.22, gain: 0.17 },
          { frequency: 1318.51, delay: 0.09, duration: 0.26, gain: 0.09 },
        ],
        failed: [
          { frequency: 554.37, delay: 0, duration: 0.24, gain: 0.16 },
          { frequency: 415.3, delay: 0.14, duration: 0.26, gain: 0.14 },
        ],
      },
    }

    const BACKGROUND_STATUS_PREVIEWS = Object.freeze([
      {
        key: 'running',
        labelKey: 'statusRunningLabel',
        descriptionKey: 'statusRunningDescription',
        appearance: 'glow',
      },
      {
        key: 'awaiting',
        labelKey: 'statusAwaitingLabel',
        descriptionKey: 'statusAwaitingDescription',
        appearance: 'paused',
      },
      {
        key: 'error',
        labelKey: 'statusErrorLabel',
        descriptionKey: 'statusErrorDescription',
        appearance: 'error',
      },
      {
        key: 'completed',
        labelKey: 'statusCompletedLabel',
        descriptionKey: 'statusCompletedDescription',
        appearance: 'green',
      },
    ])

    const SETTINGS_CSS = `
.pn-settings { color: var(--dsw-alias-label-primary); }
.pn-row { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 16px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2); }
.pn-row.pn-footer { align-items: flex-start; border-bottom: none; padding-bottom: 16px; }
.pn-copy { min-width: 0; }
.pn-title { font-size: 14px; line-height: 20px; }
.pn-desc { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.pn-section { margin: 0; padding: 18px 0 2px; font-size: 13px; line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.pn-controls { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; }
.pn-perm { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.pn-perm-warn { color: var(--dsw-alias-state-error-primary); }
.pn-link { display: inline-flex; align-items: center; min-height: 28px; padding: 0 6px; margin: -6px -6px -6px -2px; border: 0; background: none; color: var(--dsw-alias-brand-primary); font: inherit; font-weight: 500; cursor: pointer; }
.pn-link:disabled { cursor: not-allowed; opacity: 0.4; }
.pn-note { margin-top: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.pn-note-error { color: var(--dsw-alias-state-error-primary); }
.pn-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; height: 28px; padding: 0 10px; border: 0.5px solid transparent; border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-primary); box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3)); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; }
.pn-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.pn-btn:disabled { cursor: not-allowed; opacity: 0.4; }
.pn-select-wrap { position: relative; display: inline-flex; align-items: center; }
.pn-select-wrap::after { content: ''; position: absolute; right: 12px; top: 50%; width: 6px; height: 6px; border-right: 1.5px solid var(--dsw-alias-label-secondary); border-bottom: 1.5px solid var(--dsw-alias-label-secondary); transform: translateY(-70%) rotate(45deg); pointer-events: none; }
.pn-select { box-sizing: border-box; height: 32px; max-width: 150px; padding: 0 30px 0 10px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-sm, 8px); appearance: none; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; }
.pn-select:disabled { cursor: not-allowed; opacity: 0.5; }
.pn-switch { box-sizing: border-box; position: relative; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-border-l3); cursor: pointer; }
.pn-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary); }
.pn-switch:disabled { cursor: not-allowed; opacity: 0.5; }
.pn-switch-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-switch-thumb); transition: transform 120ms ease; }
.pn-switch[aria-checked='true'] .pn-switch-thumb { background: var(--dsw-alias-label-primary-foreground); transform: translateX(16px); }
.pn-select:focus-visible, .pn-switch:focus-visible, .pn-btn:focus-visible, .pn-link:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.pn-status-preview-wrap { padding: 2px 0 18px; border-bottom: 0.5px solid var(--dsw-alias-border-l2); }
.pn-status-preview { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.pn-status-grid-title { margin: 0 0 8px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.pn-status-card { box-sizing: border-box; display: flex; flex-direction: column; align-items: center; gap: 3px; min-width: 0; min-height: 112px; padding: 14px 8px 12px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); text-align: center; }
.pn-status-card[data-status='awaiting'] { border-color: var(--dsw-alias-state-warn-primary); box-shadow: 0 0 0 0.5px var(--dsw-alias-state-warn-primary); }
.pn-status-stage { display: flex; align-items: center; justify-content: center; width: 64px; height: 28px; margin-bottom: 4px; }
.pn-status-name { color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 500; line-height: 16px; }
.pn-status-caption { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 15px; }
.pn-overlay-sample { position: relative; display: block; width: 56px; height: 6px; border-radius: 999px; }
.pn-overlay-sample--glow { background: linear-gradient(180deg, #a9dcff, #2d8cff); box-shadow: 0 0 8px rgba(79, 168, 255, 0.52), 0 0 3px rgba(169, 220, 255, 0.7); animation: pn-overlay-glow 2s ease-in-out infinite; }
.pn-overlay-sample--paused { background: linear-gradient(180deg, #ffd46a, #f0a116); box-shadow: 0 0 6px rgba(247, 176, 45, 0.42); }
.pn-overlay-sample--error { background: linear-gradient(180deg, #ff9299, #e23a47); box-shadow: 0 0 6px rgba(244, 90, 100, 0.42); }
.pn-overlay-sample--green { background: linear-gradient(180deg, #9af5b7, #34bd67); box-shadow: 0 0 6px rgba(78, 219, 130, 0.42); }
@keyframes pn-overlay-glow {
  0%, 100% { box-shadow: 0 0 7px rgba(79, 168, 255, 0.42), 0 0 2px rgba(169, 220, 255, 0.6); filter: brightness(0.99); }
  50% { box-shadow: 0 0 11px rgba(79, 168, 255, 0.7), 0 0 3px rgba(169, 220, 255, 0.85); filter: brightness(1.03); }
}
@media (max-width: 560px) {
  .pn-row { align-items: flex-start; flex-wrap: wrap; gap: 12px 16px; }
  .pn-controls { width: 100%; justify-content: flex-start; }
  .pn-footer .pn-btn { margin-left: auto; }
  .pn-status-preview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (prefers-reduced-motion: reduce) {
  .pn-switch-thumb { transition: none; }
  .pn-overlay-sample--glow { animation: none; }
}
`

    function createStore(initial) {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        set(next) {
          value = next
          for (const listener of [...listeners]) listener()
        },
      }
    }

    function normalizeConfig(raw) {
      const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
      const next = { ...DEFAULTS, ...source }
      if (!SOUND_STYLES.includes(next.soundStyle)) next.soundStyle = DEFAULTS.soundStyle
      return next
    }

    function buildNotificationCopy({ failed, title, test, t }) {
      if (test) return { title: t('notify.testTitle'), body: t('notify.testBody') }
      const heading = t(failed ? 'notify.failed' : 'notify.finished')
      const sessionTitle = typeof title === 'string' && title.trim() !== '' ? title.trim() : null
      const body = sessionTitle == null
        ? t(failed ? 'notify.failedBody' : 'notify.finishedBody')
        : t(failed ? 'notify.failedNamed' : 'notify.finishedNamed', { title: sessionTitle })
      return { title: heading, body }
    }

    function readDesktopPermission() {
      if (typeof Notification === 'undefined') return 'unsupported'
      const permission = Notification.permission
      return permission === 'granted' || permission === 'denied' || permission === 'default'
        ? permission
        : 'unsupported'
    }

    function requestDesktopPermission() {
      if (typeof Notification === 'undefined') return Promise.resolve('unsupported')
      if (typeof Notification.requestPermission !== 'function') return Promise.resolve(readDesktopPermission())
      try {
        return Promise.resolve(Notification.requestPermission()).then(
          (permission) => permission === 'granted' || permission === 'denied' || permission === 'default'
            ? permission
            : readDesktopPermission(),
          () => readDesktopPermission(),
        )
      } catch (_error) {
        return Promise.resolve(readDesktopPermission())
      }
    }

    function isWindowActive() {
      if (typeof document === 'undefined') return false
      return document.visibilityState === 'visible' && typeof document.hasFocus === 'function' && document.hasFocus()
    }

    class CompletionDetector {
      constructor({ status, list, readConfig, emit }) {
        this.status = status
        this.list = list
        this.readConfig = readConfig
        this.emit = emit
        this.previous = new Map()
        this.disposers = []
      }

      start() {
        this.observe()
        this.disposers = [
          this.status.subscribe(() => { this.observe() }),
          this.list.subscribe(() => { this.observe() }),
        ]
        return () => {
          for (const dispose of this.disposers) dispose()
          this.disposers = []
          this.previous.clear()
        }
      }

      observe() {
        const snapshot = this.status.getSnapshot()
        const list = this.list.getSnapshot()
        const ids = new Set(Array.isArray(list.ids) ? list.ids : [])
        const byId = list.byId !== null && typeof list.byId === 'object' ? list.byId : {}
        for (const [sessionId, status] of snapshot) {
          if (status == null || status.running === undefined) continue
          const row = byId[sessionId]
          if (row && (row.origin === 'subagent' || !ids.has(sessionId))) {
            this.previous.delete(sessionId)
            continue
          }
          const wasRunning = this.previous.get(sessionId)
          const running = status.running === true
          if (wasRunning === true && !running) {
            this.previous.set(sessionId, false)
            this.finish(sessionId, status, row)
          } else {
            this.previous.set(sessionId, running)
          }
        }
        for (const sessionId of [...this.previous.keys()]) {
          if (snapshot.has(sessionId)) continue
          this.previous.delete(sessionId)
        }
      }

      finish(sessionId, status, row) {
        const config = this.readConfig()
        if (!config.enabled) return
        const failed = status.completionFailed === true
        if (failed && !config.notifyOnError) return
        this.emit({
          sessionId,
          title: row && typeof row.displayTitle === 'string'
            ? row.displayTitle
            : row && typeof row.title === 'string' ? row.title : '',
          failed,
        })
      }
    }

    class NotificationCenter {
      constructor({ form, t, isWindowActive: windowActive, openSession }) {
        this.form = form
        this.t = t
        this.windowActive = windowActive
        this.openSession = openSession
        this.mutation = createStore({ busy: false, error: null, notice: null })
        this.noticeTimer = null
        this.sequence = 0
        this.audioContext = null
        this.disposed = false
      }

      config() {
        const snapshot = this.form.getSnapshot()
        return normalizeConfig(snapshot && snapshot.status === 'ready' ? snapshot.value : undefined)
      }

      setMutation(patch) {
        if (this.disposed) return
        this.mutation.set({ ...this.mutation.getSnapshot(), ...patch })
      }

      clearNoticeTimer() {
        if (this.noticeTimer !== null) {
          clearTimeout(this.noticeTimer)
          this.noticeTimer = null
        }
      }

      showNotice(key) {
        if (this.disposed) return
        this.clearNoticeTimer()
        this.setMutation({ error: null, notice: key })
        this.noticeTimer = setTimeout(() => {
          this.noticeTimer = null
          if (this.disposed) return
          this.setMutation({ notice: null })
        }, NOTICE_DURATION_MS)
      }

      async updateSetting(field, value) {
        if (this.disposed || this.mutation.getSnapshot().busy) return false
        if (!Object.prototype.hasOwnProperty.call(DEFAULTS, field)) return false
        this.clearNoticeTimer()
        this.setMutation({ busy: true, error: null, notice: null })
        let accepted = false
        try {
          accepted = await this.form.set(field, value)
        } catch (_error) {
          accepted = false
        }
        if (this.disposed) return accepted
        this.setMutation({ busy: false, error: accepted ? null : 'saveFailed', notice: null })
        return accepted
      }

      notify({ sessionId = null, title = '', failed = false, test = false, config = null, force = false } = {}) {
        if (this.disposed) return
        const current = config || this.config()
        if (!force) {
          if (!current.enabled) return
          if (failed && !current.notifyOnError) return
        }
        const copy = buildNotificationCopy({ failed, title, test, t: this.t })
        const backgroundOnly = !force && current.onlyWhenUnfocused && this.windowActive()
        const allowDesktop = !backgroundOnly
        const allowSound = !backgroundOnly || current.soundWhenFocused
        if (allowSound && current.sound) this.playSound(current.soundStyle, failed)
        if (allowDesktop && current.desktop && readDesktopPermission() === 'granted') {
          this.showDesktop({ title: copy.title, body: copy.body, sessionId: test ? null : sessionId })
        }
      }

      async sendTest() {
        if (this.disposed || this.mutation.getSnapshot().busy) return
        const config = this.config()
        if (!config.enabled) {
          this.showNotice('testDisabled')
          return
        }
        const desktopActive = config.desktop && readDesktopPermission() === 'granted'
        if (!desktopActive && !config.sound) {
          this.showNotice(config.desktop
            ? readDesktopPermission() === 'unsupported' ? 'testDesktopUnsupported' : 'testDesktopBlocked'
            : 'testNoChannels')
          return
        }
        this.clearNoticeTimer()
        this.notify({ test: true, failed: false, config, force: true })
        this.showNotice('testSent')
      }

      showDesktop({ title, body, sessionId }) {
        try {
          const notification = new Notification(title, {
            body,
            silent: true,
            tag: `dsh-prompt-${Date.now()}-${++this.sequence}`,
          })
          if (sessionId) {
            notification.onclick = () => {
              try {
                if (typeof window !== 'undefined' && typeof window.focus === 'function') window.focus()
              } catch (_error) {
                // Focusing is best-effort; opening the Session still works.
              }
              this.openSession(sessionId)
              try { notification.close() } catch (_error) {}
            }
          }
        } catch (_error) {
          // A blocked or unavailable system notification must not break the other channels.
        }
      }

      primeAudio() {
        if (this.disposed || typeof window === 'undefined') return
        const Ctor = window.AudioContext || window.webkitAudioContext
        if (!Ctor) return
        try {
          if (this.audioContext == null) this.audioContext = new Ctor()
          if (this.audioContext.state === 'suspended') {
            const resumed = this.audioContext.resume()
            if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {})
          }
        } catch (_error) {
          // Audio is optional; the desktop notification still delivers.
        }
      }

      playSound(style, failed) {
        if (this.disposed || typeof window === 'undefined') return
        const Ctor = window.AudioContext || window.webkitAudioContext
        if (!Ctor) return
        try {
          if (this.audioContext == null) this.audioContext = new Ctor()
          const context = this.audioContext
          if (context.state === 'suspended') {
            const resumed = context.resume()
            if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {})
          }
          const patterns = SOUND_PATTERNS[SOUND_STYLES.includes(style) ? style : 'chime']
          const notes = failed ? patterns.failed : patterns.success
          const master = context.createGain()
          master.gain.value = 0.9
          master.connect(context.destination)
          const start = context.currentTime + 0.02
          for (const note of notes) {
            const oscillator = context.createOscillator()
            const gain = context.createGain()
            oscillator.type = 'sine'
            oscillator.frequency.setValueAtTime(note.frequency, start + note.delay)
            gain.gain.setValueAtTime(0.0001, start + note.delay)
            gain.gain.exponentialRampToValueAtTime(note.gain, start + note.delay + 0.015)
            gain.gain.exponentialRampToValueAtTime(0.0001, start + note.delay + note.duration)
            oscillator.connect(gain)
            gain.connect(master)
            oscillator.start(start + note.delay)
            oscillator.stop(start + note.delay + note.duration + 0.02)
          }
        } catch (_error) {
          // Audio is optional; visual channels still deliver the notification.
        }
      }

      dispose() {
        this.disposed = true
        this.clearNoticeTimer()
        if (this.audioContext != null) {
          try {
            const closed = this.audioContext.close()
            if (closed && typeof closed.catch === 'function') closed.catch(() => {})
          } catch (_error) {}
          this.audioContext = null
        }
      }
    }

    function Switch({ checked, disabled, onChange, label, describedBy }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        'aria-describedby': describedBy,
        disabled: disabled === true,
        className: 'pn-switch',
        onClick: () => { if (!disabled) onChange(!checked) },
      }, h('span', { className: 'pn-switch-thumb' }))
    }

    function PromptNotificationSettings({ t, useSettings, useMutation, updateSetting, sendTest }) {
      const snapshot = useSettings(value => value)
      const mutation = useMutation(value => value)
      const [permission, setPermission] = useState(readDesktopPermission)
      useEffect(() => {
        if (typeof window === 'undefined' || typeof document === 'undefined') return undefined
        const refresh = () => { setPermission(readDesktopPermission()) }
        window.addEventListener('focus', refresh)
        document.addEventListener('visibilitychange', refresh)
        return () => {
          window.removeEventListener('focus', refresh)
          document.removeEventListener('visibilitychange', refresh)
        }
      }, [])
      const value = useMemo(
        () => normalizeConfig(snapshot && snapshot.status === 'ready' ? snapshot.value : undefined),
        [snapshot],
      )
      const setBoolean = useCallback((field, next) => { void updateSetting(field, next) }, [updateSetting])
      const onDesktopChange = useCallback(async (next) => {
        if (!next) {
          void updateSetting('desktop', false)
          return
        }
        let current = permission
        if (current === 'default') {
          current = await requestDesktopPermission()
          setPermission(current)
        }
        if (current === 'granted') void updateSetting('desktop', true)
      }, [permission, updateSetting])
      const onAllow = useCallback(async () => {
        const next = await requestDesktopPermission()
        setPermission(next)
      }, [])
      const onSoundStyle = useCallback((event) => {
        void updateSetting('soundStyle', event.target.value)
      }, [updateSetting])
      const onTest = useCallback(async () => {
        let current = permission
        if (value.desktop && current === 'default') {
          current = await requestDesktopPermission()
          setPermission(current)
        }
        await sendTest()
      }, [permission, sendTest, value.desktop])

      if (!snapshot || snapshot.status !== 'ready') {
        const message = snapshot && snapshot.status === 'loading' ? t('loading') : t('unavailable')
        return h('div', { className: 'pn-settings' },
          h('style', null, SETTINGS_CSS),
          h('div', { className: 'pn-row pn-footer' },
            h('div', { className: 'pn-copy' },
              h('div', { className: 'pn-title' }, t('title')),
              h('div', { className: 'pn-desc' }, t('description')),
              h('div', { className: 'pn-note' }, message))))
      }

      const writable = snapshot.writable === true
      const busy = mutation && mutation.busy === true
      const locked = !writable || busy
      const disabled = locked || !value.enabled
      const desktopBlocked = permission === 'denied' || permission === 'unsupported'
      const desktopDisabled = disabled || desktopBlocked
      const desktopChecked = desktopBlocked ? false : value.desktop
      const noteKey = mutation && mutation.error ? mutation.error : mutation ? mutation.notice : null
      const note = noteKey ? t(noteKey) : null
      const noteIsError = Boolean(mutation && mutation.error)

      return h('div', { className: 'pn-settings' },
        h('style', null, SETTINGS_CSS),
        h('div', { className: 'pn-row' },
          h('div', { className: 'pn-copy' },
            h('div', { className: 'pn-title' }, t('title')),
            h('div', { className: 'pn-desc', id: 'pn-enabled-desc' }, t('description')),
            !writable && h('div', { className: 'pn-note' }, t('readOnly'))),
          h(Switch, {
            checked: value.enabled,
            disabled: locked,
            onChange: next => { setBoolean('enabled', next) },
            label: t('title'),
            describedBy: 'pn-enabled-desc',
          })),
        h('h4', { className: 'pn-section' }, t('typesLabel')),
        h('div', { className: 'pn-row' },
          h('div', { className: 'pn-copy' },
            h('div', { className: 'pn-title' }, t('desktopLabel')),
            h('div', { className: 'pn-desc', id: 'pn-desktop-desc' }, t('desktopDescription')),
            permission !== 'granted' && h('div', {
              id: 'pn-desktop-perm',
              className: `pn-perm${permission === 'denied' || permission === 'unsupported' ? ' pn-perm-warn' : ''}`,
            },
            h('span', null, permission === 'unsupported'
              ? t('desktopUnsupported')
              : permission === 'denied' ? t('desktopPermissionDenied') : t('desktopPermissionDefault')),
            permission === 'default' && h('button', {
              type: 'button',
              className: 'pn-link',
              disabled: locked,
              onClick: () => { void onAllow() },
            }, t('allow')))),
          h(Switch, {
            checked: desktopChecked,
            disabled: desktopDisabled,
            onChange: onDesktopChange,
            label: t('desktopLabel'),
            describedBy: permission === 'granted' ? 'pn-desktop-desc' : 'pn-desktop-desc pn-desktop-perm',
          })),
        h('div', { className: 'pn-row' },
          h('div', { className: 'pn-copy' },
            h('div', { className: 'pn-title' }, t('soundLabel')),
            h('div', { className: 'pn-desc', id: 'pn-sound-desc' }, t('soundDescription'))),
          h('div', { className: 'pn-controls' },
            h('div', { className: 'pn-select-wrap' },
              h('select', {
                className: 'pn-select',
                'aria-label': t('soundStyleLabel'),
                value: value.soundStyle,
                disabled,
                onChange: onSoundStyle,
              },
              h('option', { value: 'chime' }, t('soundChime')),
              h('option', { value: 'bell' }, t('soundBell')),
              h('option', { value: 'ping' }, t('soundPing')))),
            h(Switch, {
              checked: value.sound,
              disabled,
              onChange: next => { setBoolean('sound', next) },
              label: t('soundLabel'),
              describedBy: 'pn-sound-desc',
            }))),
        h('h4', { className: 'pn-section' }, t('behaviorLabel')),
        h('div', { className: 'pn-row' },
          h('div', { className: 'pn-copy' },
            h('div', { className: 'pn-title' }, t('onlyWhenUnfocusedLabel')),
            h('div', { className: 'pn-desc', id: 'pn-focus-desc' }, t('onlyWhenUnfocusedDescription'))),
          h(Switch, {
            checked: value.onlyWhenUnfocused,
            disabled,
            onChange: next => { setBoolean('onlyWhenUnfocused', next) },
            label: t('onlyWhenUnfocusedLabel'),
            describedBy: 'pn-focus-desc',
          })),
        h('div', { className: 'pn-row' },
          h('div', { className: 'pn-copy' },
            h('div', { className: 'pn-title' }, t('soundWhenFocusedLabel')),
            h('div', { className: 'pn-desc', id: 'pn-sound-focused-desc' }, t('soundWhenFocusedDescription'))),
          h(Switch, {
            checked: value.soundWhenFocused,
            disabled,
            onChange: next => { setBoolean('soundWhenFocused', next) },
            label: t('soundWhenFocusedLabel'),
            describedBy: 'pn-sound-focused-desc',
          })),
        h('div', { className: 'pn-row' },
          h('div', { className: 'pn-copy' },
            h('div', { className: 'pn-title' }, t('notifyOnErrorLabel')),
            h('div', { className: 'pn-desc', id: 'pn-error-desc' }, t('notifyOnErrorDescription'))),
          h(Switch, {
            checked: value.notifyOnError,
            disabled,
            onChange: next => { setBoolean('notifyOnError', next) },
            label: t('notifyOnErrorLabel'),
            describedBy: 'pn-error-desc',
          })),
        h('h4', { className: 'pn-section' }, t('backgroundStatusLabel')),
        h('div', { className: 'pn-row' },
          h('div', { className: 'pn-copy' },
            h('div', { className: 'pn-title' }, t('backgroundStatusTitle')),
            h('div', { className: 'pn-desc', id: 'pn-background-status-desc' }, t('backgroundStatusDescription')),
            h('div', { className: 'pn-note', id: 'pn-background-status-note' },
              value.enabled ? t('backgroundStatusNote') : t('backgroundStatusNeedsMaster'))),
          h(Switch, {
            checked: value.backgroundStatus,
            disabled,
            onChange: next => { setBoolean('backgroundStatus', next) },
            label: t('backgroundStatusTitle'),
            describedBy: 'pn-background-status-desc pn-background-status-note',
          })),
        h('div', { className: 'pn-status-preview-wrap' },
          h('div', { className: 'pn-status-grid-title', id: 'pn-status-styles-label' }, t('statusStylesLabel')),
          h('div', {
            className: 'pn-status-preview',
            role: 'list',
            'aria-labelledby': 'pn-status-styles-label',
          }, BACKGROUND_STATUS_PREVIEWS.map(item => h('div', {
            key: item.key,
            className: 'pn-status-card',
            'data-status': item.key,
            role: 'listitem',
          },
          h('div', { className: 'pn-status-stage' },
            h('div', {
              className: `pn-overlay-sample pn-overlay-sample--${item.appearance}`,
              'aria-hidden': 'true',
            })),
          h('div', { className: 'pn-status-name' }, t(item.labelKey)),
          h('div', { className: 'pn-status-caption' }, t(item.descriptionKey)))))),
        h('div', { className: 'pn-row pn-footer' },
          h('div', { className: 'pn-copy' },
            h('div', { className: 'pn-title' }, t('testLabel')),
            h('div', { className: 'pn-desc' }, t('testDescription')),
            note && h('div', {
              className: `pn-note${noteIsError ? ' pn-note-error' : ''}`,
              role: noteIsError ? 'alert' : 'status',
              'aria-live': noteIsError ? 'assertive' : 'polite',
            }, note)),
          h('button', {
            type: 'button',
            className: 'pn-btn',
            disabled: disabled,
            onClick: () => { void onTest() },
          }, t('test'))))
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'prompt-notifications: locale')
      const t = ctx.locale.bind(NS)
      const form = ctx.configForms.get(ENTRY_ID)
      const center = new NotificationCenter({
        form,
        t,
        isWindowActive,
        openSession: (sessionId) => {
          try {
            if (typeof window !== 'undefined' && typeof window.focus === 'function') window.focus()
          } catch (_error) {}
          if (ctx.uiWorkspace && typeof ctx.uiWorkspace.openSession === 'function') {
            ctx.uiWorkspace.openSession(sessionId)
          }
        },
      })
      ctx.effect(() => () => { center.dispose() }, 'prompt-notifications: center')

      const detector = new CompletionDetector({
        status: ctx.uiSession.sessionStatus,
        list: ctx.sessions.list,
        readConfig: () => center.config(),
        emit: (event) => { center.notify(event) },
      })
      ctx.effect(() => detector.start(), 'prompt-notifications: completion detector')

      if (typeof window !== 'undefined') {
        const prime = () => { center.primeAudio() }
        window.addEventListener('pointerdown', prime, { capture: true, passive: true })
        window.addEventListener('keydown', prime, { capture: true, passive: true })
        ctx.effect(() => () => {
          window.removeEventListener('pointerdown', prime, { capture: true })
          window.removeEventListener('keydown', prime, { capture: true })
        }, 'prompt-notifications: audio priming')
      }

      const settingsFace = () => ({
        hooks: { settings: form, mutation: center.mutation },
        updateSetting: (field, value) => center.updateSetting(field, value),
        sendTest: () => center.sendTest(),
      })
      ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () =>
        ctx.slots.inject('settings.general.group.notifications.item', () =>
          ctx.slots.register({
            name: 'settings.general.group.notifications.item',
            id: ENTRY_ID,
            order: 10,
            locale: NS,
            inject: settingsFace,
          }, PromptNotificationSettings))))
    }

    return {
      name: ENTRY_ID,
      inject: ['slots', 'locale', 'configForms', 'sessions', 'uiSession', 'uiSession:sessionStatus', 'uiWorkspace'],
      apply,
      __test: {
        ENTRY_ID,
        NS,
        EN,
        DEFAULTS,
        SOUND_STYLES,
        SOUND_PATTERNS,
        BACKGROUND_STATUS_PREVIEWS,
        createStore,
        normalizeConfig,
        buildNotificationCopy,
        CompletionDetector,
        NotificationCenter,
        PromptNotificationSettings,
        readDesktopPermission,
        requestDesktopPermission,
      },
    }
  },
})
