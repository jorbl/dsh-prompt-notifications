/**
 * Pure status folding for the taskbar-overlay feature.
 *
 * The Host owns the live Session facts; this module turns them into the one
 * status shown by the Windows taskbar overlay. It deliberately has no Cordis,
 * Electron, DOM, or filesystem dependencies so the folding can be tested in
 * isolation.
 */

export const BACKGROUND_STATUSES = Object.freeze([
  'running',
  'awaiting',
  'error',
  'completed',
])

/**
 * Presentation facts for each state, ordered by the urgency used to pick one.
 * `appearance` mirrors the overlay artwork: a glowing blue pill, an amber pill,
 * an error-red pill, or a green pill.
 */
export const STATUS_META = Object.freeze({
  awaiting: Object.freeze({
    key: 'awaiting',
    label: 'Awaiting Approval / Prompting',
    shortLabel: 'Awaiting Approval',
    priority: 0,
    appearance: 'paused',
  }),
  error: Object.freeze({
    key: 'error',
    label: 'Blocked / Build Error',
    shortLabel: 'Blocked',
    priority: 1,
    appearance: 'error',
  }),
  running: Object.freeze({
    key: 'running',
    label: 'Running / Thinking',
    shortLabel: 'Running',
    priority: 2,
    appearance: 'glow',
  }),
  completed: Object.freeze({
    key: 'completed',
    label: 'Task Completed',
    shortLabel: 'Task Completed',
    priority: 3,
    appearance: 'green',
  }),
})

export const IDLE_STATUS = Object.freeze({
  status: 'idle',
  title: 'DeepSeek Harness',
  statusLabel: 'Idle',
  detail: '',
  more: 0,
  sessionId: null,
  counts: Object.freeze({ running: 0, awaiting: 0, error: 0, completed: 0 }),
})

export const BACKGROUND_STATUS_LABELS = Object.freeze(
  Object.fromEntries(BACKGROUND_STATUSES.map(key => [key, STATUS_META[key].label])),
)

const DEFAULT_TITLE = 'DeepSeek Harness'
const MAX_DETAIL_CHARS = 160
const IGNORED_SESSION_ORIGINS = new Set(['subagent', 'side'])

function clampText(value, max) {
  if (typeof value !== 'string') return ''
  const compact = value.replace(/\s+/g, ' ').trim()
  if (compact.length <= max) return compact
  return `${compact.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/** Whether a Session is a top-level Session that the plugin should report. */
export function isRootSession(session) {
  return !IGNORED_SESSION_ORIGINS.has(session?.header?.origin)
}

/**
 * Map a durable turn outcome to a taskbar status. Only a normal
 * `completed` turn earns the green pill. A failed, blocked, or output-limited
 * turn is an attention state; a cancelled, interrupted, or forked turn is
 * neutral rather than a success.
 */
export function classifyTurnEnd(reason) {
  switch (reason?.kind) {
    case 'completed':
      return { outcome: 'completed', detail: '' }
    case 'error':
      return { outcome: 'error', detail: 'The last task ended with an error.' }
    case 'blocked':
      return { outcome: 'error', detail: 'The last task was blocked.' }
    case 'max-tokens':
      return { outcome: 'error', detail: 'The last task reached the output limit.' }
    default:
      return { outcome: 'neutral', detail: '' }
  }
}

/**
 * Fold live Agent facts into a taskbar status.
 *
 * Facts are fed from Host events. Starting a run clears every previous finished
 * state; `turn/end` supplies the durable outcome; going idle after a run
 * promotes that outcome. Finished states stay on the taskbar overlay while
 * DSH is focused as well as in the background, until new task activity begins
 * or the overlay is turned off.
 */
export class BackgroundStatusTracker {
  constructor({ now = () => Date.now(), getTitle = () => '' } = {}) {
    this.now = now
    this.getTitle = getTitle
    this.records = new Map()
    this.pendingSequence = 0
  }

  /**
   * Mirror the initial Agent roster. Agents already running when the plugin
   * starts are reported as running, but never as a synthetic completion.
   */
  syncAgents(agents) {
    for (const agent of agents || []) {
      this.agentCreated(agent)
    }
  }

  agentCreated(agent) {
    const sessionId = agent?.id ?? agent?.session?.id
    if (!sessionId || !isRootSession(agent?.session)) return
    const record = this.ensureRecord(sessionId)
    if (record.running) return
    if (agent.status === 'running') {
      this.markRunning(record)
    } else {
      record.running = false
    }
  }

  agentDisposed(sessionId) {
    this.records.delete(sessionId)
  }

  agentStatus(sessionId, status, agent = null) {
    if (agent && !isRootSession(agent.session)) return
    const record = this.records.get(sessionId)
    if (!record) return
    if (status === 'running') {
      if (!record.running) this.markRunning(record)
      return
    }
    if (status !== 'idle' || !record.running) return
    record.running = false
    record.everRan = true
    // No completed turn was observed: do not claim a green success.
    if (record.outcome === null) record.outcome = 'neutral'
    record.finishedAt = this.now()
    record.updatedAt = record.finishedAt
  }

  /**
   * Record a turn's durable outcome. `turn/end` is authoritative; `agent/error`
   * alone can represent a retried step and does not determine the final state.
   */
  turnEnd(sessionId, reason) {
    const record = this.records.get(sessionId)
    if (!record) return
    const classified = classifyTurnEnd(reason)
    record.outcome = classified.outcome
    record.outcomeDetail = classified.detail
    record.everRan = true
    // Some hosts deliver turn/end after the Agent turns idle. Keep both paths
    // correct regardless of ordering.
    if (!record.running) {
      record.finishedAt = this.now()
    }
    record.updatedAt = this.now()
  }

  /**
   * Begin observing one answerable interaction while its waterfall is pending.
   * @returns a key for {@link endPending}, or null for an ignored interaction.
   */
  beginPending({ sessionId, root = true, kind = 'approval', toolName = '', reason = '', question = '' }) {
    if (!sessionId || !root) return null
    const record = this.ensureRecord(sessionId)
    const key = `pending:${++this.pendingSequence}`
    record.pending.set(key, {
      kind,
      toolName: clampText(toolName, 48),
      reason: clampText(reason, MAX_DETAIL_CHARS),
      question: clampText(question, MAX_DETAIL_CHARS),
      startedAt: this.now(),
    })
    record.updatedAt = this.now()
    return key
  }

  endPending(key) {
    if (key === null || key === undefined) return
    for (const record of this.records.values()) {
      if (record.pending.delete(key)) {
        record.updatedAt = this.now()
        return
      }
    }
  }

  /**
   * Clear finished statuses when the overlay is turned off, so re-enabling it
   * does not replay a completion or error the user never saw in that mode.
   */
  acknowledge() {
    let changed = false
    for (const record of this.records.values()) {
      if (!record.running && record.pending.size === 0) {
        if (record.outcome === 'completed' || record.outcome === 'error') changed = true
        if (record.outcome !== 'neutral') record.outcome = null
        record.outcomeDetail = ''
        record.finishedAt = 0
      }
    }
    return changed
  }

  /**
   * The user has brought DSH back to the foreground: clear completed green pills
   * only. Running work, pending approvals/questions, and red error indicators
   * stay visible.
   */
  acknowledgeCompleted() {
    let changed = false
    for (const record of this.records.values()) {
      if (!record.running && record.pending.size === 0 && record.outcome === 'completed') {
        record.outcome = null
        record.outcomeDetail = ''
        record.finishedAt = 0
        record.updatedAt = this.now()
        changed = true
      }
    }
    return changed
  }

  ensureRecord(sessionId) {
    let record = this.records.get(sessionId)
    if (!record) {
      record = {
        sessionId,
        running: false,
        everRan: false,
        outcome: null,
        outcomeDetail: '',
        startedAt: 0,
        finishedAt: 0,
        updatedAt: this.now(),
        pending: new Map(),
      }
      this.records.set(sessionId, record)
    }
    return record
  }

  markRunning(record) {
    // A new run in any Session means previous completed/error indicators are
    // stale. Without a foreground acknowledgement, clearing them here keeps a
    // finished state from permanently outranking later work.
    if (!record.running) this.clearFinishedOutcomes()
    record.running = true
    record.everRan = true
    record.outcome = null
    record.outcomeDetail = ''
    record.startedAt = this.now()
    record.finishedAt = 0
    record.updatedAt = record.startedAt
  }

  clearFinishedOutcomes() {
    let changed = false
    for (const other of this.records.values()) {
      if (other.outcome !== null || other.outcomeDetail !== '' || other.finishedAt !== 0) {
        other.outcome = null
        other.outcomeDetail = ''
        other.finishedAt = 0
        other.updatedAt = this.now()
        changed = true
      }
    }
    return changed
  }

  /** Choose the highest-urgency state across all root Sessions. */
  snapshot() {
    const counts = { running: 0, awaiting: 0, error: 0, completed: 0 }
    const candidates = []
    for (const record of this.records.values()) {
      const latestPending = this.latestPending(record)
      let status = 'idle'
      let pending = null
      if (latestPending) {
        status = 'awaiting'
        pending = latestPending
      } else if (record.running) {
        status = 'running'
      } else if (record.everRan && record.outcome === 'error') {
        status = 'error'
      } else if (record.everRan && record.outcome === 'completed') {
        status = 'completed'
      }
      if (status === 'idle') continue
      counts[status] += 1
      candidates.push({
        record,
        status,
        pending,
        priority: STATUS_META[status].priority,
        at: latestPending?.startedAt ?? (status === 'running' ? record.startedAt : record.finishedAt || record.updatedAt),
      })
    }
    if (candidates.length === 0) return { ...IDLE_STATUS, counts: Object.freeze(counts) }

    candidates.sort((left, right) => left.priority - right.priority || right.at - left.at)
    const chosen = candidates[0]
    const meta = STATUS_META[chosen.status]
    const title = this.titleFor(chosen.record.sessionId) || DEFAULT_TITLE
    const detail = chosen.status === 'awaiting'
      ? this.pendingDetail(chosen.pending)
      : this.stateDetail(chosen.status, chosen.record)

    return {
      status: chosen.status,
      title,
      statusLabel: meta.label,
      shortLabel: meta.shortLabel,
      detail: detail || meta.label,
      more: Math.max(0, counts[chosen.status] - 1),
      sessionId: chosen.record.sessionId,
      counts: Object.freeze(counts),
    }
  }

  latestPending(record) {
    let latest = null
    for (const pending of record.pending.values()) {
      if (!latest || pending.startedAt >= latest.startedAt) latest = pending
    }
    return latest
  }

  pendingDetail(pending) {
    if (!pending) return ''
    if (pending.kind === 'question') {
      return pending.question
        ? `Waiting for your answer: ${pending.question}`
        : 'Waiting for your answer.'
    }
    if (pending.reason) return `Approval needed: ${pending.reason}`
    if (pending.toolName) return `Waiting for your approval to run ${pending.toolName}.`
    return 'Waiting for your approval.'
  }

  stateDetail(status, record) {
    if (status === 'running') return 'Working on your request…'
    if (status === 'error') {
      return record.outcomeDetail || 'The last task ended with an error.'
    }
    if (status === 'completed') return 'Your task is ready.'
    return ''
  }

  titleFor(sessionId) {
    let title = ''
    try {
      title = this.getTitle(sessionId)
    } catch {
      title = ''
    }
    return clampText(title, 80)
  }
}

/** Detail to show for a status preview in settings without a live task. */
export const STATUS_PREVIEW_DETAILS = Object.freeze({
  running: 'Working on your request…',
  awaiting: 'Waiting for your approval to run a tool.',
  error: 'The last task ended with an error.',
  completed: 'Your task is ready.',
})
