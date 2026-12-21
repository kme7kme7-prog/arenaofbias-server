# 2026-12-22 · 收紧服务器旧副本清理规则 · wsnxxxs

- 负责人：wsnxxxs ｜ 执行 AI：Claude（Claude Code 桌面版）

## 本轮目标

服务器根盘反复占满。提交 12-14 已确认并写好的清理规则，补齐归档。

## 改动

只改 `scripts/cleanup-retention.sh`：

- Gallery、show1、总入口的旧副本每站只留 2 份：回滚用的 `*.prev` 加最新的 1 份其他副本，不设保留天数。`show1-dist.before-*` 纳入限额。
- `/root/backups/guided-trial-prev-*` 只留最新 2 份。
- `/root/aob-*/stage`、`stage-*` 超过 3 天删除，作业目录里的其他内容不动。
- `.keep` 标记照旧跳过；数据库快照、归档仓库和数据包的规则未改。

## 验证

- 12-14：在服务器以 `DRY_RUN=1` 试运行，列出 30 个超过 3 天的暂存目录，未删除；网站副本规则用一套假目录测试，保留与删除结果符合上述规则。
- 12-22：`bash -n` 通过；`npm run check`、`npm test` 结果见 `HANDOFF.md`。

## 明确没做

- 没有装到服务器。12-22 只读核对，`/root/cleanup-retention.sh` 仍是旧版。

## 遗留物

无。

## 下一步建议

安装前先备份旧脚本并再跑一次 `DRY_RUN=1`，按 `docs/deploy.md` 第 0 节记录。
