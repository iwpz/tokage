# 04 · 模型定义包

[English](README.md) | **中文**

返回 [README](../../README.zh-CN.md)

## 1. 定义包做什么

定义包保存命令策略、价格、上下文上限、缓存特性，以及计划可以使用的领域名。格式见 [knowledge-pack.zh-CN.md](knowledge-pack.zh-CN.md)。

它不选择编排任务的模型。规划模型在每个任务上写 `assigned_model: PROVIDER:model`。对话使用用户选定的模型。

## 2. Tokage 核对什么

每个任务：

- `assigned_model` 是 `PROVIDER:model`，并且这一对在已安装目录中。
- 用户锁定的模型替换本次运行里规划模型写的名字。
- `write_scope` 落在本次运行的范围内。
- 验收命令通过命令策略和门禁允许列表。未确认的命令留给用户确认。
- 顺序只由 `depends_on` 决定。
- 供应商熔断时任务等待。失败后不另选模型。

领域是定义包领域表中的标签（`frontend-ui`、`backend-api`、`data-model`、`algorithm`、`integration`、`refactor`、`infra`、`testing`、`docs`、`review`、`general`）。`testing` 对应测试角色。`review` 对应审阅角色。

## 3. 价格

估算和记账读取定义包里的 Token 价格和缓存系数。未知价格保持未知。没有价格的锁定模型仍然可以执行。

## 4. 分层

内置、官方、自定义和逐字段覆盖合并成一份有效定义包。自定义层和覆盖层里的安全键只能收紧内置策略。官方更新通道在签名公钥配置之前关闭。内置包可以离线使用。

设置 → 模型能力展示合并后的定义包：价格、上下文、缓存和命令策略。
