# CLI 用量支持审计（U5-008）

当前摘要校正：2026-12-03（Grok Build 统一版与 Antigravity）、2026-11-27（Antigravity ACP）；上次校正：2026-11-18（provider-compliance-01–03）；原审计日期：2026-10-25。历史桌面基线：`b5d60c5`；G1–G3新增实现以当前提交及下述原生证据为准。这是当前查询能力审计，不是全部对话能力、平台、认证方式或厂商账单精度的认证。

最新整改入口见 [项目 Todo](TODO.md)；历史 U3/U6 条目与当前结果的逐项对应见 [冻结条目映射](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/cli-usage-todo.md#冻结条目到当前结果的映射cli-mgmt-r6)。

## 总体结论

八个现有对话适配器仍有受限生产在线查询路径：Claude、Codex、Cursor、Copilot、Aider、OpenCode、Reasonix、Kiro。Antigravity 使用官方 ACP。Google 登录和 Gemini API Key 均可用于已授权的代理任务，订阅额度仍可从官方 CLI 查看。各家接入和适用条款见 [CLI 合规声明](cli-compliance.zh-CN.md)。这里的“有路径”仅覆盖下述身份与来源；本机已有真实管理/UI 证据仍逐提交保留。Codex及Aider新增原生实测；594a91a已完成当前Mac/现有账号限定桌面验收（G5），失败和自动恢复保留。其他仅检测 CLI 不因注册或 Ready 获得查询支持。

所有专门在线查询默认关闭，须本机独立授权。启动先恢复权限/缓存、检测来源，再按每卡状态调度；普通扫描不清空全体历史，单卡刷新不取消其他卡片。查询权限与正常任务推理权限分开。历史账本、statusline/rollout 缓存、实时账号额度是不同数据，缺额度不等于没登录。

## 逐 CLI 范围与证据

- **Claude Code**（provider-compliance-02，2026-11-18）：登录状态和订阅账号绑定来自官方 `claude auth status`，Tokage 不再读取 Keychain 或 OAuth 凭据文件。只有 CLI 返回可识别的账号时绑定在线额度，查询仍用官方交互 `/usage`。API Key、第三方网关和云供应商保留原配置识别，且不套用订阅额度。旧版令牌诊断记录属于历史实现。
- **Cursor Agent 旧版**：官方订阅；当前 status 正向身份与 PTY `/usage` 证明合并，必须识别内置命令补全，沿用已有信任。6587486 本机 2026.10.22-27dcf5f / legacy Pro+ 的自动查询、自然扫描、停启和重启通过。Included/Auto/API 分项、Disabled 和原始日期保留。没有官方网页账单独立对照；不承诺精确剩余请求/美元，新套餐未知布局会失败。详见 [Cursor 验证](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/cursor-usage-validation.md)。
- **Grok Build 统一版**使用同一 Cursor 适配器，通过登录状态绑定当前订阅，再执行 `grok usage --json`。API key、自定义网关和独立 Grok 发行版各自识别。详见 [V03 适配与实测](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v03-cursor-grok-cli-audit.md)。
- **Copilot CLI**：SDK 管理 RPC 的当前认证账号与 quotaSnapshots，保留 requests 或 copilot_billing_units，unlimited 不编造分母；不是会话花费。24648e9 桌面自动查询及到期续查已有证据；用户在 CLI 内可看 usage，与早期 SDK 未认证分别保留。自定义供应商端点/其他认证组合不视为已验收。
- **Antigravity CLI**（V03，2026-12-03）通过官方 `agy acp` 运行 Google 登录或 Gemini API Key 的任务。Google 订阅额度走官方 `agy --print /usage --output-format json`，只接受管理命令回执，不读取 OAuth；API key 和自定义网关不套用这份额度。本机账号的在线验收仍待做。[V03 核查与实测](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v03-antigravity-cli-audit.md)
- **OpenCode**：V2 内置官方 DeepSeek integration、明确标准 baseURL、唯一活动 CLI 自管凭据，固定官方 balance GET。钱包不依赖当前项目默认模型，也不证明其他会话正在用 DeepSeek。CNY/USD 与 total/granted/topped-up 分开，不相加；钱包来源不阻断或恢复任意模型任务。24648e9 桌面初次网络失败后自动重试、跨卡刷新与扫描已有证据。G2b补充版本检测、V1全局配置/认证和V2无存储账号时的环境来源；本机V2真实查询584ms，V1仅契约测试。免费模型钱包、多活动账号、第三方网关仍拒绝猜测。见 [兼容边界](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/opencode-wallet-compatibility.md)。
- **Reasonix**：各自 Reasonix 全局配置与当前官方 DeepSeek 连接，独立读取凭据与绑定；不会读 OpenCode 配置或提示检查 OpenCode。固定 balance GET，钱包与会话/论坛登录分开；24648e9 桌面自动查询、刷新不干扰其他卡片及扫描已有证据。非官方 DeepSeek、其他模型供应商和未知配置布局未支持；Key 配置存在不等于实际账户余额可查询。
- **Kiro CLI**（provider-compliance-03，2026-11-18）：使用官方 CLI 的内置 `/usage`，由 CLI 处理认证。Tokage 仅用本地 provider/profile 元数据绑定单一社交账号，不提取 bearer token 或直连内部管理接口。保留 CLI 显示的预计套餐积分和重置日期，其他分池、精确重置时间及金额没有对应输出。旧 HTTP 快照不会成为新的 CLI 查询结果。
- **Codex CLI**：G1接入固定app-server账户额度管理协议，CLI自管ChatGPT file/default来源，回执accountId与当前CLI来源匹配，普通token旋转不当作换号；自定义profile/provider/keyring等拒绝借用旧文件。原生管理查询3464ms成功，2窗口/1数量，无thread/turn。修正共用UI忽略remaining credits和多桶标签的问题。594a91a限定桌面自动查询/扫描/撤销/重启已通过，见 [Codex验证](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/codex-usage-validation.md)。
- **Aider**：G2a新增明确命名的官方DeepSeek全局连接钱包，通过其自身shell/YAML/dotenv来源及固定官方余额GET，不读取OpenCode或任意项目模型。原生真实查询取得3个币种数量，无CLI聊天；钱包不熔断或恢复任意模型任务。非官方网关/未知插值/相对项目配置拒绝猜测，其他服务商不凭空提供通用余额；594a91a限定桌面自动查询/扫描/撤销/重启已通过，见 [Aider验证](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/aider-wallet-validation.md)。

上述旧组合版本详见 [U3 记录](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/cli-usage-u3.md)、[U5 桌面记录](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/reliability-evidence/cli-management-u5/validation.md)；不将旧提交单项通过写成 b5d60c5 对七家全部重新实测。

## 安全承诺同步

已同步中英文 README、00 架构、06 用量、09 R11、11 原生读取边界；界面 SourceNotice 链接指向实际 usage_query 模块，明确“本地读取 + 单独授权的服务商查询”。CLI 管理描述不再声称只有 CLI 调用，也不再声称原生永不读取必要凭据。

凭据只在原生内存和对应厂商的必要认证传输中使用，不进入模型、前端、普通存储或普通日志；不附带代码/对话，不经 Tokage 运营方。授权不导入/同步；关闭取消排队与在途请求、拒绝旧授权迟到结果。来源/路径/代次变更不复用旧账号数据。模型发起 shell 的凭据隔离规则继续生效。

## 当前限定通过与保留的验收缺口

- 新 Kiro 提交 b5d60c5 的正常桌面自动查询、在途撤销、跨卡隔离、两轮扫描以及授权开/关各一次重启已于 U5-007 通过；U5-004 按已覆盖本机组合完成。其他 CLI 的旧证据仍归属旧提交，不泛化为本轮全矩阵重测。
- 外部真实换号、Kiro expired bearer 正常刷新成功、各厂商真实 401/429/故障注入仍没有全部组合实机证据；离线回归不代替。
- Codex 与 Aider 的新增原生查询及 `594a91a` G5 正常桌面查询已按当前 Mac / 现有账号限定通过，见各自验证记录；仅检测 CLI、其他认证/套餐/平台无查询通过声明。额度与官方账单的延迟/精度仍受服务商限制。
- 临时 WebView 隔离不证明所有前端设置重启持久性。U6 全部发布门槛继续保留未完成；本次不自动发布或推送。

2026-10-25 G1–G4收口：Codex/Aider在线路径、OpenCode V1/环境、凭据旋转恢复、HTTP类型、Kiro官方刷新后重试及Claude内置/usage补全准备已实现；九适配器能力标记同步。当前完整实现和限制以 [缺口清单](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/cli-usage-gap-closure.md) 为准。当时594a91a独立包已构建签名，桌面复验因锁屏待用户解锁；后续解锁后的G5结论见下段，不把此前原生成功追认为当时UI通过。


G5续验收口：用户明确当前Mac/现有账号范围。594a91a九来源均真实自动返回；两轮自然扫描、跨卡隔离、在途撤销81秒、授权开/关正常重启及原时间缓存通过；旧失败与长间隔观察不追认为即时证据。最后关闭权限并正常退出。Reasonix模型验证回执超过24小时后Auth unknown与已授权DeepSeek钱包有效并存，未自动付费验证。其他平台/套餐/真实换号/独立账单与持久WebView限制不在通过声明内。详见 [当前收口](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/cli-usage-gap-closure.md#g5解锁后限定范围验收完成)。
