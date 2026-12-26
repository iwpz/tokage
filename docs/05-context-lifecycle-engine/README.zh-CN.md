# 05 · 上下文生命周期引擎 (Context Lifecycle Engine)

[English](README.md) | **中文**

返回 [README](../../README.zh-CN.md)

决策闭环接线排期（可打勾）：[项目 Todo](../TODO.md)

## 1. 职责

1. 为每个任务组装精简的任务简报，作为执行窗口的首条输入。
2. 决定任务是续用已有窗口还是开新窗口（窗口复用）。
3. 在长任务或用户追加对话中，按各家模型的缓存与上下文特性，以成本最优的方式继续、压缩或开新窗。
4. 保证 Tokage 的任何操作都不破坏 CLI 的 Prompt Cache。

## 2. 任务级窗口

规划-分发架构天然避免了「一个窗口越聊越长」：

- 每个任务的窗口只包含：CLI 基线（系统提示、工具定义、项目说明）+ 任务简报 + 本任务的工作过程。
- 任务之间通过任务报告（≤ 300 Token）传递结果，而不是传递对话历史。
- 契约以文件形式存在，执行模型按需读取，多个任务共享同一份文件。

因此上下文管理的重点从「什么时候砍掉长历史」转为「简报尽量小、窗口尽量复用热缓存」。

主会话本身没有上下文窗口。它的状态是「当前设计稿 + 当前契约 + 任务报告」，而不是对话记录；任何模型都不会读取主会话的完整历史。这份状态只做改写、不做追加（[02 §9](../02-planning-engine/README.zh-CN.md)），因此主会话长度不设上限。

## 3. 任务简报

组成（固定顺序，固定头部在前以命中缓存）：

| 部分 | 大小 |
|------|------|
| 固定执行指令（角色、报告格式、遵守契约、不越出写入范围） | 固定，约 400 Token |
| 任务卡 | 100–300 Token |
| 契约引用：文件路径；短契约（< 500 Token）同时内联 | 按引用量 |
| 上游任务报告 | 每份 ≤ 300 Token |
| 上游改动清单 | 文件路径列表 |
| 失败证据（同窗口修复） | ≤ 1500 Token |

简报总量目标 ≤ 3K Token。模板见 [task-brief.md](task-brief.zh-CN.md)。

## 4. 窗口复用

当一个模型刚完成任务 A，又被分配到任务 B 时，可以选择在 A 的窗口中继续 B，而不是新开窗口：

```
续用成本  = Σ C_turn(B + H_A + D_B + i·g, warm_i)        H_A = A 窗口的历史
新窗成本  = Σ C_turn(B + D_B + i·g, warm_i)  +  理解成本

续用条件（同时满足）:
  - 同一模型、同一角色与权限（权限变化必须新窗，见 §8）
  - A 与 B 领域相同或写入范围相邻（A 的历史对 B 有用）
  - A 结束到 B 开始的间隔 < 缓存 TTL（续用时缓存热）
  - 续用成本 < 新窗成本 × (1 − min_saving)
  - B + H_A 低于有效上下文硬约束
```

「理解成本」是新窗口为了重新理解 A 已经读过的代码而重读的部分，取 `φ × H_A_relevant × P_in × w`（`φ` 默认 0.3）。领域与范围无关时为 0，续用不会被选中。

模型已经写在任务上。窗口是否复用，在任务启动时按真实会话决定。

## 5. 窗口内的上下文规划

适用于两种情况：大任务的多轮执行、用户在某个执行窗口中追加对话。每轮开始前，在候选动作中比较成本：

| 动作 | 执行方式 |
|------|---------|
| `CONTINUE` | 带 `resume_id` 发送 |
| `COMPACT` | 调用 CLI 原生压缩（附「保留当前任务目标、契约路径、未解决错误」指示），再发送 |
| `FRESH` | 新窗口，首条输入 = 重新组装的任务简报 + 当前进展报告 + 本条消息 |

成本使用已指定模型在定义包中的价格（`h` 为剩余预期轮数）：

```
CONTINUE = Σ_{i<h} C_turn(B + H + i·g, warm_i)            warm_0 = 当前缓存是否仍热
COMPACT  = K_compact + Σ_{i<h} C_turn(B + S + i·g, warm_i) + 0.1 × 理解成本
           S = H × compact_output_ratio，K_compact = 读取全部历史 + 输出摘要
FRESH    = K_report  + Σ_{i<h} C_turn(B + D' + i·g, warm_i) + 0.3 × 理解成本
```

决策规则：

1. 硬约束：`B + H + h·g` 超过 `min(effective_context, context_window × cli_auto_compact_ratio) × 0.9` 时排除 `CONTINUE`，确保在模型质量下降、或 CLI 自身触发自动压缩之前主动处理。
2. 其余按成本排序；只有节省 ≥ 15% 才离开 `CONTINUE`。
3. 同一窗口两次非 `CONTINUE` 动作至少间隔 2 轮。

缓存温度：

```
warm_now = (now − last_turn_end) < ttl × 0.9
```

规划在用户消息发出前执行，此时间隔已知，冷热是确定的。`disk_persistent` 缓存几乎总是热；`implicit` 缓存按 `hit_reliability` 折减。

### 5.1 算例

`r = 0.1`，`w = 1.25`，TTL 5 分钟，`B = 25K`，`g = 8K`，`k = 6`，`compact_output_ratio = 0.06`，单位：千 Token × `P_in`（输出部分各方案相同，省略）。

| 情境 | CONTINUE | COMPACT | 结论 |
|------|---------|---------|------|
| `H = 90K`，`h = 4`，用户离开 12 分钟（冷） | ≈ 613 | ≈ 378 | 节省 38%，压缩 |
| `H = 15K`，`h = 2`，用户 1 分钟内回复（热） | ≈ 89 | ≈ 80 | 节省 11%，低于门槛，继续 |

同样的历史长度，在持久缓存且读价极低的模型上更倾向继续；在无缓存的模型上，每轮 `k` 次全价重读会让压缩更早划算。

## 6. 用户追加对话的分流

用户在主会话中追加消息时，由本地分流判断去向（`triage_main_session_message_cmd`，Composer 在流水线未结束时调用）：

| 判断 | 去向 |
|------|------|
| 针对某个任务的细节修改（提到其写入范围内的文件或任务名） | 该任务的执行窗口：排队 follow-up，任务继续时注入 |
| 新的需求或跨任务的变更 | 规划引擎增量重规划（[02 §9](../02-planning-engine/README.zh-CN.md)）；运行中需先暂停 |
| 追问上一次直接分发的回答（指代上文，或间隔短且主题延续） | 上一次直接分发的模型偏好续接 |
| 简单提问 | 使用当前选定的对话模型，留在当前窗口或新开窗口 |

用户可在输入框显式选择目标任务。

**接线（2026-10-08）：** `dispatchSubAgentTask` 在开新窗前调用 `evaluateWindowReuse`（`findReusableWindow`）：对同模型 / 同角色、领域或写入范围相邻、缓存仍热的 DONE 任务续接其 CLI thread；worktree 隔离下仅在 peer 工作目录为会话基线时复用。R9/R10 纪律经 `validate_*_cmd` 在简报组装后与 resume 路径强制校验。

## 7. 执行模式

| `context.mode` | 行为 |
|----------------|------|
| `auto` | 用户主动开启后，普通主会话支持的 COMPACT 建议自动排队，不调用模型；下一条普通用户消息发送时重新校验并消费。发送前撤销会抑制同一来源轮次自动重排；FRESH 携带标明来源的进展新开窗口；未支持原生命令仍不可执行。 |
| `suggest` | 支持的普通主会话中，支持的 COMPACT/FRESH 建议可显式排队，并在下一轮前取消。下一轮将保留信息作为指示发送，或携带简报新开窗口。原生 slash 命令按已安装 CLI/版本及 Adapter 能力开放。 |
| `off`（默认） | 不进行上下文规划或干预。 |

窗口内规划传入 `contextMinSaving` 与 `cacheAware`（关闭时按无缓存估算）。排队保存 SUGGESTED，撤销保存 UNDONE 且不产生冷却锚点；准备下一条普通承载轮时重新校验，并将同一条记录绑定为 APPLIED。准备期间撤销则将承载动作标为 UNDONE。审批/修复续接消息不消费用户排队动作。承载轮结束不证明发生了原生压缩或实际节省。新窗口且报告美元费用时，CONTEXT 账本比较规划器估算的原窗继续首轮成本与新窗首轮报告费用；这是反事实估算，并非实测节省。同窗指示和未知费用保持未结算；旧口径 CONTEXT 记录保留但不计入看板。共享 Runtime 主会话目前只读，任务窗留待后续阶段，原生命令使用 M2.c 能力门控。详见 [M1.e](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m1e-execution.md)、[M1.f](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m1f-settlement.md) 与 [M2.b 进展](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m2b-fresh-progress.md)。可选热缓存报告生成默认关闭；开启后，普通发送可先在旧窗生成一轮报告再交接。报告轮与承载轮费用合计，与报告前的首轮估价比较；任一费用未知不结算。冷缓存或已有完整报告跳过额外调用。限定真实 UI 结果与未验范围见 [M2.e](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m2e-acceptance.md)。

## 8. 保护缓存的纪律

- 同一窗口内不切换模型、不改变权限与启动参数；需要时一律新窗口。
- 任务简报与执行指令的固定部分逐字不变，不插入时间戳等易变内容。
- 用户消息原样发送，不在前面附加状态信息。
- 不为保持缓存热度发送额外请求。

**生产路径：** `validate_task_brief_header_cmd`（新窗派发前）、`validate_window_continuity_cmd`（同窗修复 / 继续 / 审批续接）、`validate_user_message_integrity_cmd`（继续任务注入 follow-up 时）。违规则任务 BLOCKED，不启动 CLI。

## 9. 配置项

| 键 | 默认 | 说明 |
|----|------|------|
| `context.mode` | `off` | 主动开启；设置 v7 将旧版需手动采纳的 auto 迁移为 suggest，off/suggest 不变；升级后新选择的 auto 保留。 |
| `context.min_saving` | `0.15` | 离开 CONTINUE / 选择续用的最低节省比例 |
| `context.brief_max_tokens` | `3000` | 任务简报上限 |
| `context.report_max_tokens` | `300` | 任务报告上限 |
| `context.rework_phi` | `0.3` | 理解成本系数 |

原生 compact 已接入带版本门控的 Claude 无头 Adapter，只有同线程 manual compact_boundary 确认后才发送用户轮；未知版本回退保留指示，Codex/Aider 共用原 FRESH 路径。该路径已有合成协议验证；M2.e 的真实 Claude 账号受限，原生实机能力与端到端验收仍未完成。详见 [M2.c](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m2c-native-compact.md)。

失败/取消回执现区分保存中、已保存与未确认；可重试保存状态、重新排队原消息或忽略提示，保留原 FAILED 记录。默认折叠的只读历史展示当前窗口最近 50 条关联动作。恢复和读取历史均不派发模型。详见 [M2.d](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m2d-failure-history.md)；真实 UI 验收仍待完成。

2026-10-30 真实桌面限定验收：Codex CLI 0.160.0 的 auto 排队/撤销与真正 FRESH-kind 新窗通过（关闭 cache-aware、本地抽取）。Claude 账号受限阻挡原生验收，M2.c2/c3 与 M2.e3 原生部分仍未完成；美元费用未知保持未结算。详见 [M2.e 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m2e-acceptance.md)。
