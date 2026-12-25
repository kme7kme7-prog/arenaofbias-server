---
name: Arena 批量上传
description: >-
  Use when an ordinary moderator wants to batch-upload local work folders to
  arenaofbias without SSH, via the aob-batch CLI and a batch upload key (or the
  legacy website confirmation flow).
---
# Arena 普通管理员本地批量上传

给没有 SSH 的普通管理员：本地每作品一个子目录 → 用 `aobk_` 密钥 `auth` 登记直接拿到上传令牌（或人在网站确认批次摘要）→ CLI 逐件上传。上传结果保持 **未核验 + 待内容审查**，三面关闭，不自动公开。

这不是仓库里的 Cursor Skill id `arena`。它随独立压缩包提供。装到 Cursor 或其他 AI 时，用这份文本替换旧包里的同名说明。

## 前置

- 服务端已部署且 `BATCH_UPLOAD=1`；否则登记/上传会 403。未打开之前不要运行 `auth`、`upload`、`status`、`cancel`。
- Node.js ≥ 22.13。ZIP 校验依赖 `zlib.crc32`（22.2.0 起）。Linux 还要有 `secret-tool`。凭据库不可用则停，不要改成把令牌写进文件。
- 小工具入口：`tools/batch-upload/aob-batch.mjs`。同目录的 `plan.mjs` 必须在一起。完整说明：`docs/batch-upload.md`。
- 固定只连 `https://api.arenaofbias.icu`；没有 `--token` / `--endpoint` / `--insecure`。确认页源必须是这个源。

## 人先准备

1. 准备批次目录：每个作品一个子目录，入口 `index.html`；不要放 `.env`、`.git`、`.ssh`、密钥、符号链接或硬链接。
2. 写 `manifest.json`（只写投稿事实）。要写哪些字段、哪些字段要先问用户，见下面「写 manifest.json：字段、先提问、禁止静默上传」。有不知道的字段时，先问用户，不要直接写清单或上传。作品键不能重复，也不能是 `__proto__`、`constructor`、`prototype`。`pipeline` / `role` / `autoVerify` / `publish` / `show_*` 即使写了也会被丢掉。
3. **密钥免确认（推荐）**：本人用已绑定邮箱的管理员账号登录网站 `/admin/batch.html`，生成一把 `aobk_` 密钥（只显示一次，立即复制）。之后 CLI 执行 `login` 保存，`auth` 登记直接签发上传令牌。若走旧人工确认，则用已登录的普通管理员账号打开 CLI 打印的确认页，对照完整摘要后再点确认。不要让自动化代替人确认。

## 写 manifest.json：字段、先提问、禁止静默上传

`manifest.json` 顶层是 `batch`（批次编号）和 `works`（作品数组）。每件作品可写这些字段：

| 字段 | 要求 |
| --- | --- |
| `key` | 作品键，批内不重复 |
| `dir` | 作品目录，批次内相对路径 |
| `task` | 题目 id |
| `title` | 标题，最多 40 字；留空时服务器生成默认标题 |
| `summary` | 简介，最多 200 字，可不写 |
| `modelId` / `modelName` | 至少填一个。`modelId` 是数据包里登记的模型 id；没有登记 id 时写 `modelName` |
| `vendor` | 厂商，只在自填且未登记的 `modelName` 上保留 |
| `effort` | 推理档位，必填：`Low`、`Medium`、`High`、`XHigh`、`Max`、`Ultra`、`Ultracode`、`Persistent`，其他非空写法也会保留 |
| `providerId` | 服务商，必填：`official`（官方）或 `unofficial`（非官方） |
| `harnessId` / `harnessOther` | 至少填一个，不能同时填。`harnessId` 是登记的 Harness id；没登记的写 `harnessOther` |
| `generationMode` | 生成方式：`single-turn`（单轮）或 `multi-turn`（多轮）。不写也能上传，但会以空值入库 |
| `humanIntervention` | 人工介入：`none`（仅初始提示，未修改代码）、`prompt-guided`（人工提示与指导，未改代码）、`code-edited`（人工修改了代码）。不写也能上传，但会以空值入库 |
| `promptVariant` | 题目有 `promptVariants` 时必填版本 id（如 `long`），不写标签 |
| `note` | 补充说明，最多 1000 字，可不写 |

`generationMode` 或 `humanIntervention` 缺失时，`plan`、登记和上传都不会报错，作品会以空值入库；留空的非文字作品不会进入盲评池。命令没有报错，不代表这两项已经填对。

**先提问：** 写 `manifest.json` 之前，逐件核对上表字段。用户没有明确说过、现有材料里也看不出来的字段，必须先问用户，拿到回答后再写清单，再上传。至少要问清：

- 是否一轮生成：`generationMode` 是 `single-turn`（单轮）还是 `multi-turn`（多轮）？
- 是否无人工介入：`humanIntervention` 是 `none`（仅初始提示，未修改代码）、`prompt-guided`（人工提示与指导，未改代码）还是 `code-edited`（人工修改了代码）？
- 服务商是官方还是非官方：`providerId` 是 `official` 还是 `unofficial`？
- 模型、推理档位、Harness；题目有多个提示词版本时，还要问版本 id。

**不要写死：** 不要把所有作品都写成单轮、无人工介入或官方。`docs/batch-upload.md` 示例里的 `single-turn`、`none`、`official` 只是示例，不是默认值。按用户对这一批或这一件的回答填写，不同作品可以不同。

**禁止静默上传：** 还有字段不知道、用户还没回答时，停下来继续问，不要写清单，不要运行 `plan`、`run` 或 `upload`，不要一声不吭直接上传，也不要自己猜一个值。用户明确说某项不知道或不想填时，先告诉用户留空的后果，由用户决定是否留空后再继续。


## 命令顺序

```text
node tools/batch-upload/aob-batch.mjs login
node tools/batch-upload/aob-batch.mjs run --dir <批次目录>
```

第一次 `login` 保存密钥。之后每批用一条 `run`，它依次完成 `plan`、`auth`、`upload`。需要分步时仍可单独执行：

```text
node tools/batch-upload/aob-batch.mjs plan --dir <批次目录>
node tools/batch-upload/aob-batch.mjs auth --dir <同一目录>
node tools/batch-upload/aob-batch.mjs upload --dir <同一目录>
node tools/batch-upload/aob-batch.mjs status --dir <同一目录>
node tools/batch-upload/aob-batch.mjs cancel --dir <同一目录>
node tools/batch-upload/aob-batch.mjs logout
```

- `login`：从终端隐藏输入一行 `aobk_` 密钥（不回显，不走命令参数和环境变量），存进 OS 凭据库，账户名 `key:upload`。`logout` 删除。
- `plan`：在本地算摘要，并读取一次 `https://api.arenaofbias.icu/api/catalog` 来核对提示词版本。有 `promptVariants` 的题目必须写版本 id（如 `long`），不要写标签（如 `长提示词`）。读不到题库就停止，不写 `plan.json`。限额是每批 100 件、压缩 100 MiB、解压 300 MiB，单件压缩 30 MiB、解压 150 MiB。写出的 `plan.json` 不跟随符号链接，也不截断意外文件。
- `auth`：先读 `key:upload`，带 `Bearer aobk_` 登记，服务器直接返回 `aobb_` 上传令牌并存入凭据库，不打印确认页、不轮询；连到旧服务器时保留旧确认页轮询兼容路径。
- `upload`：一次一件；断点可重试同作品键；内容变了服务器 409，不覆盖。
- `status` / `cancel`：只读 `plan.json` 里的批次编号和凭据库里的令牌。作品文件被移走后仍可查询或取消。`cancel` 只取消未提交暂存。

## 硬规矩（AI 必须遵守）

- 不要把网站 Cookie、dots 令牌、批量上传密钥 `aobk_` 或批量上传令牌写进聊天、命令参数、环境变量或日志。
- 不要设置 `AOB_BATCH_CATALOG_FILE`。那只给仓库测试替换题库快照；设置后 `plan` 不再读官方题库。
- 不再需要 `~/.config/arenaofbias/batch-root`。`--dir` 指定的批次目录本身就是允许范围：批次目录如果是符号链接会被拒绝；作品目录必须是批次内的相对路径，不能是绝对路径，也不能含 `..`；批次目录里的符号链接、硬链接、隐藏文件（如 `.env`）和 `.git`、`.ssh`、密钥类文件仍会被拒绝；每个文件打开前后都会核对真实路径，真实路径必须落在批次目录内部。
- 不要扫描批次目录以外的路径，不要跟随符号链接，不要读取 `.env` / 密钥文件去“帮忙”。
- 不要在 `generationMode`、`humanIntervention`、`providerId` 等投稿字段还不知道时直接上传；先问用户。
- 不要声称可以跳过审核或直接公开；服务端强制 unverified + pending。
- 不要声称 macOS 秘密“永远不会出现在进程内存里”。它不在 argv 里；`security` 从标准输入读，并且有大约 128 字节的提示上限。
- 同一 OS 用户若能解锁凭据库，理论上可读令牌——真正边界是人确认摘要 + 服务端每次重查角色/吊销/过期。

## 汇报

上传结束后汇总：成功 workId、幂等回放、409/403/429/507 失败原因；提醒管理员去审核页人工核验。
