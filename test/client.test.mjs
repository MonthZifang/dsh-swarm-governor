/**
 * Client half smoke tests: load the real browser module with a stub React and
 * assert the registered labels and initial renders never throw.
 *
 * Run with: node --test test/client.test.mjs
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

function makeReact() {
  return {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useCallback: (fn) => fn,
  }
}

function loadClient(React) {
  let definition = null
  const window = { __ModuleLoader__: { load: (module) => { definition = module } } }
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const run = new Function('window', 'require', source)
  run(window, (name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })
  assert.ok(definition, 'client module registered with the loader')
  assert.equal(definition.id, 'dsh-swarm-governor')
  return definition
}

function boot() {
  const React = makeReact()
  const definition = loadClient(React)
  const registrations = []
  const dictionary = {
    section: '蜂群调度',
    subtitle: '长任务蜂群',
    loading: '读取中…',
    pageHint: 'Host 参数',
    noSession: '打开一个会话',
  }
  const t = (key) => dictionary[key] ?? key
  const slots = {
    inject: (_name, callback) => callback(),
    register: (options, component) => {
      registrations.push({ options, component })
      return () => {}
    },
  }
  const locale = { register: () => {}, bind: () => t }
  const ctx = {
    // Stand-in for the Host: the injected scope exposes only the declared services.
    inject: (_names, callback) => callback({ slots, locale }),
    locale,
    slots,
  }
  const module = definition.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected require: ${name}`)
  })
  module.apply(ctx)
  return { registrations, t, ctx, module }
}

function render(component, props) {
  let node = component(props)
  let guard = 0
  while (node && typeof node.type === 'function' && guard < 5) {
    node = node.type({ ...props, ...node.props })
    guard += 1
  }
  return node
}

function texts(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) texts(child, out)
    return out
  }
  if (node.children) for (const child of node.children) texts(child, out)
  return out
}

test('client registers both surfaces with callable, localized labels', () => {
  const { registrations } = boot()
  assert.equal(registrations.length, 2)
  const section = registrations.find((item) => item.options.name === 'conversation.session.panel.section')
  const bundle = registrations.find((item) => item.options.name === 'plugins.bundle.config')
  assert.equal(section.options.id, 'swarm-governor')
  assert.equal(section.options.order, 10)
  assert.doesNotThrow(() => section.options.label())
  assert.equal(section.options.label(), '蜂群调度')
  assert.equal(bundle.options.key, 'dsh-swarm-governor')
})

test('client renders the Session section without throwing while it loads', () => {
  const { registrations, t } = boot()
  const section = registrations.find((item) => item.options.name === 'conversation.session.panel.section')
  let element
  assert.doesNotThrow(() => {
    element = render(section.component, { sessionId: 'lead:1', t })
  })
  const visible = texts(element).join(' ')
  assert.match(visible, /读取中/)
})

test('client renders the plugin page block and its summary view', () => {
  const { registrations, t } = boot()
  const bundle = registrations.find((item) => item.options.name === 'plugins.bundle.config')
  let page
  let summary
  assert.doesNotThrow(() => {
    page = render(bundle.component, { view: 'page', t })
    summary = render(bundle.component, { view: 'summary', t })
  })
  assert.match(texts(page).join(' '), /读取中|Host 参数/)
  assert.match(texts(summary).join(' '), /长任务蜂群/)
})

test('client talks to the Host with absolute API paths', async () => {
  const { module } = boot()
  const calls = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (url, init) => {
    calls.push({ url: String(url), init })
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) })
  }
  try {
    const helpers = module.__helpers
    assert.equal(typeof helpers, 'object', 'transport helpers are exported for reuse')
    await helpers.loadStatus('lead:1')
    await helpers.saveSessionEnabled('lead:1', true)
    await helpers.saveConfig({ targetAgents: 5 })
    await helpers.sendGoal({ session: 'lead:1', action: 'pause' })
  } finally {
    globalThis.fetch = realFetch
  }
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      '/api/swarm-governor/status?session=lead%3A1',
      '/api/swarm-governor/session',
      '/api/swarm-governor/config',
      '/api/swarm-governor/goal',
    ],
  )
  assert.equal(calls[1].init.method, 'POST')
  assert.equal(calls[1].init.headers['content-type'], 'application/json')
})
