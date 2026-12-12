# 2026-12-13 · 公开作品 large 入口标记 · kme7kme7-prog

- 负责人：kme7kme7-prog ｜ 执行 AI：pi

## 本轮目标

在公开作品 DTO 增加布尔 `large`，表示入口 HTML 是否 ≥ 8 MiB（8388608 字节），同时不公开精确字节数。

## 改动

- `server/library.mjs`：新增 `LARGE_ENTRY_BYTES = 8 * 1024 * 1024`，在 `toPublic` 的数据库作品分支输出 `large`。优先用 `server/capture.mjs` 的 `entryBytes(work)` 判断入口大小；入口不可读时回退到 `Number(work.bytes) >= LARGE_ENTRY_BYTES`。`bytes` 仍只在作者、管理员或 staff 的 privileged 视图中返回。精选作品早退分支未增加 `large`。
- `test/catalog-http.test.mjs`：新增用例，匿名 catalog/bootstrap 中投稿只有 `large` 布尔且没有 `bytes`；小作品为 `false`，8 MiB 入口作品为 `true`；作者和管理员仍能读取精确 `bytes`。
- `docs/api-contract.md`：记录 `large` 的含义与 8 MiB 阈值，说明公开响应不含精确 `bytes`，`bytes` 仍是作者/管理员特权字段。
- `HANDOFF.md`：顶部记录本轮状态为待合并。

## 验证

- `npm run check`：228 个文件，0 错误。
- `npm test`：最终 741/741 通过。
- 一次中间全量运行出现既有 `test/dots-moderation.test.mjs` 时序抖动（740/741，期望 `stale` 实得 `view-file:ok`）；单独重跑该文件 33/33，随后全量 741/741 通过。
- 针对性 `node --test test/catalog-http.test.mjs`：13/13 通过，包含新增的 `large` 用例。

## 明确没做

- 未执行 commit、push 或部署。
- 未改盲评抽组响应形状；抽组不走 `toPublic`。揭晓继续走 `toPublic`，身份已揭晓时才自然带上 `large`。
- 未公开精确 `bytes`，未改作者/管理员现有 `bytes` 行为。
- 未改部署脚本、nginx、CSP、作品文件或数据包。

## 遗留物

- 无。

## 下一步建议

- 合并到 `main` 后按既有只部署已推送提交的流程上线。
