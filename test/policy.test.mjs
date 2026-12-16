/**
 * Pure policy tests. Run with: node --test test/
 * These cover the five requested guarantees without touching a live Harness.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CONFIG_DEFAULTS,
  normalizeConfig,
  substanceUnits,
  similarity,
  tracesToGoal,
  assessTaskQuality,
  snapshotSwarm,
  isGoverned,
  planDispatch,
  planSpawn,
  teammateName,
  buildBrief,
  buildSteerText,
  buildSpawnPrompt,
  buildDispatchMessage,
  completionDecision,
  enforcementGap,
  steerSummary,
} from '../policy.js'

const cfg = normalizeConfig({})

function board({ teammates = [], tasks = [], goal = null, config = cfg } = {}) {
  const members = [
    { id: 'lead-id', name: 'lead', role: 'lead', status: 'running' },
    ...teammates.map((member, index) => ({
      id: `member-${index}`,
      name: member.name ?? `worker-${index}`,
      role: 'teammate',
      status: member.status ?? 'inactive',
      description: member.description,
    })),
  ]
  return snapshotSwarm({ members, tasks, goal }, config)
}

function task(id, overrides = {}) {
  return {
    id,
    revision: 1,
    subject: `Implement feature ${id}`,
    description: 'Detailed work with a file scope and a verification step.',
    status: 'pending',
    ready: true,
    ownerName: undefined,
    writeScopes: ['src/feature.ts'],
    blockedBy: [],
    ...overrides,
  }
}

function goal(overrides = {}) {
  return {
    id: 'goal-1',
    objective: 'Ship the billing dashboard with verified CSV export',
    phase: 'active',
    roundsStarted: 1,
    maxGoalRounds: 12,
    ...overrides,
  }
}

test('defaults match the requested 5-agent swarm', () => {
  assert.equal(CONFIG_DEFAULTS.targetAgents, 5)
  assert.equal(CONFIG_DEFAULTS.minAgents, 5)
  assert.equal(CONFIG_DEFAULTS.maxAgents, 8)
  assert.equal(cfg.mode, 'enforce')
  assert.equal(cfg.onlyWithGoal, true)
  assert.equal(cfg.autoSpawn, true)
  assert.equal(cfg.qualityGate, 'strict')
})

test('normalizeConfig clamps into a consistent size envelope', () => {
  const tight = normalizeConfig({ targetAgents: 9, minAgents: 12, maxAgents: 3 })
  assert.equal(tight.targetAgents, 9)
  assert.equal(tight.maxAgents, 9, 'ceiling is raised to the target')
  assert.equal(tight.minAgents, 9, 'floor is clamped to the ceiling')
  const badMode = normalizeConfig({ mode: 'yolo', qualityGate: 'nope', context: 'sideways' })
  assert.equal(badMode.mode, 'enforce')
  assert.equal(badMode.qualityGate, 'strict')
  assert.equal(badMode.context, 'fresh')
  const huge = normalizeConfig({ targetAgents: 1e9 })
  assert.equal(huge.targetAgents, 32)
})

test('substanceUnits counts CJK chars and latin words together', () => {
  assert.equal(substanceUnits(''), 0)
  assert.ok(substanceUnits('实现账单仪表盘的 CSV 导出') >= 8)
  assert.ok(substanceUnits('implement the billing dashboard export') >= 5)
})

test('quality gate rejects junk, filler, duplicates; accepts real tasks', () => {
  const junk = assessTaskQuality({ subject: 'write a script', description: 'do it' }, cfg)
  assert.equal(junk.strictOk, false)
  assert.ok(junk.reasons.length > 0)

  const filler = assessTaskQuality({ subject: '随便写', description: '写个脚本' }, cfg)
  assert.equal(filler.strictOk, false)

  const good = assessTaskQuality(
    {
      subject: 'Implement billing dashboard CSV export',
      description:
        'Add src/billing/export.ts that streams the billing dashboard rows to CSV. Acceptance criteria: npm test passes and the exported file is verified against the fixture.',
      writeScopes: ['src/billing/export.ts'],
      goalObjective: goal().objective,
      existingTasks: [],
    },
    cfg,
  )
  assert.equal(good.strictOk, true, JSON.stringify(good.reasons))
  assert.equal(good.anchor, true)
  assert.equal(good.acceptance, true)
  assert.equal(good.scope, true)

  const duplicate = assessTaskQuality(
    {
      subject: 'Implement billing dashboard CSV export',
      description:
        'Add src/billing/export.ts that streams the billing dashboard rows to CSV. Acceptance criteria: npm test passes and the exported file is verified against the fixture.',
      goalObjective: goal().objective,
      existingTasks: [
        task('task-1', {
          subject: 'Implement billing dashboard CSV export',
          description:
            'Add src/billing/export.ts that streams the billing dashboard rows to CSV. Acceptance criteria: npm test passes and the exported file is verified against the fixture.',
        }),
      ],
    },
    cfg,
  )
  assert.ok(duplicate.duplicate, 'near-duplicate board task must be detected')
  assert.equal(duplicate.strictOk, false)

  const unanchored = assessTaskQuality(
    {
      subject: 'Buy milk and refactor the greenhouse',
      description: 'Refactor the greenhouse irrigation controller in src/greenhouse.ts; verify with npm test.',
      existingTasks: [],
      goalObjective: goal().objective,
    },
    cfg,
  )
  assert.equal(unanchored.anchor, false)
})

test('similarity is language tolerant', () => {
  const a = '实现账单仪表盘的 CSV 导出功能，包含测试'
  const b = '实现账单仪表盘的 CSV 导出功能并补充测试'
  assert.ok(similarity(a, b) > 0.8)
  assert.ok(similarity(a, 'unrelated database migration for the greenhouse') < 0.3)
})

test('tracesToGoal anchors on the objective', () => {
  const objective = 'Ship the billing dashboard with verified CSV export'
  assert.equal(tracesToGoal('Implement billing dashboard CSV export', objective), true)
  assert.equal(tracesToGoal('实现账单仪表盘的导出', '实现账单仪表盘并完成验证'), true)
  assert.equal(tracesToGoal('water the plants', objective), false)
})

test('snapshotSwarm derives roster and board counts', () => {
  const state = board({
    teammates: [
      { name: 'a', status: 'running' },
      { name: 'b', status: 'inactive' },
      { name: 'c', status: 'provisioning' },
      { name: 'd', status: 'failed' },
    ],
    tasks: [
      task('task-1'),
      task('task-2', { status: 'in_progress', ready: false, ownerName: 'a' }),
      task('task-3', { status: 'completed', ready: false }),
      task('task-4', { ready: false, blockedBy: ['task-2'] }),
    ],
    goal: goal(),
  })
  assert.equal(state.counts.teammates, 3)
  assert.equal(state.counts.failed, 1)
  assert.equal(state.counts.running, 1)
  assert.equal(state.counts.provisioning, 1)
  assert.equal(state.counts.idle, 1)
  assert.equal(state.counts.working, 2)
  assert.equal(state.counts.headcount, 3)
  assert.equal(state.counts.underFloor, true)
  assert.equal(state.counts.underTarget, true)
  assert.equal(state.tasks.readyUnowned.length, 1)
  assert.equal(state.tasks.inProgress.length, 1)
  assert.equal(state.tasks.open.length, 3, 'blocked pending work still counts as open')
  assert.equal(state.goalActive, true)
  assert.equal(isGoverned(state, cfg), true)
  assert.equal(isGoverned(board({ goal: goal({ phase: 'complete' }) }), cfg), false)
})

test('planDispatch pairs idle members with ready tasks only', () => {
  const state = board({
    teammates: [
      { name: 'a', status: 'running' },
      { name: 'b', status: 'inactive' },
      { name: 'c', status: 'inactive' },
    ],
    tasks: [task('task-1'), task('task-2', { ready: false })],
    goal: goal(),
  })
  const plans = planDispatch(state, cfg)
  assert.equal(plans.length, 1)
  assert.equal(plans[0].member.name, 'b')
  assert.equal(plans[0].task.id, 'task-1')
})

test('planSpawn never exceeds target, ceiling, turn budget, or ready work', () => {
  const under = board({
    teammates: [{ name: 'a', status: 'inactive' }],
    tasks: [task('task-1'), task('task-2')],
    goal: goal(),
  })
  const plan = planSpawn(under, cfg, { spawnsUsed: 0 })
  assert.equal(plan.length, 2, 'only two ready tasks exist')

  const full = board({
    teammates: Array.from({ length: 5 }, (_, index) => ({ name: `w${index}`, status: 'running' })),
    tasks: [task('task-1'), task('task-2')],
    goal: goal(),
  })
  assert.equal(planSpawn(full, cfg, { spawnsUsed: 0 }).length, 0)

  const budget = planSpawn(under, cfg, { spawnsUsed: cfg.maxSpawnsPerTurn })
  assert.equal(budget.length, 0)
})

test('teammateName is kebab-case, unique, and CJK-safe', () => {
  assert.equal(teammateName('Implement CSV export', []), 'implement-csv-export')
  assert.equal(teammateName('Implement CSV export', ['implement-csv-export']), 'implement-csv-export-2')
  assert.equal(teammateName('实现账单仪表盘', []), 'worker')
  assert.equal(teammateName('', []), 'worker')
})

test('brief shows the live roster, board, and a governor directive', () => {
  const under = board({
    teammates: [{ name: 'a', status: 'running' }],
    tasks: [task('task-1')],
    goal: goal(),
  })
  const text = buildBrief(under, cfg)
  assert.match(text, /SWARM BRIEF/)
  assert.match(text, /GOAL ACTIVE/)
  assert.match(text, /ROSTER: 1\/5 teammates/)
  assert.match(text, /UNDER-FILLED/)
  assert.match(text, /CONTRACT:/)

  const saturated = board({
    teammates: Array.from({ length: 5 }, (_, index) => ({ name: `w${index}`, status: 'running' })),
    tasks: [task('task-1', { status: 'in_progress', ready: false, ownerName: 'w0' })],
    goal: goal(),
  })
  assert.match(buildBrief(saturated, cfg), /SATURATED/)

  assert.equal(buildBrief(board(), cfg), '', 'no goal means no prompt injection at all')
  assert.match(buildBrief(board({ goal: goal({ phase: 'complete' }) }), cfg), /not being enforced/)
})

test('governor is passive without a goal unless onlyWithGoal is disabled', () => {
  const noGoal = board({ teammates: [{ name: 'a', status: 'running' }] })
  assert.equal(isGoverned(noGoal, cfg), false)
  assert.equal(buildBrief(noGoal, cfg), '')
  const always = normalizeConfig({ onlyWithGoal: false })
  assert.equal(isGoverned(noGoal, always), true)
})

test('enforcementGap only re-opens a turn for a real deficit', () => {
  // Below the floor: always steer.
  const short = board({ teammates: [{ name: 'a', status: 'running' }], tasks: [task('task-1')], goal: goal() })
  assert.deepEqual(enforcementGap(short, cfg), { needed: true, countShort: true, kickstart: false })

  // 5/5 staffed, one idle slot next to teammate-owned in-progress work: no steer.
  const transient = board({
    teammates: [
      { name: 'a', status: 'running' },
      { name: 'b', status: 'running' },
      { name: 'c', status: 'running' },
      { name: 'd', status: 'running' },
      { name: 'e', status: 'inactive' },
    ],
    tasks: [task('task-1', { status: 'in_progress', ready: false, ownerName: 'a' })],
    goal: goal(),
  })
  assert.equal(enforcementGap(transient, cfg).needed, false)

  // Staffed to target but board empty at kick-off: steer to decompose.
  const emptyBoard = board({
    teammates: Array.from({ length: 5 }, (_, index) => ({ name: `w${index}`, status: 'inactive' })),
    tasks: [],
    goal: goal(),
  })
  const gap = enforcementGap(emptyBoard, cfg)
  assert.equal(gap.needed, true)
  assert.equal(gap.countShort, false)
  assert.equal(gap.kickstart, true)

  // Same shape late in the goal (work already completed): brief nudges, no steer.
  const lateIdle = board({
    teammates: Array.from({ length: 5 }, (_, index) => ({ name: `w${index}`, status: 'inactive' })),
    tasks: [task('task-1', { status: 'completed', ready: false })],
    goal: goal(),
  })
  assert.equal(enforcementGap(lateIdle, cfg).needed, false)

  // Inactive goal: never enforce.
  assert.equal(enforcementGap(board({ goal: goal({ phase: 'complete' }) }), cfg).needed, false)

  // onlyWithGoal disabled: enforce even without a goal.
  const always = normalizeConfig({ onlyWithGoal: false })
  const noGoal = board({ teammates: [{ name: 'a', status: 'running' }] })
  assert.equal(enforcementGap(noGoal, always).needed, true)
})

test('completion gate blocks premature goal completion', () => {
  const openWork = board({ tasks: [task('task-1')], goal: goal() })
  const blocked = completionDecision(openWork, cfg)
  assert.equal(blocked.allow, false)
  assert.match(blocked.reason, /still open/)

  const running = board({
    teammates: [{ name: 'a', status: 'running' }],
    tasks: [],
    goal: goal(),
  })
  const blocked2 = completionDecision(running, cfg)
  assert.equal(blocked2.allow, false)
  assert.match(blocked2.reason, /still running/)

  const done = board({ tasks: [task('task-1', { status: 'completed' })], goal: goal() })
  assert.equal(completionDecision(done, cfg).allow, true)

  assert.equal(completionDecision(openWork, normalizeConfig({ completionGate: false })).allow, true)
})

test('steer text and spawn/dispatch prompts carry the goal and the task', () => {
  const state = board({ teammates: [{ name: 'a', status: 'inactive' }], tasks: [task('task-1')], goal: goal() })
  const steer = buildSteerText(state, cfg)
  assert.match(steer, /TURN-CLOSE BLOCKED/)
  assert.match(steer, /GOAL LOCK/)
  assert.match(steer, /Raise the swarm to at least 5/)

  const prompt = buildSpawnPrompt({ goal: goal(), task: task('task-1'), name: 'worker' })
  assert.match(prompt, /ACTIVE GOAL/)
  assert.match(prompt, /task-1/)
  assert.match(prompt, /team_task_update/)
  assert.match(prompt, /complete/)

  const dispatch = buildDispatchMessage({ task: task('task-1'), member: { name: 'a' } })
  assert.match(dispatch, /task-1/)
  assert.match(dispatch, /claim/)

  assert.match(steerSummary(state), /below floor/)
})
