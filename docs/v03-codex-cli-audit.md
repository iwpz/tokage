# V03 · 本机 Codex CLI 核查

2026-12-03，macOS 27.0 arm64。隔离 Tokage 的「设置 → CLI 管理 → Codex CLI」显示 Ready、`0.172.0`、`~/.local/bin/codex` 和「ChatGPT · 订阅」。四项都与本机结果一致。本轮新增模型调用 0 次，测试 App 正常退出后仍有原来的 15 条调用记录。[本机、桌面与回归证据](reliability-evidence/cli-gaps/v03-codex-macos-20261203.json)

## 版本和登录来源

| 核对项 | 本机证据 |
| --- | --- |
| 可执行文件 | Tokage 显示的路径与终端解析到同一个独立安装包。该文件运行 `--version` 返回 `codex-cli 0.172.0`。适配器现有解析样本来自 0.160.0，其声明的兼容范围为 `>= 0.160.0, < 1`。 |
| 登录方式 | `codex login status` 返回 `Logged in using ChatGPT`。用同一可执行文件请求 `account/read`，保持 `refreshToken=false`，返回的账户类型也是 `chatgpt`。 |
| 凭据来源 | 在合成项目目录读取 CLI 的生效配置，凭据存储为 `file`，使用默认 provider。默认 Codex 目录下的 `auth.json` 标为 `chatgpt`。此次未选择自定义 profile，未发现 API Key 或地址覆盖，生效的 ChatGPT 服务地址属于官方域名。 |

桌面观察使用此前签名的测试 App B（产品提交 `1d534c9`），适配器和回归检查使用独立 checkout `4465153`。两版的 Codex 设置卡片、会话读取器、适配器能力和压缩路由相同。归档仅记录认证类型、存储方式和配置是否覆盖。在线额度查询保持关闭。[Codex 认证文档](https://learn.chatgpt.com/docs/auth)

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

独立 checkout 的原生适配层 437 项通过，32 项按配置跳过。上下文模块 51 项、相关前端 24 项和测试隔离检查通过。

V03 下一步核对 Codex 自定义 profile、第三方 provider 和系统钥匙串的身份归属。原生会话读取器当前固定扫描 `~/.codex/sessions` 下的 JSONL，自定义 `CODEX_HOME` 的会话发现仍需单独核对。其他 CLI 继续按 V03 清单逐项核对。[会话读取器](../src-tauri/crates/tokage-native/src/session.rs)
