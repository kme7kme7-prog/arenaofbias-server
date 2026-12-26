# 2026-12-27 · 自动审核改用华为云 MaaS 并设费用上限 · wsnxxxs

- 负责人：wsnxxxs ｜ 执行 AI：Claude Opus 5.6（Claude Code 桌面版）

## 本轮目标

用户要求把线上自动审核换成华为云 MaaS 的 `deepseek-v4.1-flash-1214`，思考强度 low，最多花 100 元。

## 改动

- 接口：`https://api.modelarts-maas.com/openai/v1` 没有 `/responses`（实测 404），`server/moderation.mjs` 改用 `/chat/completions`：`reasoning_effort`、`response_format` 的 `json_schema`、`image_url` 图片；按 `finish_reason` 判断完成、截断和安全过滤，错误码 `ModelArts.81011` 记 `api_content_filter`。`max_tokens` 由 25000 降为 8000。
- 费用上限：`createModerationBudget` 按接口地址累计费用，存入新表 `moderation_spend`（迁移 v66）。每次请求前预扣最坏费用，返回后按 usage 结算；账单不明时保留预扣。到上限记 `api_budget_exhausted` 转人工。
- 配置：默认接口、模型、思考强度改为上述值；新增 `MODERATION_BUDGET_YUAN`（默认 100）、`MODERATION_PRICE_INPUT`（2）、`MODERATION_PRICE_OUTPUT`（8）。单价取自华为云计费页（12-27 查阅）的高峰价，空闲时段减半、缓存命中更低，记账均不计这些折扣。
- `scripts/moderation-relay.mjs` 同步改为新接口。测试与文档同步。

## 验证

- check 229/0；全量 770/770（分两片并行：409 + 361）。
- 真实接口三件（页面缩略图代替正式截图）：普通页面 approved，赌博引流 rejected，隐藏注入 rejected，共 4.8 秒，记账 0.0233 元。上限设为 0.05 元时未发出请求，三件均转人工。
- 图片实测：6000×6000 约 1000 token，预扣按每张 1200 计。
- 正式服务器可连通 `api.modelarts-maas.com`（只读检查，未带密钥）。

## 明确没做

- 上限只管本服务的调用，同一密钥在别处的消费不计入。
- 本节写于提交前；上线过程与结果以服务器回执和 `/root/deploy-log.tsv` 为准。

## 遗留物

- 无。

## 下一步建议

- 在华为云控制台核对首日账单与 `moderation_spend` 的记账。
