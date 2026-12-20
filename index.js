/**
 * dsh-swarm-governor — Host plugin keeping a Team Lead's swarm at full strength
 * for the whole of a goal-scoped task, on DSH 0.3.x.
 *
 * What changed in 0.3.x: Agent Teams no longer keeps named "members" with a
 * membership table. A team is a rooted subagent tree — `ctx.subagents` owns the
 * children, `ctx.agentTeams` owns the shared task board — and teammates are
 * ordinary subagent runs. This adapter therefore:
 *
 *   1. injects a live swarm brief into the Lead's prompt every step        [req 1,2,3]
 *   2. before a turn may close it dispatches real board tasks to idle
 *      members, spawns subagents for ready tasks, and steers the Lead when
 *      the configured floor is still not met                              [req 1,2]
 *   3. re-reads goal + board + subagent state from the durable services on
 *      every check, so the objective survives compaction and long sessions [req 3]
 *   4. floor / target / ceiling are config values                         [req 4]
 *   5. a task quality gate rejects empty, filler, duplicate, or
 *      non-goal-anchored tasks, and every auto-spawn must consume a real
 *      ready board task, so agents never get busywork                     [req 5]
 *
 * Host-only, zero package imports (the Loader links this directory directly).
 */

import { randomUUID } from 'node:crypto'
import {
  normalizeConfig,
  snapshotSwarm,
  isGoverned,
  planDispatch,
  planSpawn,
  teammateName,
  buildSpawnPrompt,
  buildDispatchMessage,
  buildHelperPrompt,
  buildSteerText,
  steerSummary,
  buildBrief,
  assessTaskQuality,
  qualityGateReason,
  completionDecision,
  enforcementGap,
  similarity,
} from './policy.js'

export const name = 'swarm-governor'

/** Hard dependencies: agents, their subagent tree, and the prompt. */
export const inject = ['agents', 'subagents', 'systemPrompt']

const LOG_PREFIX = '[swarm-governor]'

/** Lead tools that open a delegation; gates apply to these. */
const DELEGATION_TOOLS = new Set(['subagent', 'subagent_fork'])

/** A signal that never aborts: a spawned child must outlive the turn that spawned it. */
const NEVER = new AbortController().signal

function errorMessage(error) {
  if (error instanceof Error) return error.message
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

function boundSummary(summary) {
  const text = String(summary ?? '')
  return text.length <= 120 ? text : `${text.slice(0, 119)}…`
}

/**
 * One durable-looking notice row used for steering. The source kind is
 * merge-extensible by design, so consumers fall through it without breaking
 * transcript replay; `form: 'notice'` renders it as a system notice row.
 */
function noticeMessage(text, summary) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'swarm-governor', form: 'notice', summary: boundSummary(summary) },
  }
}

function timeoutSignal(milliseconds) {
  const budget = Math.max(500, Number(milliseconds) || 8000)
  try {
    return AbortSignal.timeout(budget)
  } catch {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new Error('swarm-governor timeout')), budget).unref?.()
    return controller.signal
  }
}

function combinedSignal(signal, milliseconds) {
  const timeout = timeoutSignal(milliseconds)
  if (signal && typeof AbortSignal.any === 'function') {
    try {
      return AbortSignal.any([signal, timeout])
    } catch {
      /* fall through to the timeout alone */
    }
  }
  return signal ?? timeout
}

function bump(counter, key, keep = 64) {
  const next = (counter.get(key) ?? 0) + 1
  counter.set(key, next)
  if (counter.size > keep) counter.delete(counter.keys().next().value)
  return next
}

function raceTimeout(promise, milliseconds) {
  let handle
  const timeout = new Promise((_, reject) => {
    handle = setTimeout(() => reject(new Error('startActivation timed out')), milliseconds)
    handle.unref?.()
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(handle))
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/** Integer bounds accepted from the settings page, per config key. */
const CONFIG_LIMITS = {
  targetAgents: [1, 32],
  minAgents: [0, 32],
  maxAgents: [1, 32],
  maxSpawnsPerTurn: [0, 16],
  maxSteersPerTurn: [0, 8],
  cooldownMs: [0, 600_000],
}

/** Keep only known, in-range fields from a browser-sent config patch. */
function sanitizeConfigPatch(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const patch = {}
  for (const [key, value] of Object.entries(input)) {
    if (Object.hasOwn(CONFIG_LIMITS, key)) {
      const number = Number(value)
      if (!Number.isFinite(number)) continue
      const [low, high] = CONFIG_LIMITS[key]
      patch[key] = Math.min(high, Math.max(low, Math.trunc(number)))
      continue
    }
    if (key === 'mode') {
      if (value === 'enforce' || value === 'advise' || value === 'dry-run') patch.mode = value
      continue
    }
    if (key === 'qualityGate') {
      if (value === 'strict' || value === 'warn' || value === 'off') patch.qualityGate = value
      continue
    }
    if (
      key === 'enabled' ||
      key === 'autoEnableTeam' ||
      key === 'autoSpawn' ||
      key === 'autoDispatch' ||
      key === 'onlyWithGoal' ||
      key === 'releaseStale' ||
      key === 'forceHeadcount'
    ) {
      patch[key] = value === true
    }
  }
  return Object.keys(patch).length > 0 ? patch : undefined
}

/**
 * Per-session enable/disable preferences. This is plugin-owned durable data,
 * stored in the profile's storage domain (JSON backend), keyed by Session id.
 */
const SESSION_PREFS_DOMAIN = {
  name: 'swarm_governor_sessions',
  version: 1,
  tables: {
    sessions: {
      valueSchema: {
        parse(raw) {
          if (!raw || typeof raw !== 'object' || typeof raw.enabled !== 'boolean') {
            throw new Error('swarm-governor session preference must contain a boolean enabled')
          }
          return {
            enabled: raw.enabled,
            updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
          }
        },
      },
    },
  },
}

/** Open the per-session store, retrying briefly while an old plugin instance closes it. */
async function openSessionPrefsDomain(service) {
  let lastError
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await service.open(SESSION_PREFS_DOMAIN)
    } catch (error) {
      lastError = error
      if (!/already open/i.test(String(error?.message ?? error))) throw error
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
  }
  throw lastError
}

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)

  const logger = (level, message) => {
    const sink = ctx.logger ?? console
    const emit = typeof sink?.[level] === 'function' ? sink[level] : console.log
    try {
      emit.call(sink, `${LOG_PREFIX} ${message}`)
    } catch {
      /* logging must never break a turn */
    }
  }

  const teams = () => {
    try {
      return ctx.get('agentTeams')
    } catch {
      return undefined
    }
  }
  const goals = () => {
    try {
      return ctx.get('goals')
    } catch {
      return undefined
    }
  }

  /** Lead agent -> disposer for the per-Lead prompt context. */
  const installed = new Map()
  /** Lead session id -> pacing/brief state (in-memory only; truth stays in the log). */
  const runtime = new Map()
  /** Lead session id -> pending top-up timer. */
  const timers = new Map()
  /** Lead agent -> periodic autonomous check (keeps an idle goal staffed). */
  const ticks = new Map()
  /** Session id -> explicit enabled override (absent = config.enabled default). */
  const sessionPrefs = new Map()
  let sessionDomain
  let sessionStoreLoaded = true
  let sessionStoreReady = Promise.resolve()

  // Per-session switches are durable in the profile storage domain. Opening is
  // async, so startup attaches are deferred until the stored overrides are read.
  const storageDomain = (() => {
    try {
      return ctx.get('storageDomain')
    } catch {
      return undefined
    }
  })()
  if (storageDomain && typeof storageDomain.open === 'function') {
    sessionStoreLoaded = false
    sessionStoreReady = openSessionPrefsDomain(storageDomain)
      .then((domain) => {
        sessionDomain = domain
        for (const [sessionId, record] of domain.table('sessions').entries()) {
          if (record && typeof record.enabled === 'boolean') {
            sessionPrefs.set(String(sessionId), record.enabled)
          }
        }
        logger('info', `loaded ${sessionPrefs.size} per-session enable override(s)`)
      })
      .catch((error) => {
        logger('warn', `per-session preference store unavailable: ${errorMessage(error)}`)
      })
      .finally(() => {
        sessionStoreLoaded = true
        reconcileSessions()
      })
    ctx.effect(
      () => async () => {
        await sessionStoreReady.catch(() => undefined)
        const domain = sessionDomain
        sessionDomain = undefined
        if (!domain) return
        try {
          await domain.close()
        } catch (error) {
          logger('warn', `closing per-session preference store failed: ${errorMessage(error)}`)
        }
      },
      'swarm-governor.sessionPreferences()',
    )
  }

  // The web surface registers before the enabled gate: a switch that deletes
  // its own control surface would strand the user with no way back in.
  ctx.inject(['connection'], (scope) => {
    scope.effect(() =>
      scope.connection.fetch.register({
        path: '/api/swarm-governor/status',
        methods: ['GET', 'HEAD'],
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            const url = new URL(request.url, 'http://127.0.0.1')
            return jsonResponse(await statusPayload(url.searchParams.get('session') ?? ''))
          } catch (error) {
            return jsonResponse({ ok: false, error: errorMessage(error) }, 500)
          }
        },
      }),
    )
    scope.effect(() =>
      scope.connection.fetch.register({
        path: '/api/swarm-governor/config',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => configResponse(request),
      }),
    )
    scope.effect(() =>
      scope.connection.fetch.register({
        path: '/api/swarm-governor/goal',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => goalResponse(request),
      }),
    )
    scope.effect(() =>
      scope.connection.fetch.register({
        path: '/api/swarm-governor/session',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => sessionResponse(request),
      }),
    )
  })

  if (!config.enabled) {
    logger('info', 'global default is off; per-Session switches can enable individual Sessions')
  }

  function stateOf(agent) {
    const key = String(agent.session?.id ?? agent.id ?? 'unknown')
    let state = runtime.get(key)
    if (!state) {
      state = {
        brief: '',
        busy: false,
        lastCheckAt: 0,
        spawnsThisTurn: new Map(),
        steersThisTurn: new Map(),
        inflight: 0,
        teamTriedAt: 0,
        lastForceAt: 0,
        helperSpawns: new Map(),
      }
      runtime.set(key, state)
    }
    return state
  }

  function rootOf(agent) {
    try {
      return ctx.subagents.rootOf(agent)
    } catch {
      return undefined
    }
  }

  /** A Root agent is one Team Lead; descendants are teammates. */
  function isLead(agent) {
    if (!agent) return false
    return rootOf(agent) === agent
  }

  function leadOfSession(sessionId) {
    try {
      return ctx.agents.get(sessionId)
    } catch {
      return undefined
    }
  }

  function sessionIdOf(agent) {
    return String(agent?.session?.id ?? agent?.id ?? '')
  }

  /** Explicit per-session override, or the global default when none exists. */
  function isSessionEnabledForId(sessionId) {
    const key = String(sessionId ?? '')
    if (key && sessionPrefs.has(key)) return sessionPrefs.get(key) === true
    return config.enabled
  }

  function isSessionEnabled(agent) {
    return isSessionEnabledForId(sessionIdOf(agent))
  }

  /** Reconcile live Leads after stored overrides load or a session toggles. */
  function reconcileSessions() {
    let agents = []
    try {
      agents = ctx.agents.list()
    } catch {
      return
    }
    for (const agent of agents) {
      if (!isLead(agent)) continue
      if (isSessionEnabled(agent)) maybeInstall(agent)
      else if (installed.has(agent)) forget(agent)
    }
  }

  // -------------------------------------------------------------------------
  // Live state: subagent children + Team board + goal
  // -------------------------------------------------------------------------

  /**
   * Direct children of the Lead that still count as swarm slots.
   *
   * A settled one-shot child stays in the parent catalog forever, so catalog
   * size is *not* headcount — only children with a resident Session count. A
   * live Agent between turns is an idle, dispatchable slot; a starting child
   * is provisioning.
   */
  /** Lead session id -> { at, members }. A cold catalog walk over hundreds
   * of children is too slow to run on every tick or panel poll. */
  const memberCache = new Map()

  async function scanMembers(lead) {
    const list = await ctx.subagents.listDescendants(lead.session.id)
    const members = []
    for (const entry of list) {
      if (entry.kind !== 'child' || entry.depth !== 1) continue
      const live = leadOfSession(entry.id)
      const resident = entry.activity === 'running'
      if (!live && !resident) continue
      members.push({
        id: entry.id,
        name: entry.path ?? entry.name ?? String(entry.id),
        description: entry.label ?? '',
        mode: entry.mode,
        role: 'teammate',
        status: live ? (live.status === 'idle' ? 'inactive' : 'running') : 'provisioning',
      })
    }
    memberCache.set(String(lead.session.id), { at: Date.now(), members })
    return members
  }

  function cachedMembers(lead) {
    if (config.memberCacheMs <= 0) return undefined
    const hit = memberCache.get(String(lead.session.id))
    if (!hit) return undefined
    if (Date.now() - hit.at > config.memberCacheMs) return undefined
    return hit.members
  }

  async function readMembers(lead) {
    const cached = cachedMembers(lead)
    if (cached) return cached
    return scanMembers(lead)
  }

  function readTasks(lead) {
    const service = teams()
    if (!service) return []
    if (typeof service.isEnabled === 'function' && service.isEnabled(lead) !== true) return []
    const tasks = service.listTasks(lead)
    return Array.isArray(tasks) ? tasks : []
  }

  function readGoal(lead) {
    const service = goals()
    if (!service) return null
    try {
      return service.get(lead) ?? null
    } catch {
      return null
    }
  }

  /** Fold services into one snapshot; adds in-flight spawns as provisioning slots. */
  async function readState(lead, membersOverride) {
    const state = stateOf(lead)
    let members = []
    try {
      members = membersOverride ?? (await readMembers(lead))
    } catch (error) {
      logger('warn', `could not list subagents: ${errorMessage(error)}`)
    }
    for (let index = 0; index < state.inflight; index += 1) {
      members.push({
        id: `pending:${index}`,
        name: `pending-${index}`,
        description: '',
        mode: 'one-shot',
        role: 'teammate',
        status: 'provisioning',
      })
    }
    let tasks = []
    try {
      tasks = readTasks(lead)
    } catch (error) {
      logger('warn', `could not read the team board: ${errorMessage(error)}`)
    }
    return snapshotSwarm({ members, tasks, goal: readGoal(lead) }, config)
  }

  /**
   * Turn Agent Teams on for a governed Lead when the goal makes the swarm
   * meaningful. The board has no tasks until the mode is on, and a Lead that
   * never visited the toggle should still get a working swarm.
   */
  async function ensureTeam(lead) {
    if (!isSessionEnabled(lead)) return
    if (!config.autoEnableTeam) return
    const service = teams()
    if (!service) return
    let enabled = false
    try {
      enabled = service.isEnabled(lead) === true
    } catch {
      return
    }
    if (enabled) return
    const state = stateOf(lead)
    if (Date.now() - state.teamTriedAt < 60_000) return
    state.teamTriedAt = Date.now()
    try {
      await service.setEnabled(lead, true)
      logger('info', `enabled Team mode for lead ${String(lead.session.id)}`)
    } catch (error) {
      logger('warn', `could not enable Team mode: ${errorMessage(error)}`)
    }
  }

  // -------------------------------------------------------------------------
  // Per-Lead scoped registration: the once-per-step swarm brief
  // -------------------------------------------------------------------------

  async function refreshBrief(lead, snapshot) {
    const state = stateOf(lead)
    if (!isSessionEnabled(lead)) {
      state.brief = ''
      return ''
    }
    try {
      const next = snapshot ?? (await readState(lead))
      state.brief = buildBrief(next, config)
    } catch (error) {
      logger('warn', `brief refresh failed: ${errorMessage(error)}`)
    }
    return state.brief
  }

  function maybeInstall(agent) {
    if (!agent || installed.has(agent)) return
    if (!isLead(agent)) {
      return
    }
    if (!sessionStoreLoaded) {
      void sessionStoreReady.then(() => maybeInstall(agent))
      return
    }
    if (!isSessionEnabled(agent)) return
    try {
      let order = 126
      try {
        const base = ctx.systemPrompt.getContextOrder('TEAM_IDENTITY')
        // Unknown names return undefined in this DSH version; NaN would be
        // rejected by the prompt registry and silently skip every attach.
        if (Number.isFinite(base)) order = base + 1
      } catch {
        /* keep the literal fallback */
      }
      const dispose = agent.ctx.systemPrompt.context({
        name: 'swarm-governor:brief',
        order,
        text: () => stateOf(agent).brief,
      })
      installed.set(agent, dispose)
      if (config.tickMs > 0) {
        const period = Math.max(2000, config.tickMs)
        const tick = setInterval(() => {
          void autonomousCheck(agent, 'tick').catch((error) => {
            logger('warn', `tick failed: ${errorMessage(error)}`)
          })
        }, period)
        tick.unref?.()
        ticks.set(agent, tick)
      }
      logger(
        'info',
        `attached to Lead ${String(agent.session.id)} (mode=${config.mode}, target=${config.targetAgents}, floor=${config.minAgents}, ceiling=${config.maxAgents})`,
      )
      void refreshBrief(agent)
    } catch (error) {
      logger('warn', `attach failed for ${String(agent.session?.id)}: ${errorMessage(error)}`)
    }
  }

  function forget(agent) {
    const tick = ticks.get(agent)
    if (tick) {
      clearInterval(tick)
      ticks.delete(agent)
    }
    const dispose = installed.get(agent)
    if (dispose) {
      try {
        dispose()
      } catch {
        /* already disposed */
      }
      installed.delete(agent)
    }
    const key = String(agent?.session?.id ?? agent?.id ?? '')
    memberCache.delete(key)
    const timer = timers.get(key)
    if (timer) {
      clearTimeout(timer)
      timers.delete(key)
    }
    runtime.delete(key)
  }

  // -------------------------------------------------------------------------
  // Actions: assign, dispatch, spawn, steer
  // -------------------------------------------------------------------------

  /** Point one board task at an owner, compare-and-set on the live revision. */
  async function assignTask(lead, taskId, ownerId) {
    const service = teams()
    if (!service) throw new Error('Agent Teams service unavailable')
    const latest = service.getTask(lead, taskId)
    return service.updateTask(lead, {
      taskId: latest.id ?? taskId,
      expectedRevision: latest.revision,
      action: 'reassign',
      owner: ownerId,
    })
  }

  /** Goals whose empty board has already been seeded with one planning task. */
  const bootstrapped = new Set()

  /**
   * A governed goal with an empty board would otherwise only be steered at,
   * never staffed. Create exactly one planning task per goal: it is real work
   * (decompose the objective into board tasks), not filler, and it gives the
   * first spawn a task to consume.
   */
  async function bootstrapBoard(lead, snapshot) {
    if (!config.bootstrapTask) return undefined
    // A board full of finished work still leaves the swarm with nothing to do.
    if (snapshot.tasks.open.length > 0) return undefined
    const goal = snapshot.goal
    if (!goal || !goal.objective) return undefined
    if (bootstrapped.has(goal.id)) return undefined
    const service = teams()
    if (!service || typeof service.createTask !== 'function') return undefined
    const description =
      `这是目标「${goal.objective}」的自举任务。\n` +
      '1. 把目标拆成共享任务板上的具体任务：每条要有交付物、验收标准和写入范围，数量按真实工作需要，不要凑数。\n' +
      '2. 用 team_task_create 建任务，用 team_task_update 设置依赖。\n' +
      '3. 领取其中最关键的一条开始执行；其余任务留给调度器自动派给后续子智能体。\n' +
      '4. 完成后用 send_message 向 lead 汇报你建了哪些任务、各自负责什么。'
    try {
      const task = await service.createTask(lead, {
        subject: '拆解目标并在任务板生成可执行工作项',
        description,
        writeScopes: [],
      })
      bootstrapped.add(goal.id)
      return task
    } catch (error) {
      return undefined
    }
  }

  async function dispatchIdle(lead, snapshot, limit) {
    const plans = planDispatch(snapshot, config).slice(0, limit)
    let dispatched = 0
    for (const { member, task } of plans) {
      // A settled one-shot child has no live inbox; only live Agents can take work.
      if (!leadOfSession(member.id)) continue
      try {
        await assignTask(lead, task.id, member.id)
        await ctx.subagents.sendMessage(lead, member.id, [
          { type: 'text', text: buildDispatchMessage({ task, member }) },
        ], { signal: timeoutSignal(5000) })
        dispatched += 1
        logger('info', `dispatched ${task.id} -> ${member.name}`)
      } catch (error) {
        logger('warn', `dispatch ${task.id} -> ${member.name} failed: ${errorMessage(error)}`)
      }
    }
    return dispatched
  }

  /**
   * Every child name the parent ever created, not just the live ones: the
   * subagent service rejects a name reused by a settled child, so liveness is
   * the wrong uniqueness set and spawns would fail forever.
   */
  async function childNames(lead, snapshot) {
    const names = new Set(snapshot.members.map((member) => member.name))
    try {
      for (const entry of await ctx.subagents.listDescendants(lead.session.id)) {
        if (entry.kind !== 'child' || entry.depth !== 1) continue
        names.add(entry.path ?? entry.name ?? String(entry.id))
      }
    } catch {
      /* live members only; a collision still surfaces on startActivation */
    }
    return [...names]
  }

  async function spawnFromPlan(lead, snapshot, plan, turnKey, signal, deadline) {
    const state = stateOf(lead)
    const existingNames = await childNames(lead, snapshot)
    let spawned = 0
    for (const { task } of plan) {
      if (signal?.aborted) break
      if (deadline !== undefined && Date.now() > deadline) {
        logger('warn', 'spawn budget exhausted for this check; remaining spawns deferred')
        break
      }
      let memberName = teammateName(task.subject, existingNames)
      // A CJK-only subject collapses to "worker"; use the task id instead so
      // the name is unique and traceable in the roster.
      if (memberName === 'worker' || memberName.startsWith('worker-')) {
        const fallback = teammateName(String(task.id ?? 'task'), existingNames)
        if (fallback !== 'worker' && !fallback.startsWith('worker-')) memberName = fallback
      }
      existingNames.push(memberName)
      state.inflight += 1
      try {
        const activation = await raceTimeout(
          ctx.subagents.startActivation({
            provider: config.provider,
            label: `${String(task.subject ?? 'board task')} [${task.id}]`.slice(0, 200),
            name: memberName,
            prompt: [{ type: 'text', text: buildSpawnPrompt({ goal: snapshot.goal, task, name: memberName }) }],
            parent: lead,
            // The child must outlive the turn that spawned it, so never hand it
            // the turn's cancellation signal.
            signal: NEVER,
            delivery: 'parent',
          }),
          Math.max(2000, config.spawnTimeoutMs),
        )
        spawned += 1
        bump(state.spawnsThisTurn, turnKey)
        logger('info', `spawned ${activation.name} for ${task.id}`)
        try {
          await assignTask(lead, task.id, activation.childId)
        } catch (error) {
          logger('warn', `assign ${task.id} -> ${activation.name} failed: ${errorMessage(error)}`)
        }
      } catch (error) {
      logger('warn', `spawn for ${task.id} failed: ${errorMessage(error)}`)
        break
      } finally {
        state.inflight = Math.max(0, state.inflight - 1)
      }
    }
    return spawned
  }

  /**
   * A child that settled never comes back, so an in-progress task it owned is
   * orphaned forever: it is not ready (owned), not dispatchable (dead owner),
   * and it blocks every task that depends on it. Reset those to pending so the
   * board can flow again.
   */
  async function releaseStaleTasks(lead, snapshot) {
    if (!config.releaseStale) return 0
    const service = teams()
    if (!service || typeof service.updateTask !== 'function') return 0
    const live = new Set(snapshot.members.map((member) => String(member.id)))
    let released = 0
    for (const task of snapshot.tasks.inProgress) {
      const owner = task.ownerId === undefined || task.ownerId === null ? undefined : String(task.ownerId)
      if (owner && live.has(owner)) continue
      try {
        await service.updateTask(lead, {
          taskId: task.id,
          expectedRevision: task.revision,
          action: 'reassign',
        })
        released += 1
        logger('info', `released stale task ${String(task.id)} (owner ${owner ?? 'missing'} is gone)`)
      } catch (error) {
        logger('warn', `release ${String(task.id)} failed: ${errorMessage(error)}`)
      }
    }
    return released
  }

  /** Staff slots the board cannot fill, with a helper that hunts for real work. */
  async function spawnHelpers(lead, snapshot, count, signal, deadline) {
    const state = stateOf(lead)
    const goalKey = String(snapshot.goal?.id ?? 'no-goal')
    const used = state.helperSpawns.get(goalKey) ?? 0
    const room = Math.max(0, config.maxHelpersPerGoal - used)
    let budget = Math.min(count, room)
    if (budget <= 0) {
      logger('warn', `helper budget for goal ${goalKey} is spent (${used}/${config.maxHelpersPerGoal}); not spawning`)
      return 0
    }
    const existingNames = await childNames(lead, snapshot)
    let spawned = 0
    for (let index = 0; index < budget; index += 1) {
      if (signal?.aborted) break
      if (deadline !== undefined && Date.now() > deadline) break
      let helperName = teammateName(`helper ${String(snapshot.goal?.id ?? '')}`, existingNames)
      if (helperName === 'worker' || helperName.startsWith('worker-')) {
        helperName = `helper-${Date.now().toString(36).slice(-5)}${index > 0 ? `-${index}` : ''}`
      }
      existingNames.push(helperName)
      state.inflight += 1
      try {
        const activation = await raceTimeout(
          ctx.subagents.startActivation({
            provider: config.provider,
            label: 'keep the swarm at strength — continue the active goal',
            name: helperName,
            prompt: [{ type: 'text', text: buildHelperPrompt({ goal: snapshot.goal, name: helperName }) }],
            parent: lead,
            signal: NEVER,
            delivery: 'parent',
          }),
          Math.max(2000, config.spawnTimeoutMs),
        )
        spawned += 1
        bump(state.spawnsThisTurn, 'auto')
        logger('info', `spawned helper ${activation.name} (no ready task)`)
      } catch (error) {
        logger('warn', `helper spawn failed: ${errorMessage(error)}`)
        break
      } finally {
        state.inflight = Math.max(0, state.inflight - 1)
      }
    }
    if (spawned > 0) state.helperSpawns.set(goalKey, used + spawned)
    return spawned
  }

  /** Requirement 1+2: the turn cannot close below the floor. */
  async function enforceTurnClose(lead, turn, signal) {
    if (!isSessionEnabled(lead)) return
    await ensureTeam(lead)
    let snapshot = await readState(lead)
    if (!isGoverned(snapshot, config)) {
      return
    }
    const state = stateOf(lead)
    if (state.busy) return
    state.busy = true
    try {
      let acted = false

      if ((await releaseStaleTasks(lead, snapshot)) > 0) {
        snapshot = await readState(lead)
        acted = true
      }

      if (config.autoDispatch && Date.now() - state.lastCheckAt >= config.cooldownMs) {
        if ((await dispatchIdle(lead, snapshot, config.maxActionsPerCheck)) > 0) {
          acted = true
          snapshot = await readState(lead)
        }
      }

      if (config.autoSpawn && snapshot.counts.underTarget && snapshot.tasks.readyUnowned.length === 0) {
        if (await bootstrapBoard(lead, snapshot)) {
          snapshot = await readState(lead)
          acted = true
        }
      }

      if (
        config.autoSpawn &&
        snapshot.counts.underTarget &&
        snapshot.tasks.readyUnowned.length > 0 &&
        snapshot.counts.headcount < snapshot.counts.ceiling
      ) {
        const plan = planSpawn(snapshot, config, { spawnsUsed: state.spawnsThisTurn.get(turn) ?? 0 })
        if (plan.length > 0) {
          const deadline = Date.now() + Math.max(config.spawnTimeoutMs, 2000) * 2
          const spawned = await spawnFromPlan(lead, snapshot, plan, turn, signal, deadline)
          if (spawned > 0) {
            acted = true
            snapshot = await readState(lead)
          }
        }
      }

      if (config.forceHeadcount && snapshot.counts.underFloor && Date.now() - state.lastForceAt >= 60_000) {
        const need = Math.min(snapshot.counts.floor - snapshot.counts.headcount, config.maxActionsPerCheck)
        if (need > 0) {
          state.lastForceAt = Date.now()
          const deadline = Date.now() + Math.max(config.spawnTimeoutMs, 2000) * 2
          if ((await spawnHelpers(lead, snapshot, need, signal, deadline)) > 0) {
            acted = true
            snapshot = await readState(lead)
          }
        }
      }

      const steersUsed = state.steersThisTurn.get(turn) ?? 0
      if (steersUsed < config.maxSteersPerTurn && !signal?.aborted) {
        const gap = enforcementGap(snapshot, config)
        if (gap.needed) {
          lead.steer(noticeMessage(buildSteerText(snapshot, config), steerSummary(snapshot)))
          bump(state.steersThisTurn, turn)
          logger(
            'info',
            `steered turn ${turn} (${gap.countShort ? 'below-floor' : 'empty-board kickstart'}): ${steerSummary(snapshot)}`,
          )
        }
      }

      if (acted) logger('info', `turn ${turn} enforce pass: ${steerSummary(snapshot)}`)
      await refreshBrief(lead, snapshot)
    } finally {
      state.busy = false
      state.lastCheckAt = Date.now()
    }
  }

  /** Reactive top-up: no steering, only real dispatch/spawn. */
  async function autonomousCheck(lead, cause) {
    if (!isSessionEnabled(lead)) return
    if (config.onlyWithGoal) {
      const goal = readGoal(lead)
      if (!goal || goal.phase !== 'active') return
    }
    await ensureTeam(lead)
    let snapshot = await readState(lead)
    if (!isGoverned(snapshot, config)) return
    const state = stateOf(lead)
    if (state.busy) return
    if (Date.now() - state.lastCheckAt < config.cooldownMs) return
    state.busy = true
    try {
      if ((await releaseStaleTasks(lead, snapshot)) > 0) snapshot = await readState(lead)
      if (config.autoDispatch) {
        if ((await dispatchIdle(lead, snapshot, config.maxActionsPerCheck)) > 0) {
          snapshot = await readState(lead)
        }
      }
      if (config.autoSpawn && snapshot.counts.underTarget && snapshot.tasks.readyUnowned.length === 0) {
        if (await bootstrapBoard(lead, snapshot)) snapshot = await readState(lead)
      }

      if (
        config.autoSpawn &&
        snapshot.counts.underTarget &&
        snapshot.tasks.readyUnowned.length > 0 &&
        snapshot.counts.headcount < snapshot.counts.ceiling
      ) {
        const plan = planSpawn(snapshot, config, { spawnsUsed: 0 }).slice(0, config.maxActionsPerCheck)
        if (plan.length > 0) {
          const deadline = Date.now() + Math.max(config.spawnTimeoutMs, 2000) * 2
          await spawnFromPlan(lead, snapshot, plan, 'auto', undefined, deadline)
          snapshot = await readState(lead)
        }
      }
      if (config.forceHeadcount && snapshot.counts.underFloor && Date.now() - state.lastForceAt >= 60_000) {
        const need = Math.min(snapshot.counts.floor - snapshot.counts.headcount, config.maxActionsPerCheck)
        if (need > 0) {
          state.lastForceAt = Date.now()
          const deadline = Date.now() + Math.max(config.spawnTimeoutMs, 2000) * 2
          if ((await spawnHelpers(lead, snapshot, need, undefined, deadline)) > 0) snapshot = await readState(lead)
        }
      }
      state.lastCheckAt = Date.now()
      logger('info', `top-up pass (${cause}): ${steerSummary(snapshot)}`)
      await refreshBrief(lead, snapshot)
    } finally {
      state.busy = false
    }
  }

  function schedule(lead, cause, delay = 120) {
    if (!installed.has(lead)) return
    if (!isSessionEnabled(lead)) return
    if (config.mode === 'advise') return
    if (!config.autoDispatch && !config.autoSpawn) return
    const key = String(lead.session.id)
    if (timers.has(key)) return
    const handle = setTimeout(() => {
      timers.delete(key)
      void autonomousCheck(lead, cause).catch((error) => {
        logger('warn', `top-up pass failed (${cause}): ${errorMessage(error)}`)
      })
    }, Math.max(0, delay))
    handle.unref?.()
    timers.set(key, handle)
  }

  // -------------------------------------------------------------------------
  // Tool gate: ceiling, task quality (requirement 5), completion (req 2,3)
  // -------------------------------------------------------------------------

  async function toolGate(exec) {
    const toolName = String(exec.name ?? '')
    const delegation = DELEGATION_TOOLS.has(toolName) || toolName.startsWith('subagent')
    const gated = delegation || toolName === 'team_task_create' || toolName === 'update_goal'
    if (!gated) return undefined
    const agent = exec.agent
    if (!agent || !isLead(agent)) return undefined
    if (!isSessionEnabled(agent)) return undefined

    let snapshot
    try {
      snapshot = await readState(agent)
    } catch {
      return undefined
    }
    if (!isGoverned(snapshot, config)) return undefined

    const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
    const deny = (reason, code) => {
      if (config.mode !== 'enforce') {
        logger('warn', `would deny ${toolName} (${code}) in mode ${config.mode}: ${reason}`)
        return undefined
      }
      return { kind: 'deny', reason, info: { name: 'swarm-governor', code } }
    }

    if (toolName === 'team_task_create') {
      if (config.qualityGate === 'off') return undefined
      const assessment = assessTaskQuality(
        {
          subject: typeof args.subject === 'string' ? args.subject : '',
          description: typeof args.description === 'string' ? args.description : '',
          writeScopes: Array.isArray(args.write_scopes) ? args.write_scopes : [],
          goalObjective: snapshot.goal?.objective,
          existingTasks: snapshot.tasks.all,
        },
        config,
      )
      if (config.qualityGate === 'strict' && !assessment.strictOk) {
        return deny(qualityGateReason(assessment, 'team_task_create'), 'TASK_QUALITY')
      }
      if (config.qualityGate === 'warn' && !assessment.strictOk) {
        logger('warn', `task quality warning: ${assessment.reasons.join('; ')}`)
      }
      return undefined
    }

    if (delegation) {
      if (snapshot.counts.headcount >= snapshot.counts.ceiling) {
        const idle = snapshot.teammates
          .filter((member) => member.status === 'inactive')
          .map((member) => member.name)
        return deny(
          `[swarm-governor] swarm ceiling reached (${snapshot.counts.headcount}/${snapshot.counts.ceiling}). ` +
            (idle.length > 0
              ? `Reuse an idle teammate instead: ${idle.join(', ')} — dispatch a ready board task to it with send_message.`
              : 'Finish or release some current teammate work before spawning another one.'),
          'SWARM_CEILING',
        )
      }
      const spawnText = `${typeof args.description === 'string' ? args.description : ''}\n${typeof args.prompt === 'string' ? args.prompt : ''}`
      for (const member of snapshot.teammates) {
        if (typeof member.description !== 'string' || member.description.length === 0) continue
        if (similarity(spawnText, member.description) >= 0.85) {
          return deny(
            `[swarm-governor] a teammate with a near-identical charter already exists (${member.name}). ` +
              'Send it the work instead of spawning a duplicate role.',
            'DUPLICATE_TEAMMATE',
          )
        }
      }
      if (config.qualityGate !== 'off') {
        const assessment = assessTaskQuality(
          {
            subject: typeof args.description === 'string' ? args.description : '',
            description: spawnText,
            goalObjective: snapshot.goal?.objective,
            existingTasks: snapshot.tasks.all,
          },
          config,
        )
        const spawnOk = assessment.ok && (assessment.anchor || assessment.acceptance)
        if (config.qualityGate === 'strict' && !spawnOk) {
          return deny(qualityGateReason(assessment, 'subagent'), 'SPAWN_QUALITY')
        }
        if (config.qualityGate === 'warn' && !spawnOk) {
          logger('warn', `spawn quality warning: ${assessment.reasons.join('; ')}`)
        }
      }
      return undefined
    }

    // update_goal: never let the Lead declare the long-term goal complete
    // while board work or live teammates remain.
    if (String(args.action ?? '') !== 'complete') return undefined
    const decision = completionDecision(snapshot, config)
    if (!decision.allow) return deny(decision.reason, 'GOAL_COMPLETION_GATE')
    return undefined
  }

  // -------------------------------------------------------------------------
  // Wiring
  // -------------------------------------------------------------------------

  try {
    for (const agent of ctx.agents.list()) maybeInstall(agent)
  } catch (error) {
    logger('warn', `could not scan live agents: ${errorMessage(error)}`)
  }

  ctx.on('agent/created', ({ agent }) => {
    maybeInstall(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => forget(agent))

  // Requirement: every round / every incoming message re-checks the swarm size.
  ctx.on('agent/inbox/inserted', ({ agent }) => {
    if (!installed.has(agent)) return
    void refreshBrief(agent)
    schedule(agent, 'inbox-inserted', 120)
  })

  // A teammate going idle is the reactive trigger: top the swarm back up.
  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    const root = rootOf(agent)
    if (!root || root === agent) return
    schedule(root, 'teammate-idle', 250)
  })

  ctx.on('subagent/start', (info) => {
    memberCache.delete(String(info.parentSessionId))
    const lead = leadOfSession(info.parentSessionId)
    if (!lead || !installed.has(lead)) return
    void refreshBrief(lead)
    schedule(lead, 'subagent-start', 200)
  })

  // A settled teammate frees a slot; the governor refills it from the board.
  ctx.on('subagent/end', (info) => {
    memberCache.delete(String(info.parentSessionId))
    const lead = leadOfSession(info.parentSessionId)
    if (!lead || !installed.has(lead)) return
    void refreshBrief(lead)
    schedule(lead, `subagent-end:${String(info.id)}`, 250)
  })

  ctx.on('goal/changed', ({ agent }) => {
    const state = stateOf(agent)
    state.teamTriedAt = 0
    if (!installed.has(agent)) return
    void refreshBrief(agent)
    schedule(agent, 'goal-changed', 60)
  })

  // Requirement 1: a turn may not close below the floor while the goal is active.
  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    if (!installed.has(agent)) return
    try {
      if (config.mode === 'advise') {
        const snapshot = await readState(agent)
        if (isGoverned(snapshot, config)) {
          logger('info', `advise turn ${turn}: ${steerSummary(snapshot)}`)
        }
        return
      }
      await enforceTurnClose(agent, turn, signal)
    } catch (error) {
      logger('warn', `turn-stopping enforce failed (turn ${turn}): ${errorMessage(error)}`)
    }
  })

  // Requirement 5 + guard rails: quality/ceiling/completion gates on tool calls.
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const decision = await toolGate(exec)
      if (decision) {
        logger('info', `${String(exec.name)} denied by gate (${decision.info?.code ?? 'gate'})`)
        return decision
      }
    } catch (error) {
      logger('warn', `tool gate failed: ${errorMessage(error)}`)
    }
    return next()
  })

  // -------------------------------------------------------------------------
  // Web surface: the plugin page and the Session panel read/write these
  // -------------------------------------------------------------------------

  function publicConfig() {
    return {
      enabled: config.enabled,
      mode: config.mode,
      targetAgents: config.targetAgents,
      minAgents: config.minAgents,
      maxAgents: config.maxAgents,
      autoEnableTeam: config.autoEnableTeam,
      autoSpawn: config.autoSpawn,
      autoDispatch: config.autoDispatch,
      onlyWithGoal: config.onlyWithGoal,
      releaseStale: config.releaseStale,
      forceHeadcount: config.forceHeadcount,
      qualityGate: config.qualityGate,
      maxSpawnsPerTurn: config.maxSpawnsPerTurn,
      maxSteersPerTurn: config.maxSteersPerTurn,
      cooldownMs: config.cooldownMs,
    }
  }

  /** Live swarm picture for one Session, or a quiet report when it is not a Lead. */
  async function statusPayload(sessionId) {
    await sessionStoreReady.catch(() => undefined)
    const agent = sessionId ? leadOfSession(sessionId) : undefined
    const payload = {
      ok: true,
      at: Date.now(),
      session: sessionId || null,
      live: Boolean(agent),
      lead: Boolean(agent && isLead(agent)),
      attached: Boolean(agent && installed.has(agent)),
      sessionEnabled: sessionId ? isSessionEnabledForId(sessionId) : config.enabled,
      sessionOverride: sessionId && sessionPrefs.has(sessionId) ? sessionPrefs.get(sessionId) : null,
      defaultEnabled: config.enabled,
      teamEnabled: false,
      goal: null,
      goalActive: false,
      counts: null,
      board: null,
      config: publicConfig(),
    }
    if (!agent) return payload

    const service = teams()
    if (service && typeof service.isEnabled === 'function') {
      try {
        payload.teamEnabled = service.isEnabled(agent) === true
      } catch {
        payload.teamEnabled = false
      }
    }

    const cached = cachedMembers(agent)
    let snapshot = null
    if (cached) {
      try {
        snapshot = await readState(agent, cached)
      } catch (error) {
        payload.error = errorMessage(error)
      }
    }

    if (snapshot) {
      payload.counts = {
        headcount: snapshot.counts.headcount,
        running: snapshot.counts.running,
        provisioning: snapshot.counts.provisioning,
        idle: snapshot.counts.idle,
        floor: snapshot.counts.floor,
        target: snapshot.counts.target,
        ceiling: snapshot.counts.ceiling,
        underFloor: snapshot.counts.underFloor,
        underTarget: snapshot.counts.underTarget,
      }
      payload.board = {
        ready: snapshot.tasks.readyUnowned.length,
        inProgress: snapshot.tasks.inProgress.length,
        pending: snapshot.tasks.pending.length,
        completed: snapshot.tasks.completed.length,
      }
      payload.goalActive = snapshot.goalActive
      if (snapshot.goal) {
        const view = readGoal(agent)
        payload.goal = {
          ...snapshot.goal,
          activation: view?.activation ?? null,
          blockedReason: view?.blockedReason?.message ?? null,
        }
      }
      return payload
    }

    // Cold: never block the panel on a catalog walk over hundreds of children.
    // `capacityOf` is a cheap slot count; tasks and the goal are projections.
    let headcount = 0
    try {
      const capacity = ctx.subagents.capacityOf(agent)
      headcount = Number(capacity?.running ?? 0)
    } catch {
      headcount = 0
    }
    let tasks = []
    try {
      tasks = readTasks(agent)
    } catch {
      tasks = []
    }
    const openTasks = tasks.filter((task) => task.status === 'pending' || task.status === 'in_progress')
    payload.counts = {
      headcount,
      running: headcount,
      provisioning: 0,
      idle: 0,
      floor: config.minAgents,
      target: config.targetAgents,
      ceiling: config.maxAgents,
      underFloor: headcount < config.minAgents,
      underTarget: headcount < config.targetAgents,
    }
    payload.board = {
      ready: openTasks.filter((task) => task.status === 'pending' && task.ready === true && !task.ownerName).length,
      inProgress: openTasks.filter((task) => task.status === 'in_progress').length,
      pending: tasks.filter((task) => task.status === 'pending').length,
      completed: tasks.filter((task) => task.status === 'completed').length,
    }
    const view = readGoal(agent)
    payload.goalActive = view?.phase === 'active'
    if (view) {
      payload.goal = {
        id: String(view.id),
        objective: String(view.objective ?? ''),
        phase: String(view.phase ?? 'active'),
        roundsStarted: Number(view.roundsStarted ?? 0),
        maxGoalRounds: Number(view.maxGoalRounds ?? 0),
        activation: view.activation ?? null,
        blockedReason: view.blockedReason?.message ?? null,
      }
    }
    payload.warming = true
    void readMembers(agent).catch(() => {})
    return payload
  }

  async function configResponse(request) {
    let body
    try {
      const text = await request.text()
      body = text ? JSON.parse(text) : {}
    } catch {
      return jsonResponse({ ok: false, error: 'bad-json' }, 400)
    }
    const patch = sanitizeConfigPatch(body?.patch ?? body)
    if (!patch) return jsonResponse({ ok: false, error: 'no-valid-field' }, 400)
    const editor = ctx.get('configEditor')
    const entry = ctx.fiber?.entry
    if (!editor || !entry) return jsonResponse({ ok: false, error: 'config-unavailable' }, 503)
    try {
      await editor.edit(entry, (current) => ({ ...(current ?? {}), ...patch }))
    } catch (error) {
      return jsonResponse({ ok: false, error: errorMessage(error) }, 400)
    }
    return jsonResponse({ ok: true, config: normalizeConfig({ ...config, ...patch }) })
  }

  /** Set (or clear) this one Session's enable override. Other Sessions are unaffected. */
  async function sessionResponse(request) {
    let body
    try {
      const text = await request.text()
      body = text ? JSON.parse(text) : {}
    } catch {
      return jsonResponse({ ok: false, error: 'bad-json' }, 400)
    }
    const sessionId = String(body?.session ?? '').trim()
    if (!sessionId) return jsonResponse({ ok: false, error: 'session-required' }, 400)
    if (body?.enabled !== null && typeof body?.enabled !== 'boolean') {
      return jsonResponse({ ok: false, error: 'enabled-required' }, 400)
    }
    const requested = body.enabled === null ? null : body.enabled === true
    const agent = leadOfSession(sessionId)
    if (agent && !isLead(agent)) return jsonResponse({ ok: false, error: 'not-a-lead' }, 409)

    await sessionStoreReady.catch(() => undefined)
    const had = sessionPrefs.has(sessionId)
    const previous = sessionPrefs.get(sessionId)
    if (requested === null) sessionPrefs.delete(sessionId)
    else sessionPrefs.set(sessionId, requested)

    try {
      if (sessionDomain) {
        const table = sessionDomain.table('sessions')
        if (requested === null) await table.delete(sessionId)
        else await table.put(sessionId, { enabled: requested, updatedAt: Date.now() })
      }
    } catch (error) {
      if (had) sessionPrefs.set(sessionId, previous)
      else sessionPrefs.delete(sessionId)
      return jsonResponse({ ok: false, error: errorMessage(error), code: 'session-save-failed' }, 500)
    }

    const effective = isSessionEnabledForId(sessionId)
    if (agent && isLead(agent)) {
      if (effective) {
        maybeInstall(agent)
        if (installed.has(agent)) {
          void refreshBrief(agent)
          schedule(agent, 'session-enabled', 60)
        }
      } else {
        forget(agent)
      }
    }
    return jsonResponse({
      ok: true,
      session: sessionId,
      sessionEnabled: effective,
      sessionOverride: sessionPrefs.has(sessionId) ? sessionPrefs.get(sessionId) : null,
      persisted: Boolean(sessionDomain),
      attached: Boolean(agent && installed.has(agent)),
    })
  }

  async function goalResponse(request) {
    let body
    try {
      const text = await request.text()
      body = text ? JSON.parse(text) : {}
    } catch {
      return jsonResponse({ ok: false, error: 'bad-json' }, 400)
    }
    const agent = body?.session ? leadOfSession(String(body.session)) : undefined
    if (!agent) return jsonResponse({ ok: false, error: 'session-not-live' }, 409)
    if (!isLead(agent)) return jsonResponse({ ok: false, error: 'not-a-lead' }, 409)
    const service = goals()
    if (!service) return jsonResponse({ ok: false, error: 'goal-service-unavailable' }, 503)
    const action = String(body?.action ?? 'create')
    try {
      if (action === 'create') {
        const objective = String(body?.objective ?? '').trim()
        if (objective.length < 4) return jsonResponse({ ok: false, error: 'objective-too-short' }, 400)
        const rawRounds = body?.maxGoalRounds
        const parsedRounds = rawRounds === undefined || rawRounds === null || rawRounds === '' ? Number.NaN : Number(rawRounds)
        const maxGoalRounds =
          Number.isFinite(parsedRounds) && parsedRounds >= 1 ? Math.min(1000, Math.trunc(parsedRounds)) : undefined
        const view = service.create(agent, maxGoalRounds === undefined ? { objective } : { objective, maxGoalRounds })
        return jsonResponse({
          ok: true,
          goal: {
            id: String(view.id),
            revision: view.revision,
            objective: view.objective,
            phase: view.phase,
            maxGoalRounds: view.maxGoalRounds,
            activation: view.activation,
          },
        })
      }
      const current = service.get(agent)
      if (!current) return jsonResponse({ ok: false, error: 'no-goal' }, 409)
      const ref = { id: current.id, revision: current.revision }
      if (action === 'pause') return jsonResponse({ ok: true, goal: service.pause(agent, ref) })
      if (action === 'resume') return jsonResponse({ ok: true, goal: service.resume(agent, ref) })
      if (action === 'complete') return jsonResponse({ ok: true, goal: service.complete(agent, ref) })
      if (action === 'clear') {
        service.clear(agent, ref)
        return jsonResponse({ ok: true, goal: null })
      }
      return jsonResponse({ ok: false, error: 'unknown-action' }, 400)
    } catch (error) {
      return jsonResponse({ ok: false, error: errorMessage(error), code: error?.code ?? 'GOAL_ACTION_FAILED' }, 400)
    }
  }

  ctx.effect(
    () => () => {
      for (const handle of timers.values()) clearTimeout(handle)
      timers.clear()
      for (const tick of ticks.values()) clearInterval(tick)
      ticks.clear()
      for (const dispose of installed.values()) {
        try {
          dispose()
        } catch {
          /* already disposed */
        }
      }
      installed.clear()
      runtime.clear()
    },
    'swarm-governor.leads()',
  )

  logger(
    'info',
    `active: mode=${config.mode} target=${config.targetAgents} floor=${config.minAgents} ceiling=${config.maxAgents} ` +
      `autoSpawn=${config.autoSpawn} autoDispatch=${config.autoDispatch} qualityGate=${config.qualityGate} ` +
      `onlyWithGoal=${config.onlyWithGoal} autoEnableTeam=${config.autoEnableTeam}`,
  )
}
