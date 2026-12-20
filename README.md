---
description: "Keep five working teammates alive for the whole long task: per-step swarm brief, board-driven dispatch and top-up, turn-close steering, and a quality gate against filler work."
kind: "package-bundle"
---

# dsh-swarm-governor · Swarm Governor

English | [中文](README.zh.md)

> **0.2.0 · DSH 0.3.x adapter**: Agent Teams no longer keeps a membership table — a team is a rooted subagent tree plus a shared task board. This release rewrites the access layer accordingly: members are the Lead's direct `ctx.subagents` children, top-up uses `startActivation`, dispatch/completion use `createTask / listTasks / updateTask`, and the removed `spawn_teammate` tool is replaced by the `subagent` tool. An active goal now enables Team mode for the Lead automatically (`autoEnableTeam`), so no manual toggle is needed. Behaviour below is unchanged; read old API names with that mapping.

`dsh-swarm-governor` is a DeepSeek Harness (DSH) Host plugin for **Agent Teams** long tasks. As soon as the session has an active goal, it keeps a swarm of five teammates (eight at most) working through every model step: the Lead always sees the live team state, real ready tasks on the shared task board always have an owner, and a turn cannot quietly close below the configured floor.

It is not a UI plugin: there is no page, panel, or settings screen. Everything happens on the Host side and is configured from the profile's `cordis.patch.yml`.

## Install

Repository: <https://github.com/MonthZifang/dsh-swarm-governor>

From the DSH Plugins page, or through the agent's `plugin_manager` `install_bundle`:

| Situation | target |
|---|---|
| GitHub reachable | `github:MonthZifang/dsh-swarm-governor` |
| github.com blocked/timing out (this host) | `https://codeload.github.com/MonthZifang/dsh-swarm-governor/tar.gz/refs/tags/v0.3.0` |

Reload the page afterwards: the Session panel gains a Swarm governor section and the bundle page gains its config block. To upgrade, install the next tag.

## At a Glance

- **Use case**: a long, parallelizable task (an active goal) in a session with Agent Teams enabled.
- **Default size**: five teammates working continuously (Lead excluded), hard floor 5, hard ceiling 8.
- **Every step**: a live "swarm brief" is injected into the Lead's prompt — goal, headcount, board counts, ready/busy/idle lists, and the governor directive.
- **Every turn**: ready tasks are dispatched to idle members; teammates are spawned when the swarm is short and real work exists; if the swarm is still below the floor, the turn is steered back open.
- **Tool gates**: tasks without a deliverable, acceptance criteria, or a goal link are rejected, as are duplicates; `spawn_teammate` is blocked at the ceiling and for duplicate roles; `update_goal` `complete` is refused while board work remains.
- **No goal = fully silent**: no brief, no dispatch, no spawn, no steer, and no tool denials; ordinary short sessions are untouched.
- **UI**: one Session-panel section and a configuration block on the bundle's Plugins page; observe through the team roster, the shared task board, and `[swarm-governor]` logs.
- **UI**: a Session-panel section with live status, quick controls and goal start/pause/complete, plus a configuration block on the bundle's Plugins page.

### What it does / what it does not do

| Does | Does not |
|---|---|
| Maintain the configured headcount while a goal is active | Create goals or rewrite the goal objective |
| Dispatch real ready board tasks to idle members | Decide task priority or the final answer for the Lead |
| Auto-spawn with the real task as the initial prompt | Invent filler tasks to reach the headcount |
| Steer a turn back open when below the floor | Re-open without limit (bounded by `maxSteersPerTurn`) |
| Reject filler tasks and premature completion | Delete tasks or merge teammate results |
| Recompute the brief every step, surviving compaction | Ship UI or change global subagent/Workflow settings |
| Show live headcount/board/goal in the Session panel with config and "start a goal" | Replace the Plugins page's own switch and uninstall |

## Interface

The bundle's Client half (`client.js`) adds two surfaces:

- **Session panel → Swarm governor**: a section in the right-hand Session panel shows live headcount (running / starting / idle), board counts, and the goal with its round counter. Its **"Enable for this Session"** switch applies only to the current Session, persists in the profile's storage domain across reloads, and is independent for every Session. The section also lets you change the shared target/floor/ceiling and save, and **start a goal** (default cap 20 rounds). A created goal is active + armed immediately, so the governor starts topping the swarm up at once; it stops when the goal completes or the round cap is reached. Pause and "Complete goal" are offered while a goal is active.
- **Plugin page config**: Plugins → `dsh-swarm-governor` shows a configuration block with the **default on for Sessions without their own switch** setting, mode (enforce / advise / dry run), target/floor/ceiling, auto top-up, auto dispatch, auto-enable Team mode, goal-only governing, and the task quality gate. Saving reloads the Host plugin with the new configuration; an explicit per-Session switch always wins over this default.

**Stale-task release**: a settled child leaves its in-progress task owned by a dead session, blocking everything downstream. The governor reassigns such tasks back to pending so the board flows again.

**Force headcount** (`forceHeadcount`, on by default): below the floor it spawns self-directed helpers even with no ready task — they claim ready work first, otherwise verify/integrate recent output or add one real task. At most one batch a minute, three per batch, and **20 helpers per goal** (`maxHelpersPerGoal`). The child catalog is cached for 20 s (`memberCacheMs`) so hundreds of settled children never stall the panel.

**Heartbeat**: every 15 s (`tickMs`) the governor re-checks each attached Lead and tops the swarm up on an active goal, without waiting for an event; Sessions without a goal are skipped after one cheap check.

**Bootstrap**: with an active goal, no open board task (a board of finished work counts as empty), and a swarm below target, the governor creates one "decompose the goal into board tasks" task and immediately staffs it with a subagent (once per goal); after that it keeps topping up from the real board tasks.

The data channel is four Host routes (the panel always calls them as absolute paths with a leading `/api`; a relative path does not match the exact route and the Host answers 404): `GET /api/swarm-governor/status?session=<id>`, `POST /api/swarm-governor/config`, `POST /api/swarm-governor/goal`, and `POST /api/swarm-governor/session` (`{ session, enabled }`, toggling one Session). The panel refreshes every five seconds, and immediately after any action or error; reload the page after changing `client.js` (browser bundles are served with an `immutable` cache keyed by the composed rev, so an old URL never returns new bytes — when a script change seems ignored, run `node --test test/loaded.test.mjs` to see the rev and bundle the Host serves, then restart the Host). Per-Session switches live in the `swarm_governor_sessions` storage domain, separate from global parameters and preserved across plugin reloads.

## What It Solves (the 5 requirements)

| # | Requirement | Without the governor | What the governor does |
|---|---|---|---|
| 1 | Visible team state every turn | The Lead does not know the headcount, who is idle, or what is left on the board, and keeps working alone from memory | A per-step "swarm brief" is recomputed and injected into the Lead's prompt: GOAL, ROSTER, BOARD, READY/BUSY/IDLE, and the current directive |
| 2 | Headcount must not fall below five | Teammates finish or go idle over the long task and the Lead silently becomes a solo agent | At turn close it checks headcount and working slots: dispatch first, then spawn; if still below `minAgents`, `agent.steer` puts the deficit and required actions back into that turn |
| 3 | Do not lose the long-term goal | Compaction and many turns let the objective fade; teammates start doing something else | Live state is re-read from the Team and goal services every step; the brief carries a GOAL LOCK and both the steer and spawn prompts restate the objective |
| 4 | Controllable swarm size | Either one helper is delegated to, or agents are spawned out of control | `targetAgents` / `minAgents` / `maxAgents` control target, floor, and ceiling; spawn also has a per-turn budget, timeout, and cooldown |
| 5 | Real work only, no padding | Empty tasks such as "write a script" are created just to hit the headcount | A quality gate on `team_task_create` and `spawn_teammate`; every auto-spawn must consume a real ready board task |

## How It Works

```
                    ┌─ every step: brief injected into the Lead prompt (read-only, not chat)
  active goal ──▶ governor ─┼─ events / turn close: dispatch to idle members → spawn top-up
                    ├─ turn about to close below the floor: steer the turn back open
                    └─ tool calls: quality gate / ceiling / completion gate (deny only in enforce)
```

All counts and statuses (members, task board, goal) are read **live** from the Agent Teams and goal services on every step; nothing is cached in the conversation. The goal therefore cannot be lost to compaction — the brief is recomputed each time.

### 1) Per-step brief (`brief`)

- A dynamic system prompt context (named `swarm-governor:brief`) is registered on the Lead's session, recomputed for every model step; it does not occupy the conversation transcript.
- It contains:
  - a `GOAL ACTIVE` line: objective text, goal id, round counter;
  - `ROSTER`: `5/5 teammates (floor 5, ceiling 8) | running 4 | provisioning 1 | idle 0 | failed 0`;
  - `BOARD`: ready-unowned / in-progress / pending / completed counts;
  - `READY` / `BUSY` / `IDLE`: concrete tasks and member names;
  - `GOVERNOR`: the current directive (UNDER-FILLED, SATURATED, ready tasks unassigned, idle members, and so on);
  - `CONTRACT`: every task needs a deliverable, acceptance criteria, and a goal anchor; never pad the roster.
- If a goal exists but its phase is not `active`, the brief still lists the goal, roster, and board, but its GOVERNOR line states that the goal is not being enforced: no dispatch, spawn, or steer happens then. **With no goal at all, nothing is injected**.
- Injection is controlled by `brief`, not by `mode`; only the Lead sees the brief, teammates do not.

### 2) Auto-dispatch (`autoDispatch`)

- Triggers: the Lead's turn is about to close (`agent/turn-stopping`), the Lead receives a new message (`agent/inbox/inserted`), a teammate becomes idle (`agent/status` = idle), and a goal change (`goal/changed`).
- Selection: `pending` tasks that are `ready` and have no owner, paired with idle teammates, one task per member.
- Action: first reassign the task owner to that member, then `send_message` a dispatch description (task id, subject, description, write scopes, current revision, and the claim → work → verify → complete → report steps).
- Pacing: autonomous checks are at least `cooldownMs` apart; each check performs at most `maxActionsPerCheck` actions; tasks already in progress or already owned are never stolen.

### 3) Auto-spawn (`autoSpawn`)

- Conditions (all must hold): headcount below `targetAgents`, ready unowned tasks exist on the board, headcount below `maxAgents`, the turn's spawn budget is not exhausted, and the provider is usable.
- **Every spawn consumes one real ready board task**: the task id, subject, description, and write scopes go into the teammate's initial prompt, together with the protocol "claim first, do the work, self-check against the acceptance criteria, report to the Lead, then complete". The teammate name is derived from the task subject (kebab-case, with a numeric suffix if needed).
- If the task is still unowned after a successful spawn, it is assigned to the new member so that the board matches reality.
- Limits: at most `maxSpawnsPerTurn` per turn, `spawnTimeoutMs` per spawn, configurable `provider`/`context`; failures are logged and stop the rest of that batch.
- **No ready task, no spawn**: the brief and steer tell the Lead to decompose the goal into concrete tasks; the governor never invents filler work.

### 4) Turn-close steering (`agent.steer`)

- When the Lead's turn is about to close and the swarm still has a real deficit, a notice is appended and the turn is re-opened — only two hard reasons:
  - headcount is below `minAgents` (the hard floor); or
  - kick-off idling: below target with no open task, no ready task, and nothing completed yet (the goal still needs decomposing).
- An idle slot next to teammate-owned in-progress work is normal mid-flight: the brief nudges, and no hard steer is used to manufacture filler work.
- The steer text includes the deficit, ROSTER/BOARD, the READY task list, the actions required before the turn may end (spawn, dispatch, decompose the goal), and a restatement of the goal lock.
- A single turn is steered at most `maxSteersPerTurn` times (default 2) and is not re-opened afterwards. It is a bounded safeguard, not an absolute force — the Lead still decides when the turn ends.

### 5) Task quality gate (`qualityGate` + `minSubstance`)

- Applies to `team_task_create` and `spawn_teammate`. Checks:
  - **substance**: CJK characters plus Latin words longer than one character; below `minSubstance` is too thin;
  - **filler subject**: subjects such as `task`, `todo`, "写个脚本", "做一下" are filler;
  - **acceptance**: the text must describe a verification/test/deliverable/metric;
  - **goal link**: shared, traceable content with the active goal objective;
  - **concrete deliverable**: declared `write_scopes`, or a file path/extension/directory/artifact type in the text;
  - **duplicate**: similarity to an open board task above the threshold means near-duplicate.
- Three levels: `strict` denies with the missing items and rewrite guidance; `warn` only logs the warning and allows; `off` skips the quality checks.
- `spawn_teammate` has two additional hard checks (not disabled by `qualityGate: off`): at `maxAgents` it denies and suggests reusing an idle member; a near-identical member charter is denied as a duplicate role.
- All of these denials happen **only in `mode: enforce` while the session is governed**; in `advise` and `dry-run` the governor only logs what it would have denied.

### 6) Completion gate (`completionGate`)

- Targets only the Lead's `update_goal` `complete`, when `completionGate: true`:
  - `pending` or `in_progress` tasks remain on the board → denied, with sample tasks;
  - any `running` or `provisioning` teammate remains → denied, with member names;
  - when both are clear, the completion is allowed.
- It only blocks premature completion; it never completes the goal or ends teammates for the Lead.

## Configuration

Every key is optional. Complete list with defaults:

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | **Default for Sessions without an explicit switch**; when `false` those Sessions stay silent, while Sessions explicitly enabled in the panel still run. |
| `mode` | `enforce` | `enforce` = act (brief + dispatch + spawn + steer + tool gates); `advise` = brief only, never spawn/dispatch/steer and never denies tools; `dry-run` = no actions and no denials, only logs observations. |
| `targetAgents` | `5` | Desired teammate headcount. |
| `minAgents` | `5` | Hard floor; the Lead's turn cannot close below it (re-opened via steer, bounded by `maxSteersPerTurn`). |
| `maxAgents` | `8` | Hard ceiling; never spawn beyond it. |
| `includeLead` | `false` | Count the Lead itself in the headcount. |
| `countProvisioning` | `true` | Members still provisioning count toward the headcount. |
| `onlyWithGoal` | `true` | Only govern while a goal is `active`. |
| `autoSpawn` | `true` | The governor may spawn teammates itself. |
| `autoDispatch` | `true` | The governor may assign ready board tasks to idle teammates. |
| `brief` | `true` | Inject the per-step swarm brief. |
| `maxSpawnsPerTurn` | `4` | Spawn budget per Lead turn. |
| `maxSteersPerTurn` | `2` | How many times one turn may be re-opened to fix the floor. |
| `maxActionsPerCheck` | `3` | Dispatch/spawn actions per check. |
| `cooldownMs` | `1500` | Minimum gap between autonomous checks (ms). |
| `spawnTimeoutMs` | `8000` | Per-spawn timeout (ms). |
| `provider` | `spawn` | Subagent provider used for auto-spawn. |
| `context` | `fresh` | Spawn context: `fresh` or `fork`. |
| `qualityGate` | `strict` | Task/teammate quality gate: `strict` \| `warn` \| `off`. |
| `minSubstance` | `24` | Minimum task substance units (CJK chars + Latin words). |
| `completionGate` | `true` | Block `update_goal` `complete` while board work remains. |

Notes:

- Invalid values fall back to the default; out-of-range numbers are clamped, and `minAgents ≤ targetAgents ≤ maxAgents` is enforced automatically (for example, raising `targetAgents` above `maxAgents` also raises `maxAgents`). Unknown keys are ignored.
- Behaviour by `mode`:

| Capability | `enforce` | `advise` | `dry-run` |
|---|---|---|---|
| Per-step brief (when a goal exists) | injected | injected | injected (still controlled by `brief`) |
| Auto-dispatch / spawn / steer | yes | no | no |
| Quality / ceiling / completion gates | deny with reason | log `would deny` only | log `would deny` only |
| Per-turn observation log | when actions happen | none | turn-close state snapshot |

## Install & Enable

This bundle is already installed in the current profile by the Lead (the `swarm-governor` row comes from the bundle's own `cordis.patch.yml`). Nothing else is needed to enable it; there is **no Web UI or settings page**, so configuration and disabling happen in the profile's `cordis.patch.yml`.

### Prerequisites

- The DSH **Agent Teams** experimental bundle is enabled (it provides team members, the shared task board, and `spawn_teammate` / `team_task_create` / `send_message`); without those services the plugin does nothing.
- Sessions use the same profile; the plugin only governs teams inside this profile.

### Changing configuration

Override the same row id `swarm-governor` in the profile's own patch layer (`~/.dsh/profiles/<profile>/cordis.patch.yml`). The profile layer is applied later and wins over the bundle layer:

```yaml
- id: swarm-governor
  config:
    minAgents: 5
    targetAgents: 5
    maxAgents: 8
    mode: enforce
```

Common adjustments:

- Spend less quota: `targetAgents: 3`, `minAgents: 3`;
- Observe without acting: `mode: advise`;
- Log-only diagnostics: `mode: dry-run`;
- The quality gate feels too strict: `qualityGate: warn`, or lower `minSubstance`;
- Govern even without a goal (not recommended): `onlyWithGoal: false` (no brief is injected without a goal, but dispatch, spawn, and turn-close steering still apply).

After saving, let DSH reload the profile (or start a new session) for the new values to apply. Do not edit the bundle's own `cordis.patch.yml`: those are defaults and may be replaced on update.

### Disabling

- **Single Session**: turn off **Enable for this Session** in that Session's panel — only that Session is affected. Completing, pausing, or clearing the goal also makes it silent; you can set `mode: advise` temporarily to keep only the brief.
- **Default-off for unconfigured Sessions**: set `enabled: false` in the profile configuration; Sessions with their own enabled switch are unaffected.
- **Remove from the profile**: use `plugin_manager` `set_plugin` or `set_bundle` with id `swarm-governor` and disable it; or remove the bundle from the profile layer in the usual way.

## Usage Flow

1. **Create a goal**: call `create_goal` and put the verifiable end state in the objective.
   ```text
   create_goal({ objective: "Finish the 12 v2 API migration guides under docs/ and pass link checks and example builds", max_goal_rounds: 60 })
   ```
2. **State the long task**: tell the Lead this is a long, parallelizable task and should be decomposed into board tasks by milestone.
3. **Write concrete tasks**: the Lead (or the user) puts tasks on the shared task board with `team_task_create`. Each task needs a deliverable, acceptance criteria, a goal anchor, and a write scope, or the quality gate rejects it.
   - Bad: `{"subject": "write a script", "description": "just write something"}`
   - Good: `{"subject": "Update docs/migrate/auth.md to the v2 API", "description": "Rewrite the auth chapter per docs/migrate/_template.md, covering token refresh and error codes; acceptance: all examples pass pnpm test:docs, link check reports 0 broken links; goal: complete the v2 migration guides.", "write_scopes": ["docs/migrate/auth.md"]}`
4. **Let it run**: the governor dispatches ready tasks to idle members, tops up the swarm, and emits the brief every step; you review results, adjust priorities, and add tasks.
5. **When no executable task exists**: the brief and steer tell the Lead to decompose the goal; the governor does not invent work. Add concrete tasks to the board and the pipeline resumes.
6. **Wrap up**: after teammates finish and the board is clear, have the Lead call `update_goal` `complete` — the completion gate blocks premature completion. To stop the whole mechanism mid-flight, pause/complete the goal.

## Safety Boundaries & Known Limitations

- **No active goal means zero interference (important)**: when no goal exists the governor injects no brief, dispatches nothing, spawns nothing, steers nothing, and **does not deny any tool call**; when a goal exists but is paused/blocked/complete (not active) it likewise dispatches nothing, spawns nothing, steers nothing, and denies no tool call, and the brief only lists the goal, roster, and board with a note that the goal is not being enforced. Normal Agent Teams behaviour in short sessions is untouched. The only exception is explicitly setting `onlyWithGoal: false` (govern even without a goal; no brief without a goal, but dispatch, spawn, and steering apply; not recommended for ordinary sessions).
- **Tool gates deny only in `enforce` while governed**: `advise` and `dry-run` never deny a tool call; they only write `would deny ...` to the log. Switching to a read-only mode therefore cannot break an existing workflow.
- **Agent Teams required**: the plugin depends on the `agents`, `agentTeams`, and `systemPrompt` services; without team capability it has no effect.
- **Never invents work to pad the roster**: every auto-spawn consumes a real ready board task; with no ready task it prefers being short and asks the Lead (via brief/steer) to decompose the goal.
- **Steering is bounded**: at most `maxSteersPerTurn` re-opens per turn; after the budget a turn may close short. It reduces premature turn closure but does not guarantee a full swarm 100% of the time.
- **Hard size bounds**: spawn never exceeds `maxAgents`; configuration values are clamped to safe ranges; the floor/target/ceiling relationship is maintained automatically.
- **Every teammate spends model quota**: five parallel teammates by default materially increase tokens and cost; lower `targetAgents`/`minAgents`, or use `mode: advise` to observe only.
- **The quality gate is heuristic**: it judges by substance, keywords, and similarity, so it can reject a short-but-valid task or let through a plausible-looking but useless one. Start with `warn`, tune `minSubstance`, or use `off` (the completion gate may still block premature completion).
- **Does not take over Lead decisions**: it neither creates/deletes tasks, writes tasks for the Lead, merges teammate results, nor changes global subagent or Workflow behaviour; the final answer and priorities stay with the Lead.
- **Lead sessions only**: teammates receive no brief and are never steered; there is no cross-session state and the plugin persists no team data itself (state comes from the Agent Teams services).
- **Small UI surface**: one Session-panel section and one Plugins-page config block — no route or full-screen page; the team roster, task board, and `[swarm-governor]` logs stay the debugging surface.
- **Configuration needs a reload**: after editing the profile patch, reload the profile or start a new session; the plugin offers no hot-reload UI.
- **Auto-spawn needs a usable provider**: defaults are `provider: spawn`, `context: fresh`; an unavailable provider or a spawn timeout is logged and stops the batch — there are no unlimited retries.

## How to Verify

### 1) Baseline with no goal (zero interference)

- Start a session without creating a goal: the roster contains only the Lead, the board is empty, the Lead's prompt has no swarm brief, ordinary `team_task_create` calls are not rejected, and no `[swarm-governor]` dispatch/spawn lines appear in the log.

### 2) Active goal + task board (core path)

- After creating a goal, look for `governor attached to Lead ...` and `active: mode=enforce target=5 floor=5 ceiling=8 ...` in the log.
- Create five or more concrete tasks with `team_task_create` and wait for an event (new message, turn close, or idle teammate):
  - `list_agents` should show five teammates (moving from `provisioning` to `running`);
  - ready tasks on the shared board become owned and `in_progress` grows;
  - the Lead's next brief shows `ROSTER` `5/5` and a `BOARD` line matching the board.
- Watch two consecutive turns: five members should stay at work each turn (Lead excluded).

### 3) Turn-close steering

- Temporarily raise `minAgents` (for example to 7), or end/fail some teammates: if the swarm is still short at turn close, a `[swarm-governor] TURN-CLOSE BLOCKED ...` notice is appended and the turn is re-opened; it happens at most `maxSteersPerTurn` times per turn.

### 4) Quality gate

With `enforce` and an active goal, have the Lead try:

- `team_task_create` with "write a script / just do something" → rejected, with missing substance, acceptance criteria, goal link, and concrete deliverable in the reason;
- a task nearly identical to an open one → rejected as a near-duplicate;
- `spawn_teammate` beyond `maxAgents` → rejected (`SWARM_CEILING`) with a hint to reuse idle members;
- a role near-identical to an existing member → rejected (`DUPLICATE_TEAMMATE`).

### 5) Completion gate

- With a `pending`/`in_progress` task on the board, have the Lead call `update_goal` `complete` → rejected (`GOAL_COMPLETION_GATE`) with the open tasks in the reason.
- After the tasks finish and teammates stop, `complete` → allowed.

### 6) Disabling

- With `mode: advise`: the brief remains, but there is no auto-dispatch/spawn/steer and no tool denial;
- With `enabled: false` after a reload: unconfigured Sessions no longer receive briefs, dispatch, spawn, steer, or gates;
- Per Session: turning off that Session's switch silences it immediately while other Sessions keep their own state; completing/pausing/clearing a goal also returns it to silent.
