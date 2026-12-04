# 04 · Model definition pack

**English** | [中文](README.zh-CN.md)

Back to [README](../../README.md)

## 1. What the pack is for

The pack holds command policy, prices, context limits, cache behavior, and the domain names a plan may use. Schema: [knowledge-pack.md](knowledge-pack.md).

It does not choose an orchestration model. The planning model writes `assigned_model: PROVIDER:model` on every task. Chat mode uses the model the user picked.

## 2. What Tokage checks

For each task:

- `assigned_model` is `PROVIDER:model` and that pair is in the installed catalog.
- A user-locked model replaces the planner's name for the run.
- `write_scope` stays inside the run's scope.
- Acceptance commands pass command policy and the gate allowlist. Unconfirmed commands stay visible for the user to confirm.
- `depends_on` is the only ordering control.
- A melted provider pauses the task. A failure does not select another model.

Domain is a label from the pack's domain list (`frontend-ui`, `backend-api`, `data-model`, `algorithm`, `integration`, `refactor`, `infra`, `testing`, `docs`, `review`, `general`). `testing` maps to the tester role. `review` maps to the reviewer role.

## 3. Prices

Estimates and accounting read the pack's token prices and cache multipliers. Unknown price stays unknown. A locked model with no price is still accepted.

## 4. Layers

Built-in, official, custom, and per-field overrides merge into one effective pack. Security keys in a custom or override layer can only tighten the built-in policy. The official update channel is off until its signing key is configured. The built-in pack works offline.

Settings → Model capabilities shows the merged pack: prices, context, cache, and command policy.
