/**
 * dsh-swarm-governor — pure policy engine.
 *
 * No package imports: the Loader links a workspace bundle by directory, so
 * module resolution stays trivial (relative imports only). Every function in
 * this file is pure and synchronously testable with `node --test`.
 *
 * The policy answers five questions, in order:
 *   1. Is this session governed right now?      -> isGoverned()
 *   2. What is the live swarm state?            -> snapshotSwarm()
 *   3. What must the Lead see every step?       -> buildBrief()
 *   4. What real work can be dispatched/spawned? -> planDispatch() / planSpawn()
 *   5. Is a proposed task/teammate/completion acceptable? -> assessTaskQuality()
 */

/** All tunables and their defaults. Unknown keys are ignored on purpose. */
export const CONFIG_DEFAULTS = {
  enabled: true,
  mode: 'enforce', // enforce | advise | dry-run
  targetAgents: 5,
  minAgents: 5,
  maxAgents: 8,
  includeLead: false,
  countProvisioning: true,
  onlyWithGoal: true,
  autoEnableTeam: true,
  bootstrapTask: true,
  releaseStale: true,
  forceHeadcount: false,
  maxHelpersPerGoal: 20,
  memberCacheMs: 20_000,
  tickMs: 15000,
  autoSpawn: true,
  autoDispatch: true,
  brief: true,
  maxSpawnsPerTurn: 4,
  maxSteersPerTurn: 2,
  maxActionsPerCheck: 3,
  cooldownMs: 1500,
  spawnTimeoutMs: 8000,
  provider: 'spawn',
  context: 'fresh',
  qualityGate: 'strict',
  minSubstance: 24,
  completionGate: true,
}

const MODES = new Set(['enforce', 'advise', 'dry-run'])
const QUALITY_GATES = new Set(['strict', 'warn', 'off'])
const CONTEXTS = new Set(['fresh', 'fork'])

function clampInt(value, low, high, fallback) {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(high, Math.max(low, Math.trunc(n)))
}

function pickEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.has(value) ? value : fallback
}

function pickString(value, fallback) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback
}

/**
 * Resolve raw Loader config into the exact shape the governor uses.
 * Size invariants: min <= target <= max, all inside [1, 32].
 * @param {Record<string, unknown>} [raw]
 */
export function normalizeConfig(raw = {}) {
  const defaults = CONFIG_DEFAULTS
  const input = raw && typeof raw === 'object' ? raw : {}
  const config = {
    enabled: input.enabled === undefined ? defaults.enabled : input.enabled !== false,
    mode: pickEnum(input.mode, MODES, defaults.mode),
    maxAgents: clampInt(input.maxAgents, 1, 32, defaults.maxAgents),
    targetAgents: clampInt(input.targetAgents, 1, 32, defaults.targetAgents),
    minAgents: clampInt(input.minAgents, 0, 32, defaults.minAgents),
    includeLead: input.includeLead === undefined ? defaults.includeLead : input.includeLead === true,
    countProvisioning:
      input.countProvisioning === undefined ? defaults.countProvisioning : input.countProvisioning !== false,
    onlyWithGoal: input.onlyWithGoal === undefined ? defaults.onlyWithGoal : input.onlyWithGoal !== false,
    autoEnableTeam:
      input.autoEnableTeam === undefined ? defaults.autoEnableTeam : input.autoEnableTeam !== false,
    bootstrapTask:
      input.bootstrapTask === undefined ? defaults.bootstrapTask : input.bootstrapTask !== false,
    releaseStale: input.releaseStale === undefined ? defaults.releaseStale : input.releaseStale !== false,
    forceHeadcount: input.forceHeadcount === true,
    maxHelpersPerGoal: clampInt(input.maxHelpersPerGoal, 0, 500, defaults.maxHelpersPerGoal),
    memberCacheMs: clampInt(input.memberCacheMs, 0, 300_000, defaults.memberCacheMs),
    tickMs: clampInt(input.tickMs, 0, 300_000, defaults.tickMs),
    autoSpawn: input.autoSpawn === undefined ? defaults.autoSpawn : input.autoSpawn !== false,
    autoDispatch: input.autoDispatch === undefined ? defaults.autoDispatch : input.autoDispatch !== false,
    brief: input.brief === undefined ? defaults.brief : input.brief !== false,
    maxSpawnsPerTurn: clampInt(input.maxSpawnsPerTurn, 0, 16, defaults.maxSpawnsPerTurn),
    maxSteersPerTurn: clampInt(input.maxSteersPerTurn, 0, 8, defaults.maxSteersPerTurn),
    maxActionsPerCheck: clampInt(input.maxActionsPerCheck, 1, 8, defaults.maxActionsPerCheck),
    cooldownMs: clampInt(input.cooldownMs, 0, 600_000, defaults.cooldownMs),
    spawnTimeoutMs: clampInt(input.spawnTimeoutMs, 500, 120_000, defaults.spawnTimeoutMs),
    provider: pickString(input.provider, defaults.provider),
    context: pickEnum(input.context, CONTEXTS, defaults.context),
    qualityGate: pickEnum(input.qualityGate, QUALITY_GATES, defaults.qualityGate),
    minSubstance: clampInt(input.minSubstance, 1, 2_000, defaults.minSubstance),
    completionGate:
      input.completionGate === undefined ? defaults.completionGate : input.completionGate !== false,
  }
  // Size invariants, clamped rather than rejected: a live row must never wedge.
  if (config.maxAgents < config.targetAgents) config.maxAgents = config.targetAgents
  if (config.minAgents > config.maxAgents) config.minAgents = config.maxAgents
  if (config.minAgents > config.targetAgents) config.minAgents = config.targetAgents
  return config
}

// ---------------------------------------------------------------------------
// Text substance: how much real information a task carries
// ---------------------------------------------------------------------------

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g
const LATIN_WORD_RE = /[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)*/g
const ACCEPTANCE_RE =
  /(acceptance|criteria|criterion|verify|verification|validate|test|tests|expect|expected|must pass|deliverable|reproduce|benchmark|measure|screenshot|验收|标准|验证|测试|复现|指标|通过|交付|输出|检查|确认)/i
const SCOPE_RE =
  /(?:^|[\s(（])(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+|\.(?:ts|tsx|js|mjs|cjs|json|yml|yaml|md|py|go|rs|css|html|sh|toml)\b|(?:src|docs|test|tests|lib|scripts|package\.json)\b/i
const FILLER_SUBJECT_RE =
  /^(?:task|todo|to\s*do|work|job|thing|stuff|test|任务|工作|活儿|测试一下|干活|随便|随便写|写个脚本|写个任务|创建任务|搞一下|做一下)\s*[0-9#-]*$/i
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'then', 'than', 'when', 'what',
  'all', 'any', 'are', 'but', 'can', 'not', 'you', 'your', 'our', 'its', 'was', 'were', 'will',
  'have', 'has', 'had', 'they', 'them', 'their', 'there', 'here', 'should', 'must', 'need',
])

/**
 * Substance units: one per CJK character, one per latin word of length > 1.
 * Language-neutral enough for mixed Chinese/English task text.
 * @param {string} text
 * @returns {number}
 */
export function substanceUnits(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  const cjk = text.match(CJK_RE)?.length ?? 0
  const latin = (text.match(LATIN_WORD_RE) ?? []).filter((word) => word.length > 1).length
  return cjk + latin
}

/** Bigrams over CJK runs plus latin tokens; language-tolerant task fingerprint. */
export function tokenSet(text) {
  const tokens = new Set()
  if (typeof text !== 'string') return tokens
  const cjkRuns = text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g) ?? []
  for (const run of cjkRuns) {
    for (let i = 0; i + 1 < run.length; i += 1) tokens.add(run.slice(i, i + 2))
  }
  for (const word of text.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []) {
    if (word.length >= 3 && !STOPWORDS.has(word)) tokens.add(word)
  }
  return tokens
}

/**
 * Overlap of two task texts: max of Jaccard and containment.
 * Containment catches "same task, slightly richer description".
 */
export function similarity(a, b) {
  const left = tokenSet(a)
  const right = tokenSet(b)
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const token of left) if (right.has(token)) shared += 1
  const jaccard = shared / (left.size + right.size - shared)
  const containment = shared / Math.min(left.size, right.size)
  return Math.max(jaccard, containment * 0.95)
}

/** Does the text carry any term in common with the active goal objective? */
export function tracesToGoal(text, objective) {
  if (typeof objective !== 'string' || objective.trim().length === 0) return false
  const goalTokens = tokenSet(objective)
  if (goalTokens.size === 0) return false
  const tokens = tokenSet(text)
  let shared = 0
  let latinShared = false
  for (const token of tokens) {
    if (!goalTokens.has(token)) continue
    shared += 1
    if (/^[a-z]{4,}$/.test(token)) latinShared = true
  }
  return shared >= 2 || latinShared
}

function findDuplicate(text, existingTasks) {
  let best = null
  for (const task of existingTasks ?? []) {
    if (!task || (task.status !== 'pending' && task.status !== 'in_progress')) continue
    const candidate = `${task.subject ?? ''}\n${task.description ?? ''}`
    const score = similarity(text, candidate)
    if (score >= 0.82 && (best === null || score > best.score)) {
      best = { score, task }
    }
  }
  return best
}

/**
 * Quality assessment for one proposed task (also used for spawn payloads).
 * @param {{subject?:string, description?:string, writeScopes?:string[], goalObjective?:string, existingTasks?:object[]}} input
 * @param {ReturnType<typeof normalizeConfig>} config
 */
export function assessTaskQuality(input, config) {
  const subject = typeof input.subject === 'string' ? input.subject.trim() : ''
  const description = typeof input.description === 'string' ? input.description.trim() : ''
  const text = `${subject}\n${description}`
  const units = substanceUnits(text)
  const filler = FILLER_SUBJECT_RE.test(subject)
  const acceptance = ACCEPTANCE_RE.test(text)
  const anchor = tracesToGoal(text, input.goalObjective)
  const scope = (Array.isArray(input.writeScopes) && input.writeScopes.length > 0) || SCOPE_RE.test(text)
  const duplicate = findDuplicate(text, input.existingTasks)
  const reasons = []
  if (units < config.minSubstance) reasons.push(`substance ${units}/${config.minSubstance} (too little real content)`)
  if (filler) reasons.push('subject is a filler placeholder, not a task')
  if (!acceptance) reasons.push('no acceptance criteria / verification step')
  if (!anchor) reasons.push('no traceable link to the active goal objective')
  if (!scope) reasons.push('no concrete deliverable (file path / artifact type / write scope)')
  if (duplicate) reasons.push(`near-duplicate of existing task ${duplicate.task.id} "${duplicate.task.subject}"`)
  const junk = units < config.minSubstance || filler || duplicate !== null
  const substantive = !junk && acceptance && (anchor || scope)
  return {
    ok: !junk,
    strictOk: substantive,
    score: units,
    units,
    filler,
    acceptance,
    anchor,
    scope,
    duplicate: duplicate ? { id: duplicate.task.id, subject: duplicate.task.subject, score: duplicate.score } : null,
    reasons,
  }
}

/**
 * Model-facing rejection text for a task/spawn that fails the strict gate.
 * @param {ReturnType<typeof assessTaskQuality>} assessment
 * @param {string} kind
 */
export function qualityGateReason(assessment, kind) {
  const missing = assessment.reasons.length > 0 ? assessment.reasons.join('; ') : 'insufficient quality'
  return (
    `[swarm-governor] ${kind} rejected by the task quality gate: ${missing}. ` +
    'A board task must state (a) a concrete deliverable (file path, artifact, or write scope), ' +
    '(b) acceptance criteria describing how it is verified, and (c) how it serves the active goal. ' +
    'Rewrite it as specific work, or dispatch existing ready tasks instead of creating filler work.'
  )
}

// ---------------------------------------------------------------------------
// Live swarm state
// ---------------------------------------------------------------------------

/**
 * Fold raw service views into the governor's live state.
 * @param {{members?:object[], tasks?:object[], goal?:object|null}} raw
 * @param {ReturnType<typeof normalizeConfig>} config
 */
export function snapshotSwarm(raw, config) {
  const members = Array.isArray(raw?.members) ? raw.members.filter(Boolean) : []
  const tasks = Array.isArray(raw?.tasks) ? raw.tasks.filter(Boolean) : []
  const goal = raw?.goal ?? null
  const teammates = members.filter((member) => member.role === 'teammate' && member.status !== 'failed')
  const failed = members.filter((member) => member.role === 'teammate' && member.status === 'failed')
  const running = teammates.filter((member) => member.status === 'running')
  const provisioning = teammates.filter((member) => member.status === 'provisioning')
  const idle = teammates.filter((member) => member.status === 'inactive')
  const working = running.length + (config.countProvisioning ? provisioning.length : 0)
  const headcount = teammates.length + (config.includeLead ? 1 : 0)
  const floor = config.minAgents
  const target = config.targetAgents
  const ceiling = config.maxAgents
  const readyUnowned = tasks.filter(
    (task) => task.status === 'pending' && task.ready === true && !task.ownerName,
  )
  const inProgress = tasks.filter((task) => task.status === 'in_progress')
  const pending = tasks.filter((task) => task.status === 'pending')
  const completed = tasks.filter((task) => task.status === 'completed')
  const open = tasks.filter((task) => task.status === 'pending' || task.status === 'in_progress')
  const goalActive = Boolean(goal && goal.phase === 'active')
  const counts = {
    teammates: teammates.length,
    failed: failed.length,
    running: running.length,
    provisioning: provisioning.length,
    idle: idle.length,
    working,
    headcount,
    floor,
    target,
    ceiling,
    underFloor: headcount < floor,
    underTarget: headcount < target,
    saturated: headcount >= target,
  }
  return {
    isLead: true,
    goal: goal
      ? {
          id: String(goal.id),
          objective: String(goal.objective ?? ''),
          phase: String(goal.phase ?? 'active'),
          roundsStarted: Number(goal.roundsStarted ?? 0),
          maxGoalRounds: Number(goal.maxGoalRounds ?? 0),
        }
      : null,
    goalActive,
    members,
    teammates,
    idleMembers: idle,
    counts,
    tasks: { all: tasks, readyUnowned, inProgress, pending, completed, open },
  }
}

/**
 * Whether the governor may act on this state right now.
 * Completion, pause, block, and absence of a goal all mean "passive".
 */
export function isGoverned(state, config) {
  if (!state) return false
  if (!config.onlyWithGoal) return true
  return state.goalActive === true
}

// ---------------------------------------------------------------------------
// Plans: real work only, never filler
// ---------------------------------------------------------------------------

/**
 * Pair idle teammates with ready unowned board tasks, one task per member.
 * @returns {{member:object, task:object}[]}
 */
export function planDispatch(state, config) {
  if (!state || !config.autoDispatch) return []
  const plans = []
  const limit = Math.min(state.idleMembers.length, state.tasks.readyUnowned.length, config.maxActionsPerCheck)
  for (let index = 0; index < limit; index += 1) {
    plans.push({ member: state.idleMembers[index], task: state.tasks.readyUnowned[index] })
  }
  return plans
}

/**
 * How many teammates to spawn now, and from which ready tasks.
 * Never invents work: each spawn must consume one ready board task.
 * @returns {{task:object}[]}
 */
export function planSpawn(state, config, budget = {}) {
  if (!state || !config.autoSpawn) return []
  const spawnsUsed = Number(budget.spawnsUsed ?? 0)
  const remainingTurnBudget = Math.max(0, config.maxSpawnsPerTurn - spawnsUsed)
  const remainingCeiling = Math.max(0, state.counts.ceiling - state.counts.headcount)
  const remainingTarget = Math.max(0, state.counts.target - state.counts.headcount)
  const count = Math.min(remainingTurnBudget, remainingCeiling, remainingTarget, state.tasks.readyUnowned.length)
  return state.tasks.readyUnowned.slice(0, count).map((task) => ({ task }))
}

/** Lowercase kebab-case teammate name derived from the task subject. */
export function teammateName(subject, existingNames = []) {
  const latin = String(subject ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  let base = latin.split('-').filter(Boolean).slice(0, 3).join('-').slice(0, 28)
  if (base.length < 3 || !/^[a-z]/.test(base)) base = 'worker'
  const used = new Set(existingNames.map((name) => String(name).toLowerCase()))
  let candidate = base
  let suffix = 2
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 24)}-${suffix}`
    suffix += 1
  }
  return candidate
}

function taskLine(task) {
  const subject = String(task.subject ?? '').replace(/\s+/g, ' ').slice(0, 90)
  return `${task.id} "${subject}"`
}

/**
 * Initial prompt for a spawned teammate: the board task is the job, the goal
 * is the context. This is what makes auto-spawn meaningful instead of noise.
 */
export function buildSpawnPrompt({ goal, task, name }) {
  const scopes = Array.isArray(task.writeScopes) && task.writeScopes.length > 0
    ? task.writeScopes.join(', ')
    : 'none declared — stay within the files your task actually needs'
  const objective = goal?.objective ? goal.objective : '(no active goal recorded; follow the Lead task text below)'
  return `You are teammate "${name}" in a Team Lead/teammate swarm working in one shared working directory.

ACTIVE GOAL (never lose it): ${objective}

YOUR ASSIGNED BOARD TASK — ${task.id}: ${task.subject}
${String(task.description ?? '').trim() || '(no description on the board task; ask the Lead before acting)'}

WRITE SCOPES: ${scopes}

PROTOCOL (follow exactly):
1. Read your task: team_task_get({ task_id: "${task.id}" }). The governor already made you its owner, so do not claim or reassign it.
2. Do the work now in the shared workspace. Verify against the acceptance criteria in the task description. Do not spawn other agents and do not create filler tasks.
3. Report once to the Lead: send_message({ target: "lead", message: "task ${task.id} done: <what changed, files touched, how verified>" })
4. Mark it complete: team_task_update({ task_id: "${task.id}", expected_revision: <latest revision>, action: "complete" })

If the task is blocked or underspecified, message the Lead with the exact blocker instead of idling or inventing scope.`
}

/**
 * Prompt for a helper spawned purely to keep the swarm at strength when the
 * board has no ready work. The helper looks for real work first and only then
 * produces verifiable progress; it never invents filler.
 */
export function buildHelperPrompt({ goal, name }) {
  const objective = goal?.objective ? goal.objective : '(no active goal recorded — ask the Lead)'
  return `You are teammate "${name}" in a Team Lead/teammate swarm working in one shared working directory.

ACTIVE GOAL (never lose it): ${objective}

No board task was waiting for you. Work like this:
1. team_task_list({ ready: true, unowned: true }) — if a ready unowned task exists, claim the best one with team_task_update (current revision, action "claim") and do it.
2. Otherwise find the next real unit of work for the goal: verify recent teammate output, run the project's actual checks, or add ONE concrete task with team_task_create (deliverable + acceptance criteria + write scope) and do it. Never create filler work.
3. Report once to the Lead with send_message: what you did, files touched, how it was verified.

Do not spawn other agents. Do not duplicate a task another teammate already owns.`
}

/** Message that hands an existing board task to an idle teammate. */
export function buildDispatchMessage({ task, member }) {
  const scopes = Array.isArray(task.writeScopes) && task.writeScopes.length > 0
    ? task.writeScopes.join(', ')
    : 'none declared'
  return `New assignment from the team board (governor dispatch).

Task ${task.id}: ${task.subject}
${String(task.description ?? '').trim()}

Write scopes: ${scopes}
Status: ${task.status}; current revision: ${task.revision}; owner: ${member.name}

Steps: read it with team_task_get({ task_id: "${task.id}" }) — the governor already made you its owner, so do not claim it again; do the work, verify the acceptance criteria, then complete it with team_task_update({ task_id, expected_revision: <latest>, action: "complete" }). Report to the Lead with send_message when done or blocked.`
}

/**
 * Whether the end-of-turn enforcement must re-open the turn, and why.
 *
 * Two hard reasons only:
 *  - the headcount is below the floor (requirement: never fewer than N);
 *  - the swarm is under target, the board is still empty and nothing has been
 *    completed yet (kick-off: a staffed swarm must not sit idle).
 * A transient idle slot next to teammate-owned in-progress work is NOT a
 * reason to re-open a turn: the brief nudges, the governor never invents
 * filler work to pad utilization.
 * @returns {{needed:boolean, countShort:boolean, kickstart:boolean}}
 */
export function enforcementGap(state, config) {
  if (!state || !isGoverned(state, config)) return { needed: false, countShort: false, kickstart: false }
  const effectiveTarget = Math.min(config.targetAgents, Math.max(state.counts.headcount, 1))
  const countShort = state.counts.headcount < config.minAgents
  const kickstart =
    state.counts.working < effectiveTarget &&
    state.tasks.open.length === 0 &&
    state.tasks.readyUnowned.length === 0 &&
    state.tasks.completed.length === 0
  return { needed: countShort || kickstart, countShort, kickstart }
}

/**
 * Steering text used to keep a turn open below the floor. It restates the
 * exact deficit and the only acceptable next actions, plus the goal lock.
 */
export function buildSteerText(state, config) {
  const counts = state.counts
  const lines = []
  lines.push('[swarm-governor] TURN-CLOSE BLOCKED — the swarm is below its required strength.')
  if (state.goal) {
    lines.push(`GOAL LOCK: "${state.goal.objective}" — this objective still governs the work.`)
  }
  lines.push(
    `ROSTER: ${counts.headcount}/${counts.target} teammates (floor ${counts.floor}, ceiling ${counts.ceiling}) ` +
      `| running ${counts.running} | provisioning ${counts.provisioning} | idle ${counts.idle} | failed ${counts.failed}`,
  )
  lines.push(
    `BOARD: ready-unowned ${state.tasks.readyUnowned.length} | in-progress ${state.tasks.inProgress.length} | ` +
      `pending ${state.tasks.pending.length} | completed ${state.tasks.completed.length}`,
  )
  const ready = state.tasks.readyUnowned.slice(0, 5).map(taskLine)
  if (ready.length > 0) lines.push(`READY: ${ready.join(' | ')}`)
  lines.push('REQUIRED BEFORE THIS TURN MAY END:')
  if (counts.underFloor) {
    lines.push(
      `1. Raise the swarm to at least ${counts.floor}: put real tasks on the board and let the governor spawn one subagent per ready task, ` +
        'or delegate them yourself with the subagent tool using the task text as the prompt.',
    )
  }
  if (state.tasks.readyUnowned.length > 0) {
    lines.push('2. Dispatch every ready task: assign it to an idle teammate (team_task_update reassign + send_message) or a new one.')
  } else if (state.tasks.open.length === 0) {
    lines.push('2. No open board work: decompose the goal into concrete next tasks (deliverable + acceptance criteria + write scope) and put them on the board, or — if the goal is truly achieved — complete it with update_goal after collecting all teammate results.')
  } else {
    lines.push('2. Turn in-progress work into running teammates: re-check task ownership, wake idle members with their task, and add the next concrete tasks so every slot has real work.')
  }
  lines.push('3. Do not close the turn while teammates are idle and real board work exists. Never create filler tasks to pad headcount.')
  return lines.join('\n')
}

/** Compact one-line summary for the durable notice row. */
export function steerSummary(state) {
  const counts = state.counts
  return `swarm ${counts.headcount}/${counts.floor} below floor (running ${counts.running}, ready tasks ${state.tasks.readyUnowned.length})`
}

// ---------------------------------------------------------------------------
// Per-step brief injected into the Lead's prompt (requirement: check every turn)
// ---------------------------------------------------------------------------

/**
 * Recompute the Lead's swarm brief for the current model step.
 * Empty string means "render nothing" (the assembler drops empty contexts).
 */
export function buildBrief(state, config) {
  if (!state) return ''
  const counts = state.counts

  // No goal means no long-task phase: stay completely out of the prompt.
  if (!state.goal) return ''

  const lines = []
  lines.push('[swarm-governor] SWARM BRIEF — recomputed live for this step (not durable chat).')
  lines.push(
    `GOAL ${state.goalActive ? 'ACTIVE' : state.goal.phase.toUpperCase()}: "${state.goal.objective}" ` +
      `(id ${state.goal.id}, rounds ${state.goal.roundsStarted}/${state.goal.maxGoalRounds || '∞'})`,
  )
  lines.push(
    `ROSTER: ${counts.headcount}/${counts.target} teammates (floor ${counts.floor}, ceiling ${counts.ceiling}) ` +
      `| running ${counts.running} | provisioning ${counts.provisioning} | idle ${counts.idle} | failed ${counts.failed}`,
  )
  lines.push(
    `BOARD: ready-unowned ${state.tasks.readyUnowned.length} | in-progress ${state.tasks.inProgress.length} | ` +
      `pending ${state.tasks.pending.length} | completed ${state.tasks.completed.length}`,
  )
  const ready = state.tasks.readyUnowned.slice(0, 6).map(taskLine)
  if (ready.length > 0) lines.push(`READY: ${ready.join(' | ')}`)
  const busy = state.tasks.inProgress.slice(0, 4).map((task) => `${taskLine(task)} <- ${task.ownerName ?? 'unowned'}`)
  if (busy.length > 0) lines.push(`BUSY: ${busy.join(' | ')}`)
  const idleNames = state.idleMembers.slice(0, 8).map((member) => member.name)
  if (idleNames.length > 0) lines.push(`IDLE: ${idleNames.join(', ')}`)

  if (!state.goalActive) {
    lines.push(`GOVERNOR: goal is ${state.goal.phase}, not active — the swarm is not being enforced. Resume or clear the goal before relying on parallel work.`)
    return lines.join('\n')
  }

  if (counts.saturated && counts.running >= Math.min(counts.target, counts.headcount) && state.tasks.readyUnowned.length === 0) {
    lines.push('GOVERNOR: SATURATED — every required slot is filled and no ready task is waiting. Do not spawn. Review teammate results, integrate, and dispatch new tasks as slots free up.')
  } else if (counts.underTarget) {
    lines.push(
      `GOVERNOR: UNDER-FILLED — ${counts.headcount}/${counts.target} required. ` +
        'The governor spawns one subagent per ready task above (the task text is the prompt); delegate yourself with the subagent tool if a slot stays open. If no ready task exists, first put concrete tasks on the board (deliverable + acceptance criteria + write scope) so every spawn is real work.',
    )
  } else if (state.tasks.readyUnowned.length > 0) {
    lines.push(`GOVERNOR: ${state.tasks.readyUnowned.length} ready task(s) unassigned — the governor will spawn one subagent per task; dispatch them to idle members instead if you already have live teammates.`)
  } else if (counts.idle > 0 && state.tasks.completed.length === 0) {
    lines.push(`GOVERNOR: ${counts.idle} teammate(s) idle and the board has no work yet — decompose the goal into concrete tasks (deliverable + acceptance criteria + write scope) and dispatch them so no slot is wasted.`)
  } else if (counts.idle > 0) {
    lines.push(`GOVERNOR: ${counts.idle} slot(s) idle with no unassigned ready task (the open work is already owned). That is expected mid-flight — keep the board fed with the next REAL task when the goal needs it, never with filler work.`)
  } else {
    lines.push('GOVERNOR: all teammates are running. Integrate, verify, and keep the board fed with the next concrete tasks; never pad the roster with filler tasks.')
  }

  lines.push(
    'CONTRACT: every task names a deliverable, acceptance criteria, and its goal anchor; never create filler tasks (e.g. "write a script"); ' +
      'do not call update_goal complete while board work or running teammates remain; restate the goal before any final answer.',
  )
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Completion gate (requirement: do not lose the long-term goal)
// ---------------------------------------------------------------------------

/**
 * Decide whether the goal may be marked complete.
 * @returns {{allow:boolean, reason?:string}}
 */
export function completionDecision(state, config) {
  if (!config.completionGate) return { allow: true }
  if (!state) return { allow: true }
  const open = state.tasks.open
  if (open.length > 0) {
    const sample = open.slice(0, 5).map(taskLine).join('; ')
    return {
      allow: false,
      reason:
        `[swarm-governor] goal completion blocked: ${open.length} task(s) still open on the shared board (${sample}). ` +
        'Collect/finish them (or delete obsolete ones with a reason) before completing the goal.',
    }
  }
  const running = state.teammates.filter((member) => member.status === 'running' || member.status === 'provisioning')
  if (running.length > 0) {
    return {
      allow: false,
      reason:
        `[swarm-governor] goal completion blocked: ${running.length} teammate(s) still running or provisioning (${running.map((member) => member.name).slice(0, 8).join(', ')}). ` +
        'Wait for their results (wait_agent / send_message) and fold them in first.',
    }
  }
  return { allow: true }
}
