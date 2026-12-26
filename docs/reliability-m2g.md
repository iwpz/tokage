# m2g：里程碑验收与证据归档

日期：2026-10-19。限定范围继续采用 [m2a](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/reliability-m2a.md)：本机 macOS arm64 / build 26A428，Claude Code 2.1.296 / haiku 官方订阅与 OpenCode 2.0.29 / deepseek/deepseek-flash 官方 API，session Full Auto、独立 worktree。历史实机通过只适用于对应源码和日期，不认证默认 CLI 的其他版本。

## 当前结论

m2g 完成，m2 按本文限定的本机分层验收与真实桌面抽样范围收口。两组选定组合均完成本轮自然语言正常路径与完整桌面 SIGKILL / 冷启动恢复；Claude 首次 OAuth revoked 负例与重新登录后的通过分别保留。未确认结果的请求保持 BLOCKED，不能重新派发模型或自动交付；这证明安全停止与接手边界，不证明被强杀的请求从未在服务商侧计费。

矩阵共 36 条：26 条通过、2 条历史失败已由独立新现场复验解决、8 条明确未测。未测项没有记作通过；本轮不认证真实远端断网 / 耗尽或完整桌面的每一强杀阶段。m3 日常可靠性尚未验收。

[完整报告及历史校验步骤](https://github.com/iwpz/tokage/blob/f21411800779c0986ecba4f082801c8280644cdc/docs/reliability-m2g.md)保留在 Git 历史中。当前 `npm run verify:reliability` 仅运行离线回归。新验收遵循[测试隔离规则](testing-isolation.md)。
