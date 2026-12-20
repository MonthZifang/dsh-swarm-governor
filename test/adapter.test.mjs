/**
 * Adapter tests: drive the Host plugin with fake DSH 0.3.x services and
 * assert the swarm behaviour without touching a live Harness.
 *
 * Run with: node --test test/adapter.test.mjs
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../index.js'

function harness(options = {}) {
  const events = new Map()
  const logs = []
  const children = []
  const tasks = (options.tasks ?? []).map((task, index) => ({
    id: `t${index + 1}`,
    revision: 1,
    status: 'pending',
    ready: true,
    subject: task.subject,
    description: task.description ?? 'deliverable + acceptance criteria',
    writeScopes: [],
    ownerId: undefined,
    ownerName: undefined,
  }))
  const spawns = []
  const messages = []
  const steers = []
  const routes = []
  const configWrites = []
  let nextChild = 1

  const lead = {
    id: 'lead:1',
    session: { id: 'lead:1' },
    status: 'running',
    steer: (message) => steers.push(message),
    ctx: { systemPrompt: { context: () => () => {} } },
  }
  const childAgent = {
    id: 'child:9',
    session: { id: 'child:9' },
    status: 'running',
    steer: () => {},
    ctx: { systemPrompt: { context: () => () => {} } },
  }

  const agentTeams = {
    isEnabled: () => options.teamEnabled ?? true,
    setEnabled: async () => {},
    createTask: async (_caller, request) => {
      const task = {
        id: `t${tasks.length + 1}`,
        revision: 1,
        status: 'pending',
        ready: true,
        subject: request.subject,
        description: request.description ?? '',
        writeScopes: request.writeScopes ?? [],
        ownerId: undefined,
        ownerName: undefined,
      }
      tasks.push(task)
      return { ...task }
    },
    getTask: (_caller, id) => {
      const task = tasks.find((item) => item.id === id)
      if (!task) throw new Error(`task ${id} missing`)
      return { ...task }
    },
    listTasks: () => tasks.map((task) => ({ ...task })),
    updateTask: async (_caller, request) => {
      const task = tasks.find((item) => item.id === request.taskId)
      if (!task) throw new Error(`task ${request.taskId} missing`)
      if (task.revision !== request.expectedRevision) throw new Error('revision conflict')
      task.revision += 1
      if (request.action === 'reassign') {
        if (request.owner === undefined) {
          task.ownerId = undefined
          task.ownerName = undefined
          task.status = 'pending'
          task.ready = true
        } else {
          task.ownerId = request.owner
          task.ownerName = `child-${String(request.owner)}`
          task.status = 'in_progress'
          task.ready = false
        }
      }
      return { ...task }
    },
  }

  const subagents = {
    rootOf: (agent) => (agent === childAgent ? lead : agent),
    listDescendants: async () =>
      children.map((child, index) => ({
        kind: 'child',
        depth: 1,
        id: child.id,
        path: child.name,
        name: child.name,
        label: child.label,
        mode: 'one-shot',
        activity: child.activity,
        hasChildren: false,
        parentId: lead.session.id,
        createdAt: index,
      })),
    capacityOf: () => ({ running: children.filter((child) => child.activity === 'running').length, limit: 24 }),
    sendMessage: async (_sender, targetId, content) => {
      messages.push({ targetId, text: content?.[0]?.text ?? '' })
      return `msg-${messages.length}`
    },
    startActivation: async (spec) => {
      // The real runtime rejects a name any earlier child already used, settled
      // children included; mimic it so the governor's uniqueness set is tested.
      if (spec.name && children.some((child) => child.name === spec.name)) {
        throw new Error(`agent name "${spec.name}" is already used by another subagent you created; choose another name`)
      }
      const child = {
        id: `child:${nextChild}`,
        name: spec.name ?? `agent-${nextChild}`,
        label: spec.label,
        activity: 'running',
        mode: 'one-shot',
      }
      nextChild += 1
      children.push(child)
      spawns.push({ name: child.name, label: spec.label, prompt: spec.prompt?.[0]?.text ?? '', provider: spec.provider })
      return { childId: child.id, name: child.name, result: Promise.resolve({}) }
    },
  }

  let goalView =
    options.goal === false
      ? undefined
      : { id: 'g1', revision: 1, objective: 'ship the feature', phase: 'active', maxGoalRounds: 20, roundsStarted: 1, activation: 'armed' }
  const goals = {
    get: () => goalView,
    create: (_agent, request) => {
      if (goalView !== undefined && goalView.phase !== 'complete') throw new Error('GOAL_ALREADY_EXISTS')
      goalView = {
        id: 'g2',
        revision: 1,
        objective: request.objective,
        phase: 'active',
        maxGoalRounds: request.maxGoalRounds ?? 20,
        roundsStarted: 0,
        activation: 'armed',
      }
      return goalView
    },
    pause: () => (goalView = { ...goalView, phase: 'paused', revision: goalView.revision + 1 }),
    resume: () => (goalView = { ...goalView, phase: 'active', revision: goalView.revision + 1 }),
    complete: () => (goalView = { ...goalView, phase: 'complete', revision: goalView.revision + 1 }),
    clear: () => {
      goalView = undefined
      return { id: 'g2', revision: 9 }
    },
  }

  const savedConfig = {
    enabled: true,
    mode: 'enforce',
    targetAgents: options.target ?? 5,
    minAgents: options.floor ?? 5,
    maxAgents: options.ceiling ?? 8,
  }
  const configEditor = {
    edit: async (_entry, change) => {
      configWrites.push(change({ ...savedConfig }))
    },
  }

  const sessionRecords = options.sessionRecords ?? new Map()
  const storageDomain = {
    open: async () => ({
      table: (name) => ({
        entries: () => (name === 'sessions' ? sessionRecords.entries() : [][Symbol.iterator]()),
        get: (key) => sessionRecords.get(String(key)),
        put: async (key, value) => {
          sessionRecords.set(String(key), value)
          return value
        },
        delete: async (key) => {
          const had = sessionRecords.has(String(key))
          sessionRecords.delete(String(key))
          return had
        },
      }),
      close: async () => {},
    }),
  }

  const ctx = {
    logger: {
      info: (m) => logs.push(`INFO ${m}`),
      warn: (m) => logs.push(`WARN ${m}`),
      error: (m) => logs.push(`ERROR ${m}`),
    },
    agents: {
      list: () => [lead],
      get: (id) => (id === lead.session.id ? lead : id === childAgent.session.id ? childAgent : undefined),
    },
    agentTeams,
    subagents,
    get: (key) =>
      key === 'agentTeams'
        ? agentTeams
        : key === 'goals'
          ? goals
          : key === 'configEditor'
            ? configEditor
            : key === 'storageDomain' && options.withStorage
              ? storageDomain
              : undefined,
    fiber: { entry: { id: 'swarm-governor' } },
    inject: (_deps, callback) => {
      callback({
        connection: {
          fetch: {
            register: (route) => {
              routes.push(route)
              return () => {}
            },
          },
        },
        effect: (fn) => {
          fn()
          return () => {}
        },
      })
    },
    systemPrompt: { getContextOrder: () => 0 },
    on: (name, fn) => events.set(name, fn),
    effect: () => () => {},
  }

  apply(ctx, {
    enabled: options.enabled ?? true,
    mode: 'enforce',
    targetAgents: options.target ?? 5,
    minAgents: options.floor ?? 5,
    maxAgents: options.ceiling ?? 8,
    maxSpawnsPerTurn: options.maxSpawnsPerTurn ?? 4,
    cooldownMs: 0,
    autoEnableTeam: true,
    onlyWithGoal: true,
    bootstrapTask: options.bootstrapTask ?? true,
    releaseStale: options.releaseStale ?? true,
    forceHeadcount: options.forceHeadcount ?? false,
    maxHelpersPerGoal: options.maxHelpersPerGoal ?? 20,
    memberCacheMs: options.memberCacheMs ?? 0,
  })

  const fire = async (name, payload = {}) => {
    const fn = events.get(name)
    if (!fn) return undefined
    return fn({ agent: lead, ...payload })
  }

  return { logs, children, tasks, spawns, messages, steers, routes, configWrites, sessionRecords, lead, fire }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('attaches to a Lead and never to a teammate', async () => {
  const h = harness({ tasks: [{ subject: 'wire the api' }] })
  await h.fire('agent/created', { source: 'startup' })
  assert.equal(h.logs.some((line) => line.includes('attached to Lead')), true)
})

test('a closing turn fills the swarm from ready board tasks, capped per turn', async () => {
  const h = harness({
    tasks: [
      { subject: 'wire the api' },
      { subject: 'build the service' },
      { subject: 'write the api tests' },
      { subject: 'verify integration tests' },
      { subject: 'update the deployment docs' },
    ],
  })
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  assert.equal(h.spawns.length, 4, 'maxSpawnsPerTurn caps the first pass')
  assert.equal(h.tasks.filter((task) => task.ownerId).length, 4)
  assert.equal(h.steers.length, 1, 'still below floor after the capped pass')

  await h.fire('agent/turn-stopping', { turn: 2, signal: new AbortController().signal })
  assert.equal(h.spawns.length, 5, 'the next pass reaches the target')
})

test('a settled teammate frees its slot and the governor refills it', async () => {
  const h = harness({
    tasks: [
      { subject: 'wire the api' },
      { subject: 'build the service' },
      { subject: 'write the api tests' },
      { subject: 'verify integration tests' },
      { subject: 'update the deployment docs' },
    ],
  })
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  await h.fire('agent/turn-stopping', { turn: 2, signal: new AbortController().signal })
  assert.equal(h.spawns.length, 5)

  h.children[0].activity = 'inactive'
  h.tasks.push({
    id: 't6',
    revision: 1,
    status: 'pending',
    ready: true,
    subject: 'ship the release notes',
    description: 'deliverable + acceptance criteria',
    writeScopes: [],
    ownerId: undefined,
    ownerName: undefined,
  })
  await h.fire('subagent/end', { parentSessionId: h.lead.session.id, id: 'child:1' })
  await sleep(350)
  console.log('DEBUG refill', JSON.stringify({
    spawns: h.spawns.length,
    tasks: h.tasks.map((t) => [t.id, t.status, t.ready, t.ownerId]),
    children: h.children.map((c) => [c.id, c.activity]),
    logs: h.logs.slice(-6),
  }))
  assert.equal(h.spawns.length, 6, 'the freed slot is refilled from the board')
  // The dead owner's task is released first, so the refill may target it.
  assert.match(h.spawns[5].prompt, /wire the api|ship the release notes/)
})

test('saturated swarm with no ready work spawns nothing and stays quiet', async () => {
  const h = harness({ tasks: [] })
  for (let index = 0; index < 5; index += 1) {
    h.children.push({ id: `child:${index + 10}`, name: `worker-${index}`, label: 'x', activity: 'running', mode: 'one-shot' })
  }
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  assert.equal(h.spawns.length, 0)
  assert.equal(h.steers.length, 0)
})

test('without a goal the governor never spawns or steers', async () => {
  const h = harness({ tasks: [{ subject: 'wire the api' }], goal: false })
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  assert.equal(h.spawns.length, 0)
  assert.equal(h.steers.length, 0)
})

function post(url, body) {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('web surface: status reports the live swarm of one Session', async () => {
  const h = harness({ tasks: [{ subject: 'wire the api' }] })
  const route = h.routes.find((item) => item.path === '/api/swarm-governor/status')
  assert.ok(route, 'status route is registered')
  const res = await route.fetch(new Request('http://127.0.0.1/api/swarm-governor/status?session=lead%3A1'))
  assert.equal(res.status, 200)
  const data = await res.json()
  assert.equal(data.ok, true)
  assert.equal(data.lead, true)
  assert.equal(data.config.targetAgents, 5)
  assert.equal(data.counts.headcount, 0)
  assert.equal(data.board.ready, 1)
  assert.equal(data.goal.phase, 'active')
})

test('web surface: saving config sanitizes the patch and goes through the editor', async () => {
  const h = harness({})
  const route = h.routes.find((item) => item.path === '/api/swarm-governor/config')
  assert.ok(route, 'config route is registered')
  const res = await route.fetch(
    post('http://127.0.0.1/api/swarm-governor/config', {
      patch: { targetAgents: 7, minAgents: 999, maxAgents: 9, mode: 'advise', autoSpawn: true, bogus: 'x' },
    }),
  )
  assert.equal(res.status, 200)
  const data = await res.json()
  assert.equal(data.ok, true)
  assert.equal(h.configWrites.length, 1)
  assert.equal(h.configWrites[0].targetAgents, 7)
  assert.equal(h.configWrites[0].minAgents, 32, 'out-of-range value is clamped')
  assert.equal(h.configWrites[0].mode, 'advise')
  assert.equal(h.configWrites[0].bogus, undefined, 'unknown keys are dropped')
})

test('web surface: a patch with no known field is rejected', async () => {
  const h = harness({})
  const route = h.routes.find((item) => item.path === '/api/swarm-governor/config')
  const res = await route.fetch(post('http://127.0.0.1/api/swarm-governor/config', { patch: { nonsense: 1 } }))
  assert.equal(res.status, 400)
  const data = await res.json()
  assert.equal(data.ok, false)
  assert.equal(data.error, 'no-valid-field')
})

test('web surface: the panel can start, pause and complete a goal', async () => {
  const h = harness({ goal: false })
  const route = h.routes.find((item) => item.path === '/api/swarm-governor/goal')
  assert.ok(route, 'goal route is registered')

  const created = await (await route.fetch(
    post('http://127.0.0.1/api/swarm-governor/goal', {
      session: 'lead:1',
      action: 'create',
      objective: 'ship the feature end to end',
      maxGoalRounds: 12,
    }),
  )).json()
  assert.equal(created.ok, true)
  assert.equal(created.goal.objective, 'ship the feature end to end')
  assert.equal(created.goal.maxGoalRounds, 12)

  const paused = await (await route.fetch(
    post('http://127.0.0.1/api/swarm-governor/goal', { session: 'lead:1', action: 'pause' }),
  )).json()
  assert.equal(paused.ok, true)
  assert.equal(paused.goal.phase, 'paused')

  const completed = await (await route.fetch(
    post('http://127.0.0.1/api/swarm-governor/goal', { session: 'lead:1', action: 'complete' }),
  )).json()
  assert.equal(completed.ok, true)
  assert.equal(completed.goal.phase, 'complete')
})

test('web surface: goal actions need a live Session', async () => {
  const h = harness({ goal: false })
  const route = h.routes.find((item) => item.path === '/api/swarm-governor/goal')
  const res = await route.fetch(post('http://127.0.0.1/api/swarm-governor/goal', { session: 'missing', action: 'create', objective: 'x' }))
  assert.equal(res.status, 409)
})

test('web surface: stays reachable while the governor is disabled', async () => {
  const h = harness({ enabled: false })
  assert.equal(h.routes.length, 4, 'routes register before the enabled gate')
  const status = h.routes.find((item) => item.path === '/api/swarm-governor/status')
  const data = await (await status.fetch(new Request('http://127.0.0.1/api/swarm-governor/status?session=lead%3A1'))).json()
  assert.equal(data.ok, true)
  assert.equal(data.config.enabled, false)
  assert.equal(data.attached, false)

  const config = h.routes.find((item) => item.path === '/api/swarm-governor/config')
  const saved = await (await config.fetch(post('http://127.0.0.1/api/swarm-governor/config', { patch: { enabled: true } }))).json()
  assert.equal(saved.ok, true)
  assert.equal(h.configWrites.length, 1)
  assert.equal(h.configWrites[0].enabled, true)
  assert.equal(h.logs.some((line) => line.includes('global default is off')), true)
})

test('web surface: a subagent Session cannot start or end a goal', async () => {
  const h = harness({})
  const route = h.routes.find((item) => item.path === '/api/swarm-governor/goal')
  const res = await route.fetch(
    post('http://127.0.0.1/api/swarm-governor/goal', { session: 'child:9', action: 'create', objective: 'do it myself' }),
  )
  assert.equal(res.status, 409)
  const data = await res.json()
  assert.equal(data.error, 'not-a-lead')

  const status = h.routes.find((item) => item.path === '/api/swarm-governor/status')
  const report = await (await status.fetch(new Request('http://127.0.0.1/api/swarm-governor/status?session=child%3A9'))).json()
  assert.equal(report.lead, false)
})

test('web surface: clear removes a finished goal', async () => {
  const h = harness({ goal: false })
  const route = h.routes.find((item) => item.path === '/api/swarm-governor/goal')
  await route.fetch(
    post('http://127.0.0.1/api/swarm-governor/goal', { session: 'lead:1', action: 'create', objective: 'ship it end to end' }),
  )
  const cleared = await (await route.fetch(post('http://127.0.0.1/api/swarm-governor/goal', { session: 'lead:1', action: 'clear' }))).json()
  assert.equal(cleared.ok, true)
  assert.equal(cleared.goal, null)
})

test('an empty board is seeded with one planning task and staffed once', async () => {
  const h = harness({ tasks: [] })
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  assert.equal(h.tasks.length, 1, 'one bootstrap task is created')
  assert.match(h.tasks[0].subject, /拆解目标/)
  assert.equal(h.spawns.length, 1, 'the bootstrap task is consumed by one subagent')
  assert.equal(h.tasks[0].ownerId, 'child:1')

  await h.fire('agent/turn-stopping', { turn: 2, signal: new AbortController().signal })
  assert.equal(h.tasks.length, 1, 'the board is seeded only once per goal')
})

test('a board with only finished work still gets one bootstrap task', async () => {
  const h = harness({ tasks: [] })
  h.tasks.push({
    id: 'c1',
    revision: 2,
    status: 'completed',
    ready: false,
    subject: 'old finished work',
    description: 'done',
    writeScopes: [],
    ownerId: 'child:0',
    ownerName: 'old',
  })
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  assert.equal(h.tasks.length, 2, 'a bootstrap task is added beside the finished ones')
  assert.equal(h.tasks[1].status, 'in_progress', 'the bootstrap task is claimed by the spawned child')
  assert.equal(h.tasks[1].ownerId, 'child:1')
  assert.equal(h.spawns.length, 1, 'the bootstrap task is staffed')
})

test('a settled child name does not block later spawns (CJK task subject)', async () => {
  const h = harness({ tasks: [{ subject: '修复旧任务 A' }] })
  h.tasks[0].id = 'task-45'
  h.children.push({ id: 'child:old', name: 'worker', label: 'old', activity: 'inactive', mode: 'one-shot' })
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  assert.equal(h.spawns.length, 1, 'the spawn retries past the historical name')
  assert.notEqual(h.spawns[0].name, 'worker')
  assert.match(h.spawns[0].name, /task-/)
})

test('an orphaned in-progress task is released and staffed again', async () => {
  const h = harness({ tasks: [] })
  h.tasks.push({
    id: 'task-9',
    revision: 3,
    status: 'in_progress',
    ready: false,
    subject: '旧任务',
    description: 'deliverable + acceptance criteria',
    writeScopes: [],
    ownerId: 'child:dead',
    ownerName: 'dead',
  })
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  assert.equal(h.spawns.length, 1, 'the released task is staffed again')
  assert.equal(h.tasks[0].ownerId, 'child:1')
})

test('forceHeadcount staffs the floor even without ready tasks', async () => {
  const h = harness({ tasks: [], forceHeadcount: true, bootstrapTask: false })
  h.tasks.push({
    id: 'blocked-1',
    revision: 1,
    status: 'pending',
    ready: false,
    subject: '等依赖的任务',
    description: 'blocked by a dependency',
    writeScopes: [],
    ownerId: undefined,
    ownerName: undefined,
  })
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  assert.equal(h.spawns.length, 3, 'maxActionsPerCheck helpers are spawned')
  assert.match(h.spawns[0].name, /^helper-/)
  assert.equal(h.tasks[0].status, 'pending', 'the blocked task is untouched')
})

test('helper spawning stops at maxHelpersPerGoal', async () => {
  const h = harness({ tasks: [], forceHeadcount: true, bootstrapTask: false, maxHelpersPerGoal: 2 })
  h.tasks.push({
    id: 'blocked-2',
    revision: 1,
    status: 'pending',
    ready: false,
    subject: '被依赖卡住',
    description: 'blocked',
    writeScopes: [],
    ownerId: undefined,
    ownerName: undefined,
  })
  await h.fire('agent/created', { source: 'startup' })
  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  assert.equal(h.spawns.length, 2, 'only the goal budget is used')

  h.children.length = 0 // the helpers settle
  const before = h.spawns.length
  await h.fire('agent/turn-stopping', { turn: 2, signal: new AbortController().signal })
  assert.equal(h.spawns.length, before, 'the spent budget blocks more helpers')
})

test('cold status uses the cheap capacity count and marks warming', async () => {
  const h = harness({ tasks: [{ subject: 'wire the api' }], memberCacheMs: 0 })
  h.children.push({ id: 'child:r1', name: 'r1', label: 'x', activity: 'running', mode: 'one-shot' })
  h.children.push({ id: 'child:r2', name: 'r2', label: 'x', activity: 'running', mode: 'one-shot' })
  const route = h.routes.find((item) => item.path === '/api/swarm-governor/status')
  const data = await (await route.fetch(new Request('http://127.0.0.1/api/swarm-governor/status?session=lead%3A1'))).json()
  assert.equal(data.counts.headcount, 2, 'capacityOf supplies the headcount')
  assert.equal(data.warming, true)
  assert.equal(data.board.ready, 1, 'the board is still read from the projection')
})

test('per-session toggle enables and disables only the chosen Session', async () => {
  const h = harness({ enabled: false, withStorage: true, tasks: [{ subject: 'wire the api' }] })
  await sleep(15)
  await h.fire('agent/created', { source: 'startup' })
  assert.equal(h.logs.some((line) => line.includes('attached to Lead')), false)

  const statusRoute = h.routes.find((item) => item.path === '/api/swarm-governor/status')
  const sessionRoute = h.routes.find((item) => item.path === '/api/swarm-governor/session')
  let status = await (await statusRoute.fetch(new Request('http://127.0.0.1/api/swarm-governor/status?session=lead%3A1'))).json()
  assert.equal(status.sessionEnabled, false)
  assert.equal(status.sessionOverride, null)
  assert.equal(status.attached, false)

  const on = await (await sessionRoute.fetch(
    post('http://127.0.0.1/api/swarm-governor/session', { session: 'lead:1', enabled: true }),
  )).json()
  assert.equal(on.ok, true)
  assert.equal(on.sessionEnabled, true)
  assert.equal(on.attached, true)
  assert.equal(on.persisted, true)

  status = await (await statusRoute.fetch(new Request('http://127.0.0.1/api/swarm-governor/status?session=lead%3A1'))).json()
  assert.equal(status.sessionEnabled, true)
  assert.equal(status.sessionOverride, true)
  assert.equal(status.attached, true)

  await h.fire('agent/turn-stopping', { turn: 1, signal: new AbortController().signal })
  const spawnedWhenOn = h.spawns.length
  assert.ok(spawnedWhenOn > 0, 'enabled Session is staffed')

  const off = await (await sessionRoute.fetch(
    post('http://127.0.0.1/api/swarm-governor/session', { session: 'lead:1', enabled: false }),
  )).json()
  assert.equal(off.ok, true)
  assert.equal(off.sessionEnabled, false)
  assert.equal(off.attached, false)

  await h.fire('agent/turn-stopping', { turn: 2, signal: new AbortController().signal })
  assert.equal(h.spawns.length, spawnedWhenOn, 'disabled Session is inert')
})

test('a session override does not leak to other Sessions', async () => {
  const h = harness({ enabled: false, withStorage: true })
  await sleep(15)
  const sessionRoute = h.routes.find((item) => item.path === '/api/swarm-governor/session')
  const statusRoute = h.routes.find((item) => item.path === '/api/swarm-governor/status')

  await sessionRoute.fetch(post('http://127.0.0.1/api/swarm-governor/session', { session: 'other:2', enabled: true }))
  const lead = await (await statusRoute.fetch(new Request('http://127.0.0.1/api/swarm-governor/status?session=lead%3A1'))).json()
  const other = await (await statusRoute.fetch(new Request('http://127.0.0.1/api/swarm-governor/status?session=other%3A2'))).json()
  assert.equal(lead.sessionEnabled, false)
  assert.equal(other.sessionEnabled, true)
  assert.equal(other.sessionOverride, true)
})

test('per-session enablement survives a plugin reload', async () => {
  const records = new Map()
  const h1 = harness({ enabled: false, withStorage: true, sessionRecords: records })
  await sleep(15)
  const sessionRoute = h1.routes.find((item) => item.path === '/api/swarm-governor/session')
  await sessionRoute.fetch(post('http://127.0.0.1/api/swarm-governor/session', { session: 'lead:1', enabled: true }))
  assert.equal(records.get('lead:1').enabled, true)

  const h2 = harness({ enabled: false, withStorage: true, sessionRecords: records, tasks: [{ subject: 'wire the api' }] })
  await sleep(15)
  assert.equal(h2.logs.some((line) => line.includes('attached to Lead')), true)
  const statusRoute = h2.routes.find((item) => item.path === '/api/swarm-governor/status')
  const status = await (await statusRoute.fetch(new Request('http://127.0.0.1/api/swarm-governor/status?session=lead%3A1'))).json()
  assert.equal(status.sessionEnabled, true)
  assert.equal(status.sessionOverride, true)
  assert.equal(status.attached, true)
})
