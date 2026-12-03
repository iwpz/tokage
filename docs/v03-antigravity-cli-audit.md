# V03 · Antigravity CLI 条款与接入

2026-12-03 核对 Google Antigravity 最新附加条款。第 6 条允许其他产品用 ACP、headless 等官方接口调用原版 Antigravity，也允许把它当作工具或子 agent。Google 保留对直接复用 OAuth 凭据、改动或绕过官方运行时、把运行时用作模型转发代理，以及共用个人权益的限制。企业账号还适用管理员接受的协议。[Google Antigravity 附加条款](https://antigravity.google/terms) · [Google 关于其他 agent 和 headless 的说明](https://antigravity.google/docs/faq?authuser=1)

## Tokage 接入方式

Tokage 通过 stdio 启动官方 `agy acp`，使用自己的 ACP 客户端标识。Google 登录由 AGY 完成，Tokage 用官方协议申请会话、确认模型和权限模式，再提交任务。登录凭据、原生会话和供应商工具由 AGY 管理。公开 Tokage CLI 在已授权任务中用同样的 ACP 握手确认登录和模型，桌面设置仍可先单独验证。Gemini API key 和 Gemini 兼容网关走显式密钥认证。[Google ACP 文档](https://antigravity.google/docs/ide/extensions/acp/) · [Google 登录和 API key 配置](https://antigravity.google/docs/install?tab=cli)

Google 登录现可选为桌面对话模型、规划模型、执行模型及其他 agent 的只读委派模型，也可通过公开 Tokage CLI 派发。项目/工作区信任仍是前提。规划、审查和委派带操作系统写入限制。已有 Full-auto 授权的执行角色可使用 AGY 的原生权限选项，要求 Tokage 启用工作区沙箱。常规 ACP 工具确认请求由 Tokage 取消，可在 AGY 原生终端审核。AGY 使用自身的套餐和积分设置。[Google ACP 权限说明](https://antigravity.google/docs/ide/extensions/acp/) · [Google AI 积分设置](https://antigravity.google/docs/cli/credits/)

## 本机能力核对

| 功能 | 本机 AGY 1.5.22 和 Tokage |
| --- | --- |
| 安装和认证 | 本机入口为官方 `agy`。无凭据隔离环境中，ACP v1 握手成功，打开会话返回需要认证。 |
| 模型和对话 | 原版 AGY 的 ACP 回环实测获得模型、思考级别和权限模式选项，并分段返回文本及 token 用量。Tokage 使用现有 ACP 解析和会话请求处理代理任务。 |
| 会话 | ACP 声明支持加载、续接和列出会话。隔离回环实测了本地会话列表，以及第二个进程用同一个 ID 延续会话。原生分支功能未在 Tokage 启用。 |
| 上下文压缩 | 官方 `/compact` 支持原生终端及官方 headless。另有 `agy conversations compact --dry-run` 预览磁盘整理。Tokage 仍未声明 AGY 原生压缩执行能力。 |
| 额度 | 官方 `agy --print /usage --output-format json`。只接受 `status=SUCCESS`、`command.name=usage`、`num_turns=0` 且本次 token 为 0 的回执。不读取 OAuth。Gemini API key 与自定义网关不借用 Google 订阅额度。本机账号的在线验收仍待做。 |

[官方 Headless 文档](https://antigravity.google/docs/cli/headless/) · [官方会话管理](https://antigravity.google/docs/cli/conversations/) · [官方 /compact 文档](https://antigravity.google/docs/commands/compact/) · [官方额度说明](https://antigravity.google/docs/cli/commands/usage/)

## 验收

从已提交代码构建公开 Tokage CLI，使用隔离的 ACP 测试程序走正常入口。未信任的工作区拒绝派发，未登录时在提交提示前结束，普通直聊取消了要求进一步确认的工具，并能在重新启动进程后继续原会话。生成计划须确认工作区信任。规划和独立审查均实测禁止写入。确认计划后，执行在独立工作区生成了通过门禁的任务提交，停在等待合并，目标检出仍在原提交。

真实 AGY 1.5.22 使用隔离目录和本机回环模型验证协议。公开 Tokage 流程使用离线测试程序验证授权和派发，两类验证共使用 0 次官方模型调用和 0 次在线账号额度查询。个人订阅的线上回复与真实账号的桌面委派仍待实测。[脱敏验收记录](reliability-evidence/cli-gaps/v03-antigravity-acp-macos-20261203.json)
