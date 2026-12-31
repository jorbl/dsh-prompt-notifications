import test from 'node:test'
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const meta = JSON.parse(await readFile(new URL('../locale/en.json', import.meta.url), 'utf8'))
const clientSource = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const indexPath = new URL('../index.js', import.meta.url)
const indexSource = await readFile(indexPath, 'utf8')
const iconSource = await readFile(new URL('../icon.svg', import.meta.url), 'utf8')
const PILL_RUNNING_FRAMES = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']

let loaded
globalThis.window = {
  __ModuleLoader__: {
    load(module) { loaded = module },
  },
  focus() {},
}
await import(new URL('../client.js', import.meta.url).href)
// The client destructures hooks once when its factory runs; route them through
// a mutable implementation so the settings render test can opt into real
// lightweight hook behavior after other tests have loaded the module.
const hookImpl = {
  createElement: () => null,
  useCallback: factory => factory,
  useEffect: () => {},
  useMemo: factory => factory(),
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
}
const fakeReact = {
  createElement: (...args) => hookImpl.createElement(...args),
  useCallback: (...args) => hookImpl.useCallback(...args),
  useEffect: (...args) => hookImpl.useEffect(...args),
  useMemo: (...args) => hookImpl.useMemo(...args),
  useState: (...args) => hookImpl.useState(...args),
}
const plugin = loaded.factory(name => name === 'react' ? fakeReact : name === 'react-dom' ? { createPortal: () => null } : {})
const {
  ENTRY_ID, EN, DEFAULTS, SOUND_STYLES,
  BACKGROUND_STATUS_PREVIEWS,
  createStore, normalizeConfig, buildNotificationCopy,
  CompletionDetector, NotificationCenter, PromptNotificationSettings,
} = plugin.__test

const translate = (key, parameters = {}) => {
  assert.ok(EN[key], `missing locale key ${key}`)
  return EN[key].replace(/\{(\w+)\}/g, (_, name) => parameters[name])
}

test('manifest is a complete, installable DSH bundle for the running release', async () => {
  assert.equal(manifest.name, '@local/prompt-notifications')
  assert.equal(manifest.engines.dsh, '^0.4.0-rc.2')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.dsh.client.immediately, true)
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-session-status'))
  assert.deepEqual(manifest.exports['./client'], './client.js')
  assert.deepEqual(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.deepEqual(manifest.exports['./icon'], './icon.svg')
  for (const file of [
    'index.js', 'client.js', 'bridge.js', 'status.js', 'cordis.patch.yml', 'README.md', 'icon.svg',
    'native/status-companion.exe', 'native/StatusCompanion.cs', 'native/TaskbarPill.cs', 'native/build.ps1',
  ]) {
    assert.ok(manifest.files.includes(file), `files entry missing ${file}`)
  }
  for (const pattern of ['assets/*.png']) {
    assert.ok(manifest.files.includes(pattern), `files entry missing ${pattern}`)
  }
  assert.equal(manifest.files.includes('locale/*.json'), true)
  assert.match(indexSource, /export const inject = \['agents'\]/)
  assert.match(indexSource, /backgroundStatus: Schema\.boolean\(\)/)
  assert.equal(meta.meta.title, 'Prompt notifications')
  assert.ok(meta.meta.description.length > 80)
  assert.ok(iconSource.includes('viewBox="0 0 36 36"'))
  assert.ok(!/<script|<style|foreignObject|onload=/i.test(iconSource))

  for (const file of [
    'index.js', 'client.js', 'bridge.js', 'status.js', 'cordis.patch.yml', 'README.md', 'icon.svg',
    'native/status-companion.exe', 'native/StatusCompanion.cs', 'native/TaskbarPill.cs', 'native/build.ps1',
    'assets/pill-awaiting.png', 'assets/pill-error.png', 'assets/pill-completed.png',
    ...PILL_RUNNING_FRAMES.map(frame => `assets/pill-running-${frame}.png`),
  ]) {
    await access(new URL(`../${file}`, import.meta.url))
  }
  const helper = await readFile(new URL('../native/status-companion.exe', import.meta.url))
  assert.equal(helper.subarray(0, 2).toString('ascii'), 'MZ')
  const pillFiles = [
    ...PILL_RUNNING_FRAMES.map(frame => `pill-running-${frame}.png`),
    'pill-awaiting.png', 'pill-error.png', 'pill-completed.png',
  ]
  for (const name of pillFiles) {
    const png = await readFile(new URL(`../assets/${name}`, import.meta.url))
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${name} PNG signature`)
    assert.equal(png.readUInt32BE(16), 224, `${name} sprite width`)
    assert.equal(png.readUInt32BE(20), 96, `${name} sprite height`)
  }
})

test('client dependencies include the completion status sub-service and no old dotted key', () => {
  assert.ok(plugin.inject.includes('uiSession'))
  assert.ok(plugin.inject.includes('uiSession:sessionStatus'))
  assert.equal(plugin.inject.includes('uiSession.sessionStatus'), false)
  assert.equal(plugin.inject.includes('configForms'), true)
  assert.equal(plugin.inject.includes('uiWorkspace'), true)
  assert.equal(ENTRY_ID, 'prompt-notifications')
})

test('every static locale key used by the client exists in English', () => {
  const used = new Set()
  for (const match of clientSource.matchAll(/\bt\('([^']+)'/g)) used.add(match[1])
  for (const key of used) assert.ok(EN[key], `locale key missing for ${key}`)
  // Dynamic keys (conditional copy and notice state) are assembled at runtime,
  // so check that every dictionary key is at least a literal in the client.
  for (const key of Object.keys(EN)) {
    assert.ok(
      clientSource.includes(`'${key}'`) || clientSource.includes(`"${key}"`),
      `locale key ${key} is not referenced by the client`,
    )
  }
})

test('config normalization fills defaults and rejects unknown sound styles', () => {
  assert.deepEqual(normalizeConfig(undefined), { ...DEFAULTS })
  assert.deepEqual(normalizeConfig(null), { ...DEFAULTS })
  assert.deepEqual(normalizeConfig([]), { ...DEFAULTS })
  assert.deepEqual(normalizeConfig({ enabled: false, soundStyle: 'bell' }), {
    ...DEFAULTS, enabled: false, soundStyle: 'bell',
  })
  assert.equal(normalizeConfig({ soundStyle: 'airhorn' }).soundStyle, 'chime')
  assert.equal(DEFAULTS.backgroundStatus, true)
  assert.equal(normalizeConfig({ backgroundStatus: false }).backgroundStatus, false)
  assert.deepEqual(SOUND_STYLES, ['chime', 'bell', 'ping'])
})

test('taskbar-pill copy and preview key cover all four states without badge artwork or scrolling', () => {
  assert.equal(EN.backgroundStatusTitle, 'Show status on the DSH taskbar icon')
  assert.ok(EN.backgroundStatusDescription.includes('taskbar'))
  assert.ok(EN.backgroundStatusDescription.includes('pill'))
  assert.ok(EN.backgroundStatusNote.includes('Windows 11 desktop'))
  assert.equal(BACKGROUND_STATUS_PREVIEWS.length, 4)
  assert.deepEqual(BACKGROUND_STATUS_PREVIEWS.map(item => item.key), [
    'running', 'awaiting', 'error', 'completed',
  ])
  assert.deepEqual(BACKGROUND_STATUS_PREVIEWS.map(item => EN[item.labelKey]), [
    'Running / Thinking',
    'Awaiting Approval / Prompting',
    'Blocked / Build Error',
    'Task Completed',
  ])
  assert.deepEqual(BACKGROUND_STATUS_PREVIEWS.map(item => item.appearance), [
    'glow', 'paused', 'error', 'green',
  ])
  for (const item of BACKGROUND_STATUS_PREVIEWS) assert.ok(EN[item.descriptionKey])
  assert.match(clientSource, /pn-overlay-sample--glow/)
  assert.match(clientSource, /pn-overlay-sample--paused/)
  assert.match(clientSource, /pn-overlay-sample--error/)
  assert.match(clientSource, /pn-overlay-sample--green/)
  assert.match(clientSource, /@keyframes pn-overlay-glow/)
  assert.match(clientSource, /prefers-reduced-motion/)
  assert.doesNotMatch(clientSource, /pn-status-icon|pn-status-progress|data:image\//)
  assert.match(EN.backgroundStatusDescription, /even while DSH is focused/i)
  assert.match(EN.backgroundStatusDescription, /clears when you focus DSH again/i)
  assert.match(EN.backgroundStatusDescription, /blue pill/i)
  assert.match(EN.backgroundStatusDescription, /green pill/i)
  assert.match(EN.backgroundStatusNote, /no status card/i)
  assert.match(EN.backgroundStatusNote, /green pill clears/i)
})

test('notification copy distinguishes finished, failed, unnamed, and test states', () => {
  assert.deepEqual(buildNotificationCopy({ failed: false, title: 'Fix login', test: false, t: translate }), {
    title: 'Prompt finished',
    body: 'Fix login is ready.',
  })
  assert.deepEqual(buildNotificationCopy({ failed: true, title: 'Build app', test: false, t: translate }), {
    title: 'Prompt failed',
    body: 'Build app ended with an error.',
  })
  assert.deepEqual(buildNotificationCopy({ failed: false, title: '', test: false, t: translate }), {
    title: 'Prompt finished',
    body: 'Your prompt is ready.',
  })
  assert.deepEqual(buildNotificationCopy({ failed: false, title: 'Ignored', test: true, t: translate }), {
    title: 'Test notification',
    body: 'Prompt notifications are working. You can dismiss this preview.',
  })
})

function detectorHarness(config = {}, rows = [{ id: 's1', displayTitle: 'Fix login', origin: 'user' }]) {
  const status = createStore(new Map())
  const list = createStore({
    ids: rows.map(row => row.id),
    byId: Object.fromEntries(rows.map(row => [row.id, { ...row, running: false }])),
    phase: 'ready',
  })
  const state = { config: { ...DEFAULTS, ...config } }
  const events = []
  const detector = new CompletionDetector({
    status,
    list,
    readConfig: () => state.config,
    emit: event => events.push(event),
  })
  const stop = detector.start()
  return {
    status, list, state, events, stop,
    setRunning(id, running, extra = {}) {
      const next = new Map(status.getSnapshot())
      next.set(id, { running, completionFailed: false, completionUnread: true, ...extra })
      status.set(next)
    },
  }
}

test('a running prompt notifies exactly once when it becomes idle', () => {
  const h = detectorHarness()
  try {
    h.setRunning('s1', true)
    // The title can be projected after the run starts.
    h.list.set({ ...h.list.getSnapshot(), byId: { s1: { ...h.list.getSnapshot().byId.s1, displayTitle: 'Fix login bug' } } })
    h.setRunning('s1', false)
    assert.deepEqual(h.events, [{ sessionId: 's1', title: 'Fix login bug', failed: false }])
    h.setRunning('s1', false)
    assert.equal(h.events.length, 1)
  } finally {
    h.stop()
  }
})

test('initial idle state and short status gaps do not create phantom completions', () => {
  const h = detectorHarness()
  try {
    h.setRunning('s1', false)
    h.setRunning('s1', false)
    assert.equal(h.events.length, 0)
    h.setRunning('s1', true)
    // A status table republish while running does not create a second completion.
    h.setRunning('s1', true)
    h.setRunning('s1', false)
    assert.equal(h.events.length, 1)
  } finally {
    h.stop()
  }
})

test('subagent rows and rows outside the Host list are ignored', () => {
  const h = detectorHarness({}, [
    { id: 'root', displayTitle: 'Root session', origin: 'user' },
    { id: 'child', displayTitle: 'Subagent', origin: 'subagent' },
    { id: 'fallback', displayTitle: 'Catalog fallback', origin: 'user' },
  ])
  try {
    h.list.set({ ...h.list.getSnapshot(), ids: ['root', 'child'] })
    h.setRunning('child', true)
    h.setRunning('child', false)
    h.setRunning('fallback', true)
    h.setRunning('fallback', false)
    h.setRunning('root', true)
    h.setRunning('root', false)
    assert.equal(h.events.length, 1)
    assert.equal(h.events[0].sessionId, 'root')
  } finally {
    h.stop()
  }
})

test('failure and master switches suppress the expected events', () => {
  const h = detectorHarness({ notifyOnError: true })
  try {
    h.setRunning('s1', true)
    h.setRunning('s1', false, { completionFailed: true })
    assert.equal(h.events.length, 1)
    assert.equal(h.events[0].failed, true)

    h.state.config.notifyOnError = false
    h.setRunning('s1', true)
    h.setRunning('s1', false, { completionFailed: true })
    assert.equal(h.events.length, 1)

    h.setRunning('s1', true)
    h.setRunning('s1', false)
    assert.equal(h.events.length, 2)

    h.state.config.enabled = false
    h.setRunning('s1', true)
    h.setRunning('s1', false)
    assert.equal(h.events.length, 2)
  } finally {
    h.stop()
  }
})

function fakeForm(initial = {}, accepts = true) {
  const store = createStore({
    status: 'ready',
    value: { ...DEFAULTS, ...initial },
    writable: true,
    revision: 1,
  })
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    async set(field, value) {
      if (!accepts) return false
      const snapshot = store.getSnapshot()
      store.set({ ...snapshot, value: { ...snapshot.value, [field]: value }, revision: snapshot.revision + 1 })
      return true
    },
  }
}

test('settings writes are saved, failures surface, and the test button respects channels', async () => {
  const form = fakeForm({ desktop: false, sound: false, onlyWhenUnfocused: false })
  const played = []
  const center = new NotificationCenter({
    form,
    t: translate,
    isWindowActive: () => false,
    openSession: () => {},
  })
  center.playSound = (style, failed) => { played.push({ style, failed }) }
  try {
    assert.equal(await center.updateSetting('sound', true), true)
    assert.equal(center.mutation.getSnapshot().error, null)
    assert.equal(form.getSnapshot().value.sound, true)

    const failing = new NotificationCenter({
      form: fakeForm({}, false),
      t: translate,
      isWindowActive: () => false,
      openSession: () => {},
    })
    try {
      assert.equal(await failing.updateSetting('sound', false), false)
      assert.equal(failing.mutation.getSnapshot().error, 'saveFailed')
    } finally {
      failing.dispose()
    }

    const risky = new NotificationCenter({
      form: fakeForm({ desktop: true, sound: false, onlyWhenUnfocused: false }),
      t: translate,
      isWindowActive: () => false,
      openSession: () => {},
    })
    try {
      await risky.sendTest()
      // Node has no Notification constructor, so this preview reports the unsupported state.
      assert.equal(risky.mutation.getSnapshot().notice, 'testDesktopUnsupported')
    } finally {
      risky.dispose()
    }

    const silent = new NotificationCenter({
      form: fakeForm({ desktop: false, sound: false, onlyWhenUnfocused: false }),
      t: translate,
      isWindowActive: () => false,
      openSession: () => {},
    })
    try {
      await silent.sendTest()
      assert.equal(silent.mutation.getSnapshot().notice, 'testNoChannels')
    } finally {
      silent.dispose()
    }

    // Sound is the only selected channel here, so the test plays one chime.
    await center.sendTest()
    assert.equal(center.mutation.getSnapshot().notice, 'testSent')
    assert.equal(played.length, 1)
    assert.deepEqual(played[0], { style: 'chime', failed: false })
  } finally {
    center.dispose()
  }
})

test('background-only suppresses desktop but can keep sound while focused, and native notifications open the Session', async () => {
  const delivered = []
  const sounds = []
  const previousNotification = globalThis.Notification
  const previousWindow = globalThis.window
  globalThis.Notification = class FakeNotification {
    static permission = 'granted'
    static requestPermission = async () => 'granted'
    constructor(title, options) {
      this.title = title
      this.options = options
      delivered.push(this)
    }
    close() {}
  }
  globalThis.window = { focus() {}, __ModuleLoader__: { load() {} } }
  try {
    const opened = []
    const focused = { active: true }
    const form = fakeForm({
      desktop: true,
      sound: true,
      onlyWhenUnfocused: true,
      soundWhenFocused: false,
    })
    const center = new NotificationCenter({
      form,
      t: translate,
      isWindowActive: () => focused.active,
      openSession: id => opened.push(id),
    })
    center.playSound = (style, failed) => { sounds.push({ style, failed }) }
    try {
      center.notify({ sessionId: 's1', title: 'Fix login', failed: false })
      assert.equal(delivered.length, 0)
      assert.equal(sounds.length, 0)

      await form.set('soundWhenFocused', true)
      center.notify({ sessionId: 's1', title: 'Fix login', failed: false })
      assert.equal(delivered.length, 0)
      assert.deepEqual(sounds, [{ style: 'chime', failed: false }])

      focused.active = false
      center.notify({ sessionId: 's1', title: 'Fix login', failed: false })
      assert.equal(delivered.length, 1)
      assert.equal(delivered[0].title, 'Prompt finished')
      assert.equal(delivered[0].options.body, 'Fix login is ready.')
      assert.equal(delivered[0].options.silent, true)
      delivered[0].onclick()
      assert.deepEqual(opened, ['s1'])
      assert.equal(sounds.length, 2)

      globalThis.Notification.permission = 'denied'
      const blocked = new NotificationCenter({
        form: fakeForm({ desktop: true, sound: false, onlyWhenUnfocused: false }),
        t: translate,
        isWindowActive: () => false,
        openSession: () => {},
      })
      try {
        await blocked.sendTest()
        assert.equal(blocked.mutation.getSnapshot().notice, 'testDesktopBlocked')
      } finally {
        blocked.dispose()
      }
    } finally {
      center.dispose()
    }
  } finally {
    if (previousNotification === undefined) delete globalThis.Notification
    else globalThis.Notification = previousNotification
    globalThis.window = previousWindow
  }
})

test('the settings view renders the overlay key and a working taskbar-overlay toggle', async () => {
  const original = {
    createElement: hookImpl.createElement,
    useCallback: hookImpl.useCallback,
    useEffect: hookImpl.useEffect,
    useMemo: hookImpl.useMemo,
    useState: hookImpl.useState,
  }
  hookImpl.createElement = (type, props, ...children) => {
    if (typeof type === 'function') {
      return type({ ...(props || {}), children: children.length <= 1 ? children[0] : children })
    }
    return { type, props: props || {}, children }
  }
  try {
    const collect = (root) => {
      const nodes = []
      const walk = node => {
        if (node === null || node === undefined || typeof node !== 'object') return
        if (Array.isArray(node)) { for (const child of node) walk(child); return }
        nodes.push(node)
        if (Array.isArray(node.children)) walk(node.children)
      }
      walk(root)
      return nodes
    }
    const writes = []
    const tree = PromptNotificationSettings({
      t: translate,
      useSettings: selector => selector({
        status: 'ready',
        value: { ...DEFAULTS, backgroundStatus: true },
        writable: true,
        revision: 1,
      }),
      useMutation: selector => selector({ busy: false, error: null, notice: null }),
      updateSetting: async (field, next) => { writes.push([field, next]); return true },
      sendTest: async () => {},
    })
    const found = collect(tree)

    const cards = found.filter(node => node.props && node.props['data-status'])
    assert.deepEqual(cards.map(card => card.props['data-status']), [
      'running', 'awaiting', 'error', 'completed',
    ])
    assert.equal(found.filter(node => node.type === 'img').length, 0)
    const overlaySamples = found.filter(node => typeof node.props?.className === 'string' && node.props.className.includes('pn-overlay-sample--'))
    assert.deepEqual(overlaySamples.map(node => node.props.className), [
      'pn-overlay-sample pn-overlay-sample--glow',
      'pn-overlay-sample pn-overlay-sample--paused',
      'pn-overlay-sample pn-overlay-sample--error',
      'pn-overlay-sample pn-overlay-sample--green',
    ])
    const statusLists = found.filter(node => node.props && node.props.role === 'list')
    assert.equal(statusLists.length, 1)
    const switches = found.filter(node => node.type === 'button' && node.props.role === 'switch')
    const background = switches.find(node => node.props['aria-label'] === 'Show status on the DSH taskbar icon')
    assert.ok(background)
    assert.equal(background.props['aria-checked'], true)
    background.props.onClick()
    await Promise.resolve()
    assert.deepEqual(writes, [['backgroundStatus', false]])

    // Turning the master notification switch off must also disable this row.
    const offTree = PromptNotificationSettings({
      t: translate,
      useSettings: selector => selector({
        status: 'ready',
        value: { ...DEFAULTS, enabled: false, backgroundStatus: true },
        writable: true,
        revision: 2,
      }),
      useMutation: selector => selector({ busy: false, error: null, notice: null }),
      updateSetting: async () => true,
      sendTest: async () => {},
    })
    const offSwitches = collect(offTree).filter(node => node.type === 'button' && node.props.role === 'switch')
    const offBackground = offSwitches.find(node => node.props['aria-label'] === 'Show status on the DSH taskbar icon')
    assert.ok(offBackground)
    assert.equal(offBackground.props.disabled, true)
  } finally {
    Object.assign(hookImpl, original)
  }
})
