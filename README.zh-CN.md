# Tokage（托卡奇）

[English](README.md) | **中文**

**Tokage** 是面向本机官方 AI 编程 CLI 的桌面应用、无头 CLI 和服务器，覆盖 **Claude Code**、**Codex CLI**、**Cursor CLI**、**GitHub Copilot CLI**、**Antigravity CLI**、**OpenCode**、**Kiro CLI**、**Aider** 与 **Reasonix**。可以和一个 Agent 对话，也可以运行由规划模型为每个任务指定模型的计划。

桌面壳是 **Tauri 2**，界面是 **React**。桌面应用、`tokage` CLI 和 `tokage serve` 共用一套 **Rust** 命令宿主。Tokage 不替代这些 CLI，也不把提示词转到另一朵云。

<p align="center">
  <img src="docs/images/chat-generated-plan.png" alt="Tokage 工作区与生成的多任务编排计划" width="840" />
</p>

---

## 使命

整合你已有的工具与额度，用**最小的花销实现最大的有效产出**。

「花销」不仅是金钱：

- **金钱** — API 账单与订阅额度消耗
- **Token** — 每一轮本可避免的冗长提示、盲目重试与无效生成
- **能源** — 这些 Token 背后的推理算力
- **环保** — 为每一位使用 AI 编程工具的开发者减少无谓的算力浪费

强模型写出计划，并在每个任务上指定执行模型。Tokage 核对这个名字，然后执行任务。

---

## 对话模式与编排模式

在输入框下方的模式菜单里选择本次需求的处理方式。

### 对话模式

新会话默认使用**对话模式**。同一个 Agent 会跟进你的问题，帮你理解代码、排查故障或按授权修改文件。

- **自选模型** — 选择本机已就绪的 CLI 与模型，包括推理强度和上下文窗口档位。后续追问留在这个会话上。
- **待办** — Claude、Codex、Antigravity 和 Cursor 的清单显示为同一份待办，状态为未开始、进行中和已完成。
- **切换模型** — 切换后，对话里出现一条分割线。下一条消息可以带上已有对话，也可以先审阅一份可编辑的交接简报。
- **会话列表** — 对话显示供应商图标。编排会话显示 Tokage 图标。
- **切换到编排模式** — 审阅交接摘要后，开启关联的编排会话。原对话仍可查看。

### 编排模式

在**编排模式**中，先审阅计划，再按任务执行。打开模式菜单，可以选择按任务分配模型，或全程固定一个模型。

- **由规划模型指定（Planner assigns each task）** — 强模型一次性产出技术规格、共享契约、任务依赖图（DAG），并在每个任务上写明执行模型。Tokage 只核对该模型是否在已安装目录里。
- **单模型执行（Single model）** — 全程固定使用你指定的单一模型，同时完整保留规格审阅、契约约束、Git 独立工作树隔离与本地零 Token 验收门禁。
- **导入 Markdown 计划** — 支持将现有的 `# Spec` / `# Contracts` / `# Tasks` Markdown 计划文档直接导入可视化审阅与流水线执行。

---

## 编排如何工作

Tokage 绝不采用「先拿便宜模型碰运气，失败再升级」的粗放策略——因为便宜模型做砸的一次尝试本身就是 Token 与上下文的浪费。Tokage 的核心设计是：**用强推理模型规划一次，用共享契约锁定接口边界，在隔离的 Git Worktree 中并行执行，并用本地构建与测试完成零 Token 验收**。

```text
你提出需求目标
        │
        ▼
┌───────────────────────────────┐
│  1. CLI 与健康度管理           │  自动发现本机官方 CLI、同步模型目录、
│                               │  跟踪用量额度，异常时自动触发熔断与冷却
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│  2. 已安装模型目录             │  规划模型只能从本机已安装、已启用的模型里
│                               │  为每个任务指定执行者；Tokage 核对该名单
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│  3. 强模型架构规划             │  读取轻量仓库摘要 → 生成技术规格（Spec）、
│                               │  共享契约（Contracts）与无冲突任务图（DAG）
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│  4. 隔离工作树并行执行         │  无依赖任务在独立 Git Worktree 中并行运行，
│                               │  受系统沙箱与写入范围（write_scope）双重保护
└───────────────┬───────────────┘
                ▼
┌───────────────────────────────┐
│  5. 本地零 Token 验收与修复梯  │  本机构建 / 类型检查 / 单元测试自动门禁，
│                               │  支持同窗修复、模型升级、人工接管与分支合并交付
└───────────────────────────────┘
```

### 交互式计划审阅（Plan Review）

在真正改动任何业务代码之前，Tokage 提供结构化的**计划审阅**工作台，供你审阅、手改或要求增量重规划：

1. **技术规格（`Spec`）** — 清晰展示任务目标（Goal）、范围内/外边界（In / Out of Scope）与关键技术决策（Key Decisions），支持结构化卡片与 Markdown 源码双视图编辑。
2. **共享契约（`Contracts`）** — 跨任务共享的数据结构、接口签名与不变式约束（`C1`、`C2`……），自动注入相关子任务提示词，确保并行执行的多个模型不会出现接口偏差。
3. **任务（`Tasks`）** — 展示领域、规模、写入范围、依赖、验收命令，以及每个任务上写明的模型。锁定一个模型后，全部任务使用该模型。
4. **确认执行（`Confirm & Run`）** — 汇总首波可立即并行启动的任务与后续按依赖排队的任务批次，并展示总预期成本。

| 技术规格（`Spec`） | 共享契约（`Contracts`） |
|:-----------------:|:----------------------:|
| <img src="docs/images/plan-spec.png" alt="规格审阅：目标、范围与关键决策" width="420" /> | <img src="docs/images/plan-contracts.png" alt="各任务需共同满足的共享契约" width="420" /> |

| 任务与模型分配（`Tasks`） | 确认并行流水线执行 |
|:------------------------:|:------------------:|
| <img src="docs/images/plan-tasks-models.png" alt="任务列表及每个任务指定的模型" width="420" /> | <img src="docs/images/confirm-execution.png" alt="确认并行流水线执行与依赖批次" width="420" /> |

在流水线运行中或运行后，你还可以随时发起**增量重规划（Incremental Replanning）**（自动计算 Spec、Contracts 与受影响任务的精确 Diff）或在当前流水线中**追加补充任务（Supplement Task）**。

---

## 核心架构设计

### 模型定义包

定义包提供命令策略、价格、上下文上限、缓存特性和计划可用的领域名。它不选择执行模型。

规划模型在每个任务上写 `assigned_model: PROVIDER:model`。顺序只由 `depends_on` 决定。名字在已安装目录中、写入范围落在本次运行范围内、验收命令通过策略时，Tokage 接受该任务。用户锁定的模型替换规划结果。供应商熔断时，任务等待。失败后不另选模型。

### 隔离工作树、零 Token 验收门禁与修复阶梯

- **Git Worktree 物理隔离** — 每个子任务都在独立的 Git 工作树（`git worktree`）中执行。计划校验器会自动检测各任务的 `write_scope` 文件匹配范围，若存在重叠会自动串行化依赖，杜绝并行写冲突。
- **零 Token 本地验收门禁** — 模型输出结束不代表任务完成。Tokage 会在本机自动执行任务声明的验收命令（如 `build`、`typecheck`、`test`、`lint`），不消耗任何模型 Token，并严格校验改动文件是否越出 `write_scope`。
- **修复与接管** — 门禁失败时，可以把诊断送回同一个窗口。窗口无法继续时，任务阻塞。你可以重规划、接管工作树或跳过。

### 缓存感知的上下文生命周期管理

超长会话不仅拖慢响应，还会造成严重的 Token 膨胀。Tokage 的**上下文生命周期引擎**实时监测窗口占用率与缓存余温（`ContextBar`）：

- **缓存 TTL 感知** — 当 `ephemeral` 缓存仍处于有效期内且复用成本更低时，避免过早压缩破坏缓存命中。
- **三档策略（`off` / `suggest` / `auto`）** — 支持调用 CLI 原生压缩指令（`COMPACT`）或提炼高密度状态摘要开启新窗口（`FRESH`），并内置冷却轮次保护。
- **跨任务热窗口复用（`REUSE`）** — 当 DAG 下游任务与已完成的同模型上游任务共享领域上下文且缓存尚温时，可安全复用已验证的会话窗口，节省冷启动输入 Token。

### CLI 健康熔断、无头 CLI 与离线演示模式

- **供应商健康** — 每个供应商处于 `READY`、`MELTED` 或 `HALF_OPEN`。限流、配额耗尽和认证失败会进入冷却。已经指定到该供应商的任务等待恢复。
- **同一套命令宿主** — 桌面应用和 `tokage serve` 调用同一组 Rust 命令。无头 `tokage` 也可以在终端里跑计划和直接对话。
- **内置零 Token 演示模式（Demo Mode）** — 无需安装任何第三方 CLI，即可在 **设置 → 规划与模型 → 演示模式** 中离线体验完整的规划生成、契约审阅、并行 DAG 执行、故障修复与交付流程。
- **Antigravity CLI** 通过官方 ACP 支持对话、计划和委派任务。用 `agy acp --login` 登录后，在「CLI 管理」验证 Google 登录。若要使用 Gemini API 计费，在 `~/.gemini/antigravity-cli/settings.json` 中将 `modelProvider` 设为 `gemini`，导出 `GEMINI_API_KEY`，再到「CLI 管理」验证密钥。

---

## 安全与隐私承诺

Tokage 是纯粹的**本地编排器**，绝不充当厂商 API 的云端代理或中间人。

- **原生凭据隔离** — 各官方 CLI 的登录态与密钥仍由对应 CLI 自行管理。Tokage 默认仅读取本地登录状态与本地历史统计。仅当你主动开启「允许在线查询用量」授权时，原生端才会在内存中通过免推理 CLI 管理命令或固定的官方只读接口查询当前余额/额度；凭据绝不进入模型提示词、前端状态、日志或任何外部服务器。
- **系统沙箱与命令模式** — 任务进程运行在操作系统沙箱中（macOS `sandbox-exec`，Linux Landlock / `bwrap`）。模式为**每次询问**、**敏感询问**（默认）、**全自动**和 **Auto**。Auto 把普通调用交给该 CLI 自己的审查器；敏感命令仍由 Tokage 询问，红线一律拒绝。设置里保存前两种。全自动和 Auto 只在当次会话授予，并且只对能够运行它们的 CLI 开放。
- **记忆与 Skill** — 项目笔记在 `<checkout>/.tokage/memory/` 和 `<checkout>/.tokage/skills/`。全局笔记在 `~/.tokage`（Windows 为 `%USERPROFILE%\.tokage`），并写入每一轮提示词。两者都在**设置 → 记忆与 Skill** 中管理。
- **可验证构建** — 请使用官方发布的签名安装包，或直接从本仓库源码编译运行。

---

## 文档导航

- **无头 CLI 指南**：[CLI 命令、使用流程与边界说明](docs/cli.md)
- **对话模式** · [单 Agent 架构与实现边界](docs/single-agent.md)
- **CLI 合规**：[CLI 合规声明](docs/cli-compliance.zh-CN.md)
- **用量与额度支持矩阵**：[CLI 用量查询支持审计](docs/cli-usage-support-audit.md)

### 架构与核心引擎设计文档

*(各篇设计文档均支持中英双语切换)*

| 模块 | 主题说明 |
|------|----------|
| [00 — 总体架构概览](docs/00-architecture-overview/README.zh-CN.md) | 端到端系统拓扑、核心数据流与工程设计原则 |
| [01 — 原生环境引擎](docs/01-native-environment-engine/README.zh-CN.md) | 本机 CLI 自动发现、能力探测、进程树管理与系统级沙箱隔离 |
| [02 — 规划引擎](docs/02-planning-engine/README.zh-CN.md) | 仓库摘要（Repo Digest）生成、Spec/Contracts/Tasks 解析与 DAG 校验 |
| [03 — 编排执行引擎](docs/03-orchestration-engine/README.zh-CN.md) | Git Worktree 并行调度、零 Token 本地验收门禁、修复阶梯与增量重规划 |
| [04 — 模型定义包](docs/04-model-matching-engine/README.zh-CN.md) | 命令策略、价格与模型资料。编排任务的模型由规划模型指定 |
| [05 — 上下文生命周期引擎](docs/05-context-lifecycle-engine/README.zh-CN.md) | 缓存感知的窗口监测、`COMPACT` / `FRESH` / `REUSE` 决策机制 |
| [06 — 用量与熔断引擎](docs/06-usage-melting-engine/README.zh-CN.md) | Token 精确记账、额度对齐与服务商健康熔断状态机 |
| [07 — 会话聚合引擎](docs/07-session-aggregation-engine/README.zh-CN.md) | 跨 CLI 流式事件归一化、执行日志与断点恢复 |
| [08 — 存储设计](docs/08-storage/README.zh-CN.md) · [09 — 安全护栏](docs/09-guardrails/README.zh-CN.md) | SQLite 持久化模型、敏感信息脱敏与写入范围强约束 |
| [10 — 前端架构](docs/10-frontend/README.zh-CN.md) · [11 — 指令授权](docs/11-command-authorization/README.zh-CN.md) | 工作区交互架构与命令风险分级审批模型 |
| [12 — 网络代理](docs/12-network-proxy/README.zh-CN.md) · [13 — 调试提供方](docs/13-debug-provider/README.zh-CN.md) · [14 — 演示模式](docs/14-demo-mode/README.zh-CN.md) | 代理环境变量透传、诊断沙盒与零 Token 交互式演示模式 |

---

## 安装与首次打开说明

可从 [GitHub Releases](../../releases) 下载预构建产物。

桌面安装包在 `v<version>` Release：

- **macOS (Apple Silicon / ARM64)**：`Tokage_<version>_aarch64.dmg`
- **Windows (x86_64)**：`Tokage_<version>_x64-setup.exe` 或 `.msi`

服务器版在 `server-v<version>` Release。每个压缩包包含 `tokage` 和 `dist/`：

- **macOS (Apple Silicon)**：`tokage-server_<version>_aarch64-apple-darwin.tar.gz`
- **Linux x64**（Ubuntu 22.04 或更新）：`tokage-server_<version>_x86_64-unknown-linux-gnu.tar.gz`
- **Windows x64**：`tokage-server_<version>_x86_64-pc-windows-msvc.zip`

解压后进入该目录，运行 `./tokage serve`（Windows 为 `tokage.exe serve`）。页面在 <http://127.0.0.1:8787>，并使用旁边的 `./dist`。非本机地址必须带 `--token`。重复 `--root` 可限制项目路径。`--data-dir` 指定状态目录。

### macOS 首次打开提示「已损坏」或「无法验证开发者」的处理

若当前预览版安装包尚未附带 Apple 在线公证票据（Notarization），从浏览器直接下载并拖入「应用程序（`/Applications`）」后，首次启动可能触发 macOS Gatekeeper 拦截。请在终端执行以下命令清除下载隔离属性后再打开：

```bash
xattr -cr /Applications/Tokage.app
```

*(也可以在 **系统设置 → 隐私与安全性** 底部点击 **仍要打开**。)*

---

## 从源码构建

```bash
npm ci
npm run typecheck
npm test
cd src-tauri && cargo test --workspace --locked
```

启动桌面开发环境：

```bash
npm run tauri dev
```

用已构建的网页启动服务器：

```bash
npm run build
cargo build --manifest-path cli/Cargo.toml
./cli/target/debug/tokage serve --web dist
```

*(如需连接真实模型，请先在本机安装至少一个受支持的官方 AI CLI；也可直接在应用设置中开启**演示模式**离线体验全部编排能力。)*

## 开源协议

Tokage 基于 [MIT License](LICENSE) 开源。
