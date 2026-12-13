# 2026-12-13 · Lv2+ 审题管理员 · wsnxxxs

- 负责人：wsnxxxs ｜ 执行 AI：Claude Sonnet 5.5（Claude Code 桌面版）

## 本轮目标

在 Lv2、Lv3 之间增加 2+ 级，开放题目审核权限，把用户 Louis 设为该级，提交推送上线。

## 改动

- `users.question_review`（迁移 v64）；`level` 仍为 2，用户与成员对象带 `questionReview`，`capabilities.canReviewQuestions`。
- 题目通过 / 拒绝（单个与批量）、审核页待审题目列表和计数对 Lv2+ 开放；非高级管理员只能处理待审题目。编辑、删除、全部题目、题目详情接口仍仅 Lv3。
- 成员列表筛选增加 `2+`（`2` 不再包含 2+）；角色接口、CLI、`/admin/` 用户页支持 `2+`。

## 验证

- `npm run check`：228 文件 0 错误。`npm test`：741/741。中途一次运行里 `recapture.test.mjs` 挂住，单独复跑和全量复跑均通过。
- 本节写于提交前，部署结果见服务器 `/root/aob-question-reviewer-20261213/` 与 `/root/deploy-log.tsv`。

## 明确没做

- Lv2+ 不能编辑、删除题目或改判已处理题目。

## 遗留物

无。

## 下一步建议

无。
