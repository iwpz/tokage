# V03 · 本机 Codex CLI 核查

2026-12-03，macOS 27.0 arm64，Codex CLI `0.172.0`。Tokage 的设置卡片已分开显示登录状态、当前网关和套餐。签名的隔离桌面版逐一选中本机两个网关，卡片地址均与 CLI 相符，套餐均显示「未知」。具名 profile 的管理命令失败时显示「未知」，本地已配置的 API key 显示「已配置 API key」。本轮模型调用 0 次、在线额度查询 0 次。[修正后的实测记录](reliability-evidence/cli-gaps/v03-codex-source-fix-20261203.json)

## 版本和登录来源

| 核对项 | 本机证据 |
| --- | --- |
| 可执行文件 | Tokage 显示的路径与终端解析到同一个独立安装包。该文件运行 `--version` 返回 `codex-cli 0.172.0`。适配器现有解析样本来自 0.160.0，其声明的兼容范围为 `>= 0.160.0, < 1`。 |
| 登录方式 | `codex login status` 返回 `Logged in using ChatGPT`。用同一可执行文件请求 `account/read`，保持 `refreshToken=false`，返回的账户类型也是 `chatgpt`。 |
| 凭据来源 | 在合成项目目录读取 CLI 的生效配置，凭据存储为 `file`，使用默认 provider。默认 Codex 目录下的 `auth.json` 标为 `chatgpt`。此次未选择自定义 profile，未发现 API Key 或地址覆盖，生效的 ChatGPT 服务地址属于官方域名。 |

首轮桌面观察使用此前签名的测试 App B（产品提交 `1d534c9`），适配器和回归检查使用独立 checkout `4465153`。两版的 Codex 设置卡片、会话读取器、适配器能力和压缩路由相同。归档仅记录认证类型、存储方式和配置是否覆盖。在线额度查询保持关闭。[首轮桌面证据](reliability-evidence/cli-gaps/v03-codex-macos-20261203.json)、[Codex 认证文档](https://learn.chatgpt.com/docs/auth)

## 修正前的对照 · 自定义 profile、网关和钥匙串

第二轮在隔离 App 的「自定义可执行路径」中切换启动器。每个启动器都运行本机同一份 Codex，仅为子进程设置待核对的选项或测试目录。网关 A 和 B 是日常配置中已有的两个 localhost 网关。用 CLI 的 `config/read` 核对实际选中的网关，再刷新桌面卡片。启动器禁止对外和回环 IP 连接，全程未向网关发请求。

| 场景 | Codex 0.172.0 的结果 | Tokage 设置卡片与判断 |
| --- | --- | --- |
| 自定义 `--profile named` | 单独的 `named.config.toml` 选择测试网关。相同基础配置下，仅选择该 profile 时，`debug prompt-input` 才读出指定标记，`mcp list` 才列出指定的已禁用条目。`--profile named login status` 因子命令不接受该选项而退出 1。 | 启动器统一传入 `--profile` 时显示「需要登录」，账号为空。实际失败在读取登录状态这一步，不能据此要求用户重新登录。 |
| 网关 A，要求 OpenAI 登录 | 通过 `-c model_provider=…` 选中 A。`config/read` 确认路由指向回环地址，`login status` 报 ChatGPT。 | 显示「ChatGPT · 订阅」和默认套餐，缺少网关标识。ChatGPT 与 CLI 报告的登录方式相符，套餐无法归到这个网关。 |
| 网关 B，无需 OpenAI 登录 | 以同样方式选中 B。`login status` 仍报 ChatGPT，`account/read` 却明确返回 `requiresOpenaiAuth=false`、账户为空。 | 与 A 显示相同。即使网关无需 OpenAI 登录，卡片也会把日常文件里的订阅和套餐带进来。两个网关的实际计费均未知。 |
| 系统钥匙串 `keyring` 和自动选择 `auto` | 本机强制 `keyring` 返回未登录，`account/read` 的账户也为空。`auto` 和默认 `file` 均报 ChatGPT。 | 强制钥匙串时显示「需要登录」，账号和套餐为空，这与本机结果相符。`auto` 显示「ChatGPT · 订阅」。本机缺少已登录的钥匙串样本。 |

另外两组使用真实 CLI 和隔离目录。文件中仅配置无效的示例 API key 时，`login status` 退出 0 并报告 `API key configured`，`account/read` 返回 `apiKey`，卡片仍显示「需要登录」。这里只核对本地识别，密钥可用性未经远端校验。另一个空目录在顶层配置中选择与网关 B 认证方式相同的测试网关，且没有 `auth.json`。CLI 报本地未登录，所选网关明确无需 OpenAI 认证，卡片同样显示「需要登录」。

当时的 Tokage 用 `login status` 的输出判断是否已登录，再从 `auth.json` 和基础配置读取计费方式、套餐和端点。离线对照把模拟的 CLI 登录结果固定为 ChatGPT、存储方式固定为 `keyring`，只替换 `auth.json`。文件缺失、旧 API key 模式、带套餐字段的旧 ChatGPT 文件，分别使生产读取器返回未知计费、按量计费、订阅及套餐。若顶层配置显式选择了自定义网关，读取器能标出该端点，仍可保留旧文件中的套餐。已登录钥匙串的桌面实测仍待独立测试凭据。[登录探测](../src-tauri/crates/tokage-native/src/providers.rs)、[账户与套餐读取](../src-tauri/crates/tokage-native/src/usage.rs)

第二轮原生读取器来自 `1c9fb43`，与签名测试 App 的登录探测、账户读取和设置卡片源码相同。原生回归 441 项通过，32 项跳过。在线额度查询关闭，测试 App 的原生调用记录始终为 15 条。结束时已恢复默认可执行路径，复核卡片并正常退出。[脱敏证据与核对范围](reliability-evidence/cli-gaps/v03-codex-auth-sources-20261203.json)

## 登录来源显示修正

设置卡片将 Codex 的登录状态、当前网关、套餐分成三行。`login status` 明确报告已配置 API key 时显示「已配置 API key」，不会显示密钥片段。命令报错或输出无法识别时显示「未知」。只有本机明确未登录且所选网关需要 OpenAI 身份时，才给出登录指引。若能确认未登录、但读不到网关配置，登录行仍显示「未登录」，卡片状态显示「登录态未知」。

Tokage 通过同一可执行文件的 App Server 读取生效配置，从中取得当前 provider 和端点。端点只显示协议、主机和端口。若启动器传入的 profile 使管理命令本身无法运行，则网关也显示「未知」。设置页核对的是 CLI 的全局配置，具体项目可以有自己的覆盖配置。配置探测沿用 CLI 已有的会话索引，避免为读一次配置而重新索引历史会话。

套餐必须来自可归属的官方 ChatGPT 文件登录。CLI 报告的凭据目录须与本地读取目录相符，登录文件中的工作区 ID 须与套餐字段所属令牌的工作区 ID 一致。自定义网关、API key、自动存储、钥匙串和来源不明时均显示「未知」。设置探测只请求配置，不发起模型调用或在线额度查询。[登录与路由探测](../src-tauri/crates/tokage-native/src/providers/codex_source.rs)、[套餐归属](../src-tauri/crates/tokage-native/src/usage.rs)

### 本机桌面复测

签名测试 App 从产品提交 `c036c3f` 构建。通过「设置 → CLI 管理 → 自定义可执行路径」依次切换并刷新。另用同一份 Codex 的 `modelProvider/list` 核对两个网关的名称、主机和端口。默认套餐与当前文件登录中的工作区核对，恢复默认路径后再比对一次。

| 场景 | 登录状态 | 当前网关 | 套餐 |
| --- | --- | --- | --- |
| 默认 ChatGPT 文件账号，及最后切回默认账号 | 已通过 ChatGPT 登录 | OpenAI | 与该账号的本地记录相符 |
| 本机网关 A，要求 OpenAI 身份 | 已通过 ChatGPT 登录 | 网关 A 的名称及回环地址 | 未知 |
| 本机网关 B，无需 OpenAI 身份 | 已通过 ChatGPT 登录 | 网关 B 的名称及回环地址 | 未知 |
| 启动器向管理命令传入 `--profile named`，CLI 拒绝该选项 | 未知 | 未知 | 未知 |
| 自定义 Codex 目录中的示例 API key | 已配置 API key | OpenAI | 未知 |
| 自定义目录，未登录，测试网关明确无需 OpenAI 身份 | 无需 OpenAI 登录 | 测试网关的名称及回环地址 | 未知 |
| 系统钥匙串，当前没有登录记录 | 未登录 | OpenAI | 未知 |
| 自动选择凭据存储 | 已通过 ChatGPT 登录 | OpenAI | 未知 |

第一版桌面候选在两个真实网关上均显示正确，使用非默认 Codex 目录时未能读取路由。复查发现本机 CLI 启动配置服务时需要打开已有的 `installation_id`。第二版为配置探测新建了空的 SQLite 目录。日常账号在这版的桌面复测中读取超时，网关和套餐均显示「未知」。最终版本沿用现有会话索引，保留原来的读取时限。修正后在同一批目录和启动器重跑了上表各项。API key 使用隔离目录内的示例值，验证范围是本地识别。真实网关未收发模型请求。测试结束时已恢复原可执行路径并退出隔离 App。原生请求记录前后均为 15 条。[脱敏桌面证据](reliability-evidence/cli-gaps/v03-codex-source-fix-20261203.json)

## 会话和压缩

桌面卡片列出「会话断点恢复」和「原生会话读取」。原生分叉、交互式原生压缩和后台原生压缩均未列为 Codex 的 Tokage 能力。[设置卡片](../src/components/settings/CliSettings.tsx)

| 操作 | Codex CLI 0.172.0 | Tokage 的显示与行为 |
| --- | --- | --- |
| 继续旧会话 | `codex exec resume <ID>` 用于非交互执行，`codex resume <ID>` 用于交互接管。 | 卡片显示「会话断点恢复」。复核同版本的两份 V02 真实请求，两次都传入上轮的线程 ID，原生线程 ID 保持一致并正常完成。适配器给终端接管生成 `codex resume <ID>`。 |
| 读取原生会话 | `thread/read` 可以按 ID 读取已保存的会话元数据。 | 卡片显示「原生会话读取」。在 V02 的四个测试线程中，三份本地 JSONL 都由生产读取器读出正确的 ID 和项目，CLI 也能按 ID 读回这三个。另一轮在刚收到线程 ID 时被停止，本次既没有找到对应 JSONL，CLI 按 ID 读取也返回错误。 |
| 分叉 | 交互式 `codex fork` 和非交互式 `codex exec fork` 都有本机命令帮助。 | 侧栏菜单有「分叉」。按当前适配器能力，Tokage 复制消息记录，下次发送时从新线程开始。本次从桌面核对了菜单，分叉后的派发路径由源码核对。 |
| 压缩 | 交互界面提供 `/compact`。本机生成的 App Server 协议也声明 `thread/compact/start`。 | Tokage 的 COMPACT 建议准备保留摘要，连同原消息送入新线程。V02 两个承载轮的 `resume` 和原生压缩指令都为空，旧消息列表长度为 0。本次刷新桌面历史仍显示 `COMPACT · USER · fresh`。两轮均通过「停止」结束，实际上下文缩减量未知。 |

0.172.0 的 `exec resume --help` 已列出 `--output-schema`。已校正适配器中有关该选项的旧注释。Tokage 的结构化审查仍使用完整候选提示开启新线程。以上核查区分了 CLI 提供的入口、Tokage 接入的能力和已执行过的操作。[适配器](../src-tauri/crates/tokage-native/src/chat/adapter.rs)、[分叉入口](../src/components/SessionActions.tsx)、[压缩路由](../src-tauri/crates/tokage-context/src/compact.rs)、[V02 真实请求](reliability-evidence/context/v02-20261203/recovery-desktop.json)、[Codex 交互命令](https://learn.chatgpt.com/docs/developer-commands?surface=cli)、[App Server 协议](https://learn.chatgpt.com/docs/app-server)

## 验证范围

首轮独立 checkout 的原生适配层 437 项通过，32 项按配置跳过。上下文模块 51 项、相关前端 24 项和测试隔离检查通过。

修正版的独立 checkout 通过原生测试 443 项，32 项按配置跳过，前端测试 728 项通过。TypeScript、桌面发布构建、双语键与测试隔离检查通过。已登录钥匙串的正例仍缺本机样本。原生会话读取器固定扫描 `~/.codex/sessions`，自定义 `CODEX_HOME` 的会话发现待核对。[会话读取器](../src-tauri/crates/tokage-native/src/session.rs)
