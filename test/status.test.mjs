import test from 'node:test'
import assert from 'node:assert/strict'

import {
  BACKGROUND_STATUSES,
  BACKGROUND_STATUS_LABELS,
  STATUS_META,
  STATUS_PREVIEW_DETAILS,
  BackgroundStatusTracker,
  classifyTurnEnd,
  isRootSession,
} from '../status.js'
import { isWindowsDesktop, readLiveBoolean, stateCommand } from '../bridge.js'

function agent(id, { running = false, origin = 'user' } = {}) {
  return {
    id,
    status: running ? 'running' : 'idle',
    session: { id, header: origin === 'user' ? {} : { origin } },
  }
}

function setup(titles = {}) {
  const clock = { now: 1000 }
  const tracker = new BackgroundStatusTracker({
    now: () => clock.now,
    getTitle: id => titles[id] ?? '',
  })
  return { tracker, clock, titleFor: (id, title) => { titles[id] = title } }
}

test('the four status labels and overlay appearances match the taskbar design', () => {
  assert.deepEqual(BACKGROUND_STATUSES, ['running', 'awaiting', 'error', 'completed'])
  assert.deepEqual(BACKGROUND_STATUS_LABELS, {
    running: 'Running / Thinking',
    awaiting: 'Awaiting Approval / Prompting',
    error: 'Blocked / Build Error',
    completed: 'Task Completed',
  })
  assert.equal(STATUS_META.running.appearance, 'glow')
  assert.equal(STATUS_META.awaiting.appearance, 'paused')
  assert.equal(STATUS_META.error.appearance, 'error')
  assert.equal(STATUS_META.completed.appearance, 'green')
  assert.equal(STATUS_PREVIEW_DETAILS.awaiting.includes('approval'), true)
  assert.equal(isRootSession(agent('root').session), true)
  assert.equal(isRootSession(agent('child', { origin: 'subagent' }).session), false)
  assert.equal(isRootSession(agent('hidden-side', { origin: 'side' }).session), false)
})

test('an already-running Agent appears as running without a synthetic completion, while subagents are ignored', () => {
  const { tracker } = setup({ s1: 'Fix login' })
  tracker.syncAgents([
    agent('s1', { running: true }),
    agent('s2', { running: false }),
    agent('child', { running: true, origin: 'subagent' }),
  ])
  assert.deepEqual(tracker.snapshot(), {
    status: 'running',
    title: 'Fix login',
    statusLabel: 'Running / Thinking',
    shortLabel: 'Running',
    detail: 'Working on your request…',
    more: 0,
    sessionId: 's1',
    counts: { running: 1, awaiting: 0, error: 0, completed: 0 },
  })
  // Turning idle without observing a run must not create a completion.
  tracker.agentStatus('s2', 'idle', agent('s2'))
  assert.equal(tracker.snapshot().status, 'running')
})

test('a successful turn becomes Task Completed only after the Agent returns to idle', () => {
  const { tracker, clock, titleFor } = setup({ s1: 'Initial title' })
  tracker.syncAgents([agent('s1')])
  assert.equal(tracker.snapshot().status, 'idle')

  clock.now = 2000
  tracker.agentStatus('s1', 'running', agent('s1', { running: true }))
  titleFor('s1', 'Renamed while running')
  tracker.turnEnd('s1', { kind: 'completed' })
  // Work is still active, so a queued follow-up must not show a finished indicator.
  assert.equal(tracker.snapshot().status, 'running')
  assert.equal(tracker.snapshot().title, 'Renamed while running')

  clock.now = 3000
  tracker.agentStatus('s1', 'idle', agent('s1'))
  const snapshot = tracker.snapshot()
  assert.equal(snapshot.status, 'completed')
  assert.equal(snapshot.statusLabel, 'Task Completed')
  assert.equal(snapshot.detail, 'Your task is ready.')
  assert.deepEqual(snapshot.counts, { running: 0, awaiting: 0, error: 0, completed: 1 })
  assert.equal(tracker.acknowledge(), true)
  assert.equal(tracker.snapshot().status, 'idle')
})

test('turn/end, not agent/error timing, decides failed versus finished', () => {
  const { tracker } = setup()
  tracker.syncAgents([agent('s1')])
  tracker.agentStatus('s1', 'running', agent('s1', { running: true }))
  tracker.turnEnd('s1', { kind: 'error', error: { message: 'Provider unavailable: upstream timeout' } })
  assert.equal(tracker.snapshot().status, 'running')
  tracker.agentStatus('s1', 'idle', agent('s1'))
  const failed = tracker.snapshot()
  assert.equal(failed.status, 'error')
  assert.equal(failed.statusLabel, 'Blocked / Build Error')
  assert.equal(failed.detail, 'The last task ended with an error.')
  assert.equal(failed.detail.includes('Provider unavailable'), false)

  // Starting a new run clears the old failure.
  tracker.agentStatus('s1', 'running', agent('s1', { running: true }))
  assert.equal(tracker.snapshot().status, 'running')
  tracker.turnEnd('s1', { kind: 'completed' })
  tracker.agentStatus('s1', 'idle', agent('s1'))
  assert.equal(tracker.snapshot().status, 'completed')

  // A successful retry after an error event (no error turn/end) is a completion.
  tracker.agentStatus('s1', 'running', agent('s1', { running: true }))
  tracker.turnEnd('s1', { kind: 'completed' })
  tracker.agentStatus('s1', 'idle', agent('s1'))
  assert.equal(tracker.snapshot().status, 'completed')
})

test('an error turn/end that arrives after idle still shows the error', () => {
  const { tracker } = setup()
  tracker.syncAgents([agent('s1')])
  tracker.agentStatus('s1', 'running', agent('s1', { running: true }))
  tracker.agentStatus('s1', 'idle', agent('s1'))
  // No completed turn was observed yet, so do not claim a green success.
  assert.equal(tracker.snapshot().status, 'idle')
  tracker.turnEnd('s1', { kind: 'error', error: { message: 'late failure' } })
  assert.equal(tracker.snapshot().status, 'error')
})

test('only a normal completion earns the green pill; blocked and limited turns need attention and cancellations are neutral', () => {
  assert.deepEqual(classifyTurnEnd({ kind: 'completed' }), { outcome: 'completed', detail: '' })
  assert.deepEqual(classifyTurnEnd({ kind: 'error' }), { outcome: 'error', detail: 'The last task ended with an error.' })
  assert.deepEqual(classifyTurnEnd({ kind: 'blocked' }), { outcome: 'error', detail: 'The last task was blocked.' })
  assert.deepEqual(classifyTurnEnd({ kind: 'max-tokens' }), { outcome: 'error', detail: 'The last task reached the output limit.' })
  assert.equal(classifyTurnEnd({ kind: 'aborted' }).outcome, 'neutral')
  assert.equal(classifyTurnEnd({ kind: 'interrupted' }).outcome, 'neutral')

  const cases = [
    ['completed', 'completed', 'Your task is ready.'],
    ['error', 'error', 'The last task ended with an error.'],
    ['blocked', 'error', 'The last task was blocked.'],
    ['max-tokens', 'error', 'The last task reached the output limit.'],
    ['aborted', 'idle', null],
    ['interrupted', 'idle', null],
    ['forked', 'idle', null],
    ['future-reason', 'idle', null],
  ]
  for (const [kind, expected, detail] of cases) {
    const { tracker } = setup({ s1: 'Outcome test' })
    tracker.syncAgents([agent('s1')])
    tracker.agentStatus('s1', 'running', agent('s1', { running: true }))
    tracker.turnEnd('s1', { kind })
    assert.equal(tracker.snapshot().status, 'running', `${kind} while running`)
    tracker.agentStatus('s1', 'idle', agent('s1'))
    const snapshot = tracker.snapshot()
    assert.equal(snapshot.status, expected, kind)
    if (detail !== null) assert.equal(snapshot.detail, detail, kind)
  }
})

test('approval and question waits surface as awaiting with useful detail and return to running', () => {
  const { tracker } = setup({ s1: 'Refactor auth' })
  tracker.syncAgents([agent('s1')])
  tracker.agentStatus('s1', 'running', agent('s1', { running: true }))

  const approval = tracker.beginPending({
    sessionId: 's1',
    kind: 'approval',
    toolName: 'write_file',
    reason: 'write outside the workspace',
  })
  let snapshot = tracker.snapshot()
  assert.equal(snapshot.status, 'awaiting')
  assert.equal(snapshot.statusLabel, 'Awaiting Approval / Prompting')
  assert.equal(snapshot.detail, 'Approval needed: write outside the workspace')
  assert.deepEqual(snapshot.counts, { running: 0, awaiting: 1, error: 0, completed: 0 })

  tracker.endPending(approval)
  assert.equal(tracker.snapshot().status, 'running')

  const question = tracker.beginPending({
    sessionId: 's1',
    kind: 'question',
    question: 'Which database should this target?',
  })
  snapshot = tracker.snapshot()
  assert.equal(snapshot.status, 'awaiting')
  assert.equal(snapshot.detail, 'Waiting for your answer: Which database should this target?')
  tracker.endPending(question)
  assert.equal(tracker.snapshot().status, 'running')

  // An unanswered wait with no reason still produces readable copy.
  const bare = tracker.beginPending({ sessionId: 's1', kind: 'approval' })
  assert.equal(tracker.snapshot().detail, 'Waiting for your approval.')
  tracker.endPending(bare)
})

test('subagent pending interactions are not published and disposed Agents are removed', () => {
  const { tracker } = setup()
  tracker.syncAgents([agent('root'), agent('child', { origin: 'subagent' }), agent('side', { origin: 'side' })])
  assert.equal(tracker.beginPending({ sessionId: 'side', root: false, kind: 'approval' }), null)
  tracker.agentCreated(agent('side', { running: true, origin: 'side' }))
  assert.equal(tracker.beginPending({ sessionId: 'child', root: false, kind: 'approval' }), null)
  tracker.agentCreated(agent('child', { running: true, origin: 'subagent' }))
  assert.equal(tracker.snapshot().status, 'idle')
  tracker.agentStatus('root', 'running', agent('root', { running: true }))
  assert.equal(tracker.snapshot().status, 'running')
  tracker.agentDisposed('root')
  assert.equal(tracker.snapshot().status, 'idle')
})

test('priority selects awaiting, then errors, then running; finished work yields to new activity', () => {
  const { tracker, clock } = setup({ a: 'Session A', b: 'Session B', c: 'Session C', d: 'Session D' })
  tracker.syncAgents([agent('a'), agent('b'), agent('c'), agent('d')])

  tracker.agentStatus('a', 'running', agent('a', { running: true }))
  tracker.turnEnd('a', { kind: 'completed' })
  tracker.agentStatus('a', 'idle', agent('a'))

  clock.now += 100
  tracker.agentStatus('b', 'running', agent('b', { running: true }))
  assert.equal(tracker.snapshot().status, 'running')
  assert.equal(tracker.snapshot().sessionId, 'b')

  clock.now += 100
  tracker.agentStatus('c', 'running', agent('c', { running: true }))
  tracker.turnEnd('c', { kind: 'error', error: { message: 'build failed' } })
  tracker.agentStatus('c', 'idle', agent('c'))
  assert.equal(tracker.snapshot().status, 'error')
  assert.equal(tracker.snapshot().sessionId, 'c')
  // Starting B cleared A's old completion indicator.
  assert.deepEqual(tracker.snapshot().counts, { running: 1, awaiting: 0, error: 1, completed: 0 })

  clock.now += 100
  tracker.agentStatus('d', 'running', agent('d', { running: true }))
  const pending = tracker.beginPending({ sessionId: 'd', kind: 'approval', toolName: 'bash' })
  assert.equal(tracker.snapshot().status, 'awaiting')
  assert.equal(tracker.snapshot().sessionId, 'd')
  tracker.endPending(pending)
  // D's new run cleared C's error indicator; resolving the approval returns to running.
  assert.equal(tracker.snapshot().status, 'running')

  // There is no finished alert left to clear while work is active.
  assert.equal(tracker.acknowledge(), false)
  assert.equal(tracker.snapshot().status, 'running')
  assert.deepEqual(tracker.snapshot().counts, { running: 2, awaiting: 0, error: 0, completed: 0 })
})

test('multiple active Sessions in the same state report a more count and the newest title', () => {
  const { tracker, clock } = setup({ a: 'First task', b: 'Second task' })
  tracker.syncAgents([agent('a'), agent('b')])
  clock.now = 1000
  tracker.agentStatus('a', 'running', agent('a', { running: true }))
  clock.now = 2000
  tracker.agentStatus('b', 'running', agent('b', { running: true }))
  const snapshot = tracker.snapshot()
  assert.equal(snapshot.status, 'running')
  assert.equal(snapshot.sessionId, 'b')
  assert.equal(snapshot.title, 'Second task')
  assert.equal(snapshot.more, 1)
  assert.equal(snapshot.counts.running, 2)
})

test('a running Session that is acknowledged without finishing stays running', () => {
  const { tracker } = setup()
  tracker.syncAgents([agent('s1')])
  tracker.agentStatus('s1', 'running', agent('s1', { running: true }))
  assert.equal(tracker.acknowledge(), false)
  assert.equal(tracker.snapshot().status, 'running')
})

test('regaining focus clears only completed green pills and leaves errors running', () => {
  const completed = setup({ a: 'Done task' })
  completed.tracker.syncAgents([agent('a')])
  completed.tracker.agentStatus('a', 'running', agent('a', { running: true }))
  completed.tracker.turnEnd('a', { kind: 'completed' })
  completed.tracker.agentStatus('a', 'idle', agent('a'))
  assert.equal(completed.tracker.snapshot().status, 'completed')
  assert.equal(completed.tracker.acknowledgeCompleted(), true)
  assert.equal(completed.tracker.snapshot().status, 'idle')
  assert.equal(completed.tracker.acknowledgeCompleted(), false)

  // A red error indicator is not acknowledged by focus returning.
  const failed = setup({ b: 'Failed task' })
  failed.tracker.syncAgents([agent('b')])
  failed.tracker.agentStatus('b', 'running', agent('b', { running: true }))
  failed.tracker.turnEnd('b', { kind: 'error' })
  failed.tracker.agentStatus('b', 'idle', agent('b'))
  assert.equal(failed.tracker.snapshot().status, 'error')
  assert.equal(failed.tracker.acknowledgeCompleted(), false)
  assert.equal(failed.tracker.snapshot().status, 'error')

  // A completed pill clears while running work continues to show.
  const active = setup({ c: 'Active task', d: 'Done task' })
  active.tracker.syncAgents([agent('c'), agent('d')])
  active.tracker.agentStatus('c', 'running', agent('c', { running: true }))
  active.tracker.agentStatus('d', 'running', agent('d', { running: true }))
  active.tracker.turnEnd('d', { kind: 'completed' })
  active.tracker.agentStatus('d', 'idle', agent('d'))
  assert.equal(active.tracker.snapshot().status, 'running')
  assert.equal(active.tracker.acknowledgeCompleted(), true)
  assert.equal(active.tracker.snapshot().status, 'running')
})

test('starting any new run clears previous completed and error indicators', () => {
  // A completed indicator is replaced by running, and a cancelled next run does
  // not resurrect the old completion.
  const completed = setup({ a: 'First task', b: 'Second task' })
  completed.tracker.syncAgents([agent('a'), agent('b')])
  completed.tracker.agentStatus('a', 'running', agent('a', { running: true }))
  completed.tracker.turnEnd('a', { kind: 'completed' })
  completed.tracker.agentStatus('a', 'idle', agent('a'))
  assert.equal(completed.tracker.snapshot().status, 'completed')

  completed.tracker.agentStatus('b', 'running', agent('b', { running: true }))
  assert.equal(completed.tracker.snapshot().status, 'running')
  completed.tracker.turnEnd('b', { kind: 'aborted' })
  completed.tracker.agentStatus('b', 'idle', agent('b'))
  assert.equal(completed.tracker.snapshot().status, 'idle')

  // An error indicator is likewise cleared once new work starts.
  const failed = setup({ a: 'First task', b: 'Second task' })
  failed.tracker.syncAgents([agent('a'), agent('b')])
  failed.tracker.agentStatus('a', 'running', agent('a', { running: true }))
  failed.tracker.turnEnd('a', { kind: 'error' })
  failed.tracker.agentStatus('a', 'idle', agent('a'))
  assert.equal(failed.tracker.snapshot().status, 'error')

  failed.tracker.agentStatus('b', 'running', agent('b', { running: true }))
  assert.equal(failed.tracker.snapshot().status, 'running')
  failed.tracker.turnEnd('b', { kind: 'completed' })
  failed.tracker.agentStatus('b', 'idle', agent('b'))
  assert.equal(failed.tracker.snapshot().status, 'completed')
})

test('helper bridge translates snapshots and reads volatile config fields live', () => {
  let enabled = true
  assert.deepEqual(stateCommand({
    status: 'awaiting',
    title: 'Refactor auth',
    statusLabel: 'Awaiting Approval / Prompting',
    shortLabel: 'Awaiting Approval',
    detail: 'Waiting for your approval to run bash.',
    more: 1,
  }), {
    type: 'state',
    status: 'awaiting',
    title: 'Refactor auth',
    statusLabel: 'Awaiting Approval / Prompting',
    shortLabel: 'Awaiting Approval',
    detail: 'Waiting for your approval to run bash.',
    more: 1,
  })
  const field = { get: () => enabled }
  assert.equal(readLiveBoolean(field, true), true)
  enabled = false
  assert.equal(readLiveBoolean(field, true), false)
  assert.equal(readLiveBoolean(undefined, true), true)
  assert.equal(readLiveBoolean(undefined, false), false)
  assert.equal(readLiveBoolean({ get() { throw new Error('stale') } }, true), true)
  assert.equal(readLiveBoolean('yes', true), false)
})

test('the taskbar overlay is limited to the Windows Desktop host', () => {
  assert.equal(isWindowsDesktop({ DSH_PROFILE: 'desktop' }, 'win32', { electron: '39.0.0' }), true)
  assert.equal(isWindowsDesktop({ DSH_PROFILE: 'desktop' }, 'win32', {}), true)
  assert.equal(isWindowsDesktop({}, 'win32', { electron: '44.11.5' }), true)
  assert.equal(isWindowsDesktop({ DSH_PROFILE: 'desktop' }, 'linux', { electron: '39.0.0' }), false)
  assert.equal(isWindowsDesktop({ DSH_PROFILE: 'web' }, 'win32', { electron: '39.0.0' }), false)
  assert.equal(isWindowsDesktop({ DSH_PROFILE: 'cli' }, 'win32', { electron: '39.0.0' }), false)
  assert.equal(isWindowsDesktop({}, 'win32', {}), false)
  assert.equal(isWindowsDesktop({ DSH_PROMPT_NOTIFICATIONS_FORCE_STATUS: '1' }, 'win32', {}), true)
})
