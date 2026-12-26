# 09 · 边缘约束与防爆红线 (Guardrails)

[English](README.md) | **中文**

返回 [README](../../README.zh-CN.md)

本章约束在 Rust 核心层强制执行。设置只能调整参数，不能关闭红线本身。

可靠性验收（2026-10-19）：[m2g](../reliability-m2g.md) 分开记录分层故障与完整桌面强杀。未确认的 CLI 结果恢复后阻塞并保留现场，不自动重派发或交付；账单未知保留 unknown-cost 归因。其余实机范围与未测项以验收矩阵为准。

## 1. 输出静默与过滤

### 1.1 目标

进入日志、前端、任务报告与 Token 估算的只能是有信息量的文本。进度条、加载动画、`\r` 覆盖行一律不落库。

### 1.2 从源头减少噪声

- 优先使用 CLI 的结构化输出模式，结构化事件本身不含进度条。
- headless 子进程设置 `NO_COLOR=1`、`TERM=dumb`；PTY 模式保留真实 `TERM`。
- `CI=1` 可让多数工具关闭交互式进度条，但可能改变 CLI 行为，由 Adapter 声明是否设置。

### 1.3 OutputFilter 流水线

```
bytes
 → UTF-8 解码（非法字节替换为 U+FFFD）
 → CR 折叠：按 \n 分行；行内含 \r 时只保留最后一个 \r 之后的内容
 → ANSI 剥离：vte 解析，丢弃 CSI / OSC 序列
 → 噪声规则：spinner 行、进度条模式（如 ^\s*\[?[=#>\-\s]*\]?\s*\d{1,3}%）丢弃；连续重复行折叠为「(×N)」
 → 长度限制：单条 > 64KB 时保留头 16KB + 尾 16KB
 → FilteredChunk
```

噪声规则随定义包下发，Adapter 可追加专属规则。验收命令的输出走同一条流水线。

## 2. 超时

### 2.1 双层超时

Agent 型 CLI 的一轮可能包含数十次工具调用，总时长长不代表卡死；卡死表现为长时间没有任何输出。因此同时设置空闲超时与硬超时：

| 档位 | 空闲超时 | 硬超时 | 典型用途 |
|------|---------|-------|---------|
| `QUICK` | 15 s | 30 s | 用量查询、压缩 |
| `STANDARD` | 90 s | 180 s | S / M 规模的开发与测试任务 |
| `LONG` | 180 s | 420 s | L 规模任务、全库审计 |
| `PLANNING` | 300 s | 900 s | 规划 |
| `GATE` | 120 s | 300 s | 单条验收命令 |
| `AGENT` | 设置 `agentIdleTimeoutMin`（默认 30 min） | 设置 `agentHardTimeoutMin`（默认 120 min） | 流水线子代理轮次；绝对值，不乘超时倍数 |

- 除 `AGENT` 外，执行任务的档位由规模决定；用户可整体放大（1× / 2× / 4×）。`AGENT` 的 idle / hard 来自设置，且须 `hard ≥ idle`。
- 硬超时针对单轮；一个任务的多轮各自计时。
- 等待审批时**只暂停空闲计时**；硬超时从轮次开始起算，任何情况下都不暂停。

### 2.2 实现

```rust
async fn supervise(mut child: Child, group: ProcGroup, limits: Limits, mut lines: LineStream,
                   approval_pending: bool) -> RunOutcome {
    let hard = tokio::time::sleep(limits.hard);
    tokio::pin!(hard);
    loop {
        if approval_pending {
            // Idle paused; hard still armed.
            tokio::select! {
                _ = &mut hard => { group.kill().await; return RunOutcome::Timeout(TimeoutKind::Hard); }
                line = lines.next() => match line {
                    Some(line) => forward(line),
                    None => break,
                },
            }
        } else {
            tokio::select! {
                _ = &mut hard => { group.kill().await; return RunOutcome::Timeout(TimeoutKind::Hard); }
                r = tokio::time::timeout(limits.idle, lines.next()) => match r {
                    Err(_)         => { group.kill().await; return RunOutcome::Timeout(TimeoutKind::Idle); }
                    Ok(Some(line)) => forward(line),
                    Ok(None)       => break,
                },
            }
        }
    }
    match tokio::time::timeout(Duration::from_secs(5), child.wait()).await {
        Ok(Ok(status)) => RunOutcome::Exited(status),
        _              => { group.kill().await; RunOutcome::Timeout(TimeoutKind::Exit) }
    }
}
```

### 2.3 进程组回收

npm 安装的 CLI 通常是 `node` 包装进程，还会派生 shell、编译器等孙进程，必须整组回收：

- Unix：spawn 时在 `pre_exec` 中 `setsid()`；回收时 `killpg(pgid, SIGTERM)`，3 秒后仍存活则 `SIGKILL`。
- Windows：Job Object + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`，回收时 `TerminateJobObject`。
- Tokage 异常退出：Unix 侧把运行中的 pgid 记录到 `run/children.json`，下次启动清理残留；Windows 依赖 Job 句柄关闭自动回收。
- **取消（用户点「停止」/ `cancel_chat_turn`）**：走协作式回收——`TurnRegistry` 通过 `watch` 通知 `run_cli`，由其 `group.kill()` + `child.kill()` 结束进程组；`cancel` 等待轮次任务结束（确认进程组退出）后才返回，超过 8 秒则 `abort` 兜底。用量监听是独立总线订阅，不占用可取消的那条任务。前端在 `cancelChatTurn` 成功返回后再标 `cancelled`，`sendQueuedNow` 也只在取消完成后再派发新消息。

### 2.4 超时后的处置

1. 回收进程组，执行窗口置 `TIMEOUT`，写入 `SYSTEM` 日志；任务置 `BLOCKED`（原因写明空闲/硬超时）。
2. `run_turn` 发布 `TurnFailed { kind: Timeout }`；应用层订阅者对 `provider_health.consecutive_fails += 1`，达到 3 次触发 `HEALTH` 熔断（[06 §6](../06-usage-melting-engine/README.zh-CN.md)）。用户取消的轮次不发 `TurnFailed` / `TurnSucceeded`，不计失败。
3. 任务交由编排引擎的修复兜底（[03 §8](../03-orchestration-engine/README.zh-CN.md)）：超时视为失败，证据为超时类型与最后输出。
4. 被终止的 CLI 可能已改动部分文件；改动清单写入失败证据，后续执行者基于现状继续。

## 3. 并发与资源

| 约束 | 默认 | 说明 |
|------|------|------|
| 全局最大并发子进程 | 设置 `maxParallel`（缺省 3；调度器内部下限 1） | 映射为 `pick_dispatchable_tasks.maxGlobalConcurrent`；不抢占本地编译资源 |
| 单 Provider 最大并发 | 定义包 `providers.<id>.concurrency_hint`，缺省 2 | 由 `pick_dispatchable_tasks` 从有效包读取，避免触发速率限制 |
| 并行任务写入范围 | 不得重叠 | 见 §4；占用态见下 |
| 子进程优先级 | `nice +5` | 低于用户前台任务 |
| 验收命令并发 | 1 | 构建与测试通常独占资源 |

占用口径（编排调度 D1 / [03 §3](../03-orchestration-engine/README.zh-CN.md)）：全局与写入范围计入 `RUNNING` + `VERIFYING` + `REPAIRING`；单 Provider 计入 `RUNNING` + `REPAIRING`（验收不占 Provider 槽）。

## 4. 写入范围

- 执行窗口创建时，若 CLI 支持路径级写入限制（能力位 `WRITE_SCOPE`），按任务 `write_scope` 设置。
- 无论 CLI 是否支持路径限制，启动前保存 Git 磁盘/index 基线；gate 前后、报告保存后和提交前复核。tracked 与未忽略 untracked 的字节、模式、删除和暂存变化为权威证据，CLI 事件不能减少检查集合。
- `inplace` 同一 checkout 串行，前端跨会话归属不明时阻塞；不能按其他任务 scope 排除改动。工作目录、HEAD、原基线、范围 IPC 或 Git 读取异常均阻塞，不进入提交/DONE/下游。
- worktree 提交核对已验收内容、暂存 blob/mode 和最终 commit tree；过滤器、hook 或外部改动导致不一致则保留现场，不能声明交付。
- `worktree` 清理（F11.g）：任务合并成功后移除任务 worktree（保留分支至交付）；启动时 `git worktree prune`；`<app data>/worktrees/` 孤儿目录在设置 → 执行中列出，经用户确认后强制清理（`DIRTY` 时仍须确认）。
- 规划阶段：并行任务（无传递依赖）的 `write_scope` 若重叠，`validate_plan` 默认自动加依赖串行化（`parallel_write_conflict_auto_resolved`）。
- 还原须用户确认具体路径，按 turnId 使用执行前字节/暂存备份及真实进程退出后的结束证据；覆盖/删除前保存 recovery 副本。后续人工修改、缺失证据或部分失败均报告错误并保留现场，不使用 checkout/clean 覆盖用户原有工作。见 [m1e](../reliability-m1e.md)。
- 规划窗口与评审窗口为只读；若检测到任何改动，立即终止并告警。

快照不是全文件系统沙箱：ignored、仓库外及网络/数据库副作用不在范围。与 HEAD 一致的已跟踪文件只记录 Git index 的 mode 和 blob id（依据 `git status` 与 `git diff`），不读取文件内容；只有已修改和未忽略的未跟踪文件计入读取，上限仍是 50,000 个文件 / 512 MiB。已在 HEAD 中的对象不再整库复制。备份不覆盖 ACL、扩展属性、所有者或目录元数据。跨进程所有权和外部写入竞争仍待 m2e；不能据此声称任意崩溃均可自动恢复。细则见 [m1c](../reliability-m1c.md) 和 [m1g 验收](../reliability-m1g.md)。

## 5. 命令安全

- 子进程命令只由 Adapter 构造；用户输入与任务简报作为独立参数或 stdin 传入，不经 `sh -c`。
- 验收命令来自规划模型输出，执行前须满足（R5，allowlist 取自有效定义包的 `gate_allowlist`，不再使用代码常量）：
  - 匹配 `gate_allowlist`，或已写入任务的 `acceptance.confirmedCommands`（审阅 UI 逐条确认）。
  - 不含管道、重定向、命令替换、`;` / `&&` 拼接（含元字符即使已确认也拒绝）；按参数数组执行。
  - 工作目录限定在项目根或任务 worktree 内；全局验收并发为 1。
- Tokage 不替用户开启 CLI 的「跳过全部权限确认」类参数；`full_auto` 模式以「宽允许名单 + 红线拒绝 + 系统沙箱」实现（[11 §2](../11-command-authorization/README.zh-CN.md)）。
- 模型在 CLI 内发起的命令按 [11](../11-command-authorization/README.zh-CN.md) 的授权模式与指令名单处理；本节只约束 Tokage 自己执行的命令。

## 6. 预算红线

| 红线 | 默认 | 动作 |
|------|------|------|
| 计划实际成本超出预估 | 50% | 仅当设置 `pauseOnOverrun` 为真时暂停队列，否则只提示 |
| 修复成本占计划预估 | 30% | 仅当 `pauseOnOverrun` 为真时暂停，否则只提示 |
| `planBudgetUsd` 硬上限（>0） | 用户设置 | **一律**暂停队列（忽略 `pauseOnOverrun`） |
| 按量 Provider 当日花费 | 用户设置 | 熔断（`BUDGET`） |

接线（F13.f）：任务结束后 `plan_cost_summary`（按 `phase` 汇总 `COALESCE(cost_usd, equiv_cost_usd)`）+ `check_plan_budget_overrun`；触及硬红线或软红线且应暂停时调用 `pauseExecution`。

## 7. 红线清单

| # | 红线 | 执行位置 |
|---|------|---------|
| R1 | 含 `\r` 覆盖、ANSI、spinner、进度条的原始文本不落库 | OutputFilter |
| R2 | 每个子进程都在 supervise 下运行，带空闲与硬超时 | NativeEngine |
| R3 | 超时 / 取消回收整个进程组 | NativeEngine |
| R4 | 不使用 shell 字符串拼接构造命令 | ProviderAdapter / Gate |
| R5 | 验收命令须在允许列表内或经用户确认 | OrchestrationEngine |
| R6 | 并行任务写入范围不重叠；任务结束必做范围校验 | OrchestrationEngine |
| R7 | 规划与评审窗口只读 | NativeEngine |
| R8 | 不替用户开启 CLI 的跳过权限确认参数；全自动模式也只能经由名单与沙箱实现 | ProviderAdapter |
| R9 | 同一窗口内不切换模型、不改变权限与启动参数 | ContextEngine |
| R10 | 上下文动作只在轮次边界发生；不为保温发送额外请求 | ContextEngine |
| R11 | 默认本地读取；在线额度须本机独立授权。原生只为对应固定服务商接口使用当前 CLI 凭据，不记日志、不落普通存储、不传前端/模型/运营方；不附带代码或对话；关闭取消查询，保留历史。见 [11 §7](../11-command-authorization/README.zh-CN.md) | NativeEngine / 前端 |
| R12 | 超出预算红线时暂停队列 | OrchestrationEngine |
| R13 | 模型发起的命令按授权模式处理；`forbidden` 级命令在任何模式下拒绝 | AuthEngine（[11](../11-command-authorization/README.zh-CN.md)） |
| R14 | 执行角色的 CLI 进程树在系统级沙箱内运行（Windows v1 例外，且不开放全自动） | NativeEngine |
| R15 | 模型不可读取凭据路径与其他 CLI 的配置目录 | 沙箱 / shell 包装 / 工具规则 |
| R16 | 子进程环境按厂商裁剪；模型执行的 shell 中不出现凭据变量 | NativeEngine |
| R17 | 日志与界面中的密钥值脱敏；Key 写入项目文件时告警 | OutputFilter |
| R18 | 本地代理只做 CONNECT 转发，不解密、不记录内容；上游代理凭据不进入子进程环境 | ProxyRelay（[12](../12-network-proxy/README.zh-CN.md)） |

每条红线对应单元测试或集成测试，使用 `FakeAdapter` 注入卡死、刷屏、派生孙进程、越界写入、只读窗口写文件、读取凭据路径、打印环境变量、执行 `forbidden` 命令等场景。

> 现状（2026-10-08）：R1～R18 在库层大多有实现与单测。按 [历史 F0–F18 验证记录](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/docs/fix-todo.md) 验证结论——**R5 / R6 / R16 的生产路径级测试在 F5.k 之后才成立**（经 `processSubAgentCompletion` / gate 派发入口，而非仅函数级）；**R9 / R10** 经 `validate_*_cmd` 在 `taskRunner` 派发 / 续接路径强制校验（简报固定头、窗口连续性、follow-up 原文）。其余红线以各 crate 测试与 fix-todo 对应专项验收为准，不再宣称「全量 100% 端到端绿灯」而不区分库测与生产路径测。
