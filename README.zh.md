---
description: "长任务期间维持 5 名成员持续工作：每步注入蜂群简报、按共享任务板自动派发与补员、拦截低于下限的回合，并拒绝凑数任务。"
kind: "package-bundle"
---

# dsh-swarm-governor · DSH 蜂群调度器

[English](README.md) | 中文

> **0.2.0 · DSH 0.3.x 适配**：0.3 起 Agent Teams 不再有成员表，而是「以会话根为 Lead 的子智能体树 + 共享任务板」。本版接入层据此重写：成员 = `ctx.subagents` 的直接子智能体，补员走 `startActivation`，派活/收尾走 `createTask / listTasks / updateTask`；旧文档里的 `spawn_teammate` 已不存在，等价物是 `subagent` 工具。goal 进入 active 时会自动为 Lead 打开 Team 模式（`autoEnableTeam`），因此不再需要手动切团队。下文描述的行为不变，旧 API 名称按此对照理解。

`dsh-swarm-governor`（蜂群调度器）是 DeepSeek Harness（DSH）的 Host 插件，面向 **Agent Teams** 的长任务：只要会话里有一个活动 goal，它就在每个模型步骤维持一支默认 5 人、上限 8 人的 teammate 蜂群——让 Lead 始终看得见团队状态，让共享任务板上真实的 ready 任务始终有人执行，并且不允许回合在低于人数下限时悄悄结束。

它不是 UI 插件：没有页面、面板或设置入口。全部行为发生在 Host 侧，由 profile 的 `cordis.patch.yml` 配置。

## 安装

仓库：<https://github.com/MonthZifang/dsh-swarm-governor>

在 DSH 的 Plugins 页，或让 agent 调用 `plugin_manager` 的 `install_bundle`：

| 场景 | target |
|---|---|
| GitHub 可达 | `github:MonthZifang/dsh-swarm-governor` |
| github.com 被墙 / 超时（本机就是这种情况） | `https://codeload.github.com/MonthZifang/dsh-swarm-governor/tar.gz/refs/tags/v0.3.0` |

装好后刷新页面：右侧会话面板出现「蜂群调度」，Plugins 页的 bundle 详情里出现同名配置块。升级就重新 install 新 tag。

## 一分钟看懂

- **适用**：一个多轮、可并行的长任务（有活动 goal）+ 已启用 Agent Teams 的会话。
- **默认规模**：5 名 teammate 持续工作（不含 Lead），硬下限 5、硬上限 8。
- **每步**：向 Lead 注入一份实时「蜂群简报」——goal、人数、任务板计数、ready/busy/idle 列表和治理指令。
- **每回合**：把 ready 任务派给空闲成员；人不够且有真实任务时自动 spawn；仍低于下限就用 `agent.steer` 把回合重新打开。
- **工具门**：拒绝没有交付物、验收标准或目标关联的空任务和重复任务；`spawn_teammate` 超过上限或重复角色会被拒；看板还有工作时不接受 `update_goal` 的 `complete`。
- **没有 goal = 完全静默**：不注入简报、不派发、不补员、不 steer、不拒绝任何工具调用；普通短任务完全不受影响。
- **界面**：右侧会话面板里的「蜂群调度」一节 + Plugins 页的配置块；效果也可以从团队成员列表、共享任务板和日志（前缀 `[swarm-governor]`）观察。

### 它做什么 / 不做什么

| 做 | 不做 |
|---|---|
| 在活动 goal 期间维持配置的成员数 | 不创建 goal、不修改 goal 目标 |
| 把看板上的真实 ready 任务派给空闲成员 | 不替 Lead 决定任务优先级或最终答案 |
| 用真实任务当初始 prompt 自动 spawn | 不会为凑人数创建空任务 |
| 低于下限时 steer 重开回合 | 不无限重开（受 `maxSteersPerTurn` 限制） |
| 质量门拒绝凑数任务，完成门拦住提前完成 | 不删除任务、不合并成员结果 |
| 每步重算简报，抗上下文压缩 | 不改子代理/Workflow 的全局设置 |
| 在右侧会话面板显示实时人数/任务板/目标，并提供配置与「建立目标」入口 | 不替代 Plugins 页本身的开关与卸载 |

## 界面

插件的 Client 半边（`client.js`）提供两个入口：

- **右侧会话面板 · 蜂群调度**：会话右上面板新增一节，显示该会话的实时人数（运行 / 启动中 / 空闲）、任务板计数、目标与轮次；顶部的**「本会话启用调度」**开关只作用于当前会话，打开/关闭互不影响，并保存在 profile 的存储域中（重启后仍然有效）。同节还可修改共享目标/下限/上限并保存，也可以**建立一个目标**（默认上限 20 轮）。目标建立即进入 active + armed，调度器立刻按人数下限补员；目标完成或轮次用尽后自动停止。活动目标期间还提供暂停与「完成目标」。
- **插件页配置**：Plugins → `dsh-swarm-governor`，页面中部出现同名配置块：**新会话默认启用**（未单独设置会话时的默认值）、执行模式（强制 / 仅提醒 / 演练）、目标 / 下限 / 上限、自动补充、自动派发、目标出现时自动开启团队模式、仅目标期间调度、任务质量门。保存后 Host 插件按新配置重载；每会话的顶层启停覆盖优先于这里的默认值。

**僵尸任务释放**：子智能体结束后它名下的「进行中」任务会永远卡住并阻塞后继任务。调度器发现属主已不在存活名单里的任务时，会用 `reassign` 把它退回 pending，让看板重新流动。

**强制补位**（`forceHeadcount`，默认开）：人数低于下限时，即使看板没有可派任务也会 spawn「自己找活干」的帮手——先领 ready 任务，没有就验证/整合现有成果或补一条真实任务。每分钟最多一批、每批最多 3 个，且**每个目标最多 20 个**（`maxHelpersPerGoal`），避免无限刷。子智能体目录带 20 秒缓存（`memberCacheMs`），几百个历史子智能体也不会拖慢状态面板。

**心跳**：每 15 秒检查一次（`tickMs` 可调），有活动目标且人数不足时主动补员，不必等某个事件触发；没有目标的会话只做一次 goal 判空就跳过。

**自举**：目标进入 active、看板没有未完成任务（全部已完成也算空）、人数又低于目标时，调度器会自动建一条「拆解目标并在任务板生成可执行工作项」的任务，并立刻派一个子智能体去做（每个目标只自举一次）；之后按看板上的真实任务持续补员。

数据通道是 Host 注册的四个**绝对路径**路由（面板请求一律带前导 `/api`，相对路径会被 Host 当作不同路径而返回 404）：`GET /api/swarm-governor/status?session=<id>`、`POST /api/swarm-governor/config`、`POST /api/swarm-governor/goal`、`POST /api/swarm-governor/session`（`{ session, enabled }`，单独启停一个会话）。面板每 5 秒刷新一次，任何动作或错误后都会立刻重新拉取；`client.js` 改动后刷新页面即可加载新代码（浏览器按组合包的 rev 走 `immutable` 缓存，旧地址不会返回新字节——改了脚本却没生效时，先跑 `node --test test/loaded.test.mjs` 看 Host 组合出的 rev 与 bundle 是否已更新，再重启 Host）。每个会话的启停覆盖保存在 `swarm_governor_sessions` 存储域里，与全局参数分开，重载插件不会丢失。

## 它解决什么问题（对应 5 条需求）

| # | 需求 | 没有 governor 时 | governor 的做法 |
|---|---|---|---|
| 1 | 每个回合都看清团队状态 | Lead 不知道现在几个人、谁空闲、看板还剩什么，常常凭印象继续单干 | 每个模型步骤重算「蜂群简报」注入 Lead 的提示：GOAL、ROSTER、BOARD、READY/BUSY/IDLE 和当前治理指令 |
| 2 | 成员数不能掉到 5 以下 | 长任务里成员陆续做完或被闲置，Lead 慢慢变成单人作业 | 回合即将结束时检查人数与工作席位：先派发、再补员；仍低于 `minAgents` 就用 `agent.steer` 把缺口和必做动作塞回该回合 |
| 3 | 长任务不能丢目标 | 上下文压缩、多轮之后目标被淡忘，成员开始做别的事 | 每步从 Team 与 goal 服务实时重读状态，简报带 GOAL LOCK；steer 和 spawn prompt 都会复述目标 |
| 4 | 蜂群规模可控 | 要么只派一个帮手，要么失控刷出一堆 agent | `targetAgents` / `minAgents` / `maxAgents` 控制目标、下限和上限；spawn 另有每回合预算、超时和冷却 |
| 5 | 只做真任务、不要凑数 | 为了凑人数创建「写个脚本」这类空任务 | `team_task_create` 与 `spawn_teammate` 质量门；自动 spawn 必须消费一条真实的 ready 看板任务 |

## 工作原理

```
                    ┌─ 每步：brief 注入 Lead 提示（只读，不写入对话）
  活动 goal ──▶ 调度器 ─┼─ 事件 / 回合末：dispatch 空闲成员 → spawn 补员
                    ├─ 回合即将结束且低于下限：steer 重开该回合
                    └─ 工具调用：质量门 / 人数上限 / 完成门（仅 enforce 模式拒绝）
```

所有计数与状态（成员、任务板、goal）都在每一步从 Agent Teams 与 goal 服务**实时读取**，不缓存进对话；因此目标不会因为上下文压缩而「丢失」——简报每次重算。

### 1）每步简报（`brief`）

- 在 Lead 会话上注册一个动态 system prompt context（名称 `swarm-governor:brief`），每个模型步骤重新计算并注入，不占对话记录。
- 内容包含：
  - `GOAL ACTIVE` 行：目标原文、goal id、回合计数；
  - `ROSTER`：`5/5 teammates (floor 5, ceiling 8) | running 4 | provisioning 1 | idle 0 | failed 0`；
  - `BOARD`：ready-unowned / in-progress / pending / completed 计数；
  - `READY` / `BUSY` / `IDLE`：具体任务与成员名单；
  - `GOVERNOR`：当前指令（UNDER-FILLED、SATURATED、有 ready 任务未派、有成员空闲等）；
  - `CONTRACT`：任务必须有交付物、验收标准和目标关联，禁止凑数。
- goal 存在但 phase 不是 `active` 时，简报仍会写出目标、名册和看板，但 GOVERNOR 行会说明「goal 处于某 phase，未被执行」；此时不派发、不补员、不 steer。**没有 goal 时什么都不注入**。
- 是否注入由 `brief` 控制，与 `mode` 无关；只有 Lead 会看到简报，teammate 没有。

### 2）自动派发（`autoDispatch`）

- 触发时机：Lead 的回合即将结束（`agent/turn-stopping`）、Lead 收到新消息（`agent/inbox/inserted`）、某个 teammate 变为空闲（`agent/status` = idle）、goal 变化（`goal/changed`）。
- 选择规则：`pending` 且 `ready` 且没有 owner 的任务 × 空闲 teammate，一人一个。
- 执行动作：先把任务的 owner 重新指派给该成员，再用 `send_message` 发一份派发说明（任务号、主题、描述、write scopes、当前 revision，以及 claim → 做 → 验证 → complete → 汇报的步骤）。
- 频率限制：两次自主检查至少间隔 `cooldownMs`；每次检查最多执行 `maxActionsPerCheck` 个动作；已在执行或已有 owner 的任务不会被抢。

### 3）自动补员（`autoSpawn`）

- 触发条件（同时满足）：人数低于 `targetAgents`、看板上有 ready 未认领任务、人数未到 `maxAgents`、本回合 spawn 预算未用完、provider 可用。
- **每一次 spawn 必须消费一条真实的 ready 看板任务**：任务号、主题、描述和 write scopes 会写进 teammate 的初始 prompt，并附带「先 claim、再干活、按验收标准自检、向 Lead 汇报、最后 complete」的协议。teammate 名字由任务主题生成（kebab-case，必要时加序号）。
- spawn 成功后，如果任务仍无 owner，会把它指派给这个新成员，保证看板与实际执行一致。
- 限制：每回合最多 `maxSpawnsPerTurn` 次、单次 `spawnTimeoutMs` 超时、`provider`/`context` 可配置；失败会记日志并停止该批剩余 spawn。
- **没有 ready 任务时绝不会 spawn**：简报和 steer 会要求 Lead 先把目标拆成具体任务，调度器不发明填充工作。

### 4）回合拦截（`agent.steer`）

- Lead 的回合即将结束时，若仍不达标，就向该回合追加一条 notice 并重新打开它，只有两种硬理由：
  - 人数低于 `minAgents`（硬下限）；或
  - 启动阶段空转：人数未到目标、工作席位不足，且看板既没有任何未完成任务、也还没有完成过任务（需要先拆解目标）。
- 目标推进中「一个空闲席位 + 队友已认领的进行中任务」属于正常现象：简报只做提醒，不会用硬 steer 逼出凑数任务。
- steer 文本包含：缺口数字、ROSTER/BOARD、READY 任务列表、本回合结束前必须完成的动作（补员/派活/拆解目标），以及 GOAL LOCK 复述。
- 每回合最多 steer `maxSteersPerTurn` 次（默认 2）；达到上限后不再重开。所以它是有上限的保障，而不是绝对强制——最终是否结束回合仍由 Lead 决定。

### 5）任务质量门（`qualityGate` + `minSubstance`）

- 作用于 `team_task_create` 和 `spawn_teammate`。判定项：
  - **实质内容**：CJK 字符数 + 长度大于 1 的英文单词数，低于 `minSubstance` 视为内容太少；
  - **占位主题**：`task`、`todo`、`写个脚本`、`做一下` 这类主题直接判为 filler；
  - **验收标准**：文本中要有验收/验证/测试/交付/指标等可检查的表述；
  - **目标关联**：与活动 goal 的目标文字有可追溯的共同内容；
  - **具体交付物**：声明了 `write_scopes`，或文本里出现文件路径/扩展名/目录/产物类型；
  - **重复**：与看板上未完成任务的相似度达到阈值时判为近重复。
- 三档行为：`strict` 直接拒绝并返回缺失项与改写要求；`warn` 只记警告、放行；`off` 跳过质量判定。
- `spawn_teammate` 额外有两条硬检查（不受 `qualityGate: off` 影响）：人数达到 `maxAgents` 时拒绝并提示复用空闲成员；与现有成员描述高度相似时按重复角色拒绝。
- 以上拒绝都**只在 `mode: enforce` 且会话被治理时发生**；`advise` / `dry-run` 只把「本应拒绝」写进日志。

### 6）完成门（`completionGate`）

- 只针对 Lead 的 `update_goal` `complete`，在 `completionGate: true` 时生效：
  - 看板仍有 `pending` 或 `in_progress` 任务 → 拒绝，并列出示例任务；
  - 仍有 `running` 或 `provisioning` 的 teammate → 拒绝，并列出成员名；
  - 以上都清空后放行。
- 它只负责拦住提前完成，不会替 Lead 完成目标或结束队员。

## 配置表

所有键都可选。下面是完整列表与默认值：

| 配置键 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | **未单独设置会话时的默认启用值**；`false` 时这些会话默认静默，但已在右侧面板单独开启的会话仍然有效。 |
| `mode` | `enforce` | `enforce` = 实际执行（简报 + 派发 + 补员 + steer + 工具门）；`advise` = 只注入简报，从不 spawn/派发/steer，也不拒绝工具；`dry-run` = 不动作、不拒绝，只记录观察结果。 |
| `targetAgents` | `5` | 期望的 teammate 人数。 |
| `minAgents` | `5` | 硬下限；Lead 的回合不能低于它结束（通过 steer 重开，受 `maxSteersPerTurn` 限制）。 |
| `maxAgents` | `8` | 硬上限；不会 spawn 超过它。 |
| `includeLead` | `false` | 是否把 Lead 自己算进人数。 |
| `countProvisioning` | `true` | 仍在 provisioning 的成员是否计入人数。 |
| `onlyWithGoal` | `true` | 仅在 goal 为 `active` 时进行治理。 |
| `autoSpawn` | `true` | 允许调度器自己 spawn teammate。 |
| `autoDispatch` | `true` | 允许调度器把 ready 看板任务派给空闲 teammate。 |
| `brief` | `true` | 是否每步注入蜂群简报。 |
| `maxSpawnsPerTurn` | `4` | 每个 Lead 回合的 spawn 预算。 |
| `maxSteersPerTurn` | `2` | 同一回合最多重开（steer）几次来补下限。 |
| `maxActionsPerCheck` | `3` | 每次检查最多执行多少个派发/spawn 动作。 |
| `cooldownMs` | `1500` | 两次自主检查之间的最小间隔（毫秒）。 |
| `spawnTimeoutMs` | `8000` | 单次 spawn 的超时（毫秒）。 |
| `provider` | `spawn` | 自动 spawn 使用的 subagent provider。 |
| `context` | `fresh` | spawn 上下文模式：`fresh` 或 `fork`。 |
| `qualityGate` | `strict` | 任务与 teammate 的质量门：`strict` \| `warn` \| `off`。 |
| `minSubstance` | `24` | 任务内容的最低「实质单位」数（CJK 字符 + 英文单词）。 |
| `completionGate` | `true` | 看板仍有未完成工作时阻止 `update_goal` 的 `complete`。 |

补充说明：

- 取值非法时回退默认值；越界数值会被夹紧，并自动保证 `minAgents ≤ targetAgents ≤ maxAgents`（例如 `targetAgents` 大于 `maxAgents` 时会抬升 `maxAgents`）。未知键被忽略。
- 三个 `mode` 的行为差异：

| 能力 | `enforce` | `advise` | `dry-run` |
|---|---|---|---|
| 每步简报（有 goal 时） | 注入 | 注入 | 注入（仍受 `brief` 控制） |
| 自动派发 / 补员 / steer | 执行 | 不执行 | 不执行 |
| 质量门 / 上限 / 完成门 | 拒绝并返回原因 | 只记 `would deny` 日志 | 只记 `would deny` 日志 |
| 每回合状态记录 | 有动作时记录 | 无 | 回合结束时记录观察结果 |

## 安装与启用

本 bundle 已由 Lead 安装到当前 profile（`swarm-governor` 行来自 bundle 自带的 `cordis.patch.yml`）。安装后不需要再做任何事；配置可以直接在**右侧会话面板**或 **Plugins 页的配置块**里改（最终写回 profile 的 `cordis.patch.yml`），也可以仍然手工编辑该文件。

### 前置条件

- DSH 已启用 **Agent Teams** 实验包（提供团队成员、共享任务板、`spawn_teammate` / `team_task_create` / `send_message` 等服务）；缺少这些服务时插件不会生效。
- 使用同一个 profile 开启会话；插件只作用于本 profile 内的团队。

### 修改配置

在 profile 自己的补丁层（`~/.dsh/profiles/<profile>/cordis.patch.yml`）里用相同 id `swarm-governor` 覆盖配置——profile 层后应用，会覆盖 bundle 层：

```yaml
- id: swarm-governor
  config:
    minAgents: 5
    targetAgents: 5
    maxAgents: 8
    mode: enforce
```

常用调整：

- 想更省额度：`targetAgents: 3`、`minAgents: 3`；
- 想观察但不动作：`mode: advise`；
- 想只记日志做诊断：`mode: dry-run`；
- 觉得质量门太严：`qualityGate: warn` 或调小 `minSubstance`；
- 想不管有没有 goal 都治理（不建议）：`onlyWithGoal: false`（没有 goal 时不会注入简报，但仍会派发、补员和拦截）。

保存后需要让 DSH 重新加载该 profile（或新开会话），新配置才会生效。不要直接改 bundle 目录里的 `cordis.patch.yml`：那是默认值，更新时可能被替换。

### 关闭

- **临时单会话关闭**：在右侧会话面板关闭「本会话启用调度」；只影响当前会话，其他会话不受影响。把 goal 完成、暂停或清除也能让该会话静默；也可以临时设 `mode: advise`，只保留简报。
- **默认禁用所有未单独设置的会话**：在 profile 配置里设 `enabled: false`；已经被单独开启的会话不受影响。
- **从 profile 移除**：用 `plugin_manager` 的 `set_plugin` 或 `set_bundle`，把 id `swarm-governor` 设为禁用；或按 bundle 的常规方式从 profile 层移除。

## 使用流程

1. **建目标**：调用 `create_goal`，把最终可验收的状态写进 objective。
   ```text
   create_goal({ objective: "把 docs/ 下 12 篇迁移指南补齐到 v2 API，并通过链接检查与示例编译", max_goal_rounds: 60 })
   ```
2. **说明长任务**：告诉 Lead 这是一个需要并行推进的长任务，让它按里程碑拆解。
3. **写具体任务**：由 Lead（或用户）用 `team_task_create` 把任务放上共享任务板。每条任务要满足「交付物 + 验收标准 + 目标关联 + write scope」，否则会被质量门拒绝。
   - 差：`{"subject": "写个脚本", "description": "随便写个脚本"}`
   - 好：`{"subject": "更新 docs/migrate/auth.md 到 v2 API", "description": "按 docs/migrate/_template.md 重写 auth 章节，覆盖 token 刷新与错误码；验收：所有示例通过 pnpm test:docs，链接检查 0 断链；目标关联：迁移指南 v2 补齐。", "write_scopes": ["docs/migrate/auth.md"]}`
4. **正常推进**：调度器自动把 ready 任务派给空闲成员、补足人数，并在每步给出简报；你只需要看结果、调整优先级、补任务。
5. **目标没有可执行任务时**：简报和 steer 会要求 Lead 先拆解目标，而不是让调度器造任务；你在看板上补上具体任务即可恢复流水。
6. **收尾**：等成员完成、看板清空后再让 Lead 调用 `update_goal` 的 `complete`——完成门会拦住提前完成。需要中途停住整个机制时，把 goal 暂停/完成即可。

## 安全边界与已知限制

- **没有活动 goal 就零打扰（重要）**：goal 不存在时，调度器不注入任何简报、不派发、不补员、不 steer，也**不拒绝任何工具调用**；goal 存在但处于 paused/blocked/complete 等非 active 状态时，同样不派发、不补员、不 steer、不拒绝工具调用，简报只会列出目标、名册和看板并说明「未被执行」。普通短会话的 Agent Teams 行为完全不变。唯一例外是显式设置 `onlyWithGoal: false`（此时没有 goal 也会治理，但没有 goal 时不会注入简报；不建议在普通会话用）。
- **工具门只在 `enforce` 且被治理时拒绝**：`advise` 与 `dry-run` 永远不拒绝工具调用，只在日志里写 `would deny ...`；所以切到只读模式不会破坏现有工作流。
- **需要 Agent Teams 实验包**：插件依赖 `agents`、`agentTeams`、`systemPrompt` 服务；未启用团队能力时插件不会产生任何效果。
- **不会为凑数创建任务**：自动 spawn 必须消费真实的 ready 看板任务；没有 ready 任务时宁可少人，并通过简报/steer 让 Lead 拆解目标。
- **steer 有上限**：每回合最多 `maxSteersPerTurn` 次重开，达到上限后回合可以带着缺口结束；它降低「提前收工」的概率，但不是 100% 强制满编。
- **人数有硬边界**：spawn 不超过 `maxAgents`；配置值会被夹紧到安全区间；floor/target/ceiling 的关系自动维持。
- **每个 teammate 都消耗模型额度**：默认 5 人并行会显著增加 token 与费用；可用 `targetAgents`/`minAgents` 调低，或 `mode: advise` 只观察。
- **质量门是启发式**：按内容长度、关键词、相似度判定，可能误拒（很短但合理的任务）或漏放（写得像样但无价值）；建议先用 `warn` 观察，必要时调 `minSubstance` 或 `off`（此时完成门仍可能拦住提前完成）。
- **不接管 Lead 决策**：不创建/删除任务、不代写任务、不合并成员结果、不修改子代理或 Workflow 的全局行为；最终答案和优先级仍由 Lead 决定。
- **只作用于 Lead 会话**：teammate 不会收到简报，也不会被 steer；没有跨会话状态，插件自身不持久化团队数据（状态来自 Agent Teams 服务）。
- **界面很小**：只有右侧会话面板的一节和插件页的一块配置，没有独立路由或全屏页面；排查入口仍是团队成员列表、共享任务板和 `[swarm-governor]` 前缀的日志。
- **配置需要重新加载**：修改 profile 补丁后要重新加载 profile 或新开会话；插件不提供热更新界面。
- **自动 spawn 依赖 provider 可用**：默认 `provider: spawn`、`context: fresh`；provider 不可用或 spawn 超时会记日志并停止该批，不会无限重试。

## 验证方法

### 1）无 goal 基线（确认零打扰）

- 新会话不建 goal：团队成员列表只有 Lead，任务板为空；Lead 的提示里没有蜂群简报；普通 `team_task_create` 不会被质量门拒绝；日志中没有任何 `[swarm-governor]` 派发/补员记录。

### 2）活动 goal + 任务板（核心路径）

- 创建 goal 后观察日志出现 `governor attached to Lead ...` 与 `active: mode=enforce target=5 floor=5 ceiling=8 ...`。
- 用 `team_task_create` 写 5 条以上具体任务，等待事件触发（新消息、回合结束或成员空闲）：
  - `list_agents` 中应出现 5 名 teammate（状态从 `provisioning` 变为 `running`）；
  - 团队任务板的 ready 任务被认领，`in_progress` 增加；
  - Lead 下一步的简报里 `ROSTER` 显示 `5/5`，`BOARD` 与看板一致。
- 连续观察两个回合：每回合都应维持 5 名成员在工作（不含 Lead）。

### 3）回合拦截

- 把 `minAgents` 临时调高（例如 7），或人为让部分 teammate 结束/失败：回合结束时若人数仍不足，会追加一条 `[swarm-governor] TURN-CLOSE BLOCKED ...` 的 notice 并重开回合；同一回合最多出现 `maxSteersPerTurn` 次。

### 4）质量门

在 enforce 模式且有活动 goal 时，让 Lead 尝试：

- `team_task_create` 提交「写个脚本 / 随便写点」→ 应被拒绝，原因会列出 substance、验收标准、目标关联、具体交付物等缺失项；
- 提交与现有未完成任务几乎相同的任务 → 应被判为近重复拒绝；
- `spawn_teammate` 让人数超过 `maxAgents` → 应被拒绝（`SWARM_CEILING`），并提示复用空闲成员；
- 提交与现有成员描述几乎一样的角色 → 应被拒绝（`DUPLICATE_TEAMMATE`）。

### 5）完成门

- 看板留一条 `pending`/`in_progress` 任务时，让 Lead 调用 `update_goal` 的 `complete` → 应被拒绝（`GOAL_COMPLETION_GATE`），原因列出未完成任务。
- 等任务完成、成员结束后再 `complete` → 应放行。

### 6）关闭验证

- `mode: advise` 后：简报仍在，但不再自动派发/补员/steer，工具调用不被拒；
- `enabled: false` 后重新加载：未单独设置的会话不再出现简报、派发、补员、steer、工具门；
- 单会话：关闭「本会话启用调度」后该会话立即静默，其他会话仍按各自开关运行；完成/暂停/清除 goal 后也会回到静默。
