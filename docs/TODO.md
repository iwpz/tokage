# Tokage 项目 Todo

更新：2026-11-01（Asia/Tokyo）。整理基线：`cbcc7a3`。这是全项目唯一的当前施工清单，覆盖 App、CLI、共享 runtime、Provider、上下文、指标和发布。源码及精确提交的验收证据优先于旧 checkbox；本次仅整理排期，不实施下列产品改动，不发起模型调用或账号操作。

## 1. 状态和执行约定

- **待开发**：还需源码或产品改动；**待核查**：有具体风险，先确认当前生产路径再决定改动。
- **待验收**：已有实现/离线回归，仍缺指定真实环境证据；不把它重新算成“未开发”。
- **条件阻塞**：缺安装、账号、平台或合法异常环境；条件恢复前不重试、不制造故障。
- **用户暂停**：须用户明确恢复，不因本清单改排顺序而自动重启。
- `[x]` 只表示编号明确的范围已完成；父阶段必须完成所有必需子项及验收才关闭。没有百分比和预设完成日期。
- 各编号独立交付，提交包含编号。实现、相关回归、进度及证据一起提交；推送和发布按用户授权执行。
- 每项开始记录源码提交、写入范围、依赖、验收命令/场景、费用边界和停止条件。真实模型只用于对应已授权验收，不能以整理清单作为调用授权。
- 实机遵守 [测试隔离规范](testing-isolation.md)：external-ui-v1、已提交独立克隆、正常 UI、禁止 Store/DB 写入或内部驱动。Mock、离线、原生诊断、正常 UI、其他平台分别陈述。
- 同因连续两次失败停止付费重复调用；未知费用/模型/进程清理状态保持未知。真实账号自然到期或异常不以篡改个人凭据模拟。
- Claude 当前按用户最新说明：**本机未安装且不可访问**。历史曾安装/曾通过/账号 on hold 只属于原日期，不作为当前环境。全部 Claude 实机项统一进入 B01。

## 2. 已完成基线：不重复施工

- 普通会话、规划/审阅、Adapter 基础、安全/沙箱、存储与迁移、任务门禁、Git 提交/集成/交付已有实现及分层回归。旧 P0–P8、F0–F18 的“大阶段完成”不等于全部平台和异常实测通过。
- CLI 首版及共享 runtime sh1–sh4 已完成限定链路，App/CLI 采用同一高层服务。Codex 的真实并行、依赖、退出恢复、审查和交付已有正常 UI 记录；不再列“Codex 完整桌面从未验收”。见 [共享编排验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/shared-orchestration-validation.md)、[运行边界](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/shared-orchestration-runtime.md)。
- CLI 在线查询共享服务、权限、身份绑定缓存、取消和调度已实现。G5、U5 只在对应提交/当前 Mac/已有账号的限定范围通过；九个对话 Adapter 不等于全部认证变体都通过。见 [支持审计](cli-usage-support-audit.md)、[CLI 稳定性加固](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/cli-stability-hardening.md)。
- 上下文主会话 suggest、auto/撤销、FRESH 本地抽取及 Codex 合成新窗已限定验收；可选热报告、原生 Claude 和任务窗不在同一通过范围。见 [上下文验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m2e-acceptance.md)。
- 正常规划流式、停止竞态、历史分页及 Tasks 卡片已有专项实现/复验，保留 [规划 UI 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/planning-ui-acceptance.md)；不因旧记录中间段“待验”重复施工。

## 3. 施工顺序与依赖

默认主线：**T01 → T02 → T03 → T04 → T05 → T06 → T07 → T08 → T09 → T10 → T11 → T12**，每完成一项先交付再进入下一项。

- 第一批 T01–T05：已知缺陷、权威状态边界、质量/费用与可恢复性。先让成功和成本可信，再扩大优化。
- 第二批 T06–T12：扩展上下文至共享任务窗，修正复用输入并形成可追溯校准。
- 第三批 V01–V06：按可访问环境补真实验收。可在对应实现稳定后穿插，不因某一家 CLI 不可用阻塞整个主线。
- 第四批 R01–R04：连续真实试用与日常可靠性结论；R01 目前用户暂停，恢复须明确授权。
- 第五批 L01–L04：发布能力。可提前调查条件，但不先开放未经签名/验证的正式通道。
- B01/B02 为外部阻塞，X01/X02 为需求驱动扩展；均不作为 T01–T12 的前置。

依赖不是日期承诺。若核查证明能力已由新 runtime 覆盖，归档证据后关闭该子范围，不再给 legacy 路径补一套业务逻辑。

## 4. 第一批：正确性、可解释性与指标

- [x] **T01 · 修复会话历史的原型同名键崩溃**｜完成（特殊键组件回归＋当前 Mac 真实历史正常 UI 复验）。
  - 原 `SessionHistoryView.tsx` 以 `{}` 分组并调用 `.push`，`constructor` / `toString` / `__proto__` 可命中继承属性。改用安全键容器，并核查展开/搜索状态的同类键。
  - 验收：相关特殊键、正常分组、搜索清除/展开、选择状态有针对性回归；正常 UI 能读取对应历史。特殊字符串仅作本地数据测试，不作为真实模型名派发。
  - 原第十项尚未派发；单独完成本修复**不增加 9/20 计数**。若恢复原样本，须先重新冻结有效需求，不能事后补算旧尝试。见 [连续试用](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/reliability-m3a.md)。

  - T01-code：分组及展开状态改 Map，复合键无碰撞，共享名称与角色样式查询仅取自有属性；6 个新增缺陷用例在旧版失败，修复后全量 89 文件 / 590 项通过，构建、i18n、隔离检查通过。`01d9325` 独立 release 的真实历史读取/选择、搜索/清除/Escape、展开偏好复验通过，无新增模型请求；特殊键只在组件测试中构造，未写数据库或向服务商发送。见 [T01 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t01-history-acceptance.md)。

- [x] **T02 · 核对共享 runtime 与 legacy 的能力及退役边界**｜盘点及方案完成；实际清点 B02 / 退役 L04 未执行。
  - 列出普通主会话、共享任务窗、历史旧运行、Mock 的实际入口；核对上下文、审批、预算、恢复和用量归属，避免新能力只落到 legacyTaskRunner。
  - 制定旧活动运行/进程/journal 的只读清点方案。没有用户旧运行已收尾的证据，不删除真实旧引擎及兼容记录，不提供永久双写推进。
  - 验收：每个活跃入口有唯一状态 owner，旧记录只读/收尾规则明确，列出可删除代码及退出条件；退役执行若条件不足转 B02。见 [迁移操作](shared-orchestration-operations.md)。

  - 结果：App/CLI 共享 owner、普通聊天、旧 pipeline 与 Mock 分别定位；25 项前端＋18 项 runtime＋3 项旧 guard 回归通过。完整入口、能力差异、只读清点步骤和删除闸门见 [T02 核查](t02-runtime-boundaries.md)。未读取个人应用数据、未启动模型/桌面，未删 legacy。

- [x] **T03 · 校正首次通过、修复及人工接手的质量口径**｜只读质量/学习投影、生产接线及离线/组件回归完成。
  - T02 已确认共享运行接受证据与旧 task_outcomes/学习记录分属不同链路；先确定 runtime 到全局质量统计的可追溯、幂等投影，再从实际 attempt、gate、review、delivery 核对 outcome/firstPass/学习记录，区分首次通过、同窗修复、改派、人工接手和放弃；缺证据不补成功。
  - 验收：典型成功/失败/修复/改派/人工路径可追溯，重复事件不重复学习，预测先验与观察样本在界面中分开说明。只修核实的缺口，不预设当前所有 firstPass 都有错。

  - 结果：按 run/task 接受证据区分首次、修复、改派、重试、人工、停止/撤回与未知；重读不累加，旧未核验质量数据保留但不训练，空样本不再显示 100%。App/CLI 冻结学习输入已接核验观察，费用桥接仍留 T04。见 [T03 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t03-quality-acceptance.md)，未新增真实模型/桌面验收或恢复 9/20。

- [x] **T04 · 统一费用、估价与节省的展示及追溯**｜2026-11-01 完成实现与离线验证，依赖 T03。
  - T02 未发现共享 runtime usage 到旧全局看板的生产汇总桥接；先定义查询/派生统计方案及数据目录边界，再核对规划、执行、修复、报告、审查和改派费用归因；真实美元、知识包等价值、credits、tokens、未知值分别展示。未知不补零，反事实差额不称实测节省。
  - 验收：账本与看板可追到来源 receipt/turn，重放不重复计费，负差额与缺费用处理明确；记录人工救场耗时，未建立同任务同验收对照前不宣称优于单一强模型。

  - 结果：App 只读统一共享 runtime/旧回执，CLI 支持逐轮费用查询；新轮次冻结计价和阶段，未知/估价/原生单位独立，重复冲突拒绝、负对照差额保留，不汇总反事实“节省”；人工接手可申报用时。见 [T04 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t04-accounting-acceptance.md)，无新增真实模型或桌面验收。

- [x] **T05 · 阻塞状态与失败接手闭环**｜2026-11-01 完成实现与离线验证，依赖 T02、T03、T04。
  - 依据真实失败记录整理不可解释状态、重复人工修状态/清锁问题；统一展示失败原因、保留产物、工作目录/分支、恢复或接手动作。
  - 验收：取消、owner 中断、清理未知、门禁/审查拒绝、存储失败分别可理解且不误报成功；修复后复测受影响路径。没有对应证据不把“重启正常”视为根因解决。真实样本不足的分支进入 R03。
  - 结果：统一四视图失败/产物/恢复提示；读取错误与 worker 错误分离，接手响应绑定任务与计划；修复规划完成写入丢失后的恢复卡死，持久清理回执及正确 turn 事件保持失败证据，不自动接受或重发。见 [T05 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t05-recovery-acceptance.md)；真实异常与桌面观察留 R03。

## 5. 第二批：上下文、分流与复用

旧上下文 M3 拆入 T06–T12。M2 的原验收缺口分别记在 V01、V02、B01，旧编号用于追溯。

- [x] **T06 · 任务窗共用上下文规划与执行**｜2026-11-01 完成实现与离线验证，依赖 T02、T04。
  - 共享调度已有 choose_context 复用选择，本项补齐长任务多轮/追加消息前的 COMPACT/FRESH 决策与执行，不重建已有复用；明确上下文动作先准备，再注入 follow-up，保证取消、审批和重试不消费错误动作。
  - 验收：同输入主会话与任务窗规划一致；cooldown、硬阈值、保留载荷和实际线程切换有生产入口回归，off 不执行，未知能力不伪造压缩。
  - 结果：同任务修复/公开 AppendTaskMessage 复用主会话 resolver 与 draft 内核，先准备、验证后绑定发送；消息原文保留，取消/审批续传/重放不串动作，FRESH 保留工作树且核对新 thread，off 不执行上下文动作。见 [T06 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t06-task-context-acceptance.md)。任务窗原生 compact 未启用，T09–T12 参数/审计校准及真实模型/桌面验证仍待完成。

- [x] **T07 · 任务窗 suggest/auto 的可见动作与历史**｜2026-11-01 完成实现与离线验证，依赖 T06。
  - 在任务详情/看板提供建议、自动队列、撤销、失败和当前窗动作历史；复用现有组件与状态语义，不另建业务状态机。
  - 验收：建议、排队、已绑定、失败、完成/原生确认分别显示；撤销/切窗不串动作，不把承载轮完成当实际缩减。
  - 结果：任务详情/看板复用 T06 resolver 和准备记录，支持显式接受、持久排队/撤销及当前窗历史；精确校验来源/配置/授权，绑定与承载轮完成、原生确认分别呈现。见 [T07 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t07-task-context-acceptance.md)。真实模型/动作桌面 UI 保持待验。

- [x] **T08 · 显式指定目标任务与分流后规划**｜2026-11-01 完成实现、离线验证及正常桌面分流预览观察，依赖 T06、T07。
  - Composer 允许选择真实目标任务并传 `explicitTaskId`；失效/终态/不可追加任务明确处理，正常分流后在目标窗规划。
  - 验收：指定与自动分流、错误任务、任务完成/取消竞态、审批/follow-up 不串窗；含正常 UI 分流证据。
  - 结果：共享 Runtime Composer 传 explicitTaskId，先分流再在目标任务规划；服务端重验 source/config/授权，失效目标拒绝且保留草稿。普通桌面验证显式/自动/歧义/计划与独立请求预览，全程零新模型轮；实际目标窗续聊及竞态目前为离线证明，真实端到端留 R02。见 [T08 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t08-task-message-acceptance.md)。T09 已继续完成，下一施工项为 T10。

- [x] **T09 · 复用决策接真实模型和用量参数**｜2026-11-01 完成实现与离线验证，依赖 T02、T04、T06。
  - 共享 `execution::choose_context` 已接知识包价格/窗口/TTL 和上轮 usage，但 brief/baseline/增长/minSaving 等仍取默认值；优先补齐这些输入及来源。`findReusableWindow` 的固定参数属于旧兼容链，不能只改它就声称新 runtime 已修复。
  - 验收：不同模型价格/窗口、缓存冷热、未知用量及上下文余量改变选择；保留输入来源及估算标签，移除生产决策中的重复魔法参数。历史默认值仅作明确 fallback。

  - 结果：共享调度冻结 App/CLI 上下文设置，接实际执行 brief、窗口占用、同口径增长/用量及知识包价格、容量、缓存与任务画像；逐项保留来源与预测标签。Codex 累计输入/命令数不再冒充窗口占用/API 次数，旧轮次未核实值不参与自动复用；未知来源保守新窗。见 [T09 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t09-reuse-inputs-acceptance.md)。真实模型/桌面复用验收留 R02，下一项 T10。

- [x] **T10 · 复用身份约束与调度成本一致**｜2026-11-01 完成实现与离线验证，依赖 T09。
  - 核对 worktree/cwd、权限、角色、模型、信任和来源变化，变化不安全时强制新窗；匹配阶段复用加成与运行时复用采用同一假设。
  - 验收：运行中/其他目录/角色不符的窗不会复用，权限变更不能沿用旧许可；知识包调整在匹配与执行结果中可解释。

  - 结果：实际任务启动冻结配置/授权/模型参数/角色/scope/worktree 身份，调度及派发重验原生线程与目录占用、实际 Git 目录/分支/树和观察身份；变化不安全时新窗且不继承旧许可，错误 resume 线程在验收前阻断并失效。匹配/预算移除无实际窗口证据的预扣优惠。Runtime 96 项、matching 50 项及最终针对性复验通过，App/CLI 编译与隔离检查通过。见 [T10 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t10-window-identity-acceptance.md)；真实模型/桌面仍留 R02，下一项 T11。

- [x] **T11 · 复用审计与节省下钻**｜2026-11-01 完成实现与离线验证，依赖 T04、T10。
  - T09 核查发现 Codex exec 导出累计 usage，app-server last 为末次 API 快照；原始 receipt 保留，逐 Tokage turn 的费用估价归属尚未标准化。本项须校正累计差分/作用域，无法归属时保持未知，不能将当前 token 等价值当作已核实的逐轮成本。
  - 在真实复用成功/失败路径记录 REUSE/关联来源及拒绝原因；看板能按 action、attempt、turn 查看 CONTEXT/REUSE 的参数、基线、费用与结算状态。
  - 验收：重放幂等、失败不记成功、未知不显示已省金额，当前窗口与历史窗口关联准确。

  - 结果：冻结逐 attempt 决策、拒绝原因、resume intent 和实际 launch，审计区分跨任务预测、同任务续窗、FRESH 抑制、原生确认及任务验收；Dashboard/CLI 下钻来源/目标窗、参数、基线、承载轮费用和证据状态。Codex 显式累计快照按兼容基线做差量、扣除缓存读取，raw 与归属分开；缺作用域/基线、回退及旧普通会话计数保持未知，不计实测节省。Runtime 102 项、相关原生解析及账本/前端回归通过；见 [T11 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t11-context-audit-acceptance.md)。真实模型/桌面仍留 R02，下一项 T12。

- [x] **T12 · 配置与估计校准闭环**｜2026-11-01 完成实现与离线验证，依赖 T03、T04、T11。
  - 接入 brief/report token 上限及 rework_phi 的统一配置，核对已有默认值；仅用口径一致、费用和来源已知的结算事件回写 calibration/本地覆盖，设置最低样本与异常处理。
  - 验收：缺费用/未结算事件不参与校准，旧口径不污染新参数，配置持久化/迁移与 App/CLI 有效配置一致，样本不足明确说明；不使用原始费用未知的 Codex 样本伪造训练标签。
  - 结果：App/CLI 统一并冻结上下文预算、phi 与样本门槛；仅从已验收且来源/美元/价格口径明确的原生事件生成版本化本地价格覆盖，重复学习、旧数据、费用未知与异常样本不污染估计，样本不足明确显示。Runtime 108、context 53、App 30、CLI 24、前端 658 项通过，构建及接线/隔离检查通过。见 [T12 验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/t12-context-calibration-acceptance.md)。T01–T12 开发主线完成；真实模型/正常桌面校准仍待 V/R 阶段，B01 与暂停的 9/20 保持原状。

## 6. 第三批：已有实现的真实验收

- [x] **V01 · 热报告与已有报告复用**｜2026-11-25 完成限定 macOS 桌面验收。
  - 2026-11-19 已通过首轮热报告实测：macOS 隔离桌面使用 Codex GPT-6-Luna，原线程自动生成一次报告，新线程收到完整报告和原始请求。报告与承载的美元费用均未知。见 [首轮验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v01-warm-report-acceptance.md)。
  - 同日通过已有完整报告复用：热报告开关开启，发送后只启动一次新线程请求，旧线程新增零轮。新线程收到按预算截取的报告与逐字节一致的原始请求。见 [复用验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v01-existing-report-acceptance.md)。
  - 同日通过本地抽取：没有可复用报告，关闭额外报告生成后，新线程收到从上一轮问答本地提取的进展，以及逐字节一致的多行原始消息。见 [本地抽取验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v01-local-extraction-acceptance.md)。
  - 同日通过取消热报告复验：首次发现停止后原消息被自动发回旧线程。修复派发逻辑后，用 Luna 在报告进行中点击 Stop，32 秒后原消息仍完整留在队列，额外调用与新线程均为零。见 [取消验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v01-stop-warm-report-acceptance.md)。
  - 同日通过热报告期间撤权：通过项目菜单的「工作区授权」拒绝 Tokage 后，已启动的 Luna 报告完成，原始消息完整留在队列，报告后新增调用与新线程均为零。见 [撤权验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v01-revoke-workspace-acceptance.md)。
  - 2026-11-25 通过报告失败实测。原线程收到报告请求后，外部终止隔离应用记录的原生 Codex 报告进程。桌面显示失败，原始多行消息完整留在队列，未自动重发或新开窗口。见 [报告失败验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v01-report-failure-acceptance.md)。
  - 2026-11-25 通过已知费用结算。Aider / DeepSeek Flash 生成热报告后在新窗口完成原始请求。报告 0.00064 USD 与首轮 0.00045 USD 分开记账，结算一次，合计 0.00109 USD。见 [费用结算验收](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v01-known-cost-settlement-acceptance.md)。

- [x] **V02 · 上下文失败恢复与跨重启持久化**｜2026-12-03 完成限定 macOS 桌面验收。停止已绑定的上下文动作后，「重新排队」逐字节保留 218 字节原文和 Direct 模式，「忽略」保留空队列。正常重开后，两种选择、两条失败历史、「建议」设置及旧会话的 132 字节队首均保留。[V02 桌面验收记录](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v02-context-recovery-acceptance.md)
  - 先离线确认「停止」时机，再用隔离 App 的两个新会话各完成 2 次普通调用、停止 1 次已绑定的调用。新增 6 次，累计 15 次。恢复按钮、刷新历史和重开新增 0 次。[逐轮证据](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/reliability-evidence/context/v02-20261203/recovery-desktop.json)
  - 本次经用户同意，以不同签名标识的两个测试 App 在同一台 Mac 实测 WebKit 存储隔离。早期临时 WebView 的观察仅用于当时的测试。
  - 普通 UI 无法安全制造的存储故障保留离线分支，不破坏个人数据库。见 [M2.d](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m2d-failure-history.md)、[M2.e](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/05-context-lifecycle-engine/m2e-acceptance.md)。

- [ ] **V03 · CLI 版本、认证来源与能力矩阵核对**｜进行中。2026-12-03 已核对本机 Codex CLI 0.172.0 的版本、默认 ChatGPT 文件登录、会话能力和压缩路径。签名隔离桌面已复测具名 profile、已配置的 API key、两个本机网关，以及空钥匙串和自动存储。登录状态、当前网关和套餐已分开显示，来源不明的套餐显示「未知」。[Codex 核查与实测记录](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v03-codex-cli-audit.md)
  - 九个 Adapter 逐项记录已测版本、认证来源、对话/查询/原生会话/压缩/权限能力；核对升级后的 argv、事件 fixture、AdapterMeta 和 UI 提示，skip 单列。
  - Cursor 旧版和 Grok Build 统一版已按实际可执行文件区分。已接入登录、模型、流式任务、权限拒绝、原生会话、分支和各自的额度命令。8 种安装组合已验证。回环实测覆盖文件读取、权限拒绝、续聊和分支。官方 Pro+ 首轮流式回复、同会话恢复和桌面月度额度已验证，第二轮回复超时，结果保留为未知。[适配与实测](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v03-cursor-grok-cli-audit.md)
  - 按最新条款接入原版 Antigravity CLI。经过 AGY 登录的账号可用于计划、任务、只读委派和公开 Tokage CLI。Google 订阅额度已接官方 `agy --print /usage`，本机在线验收和原生压缩仍待完成。[AGY 条款与适配记录](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/v03-antigravity-cli-audit.md)
  - Codex 待补已登录钥匙串的正例，并核对自定义 `CODEX_HOME` 的会话发现。随后核对 Kiro 企业/IDC/namespace/region、OpenCode V1/V2/多账号/项目覆盖。Cursor、Copilot、AGY、Reasonix、Aider 按实际套餐/后端声明，不把全局钱包当任务账单。无环境组合标阻塞，不借用默认账号。
  - 含旧 Reasonix trust/写入/余额不足/异常网络的剩余组合、Aider 角色链与桌面 DAG、Gateway 真实授权等范围核对：后续已有证据的先销账，不能沿用旧“全部未验”。
  - 验收：每个声明可对应当前生产路径和证据，未支持能力有原因；高级能力按实测，不要求九家同时补齐全部功能。见 [支持审计](cli-usage-support-audit.md)。

- [ ] **V04 · 认证有效期与自然恢复**｜待验收，部分条件阻塞。
  - Reasonix 正常自然跨越回执有效期后的状态/恢复；旧到期日期已经过去，不等于观察完成，需要新有效样本。
  - Kiro 现有账号自然过期、官方刷新、同 profile 身份保持、固定查询重试及恢复；近期 CLI-STAB 加固按当前可用来源补新提交的真实回执。
  - Claude 生命周期统一 B01。验收保留原始时间、错误分类和官方恢复证据，不通过延长证明或更改令牌掩盖问题。

- [ ] **V05 · 真实异常、换号与恢复隔离**｜条件阻塞时不执行。
  - 合法专用环境或自然发生的 401/403、429/Retry-After、网络/代理故障；有两个合法账号且明确授权后正常外部换号，核对旧缓存、在途结果和下一派发边界。
  - 验收：认证失败不误作网络/成功，恢复不串身份，冷却不被手动刷新绕过，其他卡片不受牵连。禁止撞限流、篡改用户凭据或偷偷换号；fixture 只计离线回归。

- [ ] **V06 · 额度/钱包与官方独立对照**｜待验收，取决于官方页面/CLI 可访问。
  - 先 Cursor Included/Auto/API，再对现有来源逐类核对窗口、已用/剩余、unlimited、credits、金额/币种和来源时间。
  - 验收：同账号同周期接近时间对照、记录厂商延迟；无分母不造百分比，无美元/请求字段不推剩余次数。映射错误修回归，口径差异明示。

## 7. 第四批：日常可靠性与整体验收

- [ ] **R01 · 恢复第十项及连续真实需求试用**｜**用户暂停**，不得自动恢复。
  - 当前 9/20，自主交付 5、人工辅助/接手 4。恢复后先明确使用正常 App 或公开 CLI 入口、可用模型、需求、原测试、停止条件和新登记；第十项起只用外部正常 UI 规范。
  - 至少再完成 11 项并满足缺陷、新行为、多文件、增量场景覆盖；失败/放弃同样计入连续观察。共享迁移/上下文专项/本次文档整理不追加入样本。
  - 若 T01 已先修复，原第十项需重新冻结一个仍有效的需求，保留原未派发记录，禁止事后记成自主成功。见 [样本台账](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/reliability-m3a.md)。

- [ ] **R02 · 任务上下文与冷热复用端到端**｜待验收，依赖 T06–T12。
  - 长任务临近阈值前的 COMPACT/FRESH、显式分流、同模型相邻 DONE 的热窗复用、冷/无关任务新窗；核对 R9/R10、权限和实际线程，不能只检查规划返回值。
  - 保留失败与未触发样本，单列平台/provider范围；不需要等 Claude 恢复才验证其他可用 Adapter。

- [ ] **R03 · 复发缺陷与人工救场收敛**｜待核查/开发，依赖 R01 恢复并持续推进。
  - 对所有样本按平台、CLI、网络、规划、执行、门禁、交付归因；重复原因建独立缺陷、修复并复测，不能把清锁/改库当正常使用。
  - 验收：没有未解释的数据丢失、跨会话污染、越权推进、重复执行或错误成功；未知清理继续阻塞，用户可按公开操作接手。
  - T05 留给真实样本：当前代码的 OS 强杀/磁盘满/权限故障与外部正常桌面恢复；旧运行同时缺失 cleanup receipt/registry 的分支；真实 CLI 范围外记忆写入及多平台 owner/长期接手复发。离线恢复回归不抵扣这些样本。

- [ ] **R04 · 限定日常可靠性结论**｜依赖 T03–T05、R01–R03 及所选组合必需的 V 项。
  - 汇总交付结果、人工救场率、耗时和返工成本，明确样本、版本、平台与限制。20 项是最低观察门槛，不是可靠性概率保证。
  - 验收：当前支持范围和 README、恢复指引、指标、验收证据一致；不达标继续列缺陷，不因到期或单测绿灯宣布“全量可靠”。

## 8. 第五批：发布与长期维护

- [ ] **L01 · 持续回归与兼容升级门槛**｜桌面与 Server 发布均依赖离线回归，恢复后待 CI 复验。
  - [Reliability 工作流](../.github/workflows/reliability.yml) 在 PR 上跑 macOS ARM64 的 `npm run verify:reliability`；桌面与 Server 发布工作流先对同一提交运行此检查，通过后才进入构建。统一入口同时跑桌面 Rust workspace 和独立无头 CLI 的锁定依赖测试，并保留前端、构建、IPC、测试隔离和 CLI 协议基线检查。
  - 发布打包依赖回归通过，日志和汇总保存为独立 CI 产物。PR 会显示回归结果，强制通过后才能合并需在 GitHub 将该检查设为必需。
  - 2026-11-12 本机以 CI 编译配置通过全部 15 项检查，含前端 702 项、Rust workspace 897 项、无头 CLI 27 项。空缓存 `npm ci` 和工作流语法检查通过。前序失败已修复，涉及 i18n mock、Rust 计划与用量测试样例、CLI 锁文件和 IPC 调用扫描。
  - 升级依赖/CLI 保留协议 fixture 指纹、正常入口回归和版本降级提示；通用与专项 CLI 脚本覆盖统一汇总 pass/fail/skip。CI 默认不调用付费模型、不接入个人认证。
  - 验收：一次提交可复现必要检查，失败阻止合并/发布的策略明确；平台资源和发布权限不足先登记条件。

- [ ] **L02 · 定义包官方签名更新通道**｜暂缓，需正式发布密钥与渠道决策。
  - 当前 `OFFICIAL_MINISIGN_PUBKEY=None` 是有意关闭。确定正式密钥、私钥保管、公钥指纹、Release 元数据及包/签名资产，补事件监听与应用确认后才启用入口。
  - 验收：真实签名正向、篡改/散列/未知版本/网络失败拒绝；未配公钥零请求，私钥不入仓库，下载地址和关于页一致。用户自定义包下载维持原边界。

- [ ] **L03 · 发布平台矩阵、签名与性能证据**｜待验收，Linux/Windows 需对应机器。
  - 先固定正式支持的平台和 Adapter 组合，再验证安装/升级/卸载、权限/沙箱降级、取消进程树、会话恢复、代理与数据迁移；当前 Mac 通过不自动覆盖其他系统。
  - 补正式签名/公证、SHA-256 与关于页指纹，明确 ad-hoc 与正式渠道差别。实测冷启动、长日志/大 DAG、并发流式、内存及键盘/读屏流程，不把旧文档目标值当当前测量值。
  - 验收：可下载的精确发布物和校验、实际平台结果与未测边界齐全；Windows Full Auto 等安全降级不为发布放宽。

- [ ] **L04 · 旧运行退役与文档最终销账**｜依赖 T02、R04、所选发布组合通过。
  - 满足 B02 清点/对账后删除真实 legacy mutating 路径及不再使用的 IPC，Mock 只保留显式演示；备份/升级/回退规则可核查。
  - 清理旧引擎文档中失效的当前描述，更新架构/支持/发布说明；新增待办只写本文，验收文档只记录指定提交结果。
  - 验收：无双 owner/双写推进、旧历史可查、无孤立必需 IPC、无相互矛盾的当前完成声明。

## 9. 外部阻塞与按需扩展

- [ ] **B01 · Claude 全部实机验证**｜当前条件阻塞：本机未安装、无法访问。
  - 汇总原生 compact 能力及连续 manual boundary→用户轮、压缩/首轮费用、取消/失败，以及长期认证根因、官方刷新、注销/重登、Key/Gateway和其他平台。
  - 安装/账号恢复后重新确认版本与可用模型，另行登记，不继承历史版本通过。原 M2.c2/c3/e3 与 CLI-MGMT-R2 均归此处；既有合成协议回归仍有效，不能代替真实证明。主线不依赖 B01。

- [ ] **B02 · 用户旧活动运行与副作用清点**｜条件阻塞：尚无个人旧运行已全部收尾证据。
  - 按 [T02 只读清点方案](t02-runtime-boundaries.md#8-b02-只读清点方案本次未执行)，在明确数据根范围下清点 owner、原生进程、活动任务和 Git journal；正常取消/对账后才允许退役旧路径。时间过去、没有当前窗口或没有旧 UI 入口都不算完成。

- [ ] **X01 · 新增仅发现的 CLI Adapter**｜按需，优先级 P3，不批量开工。
  - 旧清单的 Grok、Qwen、Kimi、Qoder、Amp、Crush、Goose、Cline、Droid、Auggie、Muse、Trae 合并为一个扩展队列，实际名单先核对注册表。
  - 每家先确认官方非交互、正向认证、模型、流式/恢复、用量、沙箱与权限，再实现 Adapter、fixture及真实最小链路；只检测不宣称可对话，不为凑数量复制空实现。按用户实际使用需求选择首家。

- [ ] **X02 · 高级能力与非核心体验扩展**｜按需，优先级 P3。
  - 原生审批 callback、PTY compact、更多原生会话格式、Provider 后端/Gateway 扩展、完整焦点/事件通道、Debug surrogate/演示体验，仅在实际生产缺口确认后单独立项。
  - 已由共享 runtime 事件重放/当前 UI 替代的旧设计不再照图补接。Mock 成功不计真实 CLI 认证；付费 Debug surrogate 在共享自动执行中的明确不支持不视为安全门槛缺陷。

## 10. 迁移与维护记录

- [x] **DOC-01 · 合并全项目当前待办**：取代旧项目总表、专项修复、Sub-Agent、Reasonix、CLI 支持/用量、CLI 管理两表及上下文排期；共 9 个旧 Todo 文档，其中 `docs/TODO.md` 在原路径完全重写，其余 8 个删除。
- 删除的是排期入口，不删除历史验收、原生回执、失败样本或证据目录。旧契约附录提取到 [历史契约参考](reference/legacy-contracts.md)，它不是新规格；原始完整清单可从固定 Git 提交查阅。
- 旧可靠性/共享服务/CLI 开发计划保留为实施历史，不承担新排期。已有链接若引用旧具体章节，转固定提交快照；旧总入口改到本文。检查脚本中的文档指向同步更新，不改变检查逻辑。
- 本次评估没有新增真实运行或账号状态认证；“待核查”明确表示还需进入具体代码路径审计。以后每项完成写入提交及精确验证范围，不复制出第二份活跃 Todo。

本次 DOC-01 验证：30 个唯一未完成编号；变更文档的 292 个 Markdown 链接已做本地目标检查（固定提交外链未联网复验）；IPC 检查 142 命令、无未豁免生产调用缺口；纯文档及脚本注释变更，不重跑模型/桌面测试。

### 旧编号迁移索引

- P0–P8 / F0–F18 / Sub-Agent m1–m5：基础完成范围见第 2 节，残留兼容/运行退役 T02/L04/B02，真实可靠性 R01–R04，发布 L01–L03。
- 可靠性 m3a/m3b/m3c/m3d：R01 / T03–T04 / T05+R03 / R04；原 10/20 暂停保持。
- 上下文 M2 的 V01、V02 已完成限定桌面验收，Claude 实机项见 B01。上下文 M3.a–f 见 T06–T12、R02。
- CLI-MGMT-R1/R2/R3/R4/R5/R6：V04 / B01 / V05 / V03 / V06 / 本次文档统一；R6 历史范围已完成，不重复开发。
- U0–U6、G1–G6、U5-006/007/008：已有完成证据保留；真实剩余条件归 V03–V06、L03，不照旧冻结 checkbox 全部重做。
- Reasonix 旧 P0–P2 与 CLI 支持旧逐家清单：生产实现见源码和支持审计，缺失组合 V03/V04/V05，新增 Adapter X01。

### 固定历史源

整理前提交：`cbcc7a31e4dd034c5153b37557299a348ecbaf30`。以下仅供审计，不是活跃清单。

- [docs/TODO.md](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/docs/TODO.md)
- [docs/fix-todo.md](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/docs/fix-todo.md)
- [docs/sub_agent_work_todo.md](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/docs/sub_agent_work_todo.md)
- [docs/reasonix-dev-todo.md](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/docs/reasonix-dev-todo.md)
- [docs/cli-management-refactor-todo.md](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/docs/cli-management-refactor-todo.md)
- [docs/cli-management-remediation-todo.md](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/docs/cli-management-remediation-todo.md)
- [docs/05-context-lifecycle-engine/decision-wire-todo.md](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/docs/05-context-lifecycle-engine/decision-wire-todo.md)
- [cli-support-todo.md](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/cli-support-todo.md)
- [cli-usage-todo.md](https://github.com/iwpz/tokage/blob/cbcc7a31e4dd034c5153b37557299a348ecbaf30/cli-usage-todo.md)
