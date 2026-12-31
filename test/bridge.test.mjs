import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { BackgroundStatusBridge, stageHelperExecutable } from '../bridge.js'

const tick = () => new Promise(resolve => setImmediate(resolve))
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdin = new PassThrough()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.exitCode = null
    this.signalCode = null
    this.killed = false
    this.received = ''
    this.stdin.setEncoding('utf8')
    this.stdout.setEncoding('utf8')
    this.stdin.on('data', chunk => { this.received += chunk })
  }

  messages() {
    return this.received.split('\n').filter(Boolean).map(line => JSON.parse(line))
  }

  states() {
    return this.messages().filter(message => message.type === 'state')
  }

  lastState() {
    const states = this.states()
    return states[states.length - 1]
  }

  emitEvent(payload) {
    this.stdout.write(`${JSON.stringify(payload)}\n`)
  }

  finish(code = 1) {
    this.exitCode = code
    this.emit('exit', code, null)
  }

  kill() {
    this.killed = true
    this.finish(1)
  }
}

function createContext({ agents, titles }) {
  const listeners = new Map()
  const ctx = {
    agents: {
      list: () => [...agents.values()],
      get: id => agents.get(id),
    },
    sessions: { get: () => undefined },
    sessionTitle: { get: session => titles.has(session.id) ? { title: titles.get(session.id) } : undefined },
    get(key) { return ctx[key] },
    on(event, listener, options = {}) {
      const entry = { listener, options }
      listeners.set(event, [...(listeners.get(event) ?? []), entry])
      return () => {
        const remaining = (listeners.get(event) ?? []).filter(candidate => candidate !== entry)
        if (remaining.length === 0) listeners.delete(event)
        else listeners.set(event, remaining)
      }
    },
    emit(event, ...args) {
      for (const entry of [...(listeners.get(event) ?? [])]) entry.listener(...args)
    },
    waterfall(event, request, answerer = null) {
      const entries = [...(listeners.get(event) ?? [])]
      let index = 0
      const next = () => {
        const entry = entries[index++]
        if (!entry) return Promise.resolve(answerer ? answerer(request) : 'unhandled')
        return Promise.resolve(entry.listener(request, next))
      }
      return next()
    },
    listenerCount(event) {
      return (listeners.get(event) ?? []).length
    },
    listenersFor(event) {
      return [...(listeners.get(event) ?? [])]
    },
  }
  return ctx
}

function harness({
  master = true,
  backgroundStatus = true,
  retryMs = 100000,
  stageHelper = false,
  stageDir = undefined,
} = {}) {
  const agent = { id: 's1', status: 'idle', session: { id: 's1', header: {} } }
  const agents = new Map([[agent.id, agent]])
  const titles = new Map([['s1', 'Fix login']])
  const ctx = createContext({ agents, titles })
  const flags = { enabled: master, backgroundStatus }
  const config = {
    enabled: { get: () => flags.enabled },
    backgroundStatus: { get: () => flags.backgroundStatus },
  }
  const children = []
  const spawns = []
  const bridge = new BackgroundStatusBridge(ctx, config, {
    env: { DSH_PROFILE: 'desktop' },
    platform: 'win32',
    versions: { electron: '39.0.0' },
    helperPath: fileURLToPath(import.meta.url),
    assetsDir: 'assets',
    parentPid: 4321,
    stageHelper,
    stageDir,
    retryMs,
    spawnImpl: (command, args, options) => {
      const child = new FakeChild()
      children.push(child)
      spawns.push({ command, args, options })
      return child
    },
  })
  return { bridge, ctx, agent, agents, titles, flags, children, spawns, config }
}

test('the bridge spawns one hidden helper and mirrors running and awaiting state', async () => {
  const h = harness()
  try {
    h.bridge.start()
    assert.equal(h.bridge.available, true)
    assert.equal(h.spawns.length, 1)
    assert.equal(h.spawns[0].args[0], '--parent-pid')
    assert.equal(h.spawns[0].args[1], '4321')
    assert.equal(h.spawns[0].args[2], '--assets')
    assert.equal(h.spawns[0].options.windowsHide, true)
    assert.equal(h.spawns[0].options.stdio[0], 'pipe')
    const child = h.children[0]
    await tick()
    assert.equal(child.lastState().status, 'idle')

    // A ready announcement causes the current state to be delivered again.
    const beforeReady = child.states().length
    child.emitEvent({ type: 'ready', hasWindow: true })
    await tick()
    assert.ok(child.states().length > beforeReady)

    h.ctx.emit('agent/status', { agent: { ...h.agent, status: 'running' }, status: 'running' })
    await tick()
    assert.deepEqual(child.lastState(), {
      type: 'state',
      status: 'running',
      title: 'Fix login',
      statusLabel: 'Running / Thinking',
      shortLabel: 'Running',
      detail: 'Working on your request…',
      more: 0,
    })

    h.titles.set('s1', 'Fix login and remember me')
    h.ctx.emit('session/event', h.agent.session, { type: 'session/title' })
    await tick()
    assert.equal(child.lastState().title, 'Fix login and remember me')

    let releaseFirst
    const firstApproval = h.ctx.waterfall('approval/request', {
      agent: { ...h.agent, status: 'running' },
      toolName: 'write_file',
      reason: 'write outside the workspace',
    }, () => new Promise(resolve => { releaseFirst = resolve }))
    // The bridge observes the request before the answerer settles.
    assert.equal(h.ctx.listenersFor('approval/request')[0].options.prepend, true)
    await tick()
    assert.equal(child.lastState().status, 'awaiting')
    assert.equal(child.lastState().statusLabel, 'Awaiting Approval / Prompting')
    assert.equal(child.lastState().shortLabel, 'Awaiting Approval')
    assert.equal(child.lastState().detail, 'Approval needed: write outside the workspace')

    let releaseSecond
    const secondApproval = h.ctx.waterfall('approval/request', {
      agent: { ...h.agent, status: 'running' },
      toolName: 'bash',
    }, () => new Promise(resolve => { releaseSecond = resolve }))
    await tick()
    assert.equal(child.lastState().status, 'awaiting')
    releaseSecond('allowed-once')
    await secondApproval
    await tick()
    // Two waits overlap; the second is settled, the first is still open.
    assert.equal(child.lastState().status, 'awaiting')
    releaseFirst('rejected')
    await firstApproval
    await tick()
    assert.equal(child.lastState().status, 'running')
  } finally {
    h.bridge.stop()
  }
})

test('turn completion clears when DSH regains focus, and listeners are removed on stop', async () => {
  const h = harness()
  try {
    h.bridge.start()
    await tick()
    const child = h.children[0]
    h.ctx.emit('agent/status', { agent: { ...h.agent, status: 'running' }, status: 'running' })
    h.ctx.emit('session/event', h.agent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    h.ctx.emit('agent/status', { agent: h.agent, status: 'idle' })
    await tick()
    assert.equal(child.lastState().status, 'completed')

    // Switching away leaves the green pill; returning focus to DSH clears it.
    child.emitEvent({ type: 'background' })
    await tick()
    assert.equal(child.lastState().status, 'completed')
    child.emitEvent({ type: 'foreground' })
    await tick()
    await tick()
    assert.equal(child.lastState().status, 'idle')
    // A background period after acknowledgement must not replay the green pill.
    child.emitEvent({ type: 'background' })
    await tick()
    assert.equal(child.lastState().status, 'idle')

    // Starting new work clears the previous finished indicator.
    h.ctx.emit('agent/status', { agent: { ...h.agent, status: 'running' }, status: 'running' })
    await tick()
    assert.equal(child.lastState().status, 'running')

    h.bridge.stop()
    assert.equal(h.ctx.listenerCount('agent/status'), 0)
    assert.equal(h.ctx.listenerCount('session/event'), 0)
    assert.equal(h.ctx.listenerCount('approval/request'), 0)
    assert.equal(h.ctx.listenerCount('user-questions/request'), 0)
    assert.equal(h.ctx.listenerCount('loader/volatile-update'), 0)
    assert.equal(child.messages().some(message => message.type === 'shutdown'), true)
    assert.equal(child.stdin.writableEnded, true)
  } finally {
    h.bridge.stop()
  }
})

test('turning the taskbar overlay off stops the helper; turning it on spawns a fresh one', async () => {
  const h = harness()
  try {
    h.bridge.start()
    await tick()
    const first = h.children[0]
    h.flags.backgroundStatus = false
    h.ctx.emit('loader/volatile-update')
    await tick()
    assert.equal(first.messages().some(message => message.type === 'shutdown'), true)
    assert.equal(first.stdin.writableEnded, true)
    assert.equal(h.children.length, 1)
    first.finish(0)
    await tick()
    assert.equal(h.children.length, 1)

    h.flags.backgroundStatus = true
    h.ctx.emit('loader/volatile-update')
    await tick()
    assert.equal(h.children.length, 2)
    assert.equal(h.children[1].lastState().status, 'idle')
  } finally {
    h.bridge.stop()
  }
})

test('the master prompt-notifications switch also gates the taskbar overlay', async () => {
  const h = harness()
  try {
    h.bridge.start()
    await tick()
    const first = h.children[0]
    h.flags.enabled = false
    h.ctx.emit('loader/volatile-update')
    await tick()
    assert.equal(first.messages().some(message => message.type === 'shutdown'), true)
    assert.equal(first.stdin.writableEnded, true)

    // Events while the master switch is off must not spawn a helper.
    h.ctx.emit('agent/status', { agent: { ...h.agent, status: 'running' }, status: 'running' })
    h.ctx.emit('agent/status', { agent: h.agent, status: 'idle' })
    await tick()
    assert.equal(h.children.length, 1)
    first.finish(0)
    await tick()
    assert.equal(h.children.length, 1)

    h.flags.enabled = true
    h.ctx.emit('loader/volatile-update')
    await tick()
    assert.equal(h.children.length, 2)
    // The task that ran while disabled must not surface as a stale completion.
    assert.equal(h.children[1].lastState().status, 'idle')
  } finally {
    h.bridge.stop()
  }
})

test('a completion pill clears when focus returns to DSH and does not replay', async () => {
  const h = harness()
  try {
    h.bridge.start()
    await tick()
    const child = h.children[0]

    h.ctx.emit('agent/status', { agent: { ...h.agent, status: 'running' }, status: 'running' })
    h.ctx.emit('session/event', h.agent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    h.ctx.emit('agent/status', { agent: h.agent, status: 'idle' })
    await tick()
    assert.equal(child.lastState().status, 'completed')

    // A completion while DSH is focused has no focus-transition event yet.
    child.emitEvent({ type: 'background' })
    await tick()
    assert.equal(child.lastState().status, 'completed')

    // Regaining focus clears the green pill.
    child.emitEvent({ type: 'foreground' })
    await tick()
    await tick()
    assert.equal(child.lastState().status, 'idle')

    // Switching away again must not replay it.
    child.emitEvent({ type: 'background' })
    await tick()
    assert.equal(child.lastState().status, 'idle')

    // New work clears the green pill; its own completion earns the next one.
    h.ctx.emit('agent/status', { agent: { ...h.agent, status: 'running' }, status: 'running' })
    await tick()
    assert.equal(child.lastState().status, 'running')
    h.ctx.emit('session/event', h.agent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    h.ctx.emit('agent/status', { agent: h.agent, status: 'idle' })
    await tick()
    assert.equal(child.lastState().status, 'completed')
    child.emitEvent({ type: 'foreground' })
    await tick()
    await tick()
    assert.equal(child.lastState().status, 'idle')
  } finally {
    h.bridge.stop()
  }
})

test('regaining focus does not clear an error indicator', async () => {
  const h = harness()
  try {
    h.bridge.start()
    await tick()
    const child = h.children[0]
    h.ctx.emit('agent/status', { agent: { ...h.agent, status: 'running' }, status: 'running' })
    h.ctx.emit('session/event', h.agent.session, { type: 'turn/end', data: { reason: { kind: 'error' } } })
    h.ctx.emit('agent/status', { agent: h.agent, status: 'idle' })
    await tick()
    assert.equal(child.lastState().status, 'error')

    child.emitEvent({ type: 'background' })
    child.emitEvent({ type: 'foreground' })
    await tick()
    await tick()
    assert.equal(child.lastState().status, 'error')
  } finally {
    h.bridge.stop()
  }
})

test('disabling the taskbar overlay discards finished alerts so re-enabling does not replay them', async () => {
  const h = harness()
  try {
    h.bridge.start()
    await tick()
    const child = h.children[0]
    h.ctx.emit('agent/status', { agent: { ...h.agent, status: 'running' }, status: 'running' })
    h.ctx.emit('session/event', h.agent.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    h.ctx.emit('agent/status', { agent: h.agent, status: 'idle' })
    await tick()
    assert.equal(child.lastState().status, 'completed')

    h.flags.backgroundStatus = false
    h.ctx.emit('loader/volatile-update')
    await tick()
    assert.equal(child.messages().some(message => message.type === 'shutdown'), true)
    child.finish(0)
    await tick()
    h.flags.backgroundStatus = true
    h.ctx.emit('loader/volatile-update')
    await tick()
    assert.equal(h.children.length, 2)
    assert.equal(h.children[1].lastState().status, 'idle')
  } finally {
    h.bridge.stop()
  }
})

test('a quick off/on toggle waits for the retiring helper and re-enables with the live running state', async () => {
  const h = harness()
  try {
    h.bridge.start()
    await tick()
    const first = h.children[0]
    h.ctx.emit('agent/status', { agent: { ...h.agent, status: 'running' }, status: 'running' })
    await tick()
    assert.equal(first.lastState().status, 'running')

    h.flags.backgroundStatus = false
    h.ctx.emit('loader/volatile-update')
    await tick()
    assert.equal(first.messages().some(message => message.type === 'shutdown'), true)

    // Re-enable before the old helper exits: it must retire before a new one spawns,
    // so its final clear cannot wipe the fresh overlay.
    h.flags.backgroundStatus = true
    h.ctx.emit('loader/volatile-update')
    await tick()
    assert.equal(h.children.length, 1)

    first.finish(0)
    await tick()
    await tick()
    assert.equal(h.children.length, 2)
    assert.equal(h.children[1].lastState().status, 'running')

    // Subsequent updates must not spawn duplicate helpers.
    h.ctx.emit('loader/volatile-update')
    await tick()
    assert.equal(h.children.length, 2)
  } finally {
    h.bridge.stop()
  }
})

test('an unexpected helper exit is retried without duplicating helpers', async () => {
  const h = harness({ retryMs: 15 })
  try {
    h.bridge.start()
    await tick()
    assert.equal(h.children.length, 1)
    h.children[0].finish(1)
    await wait(35)
    assert.equal(h.children.length, 2)
    // Stop before the retry timer can fire again.
    h.bridge.stop()
    await wait(30)
    assert.equal(h.children.length, 2)
  } finally {
    h.bridge.stop()
  }
})

test('the helper is staged to a hash-named local file and spawned from there', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-status-stage-test-'))
  const sourcePath = join(dir, 'source.exe')
  writeFileSync(sourcePath, Buffer.from('MZ staged helper v1'))
  const stageDir = join(dir, 'stage')
  try {
    const staged = stageHelperExecutable(sourcePath, stageDir)
    assert.ok(staged.startsWith(stageDir))
    assert.notEqual(staged, sourcePath)
    assert.deepEqual(readFileSync(staged), readFileSync(sourcePath))
    assert.equal(stageHelperExecutable(sourcePath, stageDir), staged)

    writeFileSync(sourcePath, Buffer.from('MZ staged helper v2 with different content'))
    const stagedAgain = stageHelperExecutable(sourcePath, stageDir)
    assert.notEqual(stagedAgain, staged)
    assert.deepEqual(readFileSync(stagedAgain), readFileSync(sourcePath))

    const h = harness({ stageHelper: true, stageDir })
    try {
      h.bridge.helperPath = stagedAgain
      h.bridge.available = true
      h.bridge.start()
      await tick()
      assert.equal(h.spawns.length, 1)
      assert.equal(h.spawns[0].command, stagedAgain)
      assert.equal(h.spawns[0].args[0], '--parent-pid')
    } finally {
      h.bridge.stop()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
