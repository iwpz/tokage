# V03 · Cursor Agent 与 Grok Build CLI

2026-12-03，macOS 27.0 arm64。Tokage 现已适配 Cursor Agent 旧版和 Grok Build 统一版。订阅登录、首轮对话和月度额度已完成官方服务实测。详见下文「官方订阅实测」。

修复前的核查发现，Grok Build 统一版保留了 `agent`。在空目录全新安装官方 `2.0.9` 时，`grok`、`agent`、`cursor-agent` 指向同一份二进制。在已经装有旧 Cursor 的目录安装统一版时，`agent` 和 `grok` 启动新版，原有 `cursor-agent` 仍启动旧版。Tokage 在这个实际并存的环境中选了旧版。[官方迁移说明](https://docs.grok.com/build/whats-new)、[本机脱敏证据](reliability-evidence/cli-gaps/v03-cursor-grok-macos-20261203.json)

## 命令名与安装方式（修复前基线）

| 环境 | `agent --version` | `cursor-agent --version` | `grok --version` | Tokage 自动选择 |
| --- | --- | --- | --- | --- |
| 日常 Mac，登录 shell | `2026.11.22-e9042b2` | 同一旧版 | PATH 中无此命令 | 日常旧版 `cursor-agent`，卡片就绪 |
| 空 HOME 安装官方统一版 | `grok 2.0.9 … [unified]` | 同一统一版 | 同一统一版 | 新版 `cursor-agent` |
| 独立 HOME 先装 Cursor `2026.12.02-8b70b6c`，再运行统一版安装器 | `grok 2.0.9 … [unified]` | `2026.12.02-8b70b6c` | 同 `agent` | 仍选旧版 `cursor-agent` |
| PATH 中只保留统一版 `grok` | 无 | 无 | `grok 2.0.9 … [unified]` | 未安装 |

Tokage 按命令名先搜索全部 PATH 中的 `cursor-agent`，然后搜索 `agent`。只提供新版 `agent` 时识别成功。把新版 `agent` 放在 PATH 的第一项、旧版 `cursor-agent` 放在第二项，仍会选中旧版。桌面可通过「自定义可执行路径」明确选择三个入口中的任意一个。[可执行文件发现](../src-tauri/crates/tokage-native/src/providers.rs)

官方给现有 Cursor 用户的就地迁移命令是 `cursor-agent update --channel grok`。在两个未登录的测试 HOME 中，11 月 22 日版和 12 月 2 日版均识别了该命令，并要求先登录。上表的并存测试走的是公开安装器。当天统一版安装器提供 `2.0.9`，通用 Grok 安装器在另一空 HOME 中提供 `1.0.100`。检查 `--version` 可以区分这两个渠道。日常账号的命令和 shell 配置在核查前后比对一致。[官方统一版安装器](https://x.ai/cli/unified/install.sh)、[通用安装器](https://x.ai/cli/install.sh)

## 修复前的 Tokage 对接情况

| 项目 | 观察与边界 |
| --- | --- |
| 登录和模型列表 | 日常旧版的 `status --format json` 返回已登录，`about --format json` 有订阅字段，`models` 可列出账号模型。统一版的三个入口均兼容现有 `status` 和 `about` JSON 命令。空 HOME 的状态明确为未登录，模型列表只给出 `default` 占位项。签名隔离桌面逐个选择三个入口，版本均为 `2.0.9`，状态均为「需要登录」。切回日常旧版后恢复就绪。 |
| 版本判断 | 生产适配器的范围是 `>= 2026.10.01`，记录样本也是日期版本。生产比较器接受本机旧版，判定 `2.0.9` 越界。按现有代码，其他探测本应返回「就绪」的统一版会被标为「版本不支持」。空账号桌面优先显示登录状态。 |
| 发起任务和流式输出 | 两个旧别名和 `grok` 均接受 Tokage 的 `-p --output-format stream-json --stream-partial-output`、`--model`、`--trust --workspace`、只读角色的 `--mode ask` 和 `--resume`。在断网的空 HOME 中运行三组实际参数，均到达登录检查，退出码为 1，没有输出模型事件。成功文本、工具事件、拒绝事件和完成标记仍需登录样本。 |
| 会话与权限 | 统一版文档给出的会话目录是 `~/.grok/sessions`。Tokage 当前扫描 `~/.cursor/chats`，Direct 的权限检查读取旧 Cursor 配置。在独立 HOME 中以生产 macOS Cursor 沙箱创建空文件，旧目录成功，Grok 会话目录返回 EPERM。终端接管命令还固定使用 `cursor-agent --resume`，并存时可能指向另一份 CLI。 |
| 用量和认证来源 | 当前 Cursor 路径识别 `CURSOR_API_KEY`，额度查询使用旧交互界面的 `/usage`。统一版帮助提供 `grok usage --json`，官方也支持 `XAI_API_KEY`。本轮没有使用有效的 xAI key 或已登录的 Grok 订阅，也没有发起在线额度查询。 |

统一版的 ACP 入口 `grok agent stdio` 接受真实的 `initialize` 并声明支持加载会话。创建空会话时返回需要认证。Tokage 现有 Cursor 适配器使用 headless CLI 和自己的流解析器，ACP 握手仅证明 CLI 提供该入口。[Tokage 启动参数与解析器](../src-tauri/crates/tokage-native/src/chat/cursor.rs)、[版本范围与终端接管](../src-tauri/crates/tokage-native/src/chat/adapter.rs)、[Tokage 会话读取](../src-tauri/crates/tokage-native/src/session.rs)、[官方会话目录](https://docs.grok.com/build/features/sessions)、[Grok 脚本和 ACP](https://docs.grok.com/build/cli/headless-scripting)

## 核查时列出的缺口

先让 Tokage 按别名解析出的实际版本区分旧 Cursor、Grok 1.x 和统一版 2.x，处理只装 `grok`、新旧并存及手动指定路径三种情况，并让终端恢复沿用选中的入口。随后补统一版的会话目录和权限读取，在已登录的隔离账号中验证流式任务、工具拒绝、跨进程恢复和额度归属。

核查基线为 `1c30aec`。独立构建的 Tokage CLI 执行了发现测试，桌面使用签名测试 App，对应产品提交 `c036c3f`，两者的应用源码相同。Cursor 原生回归 22 项通过，2 项真实调用测试跳过。模型调用和在线额度查询均为 0，测试 App 原生请求记录前后均为 15 条。[验证记录](reliability-evidence/cli-gaps/v03-cursor-grok-macos-20261203.json)


## V03 适配实现

Tokage 读取真实版本横幅识别统一版。在 `grok`、`agent`、`cursor-agent` 中优先选择统一版，显式路径优先。单独发行的 Grok 保留自己的检测项。新版和旧版共用 Cursor 的模型配置及 `stream-json` 协议。统一版使用自己的凭据和沙箱目录，订阅、API key 与自定义网关分别判断，配置 key 时不继承登录账号的套餐。套餐查询走 CLI 的 `usage --json`，沿用已有的在线查询授权。

2.0.9 的实测文件显示，可恢复的会话存在 `$GROK_HOME/agent-host/sessions/<id>/meta.json`。相邻的 `sessions/<工作区>/prompt_history.jsonl` 只记录提示历史。Tokage 按工作区读取会话元数据，分支和续聊都保留原生会话 ID，终端接管引用选中的可执行文件。

在本机用回环服务提供固定响应，由真实 2.0.9 运行文件工具、处理拒绝、分段输出并写入原生会话。通过 Tokage 的 `direct send` 记录到读取成功、受限命令进入待审批、第二个进程续接原 ID 和分支创建新 ID。请求费用与官方订阅的结果单独登记。[Grok 脚本接口](https://docs.grok.com/build/cli/headless-scripting)、[Grok 权限](https://docs.grok.com/build/features/permissions)

补测了两个发行版都提供 `grok` 和 `agent` 的情况。自动发现会继续检查 PATH 后面的同名文件，手动指定的路径仍只检查该文件。设置页刷新登录与额度查询使用同一个 Grok 环境。切到 API key 或自定义网关时，之前的订阅额度不会覆盖当前认证信息。旧 Cursor 和统一版各自保存额度的来源。

统一版的个人额度回执包含套餐内用量和独立的按量付费状态。设置页显示 CLI 报告的周期、剩余比例和重置时间，并在 CLI 提供时显示按量支出及其上限。一个套餐池用尽时，其他模型或按量付费仍可能可用，调度不会据此暂停整个 CLI。[官方套餐与用量说明](https://docs.grok.com/build/agents-window/help/models-and-usage/usage-limits)

## 官方订阅实测

通过这台 Mac 的 TUN 直连，用户在独立 HOME 完成 Grok 官方设备登录。CLI 报告套餐为 Pro+，默认模型为 `grok-4.7`。签名测试 App 的正常设置页能显示登录、网关和套餐。订阅服务短暂无法提供账号详情时，设置页仍显示已登录，套餐显示未知。服务恢复后重新读到了 Pro+。

| 验证 | 结果 |
| --- | --- |
| 官方首轮对话 | Tokage 的公开 `direct send` 收到两段文本，合起来为 `MAPLE`。CLI 报告了 token 用量，原生会话已落盘。 |
| 官方跨进程续聊 | Tokage 和 Grok 均记录了相同会话 ID，Grok 报告恢复成功。第二轮在 180 秒内只有会话和模型事件，期间 CLI 也记录了一次 TLS 握手失败。停止隔离子进程后，Tokage 将本轮核对为未知。回环服务的续聊和独立分支均已收到完整回复。 |
| 官方额度 | 在正常设置页开启查询并刷新后，`grok usage --json` 返回了月度套餐内用量、重置时间和按量付费关闭状态。桌面显示的剩余百分比与原值四舍五入到一位小数一致，持久化的重置时间与官方时间一致。测试结束时已关闭在线查询。 |
| 额度显示复测 | 将同一份官方 JSON 原样送入离线测试 CLI，用最终提交构建的签名 App 打开设置页，看到月度、剩余比例和按量付费关闭状态。此次回放新增 0 次官方查询。 |
| 命令发现 | 用真实的两个发行版验证了 8 种 PATH 组合，包括仅有 `grok`、仅有 `agent`、旧 Cursor 与统一版共存，以及独立 Grok 排在统一版前面。每个适配器均选中与自己匹配的可执行文件。 |

本轮官方对话请求共 2 次，官方只读额度命令 1 次。后端计费请求数和美元费用均未返回。测试 App 的原生对话记录在额度操作前后都是 15 条。回环和回执回放的模型请求没有发送给官方服务。[脱敏验收记录](reliability-evidence/cli-gaps/v03-cursor-grok-adapter-macos-20261203.json)
