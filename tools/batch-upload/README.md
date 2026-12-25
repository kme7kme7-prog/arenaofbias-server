# aob-batch

普通管理员在本地目录里准备一批作品，由人在网站上核对完整摘要后再上传；也可以先在网站生成一把 `aobk_` 批量上传密钥，`login` 保存后 `auth` 登记直接拿到上传令牌，免去每批一次的人工确认。作品保持未核验、待内容审查，不会因为调用者是管理员就自动公开。

完整步骤、限制和明确不要做的事见 [docs/batch-upload.md](../../docs/batch-upload.md)。`manifest.json` 要写的字段（含 `generationMode`、`humanIntervention`、`providerId`）见该文档的「manifest.json 字段」。有不知道的字段，先问用户，再写清单、再上传；不要一声不吭直接上传。

需要 Node.js ≥ 22.13。ZIP 校验用的 `zlib.crc32` 从 22.2.0 起才有；更旧的版本会在 `plan` 时直接失败。

```text
node tools/batch-upload/aob-batch.mjs login
node tools/batch-upload/aob-batch.mjs run --dir <批次目录>
```

`run` 一条命令依次完成 `plan`、`auth`、`upload`，不再需要 `~/.config/arenaofbias/batch-root`；`--dir` 指定的批次目录本身就是允许范围，只读取它内部的真实路径。`login` 从终端隐藏输入一行 `aobk_` 密钥并存进操作系统凭据库，`logout` 删除。`plan` 在本地限额内计算摘要（每批 200 件、压缩 100 MiB、解压 300 MiB，另有单件上限），并安全地写出 `plan.json`。它会读取一次 `https://api.arenaofbias.icu/api/catalog`，用来核对有提示词版本的题目是否填写了版本 id（例如 `long`），而不是中文标签（例如 `长提示词`）。读不到题库就不写 `plan.json`。`status` 和 `cancel` 之后只读这份本地记录，不再重读作品文件。`auth` 和 `upload` 只连接 `https://api.arenaofbias.icu`。令牌和密钥进操作系统凭据库，不进命令参数。功能默认关闭；在 kme7 明确允许试点之前，不要运行 `auth`、`upload`、`status` 或 `cancel`。

独立压缩包必须带上本目录里 CLI 会 import 的全部文件（含 `plan.mjs` 和 `variants.mjs`），不能只带入口脚本。
