# 2026-11-29 · 开发仓库补齐：数据包钉、本机测试、部署文档 · wsnxxxs

- 负责人：wsnxxxs ｜ 执行 AI：Claude Opus 5.5（Claude Code 桌面版）

## 本轮目标

游戏分类和 Sonnet 5.6（灰度）上线后，用户要求把开发仓库该补的都补好。

## 改动

- `datapack.json`：`commit` 由 `c8758eb`（数据仓 ff3573b，10-11）改为 `4c9f997`（数据仓 main 183c426）。数据仓同日补录了只在生产本地包里的 Xing4.1-Preview、HungerG、SWE-2.1 三条登记。
- `docs/deploy.md` 第 2 节：写明生产包自 10-13 起是本地构建、998 个文本文件为 CRLF，作品指纹按入口文件原始字节计算，换行未定前不对生产执行 `fetch:datapack`、`activate:datapack` 或 `scripts/datapack-sync.sh`。
- `docs/deploy.md` 第 3 节：生产 drop-in `zz-fixed-content-origin.conf` 里的 `SERVER_VERSION` 会覆盖 `.server-version`，部署时要同步改。
- `test/batch-cli.test.mjs`、`test/batch-upload.test.mjs`：临时目录经 `realpathSync` 取真实路径。macOS 的 tmpdir 经 `/var` → `/private/var` 符号链接，工具按设计拒绝，测试此前在本机失败 9 项。工具代码不变。

## 验证

- `npm run check` 226 文件 0 错误；`npm test` 736/736（macOS 本机）。
- 新包与生产 `.datapack/current`（`sonnet56-gray-20261129-local`）逐文件比对：路径同为 2293 个。去掉换行差异后，只有 `data.json` 的 `sourceCommit`/`sourceDirty` 和 astra-pro 两份 `build-info.json` 的构建时间不同；models 170、modelPool 302、tasks 等字段完全一致。
- 原始字节不同的 999 个文件中，338 个是作品入口 `index.html`。
- 服务器没有定时任务运行 `datapack-sync.sh`；生产数据包未变。

## 明确没做

- 没有激活新钉的包，也没有部署本轮提交：运行时不读取 `datapack.json`，测试与文档不影响线上。线上目录的 `datapack.json` 仍是旧值。
- 没有给激活脚本加指纹比对。是否加、换行以哪边为准，由负责人决定。

## 遗留物

无。

## 下一步建议

- 决定生产包与仓库的换行以哪边为准。若改用 LF 正式包，须先迁移库中按旧指纹记录的对局、资格票与票数归属；若保留 CRLF，须让正式包构建产出相同字节。
