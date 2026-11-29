# 2026-11-29 · 游戏题目分类 · wsnxxxs

- 负责人：wsnxxxs ｜ 执行 AI：Claude Opus 5.5（Claude Code 桌面版）

## 本轮目标

用户要求新增一个游戏题目分类，注意设计，完成后直接上线正式站。

## 改动

- `server/categories.mjs`：`CATEGORIES` 加入 `游戏`。格式沿用非文本、非音频分类的 static / vite，进入盲评、排行榜、代表作与 Show1 题目，与静态网页、建模相同。
- `server/curated-boards.mjs`、`server/db.mjs`：游戏对应精选分区 `game`；末尾追加只增迁移 v63，`INSERT OR IGNORE` 分区「游戏」并在新增时递增精选版本号。
- `server/review.mjs`、`admin/admin.js`：审核导出与后台题目类型下拉加入游戏。
- `docs/api-contract.md`：`POST /api/questions` 的分类列表更新。
- 测试：精选迁移、分区映射、管理接口、等级榜与 v2 冻结基线的精选版本号随 v63 更新；新增游戏题落到 game 分区的断言。
- 前端配套在 ArenaGalleri 同日归档。

## 验证

- `npm run check`：226 文件 0 错误。
- `npm test`：736 项中 727 通过，9 项失败都在批量投稿 CLI（`batch-cli` / `batch-upload`），未改动的 main（d2b4eb0）在本机同样失败 9 项，原因是 macOS 临时目录经 `/var` → `/private/var` 符号链接，触发工具的根目录检查。
- 本地以演示数据包和演示库副本启动本轮后端：库升到 v63，game 分区排在第 5 位；发起游戏题、审核通过、目录输出 `templates: ["static"]`、精选开关落到 game、`/api/leaderboard?category=游戏` 返回 200。

## 明确没做

- 没有把游戏加入 `limits.board.composite`（只影响 v3 综合；正式站 v2 综合照常合并游戏票）。
- 没有加引导试运行的游戏子分类或测评点。

## 遗留物

无。

## 下一步建议

- 若以后正式启用 v3，再决定游戏是否进入综合权重。
- 游戏题积累后可在 `server/aspects.mjs` 与子分类表补充游戏项。
