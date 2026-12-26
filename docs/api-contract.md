# API 契约 · arenaofbias-server

## 竞技场收录作品的稳定内容地址（2026-10-03）

- Show1 `GET /api/works` 的公开 datapack 作品使用 `c<32hex>` 内容 origin；地址为持久化随机索引，按 task/id 联合识别，SQLite v37 追加 `curated_content_keys` 表。正常重启、再次拉清单不换键，不需要签名 secret。投稿 `w` 地址不变。
- 仅当前数据包中的公开、开启娱乐池且有内容目录的作品可取得 `c` 键。每次 GET/HEAD（含条件请求和子资源）重新从当前目录读取作品并检查公开条件和娱乐开关；移出目录或关闭娱乐池后旧地址返回 410。公开内容使用下文 3.12 的浏览器私有强制验证策略；键本身不授予权限。
- `p` 仍是作者/管理员私看与截图机的 bearer 预览源：一小时有效、重启失效。已有有效 `p` 无需迁移，新索引不延长或改变它的权限。
- `c` HTML 注入就绪探针：在其他阻塞脚本前首先发送 `aob:work-loading`，随后按原时序发送 `aob:work-ready`；竞技场请求其他已有作品源时用 `aob=prev` 请求同一探针，普通 `w` 地址未带此参数时保持原样。错误页不发送上述消息。父页等待文档到达最多二十秒；当前作品窗口首次 loading 或 iframe 文档 load 后，给该文档十秒就绪等待，重复信号不续期。初始 about:blank 不算文档到达，自动恢复仍仅一次。CSP 和部署配置不变。

> 本文档是「娱乐面 React 站」与「专业面静态画廊」两个前端对接本后端的**唯一硬接口文档**。
> 文中全部端点、字段、状态码与限制均以 `server/` 目录当前代码为准逐条核实；
> 与代码现状存在出入、或尚待双方确认之处，均以「**待拍板**」标出。
>
> 核实基准：`server/app.mjs`（路由表）、`auth.mjs`、`library.mjs`、`arena.mjs`、`catalog.mjs`、`ranking.mjs`、`config.mjs`、`http.mjs`、`content.mjs`、`db.mjs`。

---

## 1. 总述

### 1.1 服务定位

本服务是整个体系中**唯一的动态服务与唯一写库者**，负责账号、投票、排行榜、投稿审核与作品沙盒伺服。`ArenaGalleri` 提供静态画廊前端与原作展示，`arenaofbias` 提供主站，`arenaofbias-server` 提供动态 API、数据库、`/admin/` 管理页面和投稿沙盒，`arenaofbias-data` 构建后端读取的数据包数据包。两个用户前端各自部署并调用本服务；数据库（`DATA_DIR/platform.db`）由本服务独占，前端不直接读写。旧 same-prompt-gallery 已归档。

SQLite v53 仅追加有效 arena 票时间序、用户/题目历史、可清理对局过期时间及审计 action/id 四个查询索引；API 字段、业务行、投票归属、排名和权限口径保持。

SQLite v54 为引导式盲评测试版新增 `guided_matches` 与 `guided_trial_votes` 两张独立表（见 §3.8、§3.9），不改 `votes`、`matches` 等旧表，任何榜单都不读这两张表；只有管理员的测试版维度图（§3.9.1）读取 `guided_trial_votes`。

服务同时监听**两个端口**：

| 端口 | 默认 | 职责 |
| --- | --- | --- |
| 站点 / API 端口 | 5173 | 全部 `/api/*` 接口、`/admin/` 管理页面、`/media/*` 投稿媒体和数据包静态资源 |
| 作品内容端口 | 5180 | 按令牌子域伺服单个作品目录（沙盒隔离，见 3.12） |

### 1.2 Base URL

| 环境 | Base URL |
| --- | --- |
| 代码默认 | `http://localhost:5173`（API 与媒体）；作品内容为 `http://{token}.localhost:5180`；启动仍需提供 `DIST_DIR` 数据包 |
| 2026-09-28 本机联调 | 前端 `http://localhost:4175`；API 与媒体 `http://localhost:5190`；作品内容 `http://{token}.localhost:5191`。后端设 `PORT=5190`、`CONTENT_PORT=5191`、`SITE_ORIGINS=http://localhost:4175`、`DIST_DIR=<已构建数据包目录>`、`DATA_DIR=<隔离运行目录>`、`CAPTURE=0`；前端 API base URL 指向 `http://localhost:5190/` |
| 生产环境 | 正式 API 为 `https://api.arenaofbias.icu`，由 systemd `arenaofbias-server` 管理，API 监听 `127.0.0.1:5273`、作品监听 `127.0.0.1:5180`；作品源为 `*.w.arenaofbias.icu`。最近已记录发布版本见 [HANDOFF](../HANDOFF.md)，每次部署仍须现场核对。作品迁至独立可注册主域仍是已知运维项。 |

作品内容 URL 不写在各端点文档里逐个列出，而是由响应字段（`bootstrap.site.content`、作品对象的 `scene`、对战对象的 `a`/`b`）以完整 URL 形式下发，前端直接消费，不自行拼接。投稿 `captures` / `cover` 返回相对路径 `media/...`，前端以 API 站点根解析；数据包 `scene` 路径取自画廊所用数据包。

`captures`、`cover` 和预览字段（`previewModel` / `previewPoster` / `previewCapture`，可带 `?v=`）都是相对路径，作品 `scene` 是独立内容源的绝对地址。本进程不读取 `MEDIA_CDN_BASE_URL`，也不把媒体字段改成绝对地址。动态 `media/...`（包括 `media/references/` 与 `media/pack-references/`）必须由前端解析到 API 根并逐次验权，不能切到无条件 CDN；Gallery 附稳定 `access=20261026` 参数避开旧 301 浏览器缓存，参数不授予权限。私密模型只向精确配置的 API origin、其 `media/` 目录且无内嵌账号密码的 URL 携带跨源会话；静态 CDN 与第三方地址不扩大凭据范围。

Gallery 的 `MEDIA_CDN_BASE_URL` 只切换静态 `assets/scenes/`，空或不设置保持画廊同源。场景 COS 键是 `assets/scenes/`，本服务不写这些文件。历史 Phase A 曾同步 170 个场景 `*.sbox` 与 `media/` 下的 jpg、`preview.sbox`；存量对象不代表仍可匿名公开。COS 动态媒体镜像默认关闭，未来每次读取均验权的 CDN 实际建成后才可显式启用，见 3.11 和 [部署说明](deploy.md)。用户负责关闭存量 COS 匿名动态媒体、阻断 EdgeOne `/media/` 并清缓存；未验收前不视为直链已关闭。

### 1.3 认证方式

- 认证基于 **Cookie 会话**。注册 / 登录成功后，响应头种下：
  `COOKIE_SECURE=1` 时为 `Set-Cookie: __Host-sp_session=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure`（无 Domain）；未启用 Secure 的本地环境仍用 `sp_session`。
- 会话 Cookie 为 HttpOnly，前端脚本不可读；服务端只存其 SHA-256。重名会话 Cookie 按未登录处理。
- 登录与注册生成新会话并撤销请求中唯一的旧会话 Cookie。绝对有效期仍为 30 天；服务端闲置有效期普通账号与管理员均为 7 天，以有效认证请求刷新。v32 为 sessions 追加 last_seen_at，旧会话从创建时间计算闲置期，不延长原过期时间。
- 前端请求需携带 Cookie（`fetch` 使用 `credentials: 'include'`，XHR 使用 `withCredentials = true`）。`COOKIE_SAME_SITE` 支持 `Lax`（默认）、`Strict`、`None`；跨站 HTTPS 部署设 `None` 并开启 `COOKIE_SECURE=1`，否则服务拒绝启动。第三方 Cookie 仍受浏览器设置限制，建议前端与 API 使用同站域名。
- 生产会话 Cookie 只属于 `api.arenaofbias.icu`；game 与 Gallery 都必须直接请求 `https://api.arenaofbias.icu` 才能共用登录状态，经前端自身域名反代的 `/api` 会产生独立会话。
- 登出（`POST /api/auth/logout`）删除服务端会话并下发 `Max-Age=0` 的清空 Cookie。
- 角色：`user`（普通用户，默认）、`moderator`（普通管理员）、`admin`（高级管理员）。管理员账号只能经 CLI 新建（`npm run admin -- --create <用户名>`，密码从标准输入读取、不回显），或将已有普通账号提权（`npm run admin -- <用户名>` 或管理员角色接口）。公开注册拒绝 `ADMIN_USERNAMES` 中的保留用户名；已有账号登录时仍按该配置同步管理员角色。

### 1.3.1 三级权限

`isStaff` 包含 admin / moderator，`isSenior` 仅 admin。高级管理员可审核自己的作品与题目；普通管理员可审核自己发布的作品，并管理作品信息、展示与校准，题目管理仍仅限高级管理员。

| 操作 | admin | moderator |
| --- | --- | --- |
| 作品内容审核、重新自动审核、人工核验、对应批量接口 | 允许 | 允许，禁止处理自己的作品 |
| 作品信息编辑、门面开关、校准、收件箱 | 允许 | 允许；自己的作品只可编辑信息 |
| GET review、GET admin/works、私密预览令牌 | 允许 | 允许 |
| 题目审核（通过 / 拒绝）、待审题目列表 | 允许 | 仅 Lv2+ 审题管理员，且只限待审题目 |
| 题目编辑、改判已处理题目、GET admin/questions | 允许 | 403 |
| 删除他人的题目或作品 | 允许，无票才可删除 | 403 |
| 角色管理、流量、主编视角、其他未开放的旧管理员接口 | 允许 | 403 |

Lv2+ 审题管理员是带审题权限的普通管理员（`users.question_review=1`，schema v64）：用户对象仍为 `role=moderator`、`level=2`，另有 `questionReview: true` 与 `capabilities.canReviewQuestions`。高级管理员用 `POST /api/admin/users/:id/role` 传 `{"level":"2+"}` 授予（CLI：`npm run admin -- <用户名> --level 2+`），设为其他任何等级即收回。可审核本人发起的题目。

作者删除本人题目或作品沿用原作者规则。工作人员发作品跳过 AI 内容审查与人工内容审核，保存 human / approved，仍为 unverified，人工核验通过才公开；工作人员发题目仍进 pending，且不受 3 道待审上限约束。普通用户流程保持原有审核规则。`/admin/` 支持普通管理员登录，隐藏题目、删除他人条目、角色、流量等无权限入口；最终权限以后端 403 为准。

### 1.4 通用错误格式

所有错误响应均为 JSON，形状如下（`server/http.mjs` 的 `HttpError`）：

```json
{ "error": "人类可读的中文错误信息", "code": "可选的机器可读代码" }
```

- `error` 恒存在，面向最终用户，可直接展示。
- `code` 仅在少数业务错误上出现，例如 `"insufficient"`（对战池不足）、`"exhausted"`（该用户已评完全部组合）。前端逻辑判断请用 `code`，不要匹配 `error` 文案。
- HTTP 状态码全集：`400`（参数无效）、`401`（未登录 / 凭证错误）、`403`（无权限 / 来源无效）、`404`（不存在）、`405`（方法不允许）、`409`（状态冲突）、`413`（体积超限）、`415`（Content-Type 非 JSON）、`429`（限流 / 待审超限）、`500`（服务端错误，固定文案「服务器出错了，请稍后再试」）。
- 非 GET/HEAD 的 `/api/*` 请求必须带有可信 `Origin`：请求自身的完整 origin 或 `SITE_ORIGINS` 白名单中的完整 origin（精确协议、主机与端口），否则 `403 请求来源无效`。同源判断只在 `TRUST_PROXY=1` 时使用代理传入的 HTTPS 协议。
- JSON 请求体默认上限 64 KB；`POST /api/works` 与 `POST /api/questions` 放宽至 6 MB（示例作品封面以 data URL 内嵌所致）。
- JSON 请求体必须是对象；合法的 `null`、数组或其它标量返回 `400`。

### 1.5 跨域约定（CORS）

- `SITE_ORIGINS` 同时控制可信前端的凭据 CORS、写请求与作品 `frame-ancestors`；填写不含路径或末尾 `/` 的 origin，以逗号分隔。不反射任意来源，不使用 `*`。
- 可信来源的 API、媒体与数据包静态响应下发 `Access-Control-Allow-Origin: <origin>`、`Access-Control-Allow-Credentials: true` 与 `Vary: Origin`，包括 API 错误响应。
- 可信来源的响应还下发 `Access-Control-Expose-Headers: X-Datapack-Stale`，使跨域前端可读取数据包过期提示头。
- `/api/*` 的 OPTIONS 预检按请求方法匹配已有路由，成功返回 `204`；允许 `Content-Type` 和 `X-Datapack-Version`，缓存 600 秒。未知端点返回 `404`，不支持的方法返回 `405`，外部来源或其它请求头返回 `403`。
- 非可信来源的读响应不下发许可头；非可信来源的 API 写请求和预检被拒绝。无 Origin 的读请求仍可供服务端与 CLI 使用。

### 1.6 限流一览

限流为固定窗口计数（`http.mjs` 的 `rateLimit`），命中返回 `429`，错误文案因桶而异：

| 桶 | 额度 | 计数键 | 作用于 |
| --- | --- | --- | --- |
| auth | 10 次 / 分钟 | 客户端 IP | 注册、登录 |
| codes | 30 次 / 分钟 | 客户端 IP | 验证码校验、邮箱绑定、密码重置 |
| write | 120 次 / 分钟 | 用户 ID（未登录时为 IP） | 投稿提交、投票、表情、评论写入/删除、校准写回 |
| drafts | 12 次 / 10 分钟 | 用户 ID | 上传草稿与题目参考图共享 |
| matches | 60 次 / 分钟 | 用户 ID（未登录时为 IP） | 创建对战 |
| guess result | 20 次 / 分钟 | 客户端 IP | `POST /api/guess/result`，另受 guess/matches 桶约束 |
| export | 2000 次 / 分钟 | 导出令牌 | 导出元数据及文件；另有每 IP 10000 次 / 分钟兜底 |
| read API | 180 次 / 分钟 | 客户端 IP | `/api/*` GET/HEAD，跨端点、登录状态共享 |
| read catalog | 30 次 / 分钟 | 客户端 IP | bootstrap、show1/works、works、prompts、votes、ratings、leaderboard、guess/today 的 GET/HEAD，共用一桶，参数不影响计数 |
| read files | 1200 次 / 分钟 | 客户端 IP | 后端静态文件与所有作品源 GET/HEAD，共用一桶 |
| read pages | 60 次 / 分钟 | 客户端 IP | 所有作品源 HTML/HTM，共用一桶；HTML 同时计入 read files |

读取额度可通过 `READ_API_PER_MIN`、`READ_CATALOG_PER_MIN`、`READ_FILES_PER_MIN`、`READ_PAGES_PER_MIN` 调整（最小 1）。超限响应带 `Retry-After` 秒数；可信 Origin 的 API 错误仍保留 CORS 许可。HEAD 计数与 GET 相同。OPTIONS 和写 API 不占读取额度，继续沿用自己的来源校验和写限流。


API 域静态 `/data.json`（含等价编码路径）仅管理员登录后返回；其他访问返回 404。`.datapack-source.json` 对所有人返回 404。管理员页面无需改请求方式；画廊使用自己部署的展示目录。Show1 榜单与配对分由后端聚合，逐票兼容接口保留，详见 3.21。VPS 的两个静态前端需安装 Nginx 读取限制，详见 [部署说明](deploy.md#公开读取与反爬配置)。

`TRUST_PROXY=1` 或兼容值 `loopback` 仅适用于本机单层反代：连接来源必须为环回地址，IP 取 `X-Forwarded-For` 最后一项有效 IP；其他连接或无效头回退到连接 IP。空值或 `0` 关闭代理信任，其他值在启动时拒绝。边缘代理必须覆盖原头或在尾部追加真实客户端 IP，多层代理部署须另行明确解析链路。限流为单机内存计数，进程重启即清零，多实例部署不共享。

完整目录接口 `/api/bootstrap`、`/api/show1/works`、`/api/works`、`/api/prompts`、`/api/votes`、`/api/ratings` 不支持分页；GET/HEAD 携带 `limit`、`offset` 或 `page` 返回 `400 unsupported_pagination`。验证码校验、邮箱绑定与密码重置共用独立的每 IP 30 次/分钟额度，超限带 `Retry-After`，不占登录/注册额度。登录的人机校验通过后才占密码计算并发额度；Turnstile 只配置一把密钥时返回 503，两把都未配置时保留本地禁用模式。

---

## 2. 数据模型

以下字段定义以 `server/db.mjs`（表结构）与 `server/catalog.mjs`（数据包读取）为准。HTTP 层暴露的是经 `library.toPublic` 整形后的「公开视图」，二者分列。

### 2.1 作品（work）

对外只有一套作品，以 `task/id` 标识；数据包中的作品 ID 可以跨题重复。文件保存在数据包目录或 SQLite 作品对应的上传目录，存储分流仅在后端内部。数据包条目默认已通过核验，数据库新作品默认 `unverified`。两者共用展示开关、盲评资格、文字编辑、核验与删除操作。历史 `curated_as` 非空的数据库作品继续排除，防止同一件作品重复显示。

统一发布者形状（以下为没有个人发布者的数据包条目）：

```json
{ "author": { "role": "admin", "name": null, "avatar": null }, "mine": false }
```

- `author.role` 为创建时角色，持久化于 `author_role`，不随账号后来升降权变化，可取 `admin` / `moderator` / `user`。数据包题目与作品固定为 `admin`。
- 所有账号在公开、作者与管理员接口（bootstrap、me、作品列表、对局揭晓）中均返回个人昵称和头像，与角色权限无关。数据包题目与作品没有个人发布者，姓名和头像为 null；已注销作者姓名也为 null。
- `mine` 根据当前会话与作者账号计算。DTO 删除 `owner`、`ownerName`、`ownerAvatar`、`curated`、`community`、`source`、`curatedAs`、`nominatedAt`；内容审核对象内的 `moderation.source` 仍表示审核方式。

作品公开视图示例：

```json
{
  "task": "chinese-architecture", "id": "up-3f9k2m1x",
  "title": "体素小城", "summary": "……", "note": "……",
  "model": "grok-4.6", "modelName": "Grok 4.6", "vendor": "xAI",
  "effort": "High", "tool": "CLI", "harness": "claude-code", "harnessName": "Claude Code",
  "provider": "official", "generationMode": "single-turn", "humanIntervention": "none",
  "status": "verified", "reason": "",
  "author": { "role": "user", "name": "alice", "avatar": "avatar-id" }, "mine": false,
  "addedAt": "2026-09-27T08:00:00.000Z", "reviewedAt": null,
  "scene": "http://w<32hex>.localhost:5180/",
  "captures": { "first": "media/up-3f9k2m1x/first.jpg" },
  "cover": "media/up-3f9k2m1x/cover.webp", "files": 12
}
```

| 字段 | 规则 |
| --- | --- |
| `title` / `summary` / `note` | 标题 ≤40 字、简介 ≤200 字、补充说明 ≤1000 字 |
| `model` / `modelName` / `vendor` | 登记模型或自由文本；编辑字段名为 `modelId`，自填模型使用 `modelName` / `vendor` |
| `effort` | 新作品必填，归一到 Low / Medium / High / XHigh / Max，其他档位保留；编辑不可显式清空 |
| `harness` / `harnessName` / `tool` | Harness 注册表或自填名称派生；编辑使用 `harnessId` / `harnessOther`，不收集 Harness 版本 |
| `provider` | official / unofficial / null；新作品及核验通过前须填写；编辑使用 `providerId` |
| `generationMode` | single-turn / multi-turn / 空串；历史 agent 读取为 single-turn，新写 agent 返回 400 |
| `humanIntervention` | none / prompt-guided / code-edited / 空串 |
| `promptVariant` | 数据包提示词版本 ID，非空时输出 |
| `status` / `reason` | unverified / verified / questioned；存疑须有理由，verified 时理由清空 |
| `moderation` | 内容审核状态，作者视图裁剪自动拒绝理由，管理员视图保留完整结果 |
| `arena` | 作者或管理员视图的服务端结论：in_pool / off / not_qualified / waiting；不再返回 curated 状态 |

资源字段 `scene`、`captures`、`cover`、`files`、`bytes`、`checks`、`trial`、`sourceName`、`root`、`entry` 仅出现在后端托管文件的数据库作品上。`scene` 为完整 URL；出现的 `captures` / `cover` 一律按 API 根地址解析。`bytes`、`checks`、`trial`、`sourceName`、`root`、`entry`、`reviewer` 为作者或管理员特权字段：盲评一侧的页面就是作品原文件加固定注入，公开精确字节数等于给出对照表。数据库作品的 `calibration` 从 `trial.calibration` 提取。

数据包作品省略上述资源字段，前端按 `task/id` 取自己数据包中的资源，并以 bootstrap 列表决定哪些作品可以公开。覆盖后的业务字段、核验 `status` / `reason` 在公开与管理员接口中一致生效。数据包作品的展示模型可编辑，原始数据包模型身份仍保留用于计分；已有投票始终按冻结快照或显式更正计分。

### 2.2 任务 / 题目（task）

公开题目 DTO：

```json
{
  "id": "one", "title": "题目", "summary": "测试简述", "prompt": "完整提示词",
  "category": "静态网页", "domains": ["产品与品牌"], "templates": ["static", "vite"],
  "version": 1, "date": "2026-10-03", "createdAt": null,
  "author": { "role": "admin", "name": null, "avatar": null }, "mine": false,
  "acceptsUploads": true, "cover": null
}
```

数据包题目默认 `approved`，`acceptsUploads` 默认 `!promptPending`；数据库题目默认接受上传。管理员可以编辑投稿开关与指定封面。`cover` 为同题已有作品 ID，未指定为 null；封面选举 `featured` 仍保留。提示词版本、截图条件等资源字段由前端的数据包提供，不加入题目 DTO。数据库题目的既有标签仍保留。

管理员视图另含 `moderation`、`works`（两种存储合计未删除作品数）、`votes`（投票记录数）、`samples`（发起者随题附带的数据库示例；数据包题目为空）。待审、拒绝、撤下题目仅在作者或有权限的管理视图可见；题目撤下或删除后，关联作品不公开，相关票暂停计分，重新通过后恢复。

### 2.2.1 覆盖层与迁移（schema v38）

迁移追加到 MIGRATIONS 末尾并可重复运行。`works` 与 `questions` 新增 `author_role`；回填优先识别管理员创建题目、管理员上传 / 收件箱登记的历史路径，再按作者当前角色回填。旧 member 账号转为公开角色 user，已有 admin 账号保持高级管理员。历史审计、投票 JSON、`curated_as` / `nominated_at` 列与值保留。

`questions` 新增 `accepts_uploads`、`cover_work`。数据包题目编辑、审核、投稿开关、封面与删除存于 `question_overrides`；数据包作品文字、开关、校准、核验决定与删除存于 `work_overrides`。删除数据包条目等于永久隐藏；文件仍由独立数据仓维护，不在服务端移除。数据库条目写本行并软删除。

### 2.3 模型（model）

由数据包完整注册表 `modelPool` 和展示列表 `models` 定义：`{ id, name, vendor, logo, brandUrl, brandName }`。投稿时若给出 `modelId` 且命中模型表，服务端以表内 `name` / `vendor` 为准，忽略请求中的 `vendor`，数据库 `model_vendor` 存空串；自填 `modelName` 经 NFKC、去首尾空白和转小写后，若完整匹配带有 `replacedBy` 的旧 ID，优先使用其替代模型，保留标点以区分旧 ID 和正式显示名。其余输入若与模型表某项的 `name` 或 `aliases` 相同（均先做 NFKC 和小写，再用 `replace(/[^\p{L}\d]+/gu, '')` 仅保留字母与数字；点、空格、`-`、`_` 等标点被忽略，与 Gallery compact 一致，不做错字或版本号近似匹配），按登记模型处理；未登记模型的自填 `modelName`（≤60 字）存为 `model_other`，`vendor`（trim 后≤40 字，可为空串）存为 `model_vendor` 并在作品视图返回，`modelId` 置 null（排行键退化为 `x:<小写模型名>`）。作者编辑或管理员审核时，省略 `vendor` 保留自定义厂商，显式空串或切换为登记模型会清空该列；自定义厂商参与内容审核。旧 `note` 中的「手填模型厂商：…」保留，不回填新列。

只读排查命令：`node scripts/report-model-duplicates.mjs --db <一致副本.db> [--dist <数据包目录>]`。输出 JSON 的 `matches` 包含作品 ID、题目、自填名、精确匹配的登记模型及 `validVotes.config` / `validVotes.model`（当前 arena 配置榜/模型榜口径，不包含 legacy/Show1 票；同配置/同模型比较分别排除）。报告包括待审、存疑和下架作品，状态不合格时有效票为0；报告不自动合并、不改变 x: 计分归属、不启动服务或迁移。修正仍须逐件经管理员 meta / `library.setMeta` 决定。

### 2.4 用户（user）

数据库字段：`id`（16 位十六进制）、`name`（显示名）、`name_key`（NFKC + trim + 小写的唯一键）、`role`（`admin` / `moderator` / `user`）、`salt` / `hash`（标准 scrypt N=16384, r=8, p=1, keylen=32）、`hash_params`（可空 JSON）、`created_at`。`hash_params=NULL` 表示标准参数；迁入的旧用户可记录 `{ "N": 32768, "r": 8, "p": 1, "keylen": 64 }`。旧用户成功登录后立即换新 salt/hash 并清空 `hash_params`；标准用户无额外哈希或查询。

本人账户视图（公开作者对象不暴露等级来源）：

```json
{ "id": "…", "name": "…", "nickname": "…", "role": "user", "level": 0, "levelSince": null, "levelSource": null, "capabilities": { "canSubmitQuestion": false, "canSubmitWork": false, "canTakeQualificationExam": true } }
```

schema v44 新增 `member_level`（user 的 0/1），`level_since`、`level_source`。旧 user 与新账号默认 Lv0；moderator=Lv2、admin=Lv3，兼容 role 值不变。Lv1 为 user/member_level=1。详见 §3.26。未登录时用户字段为 `null`。`nickname` 默认返回登录用户名，可经 `PATCH /api/me` 修改；数据库增加 `nickname` 列，`name` 仍为登录用户名。用户名规则：NFKC 规范化后 2–24 位文字（Unicode 字母）、数字、下划线或连字符；密码 8–128 位。

### 2.5 对局（match）

v44 增加 `visitor_hash`（访客 cookie 的 SHA-256）、`ready_at`（首次两侧就绪的服务端时间）、`choice_received_at`（首次有效选择请求时间，验证码等待不延长快速选择窗口）。创建/预取不写 ready_at；归属、ready、最小时长均由服务端检查。

数据库字段：`id`（24 位十六进制）、`user_id`（可空，匿名对局）、`task_id`、`a_work` / `b_work`（两侧作品 ID）、`a_token` / `b_token`（两侧内容令牌，`m` + 32 位十六进制，唯一）、`created_at`、`expires_at`（3 小时）、`choice`（`a` / `b` / `tie` / `skip`，未投为 null）、`decided_at`。新增 `datapack_root`（创建时 `DIST_DIR` 的真实目录）、`datapack_version` 和两侧 `a_identity` / `b_identity` JSON 快照。旧对局这些新增列为 null，只能按当前数据包尽力解析。

对局**从不**经列表端点暴露；只在创建与投票两个端点的响应中出现（见 3.8、3.9）。内容令牌在对局有效期内经内容端口伺服对应作品，令牌本身不泄露作品身份。

### 2.6 投票（vote）

v44 增加 `voter_level`（入库时数字等级，访客及历史票为 NULL）、`visitor_hash`。历史票不回填、不删除；账号保留原 UNIQUE(user_id,pair_key)，访客增加 visitor_hash/pair_key 非空唯一索引。大众榜包含访客和未绑邮箱票；精选要求题目当前入选；当前 role=admin/moderator 账号的全部有效 arena 票（含历史票）直接参与，其余账号仍要求投票时 Lv1+ 且不早于统一新起点，晋升 Lv1 不追溯旧票。不改写历史等级快照。

数据库字段：`id`、`match_id`（唯一）、`user_id`、`task_id`、`a_work` / `b_work`、`pair_key`（`题目:作品A+作品B`，ID 排序后拼接）、`choice`（`a` / `b` / `tie`，`skip` 不产生投票行）、`created_at`，以及 `a_identity` / `b_identity` JSON 原始快照、`a_correction` / `b_correction` JSON 显式更正和 `source`（`arena` / `show1` / `legacy`，v18 删除冗余的 `identity_source`）。快照含当时模型 ID、名称、厂商、档位、归一化档位、model/config 计分 key、内容摘要 `digest`，以及 `harnessId`、`providerId`。这两项不参与 `configKey` 或 `digest` 计算；旧快照里的 `harnessVersion` 读取输出时忽略，不重写原始快照。数据包摘要为入口页 SHA-256，投稿为全包 SHA-256。v8 迁移前的 legacy 票在 `a_identity` / `b_identity` 中存的是裸的旧模型 ID，并非 JSON；这类票不参与计分，也不能按推测更正。迁移前没有身份快照的对局不能再投票。新票按持久快照或显式更正计分，原始快照保持不变。约束：`UNIQUE(user_id, pair_key)`——**同一用户对同一作品组合只计一票**。

如果已选定的计票身份引用注册表中带有 `replacedBy` 的旧模型 ID，读取时使用其直接指向的有效替代模型，并重算模型键与配置键。保留选定身份的原档位、内容摘要和其他元数据，原票和人工更正记录不变。没有替代关系的旧 ID 保持原样。引导试验的维度统计同样处理旧 ID。

计入排行的投票需同时满足：对局与请求账号或访客 cookie 匹配、通过服务端时长与必要的人机验证、双方作品当前均为 `verified` 且存在、普通用户不涉及本人作品（普通与高级管理员豁免）、未评过该组合。作品被标记存疑或作废对局后，其相关投票即时退出排行，恢复后重新计入（见 3.9）；作品下架或关闭盲评不影响已计入的票。管理员保存作品信息或审核时，该作品既有 arena 票里模型、厂商或档位与当前不一致的侧写入显式归属更正与逐侧审计：投稿要求内容摘要一致，数据包作品按题目与作品 ID 对应（管理员覆盖的显示信息即当前归属）；原身份快照、来源标签、选择和票数保持，重新保存可补齐以前遗漏的更正。更正前已创建的对局仍可完成，按当前归属写更正并揭晓，不失效整批对局。标题、摘要等修改不改变归属；数据包作品在管理员保存前不随数据包版本自动改写旧票。另可由管理员明确更正单票，审计包含更正前有效值、更正后值、理由和操作者；缺少原始双侧快照的 legacy 票不可按推测更正。

### 2.7 审核状态流转

```
unverified ──审核──▶ verified ──审核──▶ questioned
    ▲                   │                    │
    └────── 审核退回 ────┴────── 审核退回 ◀───┘
```

- `unverified`：初始状态，**不进入**盲投对战池，不进入排行。普通用户作品沿用内容审核与人工核验流程；工作人员作品虽已内容放行，也必须完成核验才公开。数据包作品默认 verified，核验退回时同样隐藏。
- `verified`：可公开展示；非文字题还须内容放行、`show_arena` 开启、`generationMode=single-turn` 且 `humanIntervention=none` 才进入盲评池。已有的票只要求作品仍为 `verified`、内容放行且生成方式合格，关闭 `show_arena` 或下架不影响计入排行。已转为数据包的原投稿不重复进池。
- `questioned`：存疑。必须填写理由（作者与访客均可见）；退出对战池与排行，且**不可再互动**（表情返回 `409`）。
- 删除即下架，为软删除（`deleted_at`），数据包作品同样可经 API 软删除（覆盖层永久隐藏，不移动文件）。有票作品下架后票继续计入，托管文件保留；作废对局时作品同时转为 `questioned`，相关票退出排行。

### 2.8 评论（comment）

v6 新增 `comments` 表：`id`（24 位十六进制）、`task_id`、`work_id`、`user_id`（账号删除后可空）、`body`、`created_at`（毫秒）、`deleted_at`（可空）。评论依附于已上架的数据包作品或 `verified` 投稿；数据包作品不在 SQLite 的 `works` 表中，因此 `work_id` 不设外键。删除评论只设置 `deleted_at`，公开读取不返回已删除项。

---

## 3. 端点

约定：除注明外，请求体均为 JSON（`Content-Type: application/json`），响应均为 JSON 且 `Cache-Control: no-store`。GET 路由同时接受 HEAD。1 KiB 以上的 JSON 响应按 `Accept-Encoding` 用 br（优先）或 gzip 压缩，并带 `Vary: Accept-Encoding`；不接受压缩的请求照旧收到原文。认证列中的「登录」指有效会话 Cookie；「管理员」指 `role === 'admin'`。

### 3.0 Gallery 独立加载接口

三个接口均返回 `apiVersion`、`datapack`、`catalogDigest`；`catalog` 另返回 `serverVersion`。沿用受信任前端 CORS、API 读取限流与 GET / HEAD 约定，不接受分页参数。公开目录与账号并行读取，统计不属于公开页面就绪条件。

| 接口 | 内容 | 缓存与认证 |
| --- | --- | --- |
| `GET /api/catalog` | `site`、`providers`、`domains`、`domainGroups`、公开 `questions` / `works` | `public, no-cache`、ETag；不解析会话，不触碰 session，不包含 mine、用户或管理权限；登录与匿名字节相同 |
| `GET /api/session` | `user`（含 emailBound）与 `me`；匿名均为 null | `no-store`；可选会话，轻量 SQL 计数 |
| `GET /api/activity` | `arena`、`featured`、`totals`、`reactions`、`workAccess`、`review`，特权用户可含 `arenaModels` | `no-store`；可选会话；匿名 workAccess 为空，登录后仅补充本人及允许的权限信息 |

`workAccess` 项以 `task` / `id` 标识作品，含 `mine` 与允许返回的 `arena`，不替代写接口的服务端权限校验。其他字段语义与下方 bootstrap 相同。

`activity` 的公共盲评池计算在进程内合并并发，成功结果最多复用5秒；包版本、题目/作品/覆盖及公开作者信息变化、外部SQLite提交使其立即失效，异步构建及返回前均复核修订。`totals` 沿用实时计票路径，`reactions`、`workAccess`、`review` 和特权字段按当前请求单独生成，不缓存整份会话响应；HTTP仍为`no-store`。同步读取批次内复用包和题目查询，跨`await`后重新读取，作品资源请求继续逐次执行实时访问门禁。

目录缓存保存进程内公开序列化字节，相同版本的冷请求合并构建，每批序列化让出事件循环。包快照、题目/作品/覆盖/参考图变化和公开作者资料变化使缓存失效；外部 SQLite 连接提交通过 data_version 检测。构建完成后再次检查版本，避免并发撤下后发布旧快照。临时修订触发器不修改持久数据库 schema；会话续期不使目录失效。仅文件预览元信息的变化以最多30秒缓存周期补充检查，作品与媒体访问仍经过实时门禁。

`GET /api/bootstrap` 仍返回完整聚合，旧客户端无需改动。`?lite=1` 省略 `works`，其余字段不变（`serverVersion`、`datapack`、`questions`、`site` 等照常），旧服务端忽略该参数返回完整内容，所以新客户端可直接使用。未登录（无会话或会话无效）的 bootstrap 完整版与 lite 版各按数据版本缓存一份序列化与压缩结果，失效条件为目录修订（同上）、截图/审核开关，以及投票、反应、精选表的写入；构建期间目录修订变化会重建，投票等高频写入只影响下一次读取；另有 `BOOTSTRAP_CACHE_MS`（默认 15 秒）兜底。未登录响应为 `private, no-cache` 加 ETag，支持 If-None-Match / 304，CDN 不得存储；登录用户的 bootstrap 每次按本人生成，`no-store`，不进缓存、不带 ETag。

ETag 按表示区分：原文 `"<sha256>"`，压缩后 `"<sha256>-br"` / `"<sha256>-gzip"`。If-None-Match 比较时去掉 `W/` 前缀和编码后缀，所以 Nginx 弱化过的或另一种编码的验证器都能得到 304。

客户端每次复用都须重新验证，不设置允许脱离服务端确认的 max-age 或 stale-while-revalidate。支持 If-None-Match / 304 和 HEAD，304 前也检查当前目录版本；CORS 允许 If-None-Match，`/api/catalog` 与 `/api/bootstrap` 暴露 ETag、Server-Timing。服务端用 Server-Timing 标记目录缓存命中及处理耗时。

Nginx 的动态 API 代理 location 必须包含 `deploy/nginx/api-proxy.conf`，显式关闭继承的 proxy_cache。否则即使响应为 no-cache，代理仍可能清除传给应用的条件请求头，导致同一 ETag 重复返回完整200。公开目录缓存由应用维护；动态媒体 location 使用 `deploy/nginx/protected-media.conf` 代理当前权限检查，不能无条件跳转 CDN 或共享缓存。API 使用gzip第6级减小首次目录传输。

### 3.1 `GET /api/bootstrap` —— 兼容首屏聚合

**认证**：可选会话（匿名返回公开内容）。**限流**：沿用 API 读取限流。

一次取齐当前用户、站点配置、全部公开题目与作品、表情汇总、各题对战池规模、排行总计、我的计数和工作人员待审数。apiVersion 为 2，新 Gallery 优先使用上述三个接口，仅在旧后端缺少 catalog 时请求兼容 bootstrap；临时故障不回退旧包。Show1 兼容层输出保持原形状。该聚合响应继续 no-store。

`domains` 返回题目可选的完整领域词表，目前 25 项；`domainGroups` 返回 `{title, domains}` 四组（理工与健康、人文与社会、空间与产品、生活与娱乐），只用于表单排布，展开后与词表一致。每题仍可选 1–2 项。后台新建与编辑都使用这份分组和同一套复选控件，选满后可取消并更换。`category` 的存储值继续为文学 / 静态网页 / 建模，界面统一显示文本 / 设计 / 三维；设计的 Gallery 投稿格式仍为单个 HTML 文件。词表扩充不迁移已有题目，不改历史投票与排行分组。

```json
{
  "datapack": "<数据仓库的 40 位 Git commit SHA，或 null>",
  "catalogDigest": "<实际加载 data.json 原始字节的 SHA-256>",
  "apiVersion": 2,
  "serverVersion": "<服务端构建版本或 dev>",
  "providers": [{ "id": "official", "name": "官方", "listed": true }, { "id": "unofficial", "name": "非官方", "listed": true }],
  "user": { "id": "…", "name": "alice", "role": "user", "emailBound": true },
  "site": {
    "content": "http://{token}.localhost:5180",
    "cdn": ["cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com", "esm.sh", "fonts.googleapis.com", "fonts.gstatic.com", "registry.npmmirror.com"],
    "capture": true,
    "contentModeration": true,
    "autoModeration": true,
    "efforts": ["Low", "Medium", "High", "XHigh", "Max"],
    "emojis": ["lick", "lol", "press", "luck", "yes", "drool", "knock", "stare", "no"],
    "limits": { "uploadBytes": 31457280, "coverBytes": 3145728, "referenceCount": 8, "referenceBytes": 5242880, "pendingPerUser": 8, "provisionalGames": 30 }
  },
  "works": [ /* 两种存储中 visibleTo(show2) 的作品，已应用覆盖 */ ],
  "questions": [ /* 两种存储中全部公开题目，已应用覆盖，见 2.2 */ ],
  "domains": [ "数学", "物理", "化学", "生物", "天文", "建筑", "自然景观", "交通与机械", "产品与品牌", "文学艺术", "游戏娱乐" ],
  "reactions": {
    "counts": { "task-id/work-id": { "press": 3 } },
    "mine": { "task-id/work-id": ["press"] }
  },
  "arena": { "chinese-architecture": { "works": 40, "entries": 33 } },
  "featured": { "chinese-architecture": { "cover": "work-id", "models": { "model-id": "work-id", "x:custom model": "up-work-id" } } },
  "totals": { "votes": 128, "voters": 17, "entries": 33 },
  "me": { "votes": 12, "pending": 1, "pendingLimit": 8, "updates": 0 },
  "review": null
}
```

- `site.content` 为作品 origin 模板，`{token}` 占位；前端无需自行替换（`scene` / `preview` 均为替换好的完整 URL），此字段仅供诊断与展示。
- `datapack` 只在已加载数据包带有有效 GitHub 来源文件时返回真实 SHA；无来源元数据或标为 `local` 的本地包返回 `null`。`catalogDigest` 是实际加载的 `data.json` 原始字节的 SHA-256，本地开发前后端在 `datapack=null` 时可据此比较是否使用同一目录数据版本。`serverVersion` 在进程启动时优先读取 `SERVER_VERSION`，其次读取部署目录 Git HEAD；非 Git 部署读取 `.server-version`，均不可用时为 `dev`。它标识服务代码，不是数据包版本；数据包以 `datapack` 字段判读，部署后分别核对两者。
- `works` 为两种存储中当前对 Gallery 公开的作品，统一 author DTO，覆盖字段与状态已生效；不在列表中的数据包作品前端不得公开。
- `arena[题目]` 只保留 poolStats：`works` 为对战池作品数，`entries` 为模型配置数；删除 uploads，投稿开关读取 questions[].acceptsUploads。
- `totals` 与未筛选的配置排行榜计数口径一致：只统计审核、归属与生成方式校验后、两侧配置不同的有效比较。首屏只计算这些计数，不触发完整排名和分类拟合；计数复用排行榜相同的失效机制，不缓存用户权限或公开作品列表。
- `featured`：按题目返回已当选的封面 `cover`（作品 ID 或 null）及各模型跨档位的代表作 `models`。只列已有当选记录的题目和模型；空结果为 `{}`，缺少封面时为 null。模型键使用 `catalog.modelKey(work)`：有 `modelId` 时用该 ID，否则用 `x:` 加上模型名的 NFKC、首尾去空白、小写结果。数据包和投稿均用作品 `id`，无需来源前缀。
- 代表作与封面只选当前盲评合格且至少 5 场比较的作品，以作品分的 `score - interval` 最大者当选；同模型代表作跨推理档位选择。每日重算时按当前票重新评估候选与旧当选者的保守分，新候选至少高出 40 分才替换。每题按服务器时区自然日最多重算一次，包括没有达标作品的日子；结果与重算日期保存在 SQLite，重启不重排。bootstrap 懒触发后台计算并先返回旧结果；已撤出、存疑、删除或其他不合格的当选作品在读取时立即移除，剩余结果仍等次日重算。文字题跳过，前端自行兜底。
- 匿名：`user`、`me` 为 `null`，`reactions.mine` 为 `{}`。工作人员的 `review` 返回 `unverified`、`content`、`autoRejected`、`injected`、`questions`；普通管理员的 questions 固定为 0。`unverified` 与统一核验队列一致：题目已公开、内容已放行、未存疑；数据包作品须 status=unverified，数据库作品须尚无展览馆面决定（reviewed.gallery 为 null，可包含竞技场已核验的作品），历史 curated_as 条目排除。待审题目的示例待题目通过后计入。其余内容计数仍取未删除数据库作品，排除所属题目已删除的作品：content 为 moderation.status=review，autoRejected 为 rejected 且 source 不为 human（包括 automatic、recheck 和缺省 source），injected 为 categories 含 prompt-injection，后两者可重叠。questions 为未删除 pending 题目数。pending 仍在自动队列、rejected 已有决定，均不计入 content。
- `site.capture` 表示截图当前是否可用；浏览器启动失败后为 false，冷却五分钟后的下一件作品会尝试恢复。`site.contentModeration` 表示内容审核开关；`site.autoModeration` 为 `moderator.enabled && Boolean(apiKey) && capturer.available`，只有开关、密钥与截图能力齐备时为 true，截图恢复后自动变回 true。前端在内容审核开启且 autoModeration=false 时显示「管理员检查内容」；旧后端缺少该字段时按 true 兼容。
- `user.emailBound` 仅当前会话用户在 bootstrap 中返回，反映是否绑定邮箱；不加入 `auth.public`，评论等公开用户数据不包含该字段。
- `me.pending` 只统计本人未删除、仍为 `unverified` 的投稿，排除内容已拒绝或所属题目已拒绝的作品；内容 `pending` / `review` 与题目待审的示例仍占名额。上传作品和创建题目附示例共用此计数。
- `me.pendingLimit` 为本人实际等待核验上限；基础上限由 `PENDING_PER_USER` 配置（默认 8），`site.limits.pendingPerUser` 保留此基础值。未删除的 `verified` 作品至少 `TRUSTED_MIN_VERIFIED` 件（默认 3），且近 90 天没有被标为存疑的作品，采用 `TRUSTED_PENDING_PER_USER`（默认 20）。存疑检查包括当前状态与存疑审计记录，删除作品或后来恢复为已验证不会消除该次存疑。高级与普通管理员不受限制，返回 `null`。
- `me.updates` 为本人未删除投稿中，最近一次核验（`reviewed_at`）或内容审核决定（`moderation.at`）晚于 `users.works_seen_at` 的件数；内容排队 `pending` / `review` 不算决定。尚未标记已读时只统计最近 7 天的变化。调用 `POST /api/me/works/seen` 后已发生的变化归零。
- `providers` 固定返回上述两项，不依赖数据包中的历史登记表。作品公开、作者与管理员视图的 `provider` 只为 `official`、`unofficial` 或 null，不再返回 `providerName`。

### 3.1.1 `GET /api/fold.js` —— 作品控件折叠脚本

**认证**：无。响应为 `text/javascript; charset=utf-8`，`Cache-Control: no-cache`；支持 HEAD，沿用受信任前端 CORS 与 API 读取限流。返回服务端 `server/fold.js` 的原始字节，供 Gallery 在同源数据包 iframe 加载完成后注入，已加载的文档立即扫描。

盲评令牌页面继续默认注入折叠脚本；公开及预览作品的 HTML 仅在 URL 带 `aob=fold` 时额外注入，脚本资源 `/__sp_fold.js` 无需重复携带参数。可同时使用 `aob=bridge&aob=fold`，相机恢复和捕获规则保持。草稿试加载不启用此 opt-in。

子页面报告 `{source:'sp-fold', count}`，父页面通过 `{source:'sp-arena', fold:boolean}` 切换；`false` 显示控件，`true` 隐藏控件。控件 DOM 与状态保留，接受消息时只认当前父窗口。检测启发式与超过 6 个块 / 本次覆盖 40% 的保护规则沿用现有脚本。

错误提示区域（`#err`、`#error`、`role=alert|alertdialog`）及其重试、换源按钮不折叠。

Show1 娱乐盲测小窗可单独 opt-in `aob=arena-fold`，注入 `/__aob_fold.js`（`server/arena-fold.js`），不限题目类别；放大及正式模式不附加此参数。它与原折叠脚本互斥，不改变 `aob=fold` / Gallery 语义；草稿不启用。策略要求大幅 Canvas，识别覆盖其上的 fixed/absolute 控制容器，以及由多个短文本绝对定位节点构成的非交互标注层，保护入口、表单、带语义标记的介绍内容；未识别时保持原貌。沿用上述父子消息协议，默认收起，可恢复原 DOM/输入状态，并检测迟加载容器；count 仍仅报告控制面板数量。脚本资源同样先经过作品访问门禁，不扩大公开范围。Canvas 内文字和布局内 UI 不保证可自动识别。

娱乐建模/3D 场景/物理模拟/体素世界小窗在上述参数之外附加 `aob=arena-scene`，仅在存在唯一可识别大 Canvas 时将其原容器链铺满，收起链外产品页内容并触发原作品 resize；不移动/重建 Canvas 或修改相机。没有 Canvas 或多个候选时不选择。含 radio/range/select 且不含邮箱、密码或 textarea 的产品配置表单可随场景隔离隐藏；普通表单、凭据输入与开始体验入口仍保留。场景布局不受 `sp-arena` 面板开关控制；放大/正式使用不含两项 Arena 参数的原地址恢复完整页面。后台竞技场取景沿用同一类别与 opt-in 参数，并保留 bridge 相机通信；展览馆取景不附加 Arena 参数。源文件及访问权限不变。

APEX-65 当前打包版本使用独立 SHA256 固定的相机适配：仅竞技场取景（aob=bridge、face=arena）与 arena-scene 文档动态引用 /__aob_apex_camera.mjs，将 OrbitControls 最远距离从 220 扩到 2200，并注册既有抓取/恢复桥接。普通、展览馆、正式 m 文档不改；版本不匹配不适配，模块请求仍经过原作品访问门禁，不改存储文件或相机数据格式。Tessera 65 同样按 bundle SHA256 固定适配，仅上述竞技场路径引用 /__aob_tessera_camera.mjs：取消隐藏工具栏的相机留白，距离扩为 baseRadius 的 0.08–10 倍，跳过预览相机入场补间并接入既有抓取/恢复。

娱乐专用批量镜头保存在 `server/entertainment-calibration.json`，以 `task/id` 索引，入口与允许转换的本地脚本分别校验 SHA256。该配置不写数据库共享的 `calibration_arena`：只有非 draft、非正式 `m` 的竞技场取景（`face=arena&aob=bridge`）或 `aob=arena-scene` 文档读取新镜头。普通作品、展览馆和正式盲测不读取本批配置；不匹配的版本保持原文件。

内容服务按上述版本匹配为本地脚本附加 `aob=entertainment-camera`，仍先经过原内容访问门禁，再动态接入相机桥接。源文件不落盘改写，外部脚本地址不改。娱乐镜头包含 position/target；个别透视作品可另存受限的 fov（20–100），不扩展共享相机 API 格式。桥接在绘制前保持娱乐保存镜头，关闭娱乐预览的自动绕转；直接 canvas 拖动/滚轮后释放镜头保持，窗口调整保留当前视角。未带娱乐标记的桥接仍沿用既有行为。

娱乐 `arena-fold` 的非正式文档使用独立就绪探针：DOM 可用后每 80ms 检查，连续两次满足条件才上报 `aob:work-ready`；`arena-scene` 还要求 Canvas 实际绘制且已识别的大加载浮层消失。它不依赖 `window load` 或不可见 iframe 的帧回调，也不使用 8 秒强制成功。普通/Gallery 与正式 `m` 探针保持原策略。Show1 娱乐前端场景文档就绪预算为 30 秒，静态为 10 秒、导航为 20 秒；失败最多刷新换组一次，刷新期间废弃旧 iframe 的就绪信号。加载浮层识别是启发式判断，不保证识别 Canvas 内或任意自定义加载页。

Show1「随心玩」3D展台另行 opt-in `aob=playground&parent=<父站Origin>`，与 `arena-fold`、`arena-scene`、相机参数并用。仅非草稿、非正式 `m` 内容且 `parent` 属于服务允许的 `siteOrigins` 时，HTML注入 `/__playground.js` 和明确的父站Origin；新桥接负责真实Canvas/WebGL/WebGPU/SVG绘制、加载浮层及相机稳定就绪，替代该文档单独的旧就绪探针。父子控制消息只认实际父窗口和该Origin；没有通用相机API的作品保留原交互，不宣称支持复位。正式盲评、草稿以及未带合法父站的页面保留既有探针策略。桥接资源仍先经过原内容门禁，不扩大作品公开范围。

此展台沿用版本固定的娱乐镜头；纸色背景仅作用于已核验的八份键盘/台灯版本，台灯桌面延展仅作用于 `playground-surface.mjs` 固定SHA256的模块。动态变换不改存储文件或数据库相机值，源版本变化时不强行套用。

### 3.2 `POST /api/auth/register` —— 注册

**认证**：无。**限流**：auth 桶（10 次/分钟/IP）。

请求体：`{ "name": "…", "password": "…", "email": "…", "code": "六位数字" }`；Show1 可用 `username` 代替 `name`。邮箱与验证码必填，先通过 `purpose: "register"` 发码；注册不再要求 `turnstileToken`，人机验证在发码时完成。校验验证码后，在同一事务消费验证码、创建账号并写入归一化 `email` 与 `email_verified_at`。

成功 `200`（**同时种下会话 Cookie，即注册即登录**）：

```json
{ "user": { "id": "…", "name": "alice", "role": "user" } }
```

Show1 兼容字段额外包含 `username` 和 `email`（未绑定为 `null`）。`GET /api/auth/me` 的 `user` 返回 `{ id, username, role, email }`，绑定后为真实归一化邮箱。

错误：`400` 缺少邮箱或验证码、用户名 / 密码 / 邮箱不合规、验证码不正确或已过期；`409` 邮箱已占用（「该邮箱已被其他账号绑定，请换一个。」）、用户名已被使用或属于 `ADMIN_USERNAMES` 保留名；`415`；`429`。格式检查之后先校验验证码，验证码有效才判断用户名和邮箱是否被占用，因此没有有效验证码时只会得到 400，不会暴露账号或保留名是否存在。

### 3.3 `POST /api/auth/login` —— 登录

**认证**：无。**限流**：auth 桶及登录失败预算。请求体 `{ "name": "…", "password": "…", "turnstileToken": "…" }`（兼容 `username`）。旧账号无需先绑定邮箱即可登录。配置 Turnstile 时，所有账号必须提交有效的一次性 token；服务端在密码校验前验证，不按用户名区别验证流程。未配置密钥的本地环境沿用密码登录。

成功 `200`：`{ "user": … }` 并种下会话 Cookie。错误：`401 用户名或密码不正确`（对不存在的账号同样执行哈希比较，不泄露账号是否存在）；其余同 3.2。

人机验证失败返回 `400`，验证服务不可用返回 `503`，均不执行密码哈希，也不增加密码失败计数。同一归一化账号跨 IP、同一来源 IP 跨账号各自最多 5 次密码失败 / 15 分钟，触发后临时封禁登录 15 分钟；并发尝试也占预算，全站最多 32 个在途登录流程，超限返回 `429 login_limited` 与 `Retry-After`。成功登录清空该账号失败计数，来源 IP 仍保留其失败预算。管理员密码失败写 `admin-login-failed` 审计，触发封禁写 `login-blocked` 审计与服务日志；不记录密码或 token，不永久封禁管理员用户名。

### 3.4 `POST /api/auth/logout` —— 登出

**认证**：无（无会话亦为成功）。**限流**：无。请求体：无。

响应：`{ "ok": true }`，删除服务端会话并清空 Cookie。

### 3.4.1 邮箱验证码、绑定与找回

`GET /api/auth/turnstile` 返回 `{ "siteKey": string | null }`。只有 `TURNSTILE_SITE_KEY` 与 `TURNSTILE_SECRET_KEY` 都配置时才启用；发码请求校验 `turnstileToken`，注册提交无需 token。

`POST /api/auth/email/send`：绑定请求 `{ "purpose": "bind", "email": "…", "turnstileToken": "…" }`，需登录，成功返回 `{ "sent": true, "email": "归一化邮箱" }`；邮箱已被其他账号绑定时返回 `409`，该判断在限流与 Turnstile 之后。重置请求 `{ "purpose": "reset", "username": "…", "turnstileToken": "…" }`，无论账号是否存在或是否绑定邮箱，成功响应均为 `{ "sent": true, "email": "" }`；不提供邮箱占用提示。默认同 IP 每 15 分钟最多 30 次请求，同邮箱每 15 分钟最多成功发送 3 封，验证码另有同用途同地址 60 秒冷却（可用 `MAIL_*` 调整）。IP 统计失败请求；邮箱发送中先占额度，SMTP 失败退回，未通过人机验证、邮件未就绪和冷却拒绝不占发信额度。注册/绑定的限流响应为 `429 { error, code, retryAfter }`，并带同值 `Retry-After` 秒数；code 分别为 `email_ip_limited`、`email_limited`、`email_cooldown`。重置请求的 IP 限流也返回 429；邮箱额度、短冷却及后台投递失败仍采用统一成功响应，以免泄露账号存在性。SMTP 未配置时绑定返回 `503`；重置仍采用统一响应。

`POST /api/auth/email/verify`：`{ "purpose": "bind", "email": "…", "code": "六位数字" }` 或 `{ "purpose": "reset", "username": "…", "code": "六位数字" }`。成功 `{ "ok": true }`，不消耗验证码。验证码默认 10 分钟有效、输错 5 次作废；数据库只存哈希。

注册发码：`POST /api/auth/email/send` 的 `{ "purpose": "register", "email": "…", "turnstileToken": "…" }` 无需登录；校验邮箱格式，沿用上述 IP / 邮箱限流及 Turnstile gate。邮箱已被绑定时不返回 409：响应与正常发码相同，但不生成验证码，改发一封注册提醒（mailer 收到 `{ to, code: null, purpose: "registered" }`），提示直接登录或找回密码；邮件未配置或发送失败为 `503`，成功 `{ "sent": true, "email": "归一化邮箱" }`，邮件说明为注册验证。注册验证码仅由注册接口校验消费，不能用于 bind/reset；v24 迁移扩展验证码表的 purpose 约束并保留现有验证码。

测试与审计脚本可在隔离进程创建 `createPlatform({ config, limits, mailer })`，其中 `mailer` 提供 `ready: () => true` 和 `send: async ({ to, code, purpose }) => …`，捕获验证码后先调用 send 再 register。示例辅助函数见 `test/helpers/email.mjs`；HTTP 响应不包含验证码，也没有验证码读取端点。外部 smoke 脚本可使用本地测试 SMTP（如 `test/email-auth.test.mjs`）读取邮件内容。已有无邮箱账号测试可直接构建旧账号夹具再登录，不能通过 HTTP 绕过注册验证。

旧账号邮箱限制：发起题目、上传与草稿（POST / GET / DELETE）、Gallery 与 Show1 表情回应均要求绑定邮箱，否则 `403 { "code": "email_required", "error": "请先绑定邮箱" }`。绑定后当前会话立即可用；评论、登录和换绑规则沿用现有行为。

`POST /api/auth/email/bind`：需登录，`{ "email": "…", "code": "…" }`；成功 `{ "user": <Show1 兼容用户> }`。同一账号可换绑，邮箱全局唯一且大小写归一。

`POST /api/auth/password/reset`：`{ "username": "…", "code": "…", "password": "…" }`；成功 `{ "reset": true }` 并删除该用户所有会话。错误验证码和不存在的账号统一返回 `400` 的验证码错误。

### 3.5 草稿：`POST /api/drafts` 与 `DELETE /api/drafts/:id`

草稿是「上传 → 检查 → 试加载 → 确认提交」流水线的中间态，有效期 24 小时。

新题目示例使用 `task=__new__`。此保留值支持 POST 上传与 GET 恢复草稿，支持 `static` / `vite` / `text`；不能作为真实题目公开或经 `POST /api/works` 提交，后者返回 `400`。须连同题目通过 `POST /api/questions` 提交。

**`POST /api/drafts?task=<题目id>&name=<文件名>&template=<static|vite|text|audio|pdf>`**

公开 `/api/catalog` 和 `/api/bootstrap` 对 PDF 题保留旧版 `templates: ["static"]`，另发 `uploadTemplate: "pdf"`。新版投稿表单优先采用此提示，提交单个未加密的 PDF 文件并指定 `template=pdf`。引导试运行版仍使用原有的 PDF 模板。后端复核题目的实际格式。

`template` 可选，必须为该题目允许的格式；省略时从上传内容推断。数据包题目没有非空 `templates` 时，文学推断为 `["text"]`，其余为 `["static","vite"]`。Vite 项目必须含已构建的 `dist/index.html` 或其它识别的构建入口，存在源 `index.html` 时仍优先伺服构建目录；服务端不运行上传项目的构建脚本。

**认证**：登录。**限流**：所有用户适用 write 桶，普通用户另适用 drafts 桶（12 次/10 分钟/用户）。**请求体**：原始 ZIP 或单个 HTML 文件的二进制（**非 JSON**），上限 30 MB。

`template=text` 的请求体为单个 `.txt` / `.md` / `.markdown` UTF-8 文本文件，同样受 `uploadBytes` 上限限制，并限制为 200000 个 Unicode 字符（包括空白）。拒绝 ZIP、其它扩展名、二进制控制字符、无法 UTF-8 解码或纯空白的文件。后端生成自包含 `index.html`，同时保存原始字节为 `original.txt` / `original.md` / `original.markdown`，可在草稿或作品预览 origin 下读取。Markdown 支持标题、段落、列表、引用、强调、代码、分隔线、GFM 管道表格（含列对齐，单元格内的 `|` 写作 `\|`）与 TeX 公式：行内 `$…$`、`\(…\)`、`$$…$$`，独占行或跨行（不含空行）的 `$$…$$`、`\[…\]`。`$` 按 Pandoc 规则：起始 `$` 后不能是空白，结束 `$` 前不能是空白且后面不能紧跟数字，所以 `$5 和 $10` 保持文字；`\$` 为字面美元符号；代码内不解析公式；未闭合的块公式按普通段落显示。公式输出为转义后的 TeX，只有含公式的页面才从 `cdn.jsdelivr.net/npm/` 加载固定版本 KaTeX 0.16.47（带 SRI）在浏览器内渲染，加载失败时显示 TeX 原文；此时 `checks` 的 external 项为「公式由平台加载 KaTeX 显示」，文本作品不会因平台自带的 KaTeX 被提示外部依赖。原始 HTML 转义，链接与图片语法保留为文本，作者内容不加载外部资源。单词内的 `_`（如 `a_1`、`snake_case`）不触发强调。已上传的文本作品保留上传时生成的页面，不会自动重新排版。`.txt` 保留段落和换行。生成页使用衬线正文、适中行宽和随系统切换的深浅色；`checks` 的 format 项提供「识别为 Markdown · 约 N 字」等提示，并保存 `template: "text"`。入口沿用试加载探针、内容审核、截图与核验流程。

服务端解包并静态检查（不执行任何上传代码）：忽略 `node_modules`、`.git`、`.svn`、`.hg` 路径段下的文件，不解压、不存储，也不计入解压体积和文件数；有文件因此被忽略时，`checks` 增加 `{ "id": "ignored", "state": "info", "label": "依赖目录", "detail": "已忽略 N 个依赖或版本库文件（node_modules、.git 等）" }`。拒绝分卷 / ZIP64 压缩包及危险路径；保留文件拒绝加密、符号链接、密钥文件（`.env`、`.env.*`、`.npmrc`、`.pypirc`、`id_rsa`、`id_ed25519`）；要求根目录（或 `dist/`、`build/`、`out/`）存在 `index.html`，或包内恰有一个顶层 HTML；ZIP 入口引用的关键脚本 / 样式缺失直接 `400`；单个 HTML 中引用的本地文件缺失只在 `local` 检查中给出 `warn`，由试加载判断能否运行。解压后总大小 ≤150 MB、单文件 ≤50 MB、文件数 ≤2000；原始上传仍受 30 MB 上限约束。

成功 `200`：

```json
{
  "draft": {
    "id": "…", "task": "chinese-architecture",
    "sourceName": "mine.zip", "root": "", "entry": "index.html",
    "files": 12, "bytes": 183411,
    "checks": [
      { "id": "format", "state": "ok", "label": "文件格式", "detail": "ZIP · 12 个文件 · 解压后 179.1 KB" },
      { "id": "entry", "state": "ok", "label": "入口页面", "detail": "index.html" },
      { "id": "local", "state": "ok", "label": "本地资源", "detail": "…" },
      { "id": "external", "state": "warn", "label": "外部资源", "detail": "…" },
      { "id": "readme", "state": "info", "label": "说明文件", "detail": "…" },
      { "id": "duplicate", "state": "ok", "label": "重复检测", "detail": "未发现与已有作品相同的内容" }
    ],
    "preview": "http://d<32hex>.localhost:5180/",
    "expiresAt": "2026-09-28T08:00:00.000Z"
  }
}
```

- `preview` 为草稿试加载 origin（`d` 令牌，24 小时后失效），iframe 打开后由内容服务器注入探针脚本 `__sp_probe.js`。
- `checks[].state` 取值 `ok` / `info` / `warn`；`duplicate` 项在上传内容与数据包或他人投稿完全相同时为 `warn`。
- 每位用户最多同时保留 3 份草稿（`draftsPerUser`），超出时最旧的自动废弃。

错误：`401` 未登录；`404 题目不存在`；`409 提示词原文尚未公开，暂不接受上传`；`400` 各类包体 / 内容问题；`413` 超 30 MB；`429`。

**`DELETE /api/drafts/:id`** —— 丢弃草稿

**认证**：登录（仅草稿所有者）。响应 `{ "ok": true }`。错误：`404 试加载已结束`（草稿不存在或非本人）。

**`GET /api/drafts?task=<题目id>`** —— 取回本人在该题最新的未过期草稿

**认证**：登录。响应 `{ "draft": <同上草稿对象> | null }`，供投稿页离开后继续试加载；不存在或已过期时为 `null`。

### 3.6 投稿：`POST /api/works`、`PATCH /api/works/:task/:id` 与 `DELETE /api/works/:task/:id`

**`POST /api/works`** —— 由草稿正式投稿

**认证**：登录。**限流**：write 桶。**请求体上限 6 MB**（封面为 base64 data URL 内嵌）。

```json
{
  "draftId": "…",
  "confirmed": true,
  "title": "体素小城",
  "summary": "……", "note": "……",
  "modelId": "grok-4.6",
  "modelName": "（无 modelId 时必填）",
  "effort": "High",
  "tool": "CLI",
  "harnessId": "claude-code", "providerId": "official",
  "promptVariant": "short",
  "generationMode": "single-turn", "humanIntervention": "none",
  "cover": "data:image/webp;base64,…",
  "trial": { "loaded": true, "loadMs": 120, "errors": 0, "errorSamples": [], "failedResources": [], "blocked": [], "canvases": 1, "media": 3, "words": 120 }
}
```

- `confirmed` 必须为 `true`（作者已在试加载中确认运行正常），否则 `400`。
- 模型二选一：`modelId` 命中数据包模型表，或自填 `modelName`。
- `title` 可省略或留空；NFKC 归一化并去首尾空白后为空时，用解析后的「模型名称 · 推理档位」作为默认标题，最多 40 字。作者 PATCH、管理员 meta 与审核显式传空标题时同样取默认值；编辑未传 `title` 时保留原标题。旧作品的模型名称和推理档位都缺失、无法生成默认值时仍返回 `400 请填写作品标题`。
- `trial` 为试加载探针回传数据，服务端逐字段消毒（数值截断、字符串截长、样例限条数）。
- `cover` 仅接受 PNG / JPEG / WebP（魔数校验），≤3 MB。
- `harnessId` 须存在于当前数据包注册表，停用的 `listed: false` 条目仍可引用；也可填写 `harnessOther`。Harness ID 与「其他」不能同时非空；设置一边会清空另一边。`harnessOther` 经 NFKC 归一化并去首尾空白后最多 40 字。字段未出现时保持原值，旧数据包没有注册表时可填 Harness「其他」。
- 不再收集 Harness 版本。上传、作者 PATCH、管理员审核/meta 与收件箱登记均忽略旧客户端的 `harnessVersion`（含空串和非空值），不校验、不写入，也不触发重新内容审核；只提交该字段的 meta/PATCH 是成功的空操作。作品 DTO、新投票身份与送审文本均不包含它。数据库 `harness_version` 列及存量值保留，旧数据包中的该字段读取时忽略。
- `providerId` 新投稿必填，只接受 `official` 或 `unofficial`，其他值 `400`。编辑禁止显式清空，缺省保留旧值；通过核验前须补齐服务商和推理档位。上传与审核忽略未知字段 `providerOther` / `providerName`，作者 PATCH 与管理员 meta 按未知字段规则返回 `400`。v25 迁移保留 `official`，其余非空旧 ID 或手填名称归为 `unofficial`，未填保持 null，并清空 `provider_other`；旧数据包读取时同样归类。
- 普通用户须填写 Harness ID、「其他」或兼容字段 `tool` 中至少一项；过渡期旧前端只传 `tool` 仍可投稿。管理员可留空。仅传 `tool`（或 Harness 两项均空）时将其存入 `harness_other`；有非空 Harness 声明时以声明为准。输出 `tool` 从 Harness 派生，不自动猜测 ID。
- `promptVariant`（schema v21）：题目在数据包里有 `promptVariants` 时，普通用户必须填写其中一个 `id`，管理员可留空；无效 ID 为 `400 invalid_prompt_variant`。单一提示词的题目忽略该字段并存为空串。作品视图仅在非空时输出 `promptVariant`，前端据此与同模型、同来源的其他版本合为一张卡片。
- 生成信息只保留 `generationMode` 与 `humanIntervention`，取值规则见作品字段表；服务端不要求必填，未注明的非文字作品不进盲评池。旧请求中的 `modelVersion`、`generatedOn`、`evidenceUrl` 一律忽略（任何类型均不报错），公开/管理员视图、审计、送审声明与新身份快照均不输出。数据库旧列与值保留，不删除、不清空；历史审计日志和快照的结构化停用字段在读取时剥离，原记录不改写。

成功 `200`：`{ "work": <作品公开视图> }`。普通用户的作品初始状态为 `unverified`，管理员的作品初始状态为 `verified`。提交后自动排队无头截图（1440×900 与 390×844 两档，写回 `captures`；截图能力可用性见 `bootstrap.site.capture`）。

普通用户启用内容审查时，响应含作者特权字段 `moderation.status: "pending"`，上传请求不等待模型审查。此时 `scene` 是一小时有效的随机 `p<32hex>` 预览源，作品尚不公开；内容状态与 `unverified` 核验状态独立，详见 3.24 节。

高级与普通管理员提交（含题目示例、收件箱登记）保存 `moderation={status:"approved",source:"human",reviewer,reason:"管理员发布",at}` 并跳过自动内容审查。管理员的作品在提交事务中直接通过核验。题目示例的公开仍受题目审核约束。这条自动核验只属于网站 Cookie 会话。`batch-grant` 不进入该分支，见 3.27 节。

截图浏览器只允许当前作品源的文档，以及该源和 HTTPS CDN 白名单内的 GET/HEAD 资源。请求逐跳检查重定向，跨源导航、WebSocket、Service Worker 及未经过路由的浏览器连接被阻断；截图环境须预配置 Playwright ≥ 1.48 和 Chrome。

错误：`401`；`404 试加载已过期`；`400`（未确认 / 缺 Harness 与 tool / 模型不存在或缺失 / 来源字段无效 / 封面无效）；`413 封面图片不能超过 3 MB`；等待核验满额时 `429`，文案为 `你已有 N 件作品在等待核验（上限 M 件），核验完成或删除作品后名额会释放`，N 与 bootstrap 的 `me.pending` 相同，M 为 `me.pendingLimit`。

**`PATCH /api/works/:task/:id`** —— 作者修改投稿信息

作者不能编辑 `moderation.status = rejected` 的作品，即使核验状态仍是 `unverified`。返回 `409 content_rejected`，不写入修改、不重新排队。管理员重开人工复核的流程不变。

**认证**：登录，作者本人；管理员调用时等同 `/api/admin/works/:task/:id/meta`。**限流**：write 桶。请求体可含 `title`、`summary`、`note`、`modelId` / `modelName` / `vendor`、`effort`、`promptVariant`、Harness 与服务商字段及生成信息五个字段，未出现的保持原值，规则同 `POST /api/works`。作者只能在 `status` 为 `unverified` 时修改，已核验或存疑返回 `409`；多版本题目不能清空 `promptVariant`，也不能清空 Harness。作者修改送审声明且开启内容审查时重新置为 `pending` 并排队；管理员通过此接口修改等同管理员 meta，保持现有 `moderation`。成功 `200`：`{ "work": <作者作品视图> }`，写 `meta` audit。错误：`401` / `403 只能修改自己上传的作品` / `404` / `409` / `400`（没有可修改的内容或字段无效）/ `429`。

**`DELETE /api/works/:task/:id`** —— 删除投稿

**认证**：登录，且为作者本人或管理员。可选 JSON 请求体 `{ "void": true, "reason": "…", "purge": true }`。响应 `{ "ok": true }`。

- 默认下架：软删除，作品退出展厅与盲评池，已有票继续计入排行；有票投稿保留托管文件，无票投稿同时删除文件。数据包作品写覆盖层 deleted_at。
- `void`：作废对局，仅普通与高级管理员，`reason` 必填（≤500 字）；作品转为 `questioned`（数据包作品写覆盖层状态），相关票退出排行，原票保留在库。
- `purge`：清除投稿托管文件与截图，仅高级管理员；数据包作品无托管文件。
- `void` 与 `purge` 也可对已下架作品再次调用。审计 action 为 `delete`（下架）或 `delete-followup`（对已下架作品的后续处理），detail 记录保留票数、作废原因与清除。

错误：401 / 403（非作者删除、非管理员作废、非高级管理员清除）/ 404 / 400（作废缺原因）。高级管理员可下架任意作品，普通用户与普通管理员下架仅限本人作品，普通管理员可作废任意作品。

### 3.7 审核、互动与账号管理

**`POST /api/works/:task/:id/review`** —— 人工核验（高级与普通管理员）

**认证**：管理员。请求体：

```json
{ "status": "verified", "reason": "（questioned 时必填，≤500 字）",
  "modelId": "（选填：审核时顺带纠正模型归属）", "modelName": "…", "effort": "…",
  "title": "作品标题", "summary": "摘要", "show_gallery": true, "show_arena": true,
  "harnessId": "claude-code", "providerId": "official" }
```

- `status` 取值 `verified` / `questioned` / `unverified`；`questioned` 必须给 `reason`（`400` 否则）；置为 `verified` 会清空理由。
- 仅当请求体出现 `modelId` / `modelName` 键时才重取模型身份，否则保持原值；`effort` 同理。
- `title`、`summary` 与两个布尔门面开关均可选；审核通过时可同时修改。作品首次转为 `verified`（原状态非 `verified`）且请求未给开关、也未给 `audience` 时，两个开关都开启并记为本面决定：通过即公开，符合盲评条件的同时进池。已是 `verified` 的重复核验保持原开关。兼容旧的 `audience` 参数，将其换算为两个开关；响应中的 `audience` 由最终开关计算。审核状态和 audit 在同一事务写入。管理员在审核中修改声明保持现有 `moderation`，不重新置为 `pending` 或排队。
- 可选布尔 `entertainment` 与两面开关使用同一缺省。首次核验且请求没有该字段时，`show_entertainment` 一并开启，`entertainment_route` 保持 0。显式 `false` 表示三面都公开并清空收件箱标记。显式 `true` 只在 `verified` 时有效，三个开关都关闭，`entertainment_route` 置 1，作品进入竞技场收件箱；此时公开列表、正式配对和娱乐花名册都看不到它。重复核验不带该字段时，保持原来的娱乐开关和收件箱标记。非布尔返回 `400`。
- 作品转为 `verified` 时，`reviewed_gallery_at` 与 `reviewed_arena_at` 同时补上还没有的那一章；已有章不改。开关只决定 `show_gallery` / `show_arena`，不再决定盖哪一面。v34 用同样规则回填已验证但缺章的旧行，不改 `entertainment_route`。
- 审核可选 `harnessId`、`harnessOther`、`providerId`；按 3.6 节的 Harness 与服务商规则校验，只更新请求中出现的维度。旧 `harnessVersion` 忽略。
- 内容尚未放行（`moderation.status` 不为 `legacy` / `approved`）时提交 `status: "verified"` 返回 `409 请先完成内容审核`。`questioned` / `unverified` 不受此限制。

成功 `200`：`{ "work": <作品公开视图（管理员视角，含特权字段）> }`。错误：`401` / `403 仅管理员可以操作`；`404`；`400 审核结果无效`。

**`POST /api/admin/works/batch-moderation`** —— 批量内容决定

认证：管理员；每批消耗一次 write 限流。请求 `{ "works": [{ "task": "…", "id": "…" }], "status": "approved" | "rejected", "reason": "…" }`，`works` 为 1–100 件。理由规则与单件内容决定一致：通过省略或空白理由时保存「人工复核通过」，拒绝必须提供非空理由，最多 500 字。列表、状态或理由无效时整体 `400`，不执行任何项目。

每件在独立事务内复用 `reviewContent`，写 `content-review` audit；单件失败不影响其它项。成功请求返回 `200`：`{ "results": [...] }`，结果保持请求顺序，每项为 `{ "task": "…", "id": "…", "ok": true, "work": <管理员作品视图> }` 或 `{ "task": "…", "id": "…", "ok": false, "error": { "status": 404, "code": "…", "message": "…" } }`。每批只刷新一次缓存。认证、同源与限流错误为 `401` / `403` / `429`。

**`POST /api/admin/questions`** —— 保留的高级管理员发题入口

请求字段同 `POST /api/questions`，创建结果同样为 pending，不再直接 approved；不占 3 道待审名额。普通管理员使用 `POST /api/questions` 发题。

**`GET /api/admin/inbox/works`** —— 竞技场收件箱

认证：管理员。返回 `{ "works": [<管理员作品视图>] }`，只含 `entertainment_route = 1` 的投稿。`entertainment_route`：`0` 常规，`1` 收件箱待处理，`2` 已归属。

**`POST /api/admin/works/batch-inbox`** —— 收件箱归属

认证：管理员；write 限流。请求 `{ "works": [{ "task": "…", "id": "…" }], "task": "目标题", "entertainment": false }`，1–200 件，同一事务。`task` 可省略，省略时只记审计、作品留在收件箱。给出 `task` 时复用归属迁移，并把 `entertainment_route` 从 1 改为 2。`entertainment: true` 同时打开 `show_entertainment`。不在收件箱的作品使整批 `404`。成功 `200`：`{ "works": [<管理员作品视图>] }`。

作品编辑统一使用 `POST /api/admin/works/:task/:id/meta`（见 3.19）。原 `/display` 路由已删除，请求返回 404。

**`POST /api/admin/works/batch-review`** —— 批量来源核验

认证：管理员；每批消耗一次 write 限流。请求 `{ "works": [{ "task": "…", "id": "…" }], "status": "verified" | "questioned", "reason": "…", "meta": { "effort": "High", "providerId": "official", "harnessId": "…", "harnessOther": "…" } }`，`works` 为 1–100 件，`meta` 选填且仅允许这四个字段，字段校验同单件 meta。列表、状态或理由无效时整体 `400`，不执行任何项目；`questioned` 必须提供非空理由，最多 500 字。

每件在独立事务中先调用 `setMeta`（有修改时写 `meta` audit），再调用 review 并写核验 audit。`verified` 要求内容已为 `approved` / `legacy`，否则单件 `409 请先完成内容审核`；最终推理档位与服务商必须齐全，否则单件 `400`。核验通过强制 `show_gallery: true`；可选布尔 `show_arena`（非布尔整体 `400`），缺省时按首次核验规则开启。单件失败回滚该件全部修改，包括 meta 与 audit；管理员修改声明保持现有 `moderation`。响应 `200` 的 `results` 顺序与成功/失败项结构同 batch-moderation，每批只刷新一次缓存。认证、同源与限流错误为 `401` / `403` / `429`。

**`POST /api/works/:task/:id/reactions`** —— 表情反应（开关式）

**认证**：登录。**限流**：write 桶。请求体：`{ "emoji": "press" }`（表情贴纸 id，图形由前端提供）。

同一用户对同一作品的同一表情**再次提交即取消**（toggle）。响应：

```json
{ "counts": { "press": 3, "yes": 1 }, "mine": ["press"] }
```

错误：`401`；`404 作品不存在`；`409 存疑作品仅供参考，不能再互动`；`400 不支持这个表情`（表情须在 `bootstrap.site.emojis` 白名单内）。数据包作品同样可互动。

**`GET /api/me`** —— 本人题目、投稿与参与统计

**认证**：登录。响应：

```json
{
  "questions": [ <本人未删除题目视图，含 moderation（pending / approved / rejected / legacy）> ],
  "works": [ <本人投稿公开视图，含特权字段，符合条件时含 queueAhead / changed> ], "votes": 12,
  "reviewStats": { "medianHours": 18.5 },
  "joinedAt": "…ISO…",
  "activity": { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD", "days": [ { "date": "YYYY-MM-DD", "count": 2 } ], "total": 12, "activeDays": 5 },
  "receivedReactions": { "counts": { "press": 2 }, "total": 2 }
}
```

活跃统计按 UTC+8 的近 365 天汇总本人发布题目、投稿、有效落库投票和当前表情记录；历史投稿删除后仍计入活跃。收到的表情仅统计本人当前未删除投稿且排除自评，只计 `site.emojis` 内的贴纸（Show1 的 👍/👀/🤯 表态不计）。

`queueAhead` 仅对当前展览馆核验队列中 `status=unverified` 的作品返回：内容已放行、题目已公开、未收录且 `reviewed.gallery` 为空。它是该队列中排在该作品前面的件数，与 bootstrap 的 `review.unverified` 同口径（包含竞技场已核验、展览馆尚无决定的投稿），按 `created_at` 升序、同时间按作品 ID 升序；其它作品省略字段。

`reviewStats.medianHours` 为全站未删除、当前为 `verified` 且近 30 天有核验时间的作品，从创建至核验的耗时中位数，单位为小时；少于 5 个样本返回 `null`。`changed: true` 仅在本件作品有晚于已读时间的核验或内容审核决定时返回；首次读取同样只看最近 7 天。其它作品省略 `changed`。

可选 `?view=overview|works|questions` 按需读取：overview 仅返回 votes/joinedAt/activity/receivedReactions；works 仅返回 works/questions/reviewStats；questions 仅返回 questions。无参数维持完整响应；重复 view、未知值或额外参数返回 `400 invalid_query`。各视图始终只读取当前会话本人，不接受 owner 参数。

投稿完成页可用 `?view=submission&task=<题目ID>&work=<投稿ID>&question=<可选本人题目ID>` 读取单件状态，也可只带 question。task/work 必须成对，至少指定 work 或 question；各 ID 为 1–128 位 ASCII 字母、数字、冒号、点、下划线或连字符，首位须为字母或数字。空值、重复或未知查询键返回 `400 invalid_query`。响应仅含请求的 `{work:{id,task,status,reason,moderation},question:{id,moderation}}`；moderation 沿用作者可见的审核状态与理由，自动拒绝作品不下发模型原始理由。无正文、预览地址、生成信息或全量队列查询。只允许读取当前会话拥有且未删除的投稿/题目，管理员没有所有权豁免；任一目标不存在、不属于本人、已删除或投稿所属题目已删除，整次返回 `404 not_found`。

题目重提表单可用 `?view=resubmit&question=<本人题目ID>`，query 仅允许 view 和单个 question，ID 格式及参数错误沿用上述规则。响应 `{question,works}`：question 完整等于旧本人 questions 列表中的该项，含作者可见题面、参考图、审核理由和符合条件时的 resubmittable；works 只含该题本人未删除、未收录的示例，每项仅 `{id,task,title,modelName,effort,moderation,scene}`，沿原创建时间倒序。scene 沿用本人预览权限，审核理由沿用原脱敏规则；不读取其它题目/作品、全站核验队列或参与统计。题目不存在、删除或非本人时为 `404 not_found`，无管理员所有权豁免。读取不改变能否重提的判定，提交时仍执行原重提规则及权限校验。

**`POST /api/me/works/seen`** —— 标记作品状态变化已读

认证：登录；限流：write 桶，遵循同源校验。无需请求体，将当前用户的 `works_seen_at`（可空毫秒时间，v31 迁移新增）设为当前时间，成功 `200`：`{ "ok": true }`。错误：`401` / `403`（Origin 不受信任）/ `429`。后续发生的决定仍会产生 `me.updates` 和 `changed: true`。

**`PATCH /api/me`** —— 更新昵称

认证：登录；限流：write 桶。请求 `{ "nickname": "河畔观测员" }`，响应 `{ "user": <用户公开视图> }`。昵称经 NFKC 与首尾去空白后为 1–24 字，不能含控制字符；无效返回 `400`。不能更改登录用户名或角色。题目与作品作者公开显示昵称。

**`GET /api/review`** —— 审核台（高级与普通管理员）

**认证**：管理员。响应：

```json
{
  "works": [ <两种存储的未删除作品，排除历史 curated_as，管理员视角> ],
  "audit": [ { "at": "…ISO…", "actor": "alice", "action": "submit", "task": "…", "work": "up-…", "detail": "…" } ]
}
```

投稿的 `moderation` 原样返回已存完整结果，包括存在的 `status`、`source`（automatic / human / recheck）、`reason`、`categories`、`signals`、`error` 及 usage 等其他字段，不使用作者视图的理由裁剪。字段按实际结果可缺省：legacy 通常只有 status，pending 含 status/revision/at；无错误时不补 error，无信号时不补 signals。数据包作品默认内容审核 approved，核验决定读取覆盖层。

`audit` 为审计日志倒序最多 200 条，`action` 取值含 `submit` / `verified` / `questioned` / `unverified` / `delete` / `role`。

无参数保留完整旧响应。新 Gallery 使用 `?panel=default|unverified|content|done|questions|catalog|works|log&page=1&pageSize=50`，pageSize 上限100；content 另接 autoPage（默认1），分别分页人工与自动队列。default 按待审题目、人工内容、核验的顺序选择实际面板。questions 仅高级管理员与 Lv2+ 可读，catalog 仅高级管理员可读。待审题目、人工内容、自动内容、核验默认最早在前，done/log 最新在前；catalog/works 支持 sort=latest|oldest|title，catalog 另支持 works。

分页响应为 `{panel,works,questions,audit,counts,filterCounts,total,page,pageSize,scopeTotal,questionChoices,domainChoices,autoWorks,autoTotal,autoPage}`。counts 为全局审核导航计数；filterCounts 为已套其它筛选但未套所选 chip 的计数；questionChoices 只含当前角色可见题目的 id/title。支持 q（最多200字符）、task/arena（works）、category/domain（catalog）及面板原有 filter。列表作品带权威 bucket 与生成信息，省略 checks/trial/正文说明/完整校准及适配预览校验；catalog 题目带 works/votes/workCounts，不含 prompt/reference 正文。待审 questions 当页仍带完整题面和轻量 samples；log 附当页日志所引现存作品的轻量行。重复、未知查询键或非法枚举/页码返回 `400 invalid_query`。

`GET /api/admin/works/:task/:id`（普通或高级管理员）按需返回 `{work:<完整管理DTO>,audit:<该作品最近≤200条>}`，高级管理员另有 question；普通管理员不取得私密题面。`GET /api/admin/questions/:id`（仅高级管理员）返回 `{question:<完整题目与samples>,works:<该题所有轻量封面候选>,audit:<该题最近≤200条>}`。详情不接受查询参数。列表和详情均每次同步读取实时权限/审核状态，无跨请求私密缓存。

上述管理与个人接口在实际发送 JSON 前再次确认同一会话用户及当前 role/level，含压缩成功与失败回退；退出或会话换身份返回简短401，权限改变返回简短403，不发送在途旧私密正文。资格考试 submit 自身成功升级的响应按该动作返回的新等级确认。

含可选本人字段的 GET/HEAD 也执行相同发送前确认：session、auth/me、activity、bootstrap、show1/works、兼容 reactions、作品 calibration 和作品 comments。仅在请求起始已有有效会话时记录权限；匿名响应及不含本人字段的公开 catalog/prompts/works 目录沿用各自公开契约。

**`GET /api/admin/users`** —— 账号列表（仅高级管理员）

**认证**：管理员。**限流**：无。

成功 `200`（按注册时间升序）：

```json
{ "users": [ { "id": "…", "name": "alice", "nickname": "Alice", "avatar": "fox", "role": "user", "fixed": false,
  "email": "a***@example.com", "emailVerified": true, "createdAt": "2026-09-27T08:00:00.000Z", "lastSeenAt": "2026-10-05T07:00:00.000Z",
  "works": { "verified": 3, "questioned": 0, "pending": 1, "rejected": 0 }, "questions": 1, "votes": 120, "trusted": true, "pendingLimit": 20 } ] }
```

- `name` 为登录用户名，`nickname` 未设置时同 `name`；`avatar` 为生效头像。不下发 `name_key`、完整邮箱与凭据（`salt` / `hash`）；`email` 只保留首字符与域名，未绑定为 `null`。
- `role` 为生效角色：`ADMIN_USERNAMES` 内的账号无论库中存值恒为 `admin`，并带 `fixed: true`。
- `lastSeenAt` 取 `users.last_seen_at`：登录时写入，之后带会话的请求最多每分钟更新一次，退出或会话清理后保留；从未登录为 `null`。
- `works` 统计未删除且所属题目未删除的作品：`rejected` 为内容审核拒绝，其余按核验状态；`questions` 为未删除的题目数，`votes` 为计票数（跳过不入库）。`trusted` 与 `pendingLimit` 沿用投稿额度规则，管理员为 `false` / `null`（不限）。

可选分页 `?page=1&pageSize=50&filter=all|0|1|2|2+|3|trusted&q=…&email=bound|unbound&active=week|month|idle&sort=seen|latest|oldest|works|votes`，pageSize≤100。响应增加 total/page/pageSize/scopeTotal/filterCounts（角色 chip）、counts（审核导航）、audit（原最近200条全局记录中的 role 操作）；users 仅含当前页且每位成员字段与旧完整响应一致。角色/可信额度批量汇总，保持历史存疑审计与删除作品的原额度口径。查询键重复、未知或非法值返回 `400 invalid_query`。

审核导航 counts 按每次请求的题目/作品状态批量投影计算，与 review 同一分类规则；不为计数生成全站作者、题面、参考资料及作品详情，不跨请求缓存权限或审核状态。已删除的数据包作品同数据库作品一样不进入管理列表与导航计数。

错误：`401`（未登录）/ `403 仅管理员可以操作`。

**`POST /api/admin/users/:id/role`** —— 调整账号角色（仅高级管理员）

**认证**：管理员。**限流**：无。请求体：`{ "level": 0 | 1 | 2 | 3 }`。兼容旧 `{ "role": "admin" | "moderator" | "user" }`，其中 user 明确映射 Lv0；有效变更记录 levelSince/levelSource=admin。

成功 `200`：`{ "user": { "id": "…", "name": "bob", "role": "admin" } }`，并写审计日志（`action` 为 `role`，`detail` 形如 `bob → 管理员`，无关联题目 / 作品）。

错误：`401` / `403 仅管理员可以操作`；`400 角色无效`；`404 用户不存在`；`409 不能修改自己的角色，避免把自己锁在管理端之外`（防自降权，自己的角色只能由另一名管理员调整）；由 `ADMIN_USERNAMES` 固定的管理员须先修改服务器配置，直接降权返回 `409`。

### 3.8 `POST /api/arena/matches` —— 创建盲投对战

当双方使用同一个非空提示词版本时，响应增加 `promptVariant`，取值是本题 `promptVariants` 里的版本 ID。未标版本的作品省略该字段。此字段只用于展示题面，不参与计分。

**认证**：可选会话。访客首次创建前须通过 Turnstile，后续每五票续验；访客与未绑邮箱账号的正式票均进入大众榜。**限流**：matches 桶（60 次/分钟）。

对局有效期 3 小时。服务启动及每分钟清理过期、没有正式票引用且未决定或未绑定登录用户的记录；登录用户已决定的对局（含跳过与不计票揭晓）及正式票引用的对局保留为历史，令牌仍按原有效期失效。匿名无票对局全站最多 10000 条，容量已满返回 `429 anonymous-capacity` 与 `Retry-After: 60`。猜模型练习局只存内存，已有 5000 局容量上限，另加 3 小时有效期，过期返回 `404 game-expired`。

请求体：`{ "task": "chinese-architecture", "previous": "<上一场对局id，选填>", "avoidCooling": true, "turnstileToken": "选填验证token" }`；`avoidCooling` 为选填布尔值，缺省为 `false`。

成功 `200`：

```json
{ "id": "…24hex…", "task": "chinese-architecture",
  "a": "http://m<32hex>.localhost:5180/", "b": "http://m<32hex>.localhost:5180/",
  "calibration": { "a": null, "b": { "width": 1280, "height": 800, "zoom": 1, "offsetX": 0, "offsetY": 0 } },
  "counted": true }
```

- `a` / `b` 为两侧作品的**不透明令牌 origin**（`m` 令牌，对局有效期 3 小时），iframe 直接加载；页面与地址均不泄露作品 / 模型身份。左右顺序随机。
- `calibration.a` / `calibration.b`：该侧竞技场取景校准（管理员按门面保存的 `framing`），无校准为 `null`；父页面据此裁切 iframe。已保存的 3D 视角（`camera`）不随接口下发，由内容服务器在对局页内嵌恢复（视角桥，见 §5）。
- `counted` 表示可投大众票，固定 true；实际是否入库以 vote 响应为准。另返回 createdAt/expiresAt、minViewSeconds、minSkipSeconds、countableFor 与 challenge，详见 §3.26。普通与高级管理员的最小时长均为 0，普通成员和访客分别为 5 秒、3 秒。两侧加载完成后必须调用 ready；预取和创建不开始倒计时。
- 对局创建时一次捕获当前数据包目录和两侧身份。随后切换数据包，旧令牌仍从原目录提供 HTML 与相对资源，旧对局仍可揭晓/投票；部署应保留该目录到相关对局全部过期并经过清理宽限期。
- 前端在写请求上携带 `X-Datapack-Version: <前端所构建的数据仓库 SHA>`（读请求不带，避免跨源 GET 预检）；创建数据包对局、数据包题目草稿及该草稿的正式投稿时，如果该值与服务端当前可信 SHA 不同，请求照常处理，响应头增加 `X-Datapack-Stale: 1`，响应体形状不变。对局仍绑定创建时的服务端快照。题目不参与此检查；缺少请求头时不增加提示头。
- 抽样规则：按 `promptVariant`（缺失为空串）与「模型+档位」分组，只在同一提示词版本的不同配置间抽取，再各均匀抽一件作品；长短版不跨组，配置分仍跨版本合计。偏向对局数少的配置、偏向实力相近者（同档 90% 概率软匹配，分差过大重掷 2 次）；避开上一场两侧作品与已评组合。仅普通用户回避本人作品，普通管理员（`moderator`）与高级管理员（`admin`）可以配到本人作品并正常计票。无提示词变体的题目行为不变。
- `previous` 缺省时，登录用户自动取本人该题最近一场对局作为「上一场」回避。
- 登录用户（含管理员）的揭晓作品软冷却：先取本人最近 6 个 `choice` 为 `a` / `b` / `tie` 的对局（按 `created_at` 倒序），再保留 `decided_at` 严格晚于当前时间减 15 分钟的记录；两侧作品按「题目 + 作品 ID」回避，只影响同题抽样。其他题的揭晓也占这 6 组的位置；跳过和未投票不占轮数。作品在再揭晓满 6 组或经过 15 分钟时解除，先到先解除；不计票的登录揭晓也参与冷却。匿名用户沿用上一场回避。
- 优先回避上一场与冷却作品，无候选时先放开上一场回避。仍无候选且 `avoidCooling=true` 时，如果放开冷却后还有未评组合，返回 `409 cooling`；真的评完则返回 `409 exhausted`。缺省或 `false` 时继续按上一场回避、完全放开的顺序退回，冷却不会使用户无题可评。
- Gallery 随机模式带 `avoidCooling: true`，遇到 `cooling` 则本组略过该题；范围内全部冷却时再不带该参数请求一次，只评本题也不带该参数。前端等投票（含跳过）返回后才预取下一组，使刚揭晓的作品已进入冷却查询。
- 引导式盲评测试版：请求体可加 `"guided": true`，仅普通与高级管理员可用，其他人返回 `403 + code:"guided-staff-only"`。抽样、冷却、ready 与计时规则不变；对局另记入 `guided_matches`，并从题目分类的测评点题库抽一题（`server/aspects.mjs`，本题答得最少的优先，同数随机），没有题库的分类不抽。响应另含 `guided: true` 与 `aspect: {id,dimension,dimensionName,question,keyword,hint} | null`，`counted` 为 false，`countableFor` 两项均为 false。不带 `guided` 的对局，请求与响应都不变。

错误：`404 题目不存在`；`409 + code:"insufficient"` 对战池不足两个配置；`409 + code:"cooling"`（「这道题剩下的组合都有刚揭晓过的作品」）；`409 + code:"exhausted"` 该用户已评完全部组合；`403 + code:"guided-staff-only"`；`429`。

### 3.9 `POST /api/arena/matches/:id/vote` —— 投票并揭晓

**认证**：可选会话，必须持有创建该对局的账号或访客 cookie。访客与未绑邮箱账号均可计大众票。**限流**：write 桶。

请求体：`{ "choice": "a", "turnstileToken": "选填验证token" }`（`a` / `b` / `tie` / `skip`）。普通成员和访客须 ready 后至少 5 秒才能投票、至少 3 秒才能跳过。普通与高级管理员 ready 后即可投票或跳过。所有人都可直接跳过从未 ready 的加载失败对局。适用人机验证的成员连续第三次在 10 秒内选择时须先验证，细则见 §3.26。

成功 `200`（注意：**不计票也返回 200**，以 `counted` / `reason` 区分）：

```json
{ "choice": "a", "counted": true, "reason": "",
  "a": <作品公开视图>, "b": <作品公开视图> }
```

- 选择 `a` / `b` / `tie` 时响应的 `a` / `b` 即**揭晓**：返回两侧作品的完整公开视图（含模型名）。
- `counted=false` 时 `reason` 取值：`skipped`、`changed`（某侧作品已失效）、`own`（普通用户本人作品，管理员豁免）、`duplicate`（已评过该组合）。匿名或未绑邮箱不再是不计票原因。新增 countedFor:{public,curated}、curatedEligible、voterLevel、challenge。
- `skip` 同样终局化对局并写入 `decided_at`，但不产生投票记录、不揭晓、不进入冷却；返回 `{ "choice": "skip", "counted": false, "reason": "skipped", "a": null, "b": null, "countedFor": {"public":false,"curated":false}, "curatedEligible":false, "voterLevel":null, "challenge":{...} }`，不返回作品或模型字段。
- 对局绑定创建者：登录对局仅本人可投；匿名对局仅原访客 cookie 可投，之后登录也不能接管原匿名对局。
- 作品被标记存疑 / 删除后，其参与的历史投票**即时退出**排行统计；恢复验证后自动回归。
- 测试版对局（创建时带 `guided`）的请求体另可带 `tieKind`（`good` / `bad`，仅 `choice` 为 `tie` 时，表示都很好或都不好）与 `aspect: { id, choice: "a"|"b"|"tie", tieKind? }`（`id` 须为该局抽到的测评点；省略表示跳过这一题）。这一票写入 `guided_trial_votes`，不写 `votes`，不进入任何榜单，也不占用「已评组合」；对局照常终局与揭晓，风控证据照常记录（`vote_id` 为空）。响应 `counted: false`、`reason: "trial"`，另含 `guided: true`、`tieKind`、`aspect`（未答为 null）。普通对局带这两个字段返回 `400 选择无效`；测评点不符返回 `400 + code:"invalid_aspect"`。

错误：`404 这一组已经失效`（对局不存在 / 过期 / 非本人）；`409 match_decided`（「这一组已经提交过了」，已终局的有效本人对局再次调用 vote 或 ready）；`400 选择无效`；`429`。新增 409/match_not_ready、409/vote_too_early（voteAllowedAt、skipAllowedAt、serverNow、retryAfter）、403/turnstile_required、400/turnstile_failed、503/turnstile_unavailable；拒绝时不揭晓、不终局。

### 3.9.1 `GET /api/arena/guided/dimensions` —— 测试版维度图（仅管理员）

- 仅普通与高级管理员可用：未登录 `401`，其他人 `403 + code:"guided-staff-only"`。默认按模型统计，`?by=config` 按配置拆分。
- 只统计 `guided_trial_votes` 中带测评点的测试票（`aspect_id` 非空）；两边属于同一模型（或配置）的一对不计。归属取抽组时记下的身份快照；非高级管理员看不到受限作品，与榜单一致。
- 响应 `{ by, categories, dimensions, totals, entries }`：`dimensions` 为 `[{id, name, aspects: [{id, keyword}]}]`（顺序即 `server/aspects.mjs` 的维度顺序）；`totals` 为 `{pairs, answered, voters, since, until}`；`entries` 每项 `{key, model, modelName, vendor, effort, overall, dimensions}`，`overall` 是同一批对局综合题的 `{win, tie, loss, n}`，`dimensions.<维度>` 为 `{win, tie, loss, n, aspects: {<测评点>: {win, tie, loss, n}}}`。只给次数，胜率由页面计算（平局算半场）。

### 3.10 `GET /api/leaderboard` —— 排行榜

`LEADERBOARD_SCORING` 默认为 2，控制正式接口计分；新增 `GET /api/leaderboard/next` 固定请求 v3，`GET /api/leaderboard/previous` 在配置 >=3 时返回 v2，否则 404。精选榜始终 v2（不含 `scoring`），`/weighted-trial` 保持原计分。预热另含 v3 综合的模型、配置两项。版本进入独立计算及公开快照缓存键。

大众 v3 新增 `scoring:{version:3,weighted:true,minimumGames:21,minimumTasks:3,maxTaskShare:0.5,minimumEffectiveVoters:10,taskSpread:85,rankRange:0.95,composite:{建模:1,静态网页:1,文学:1}}`、`partial:[]`、`watch:[]`。所有行保留 v2 描述及原始胜平负、场次、人数、题数、作品数。新增 `intervalVotes`（投票噪声）、`effectiveTasks`、`taskShare`（最大题加权比较占比）、`effectiveVoters`（权重集中度折算人数）。有效数公式 `(Σw)²/Σw²`，权重沿用加权试运行。未满21场或排除的混合条目在所有分组都不公开，`unranked=[]`。

- 分类/领域榜：`rows` 仅含覆盖达标行，附 `rank/rankLow/rankHigh`；`interval=hypot(intervalVotes,1.96*taskSpread/sqrt(max(1,effectiveTasks)))`。`watch` 有分数/区间但无名次，`reasons` 可为 `tasks`、`task-share`、`voters` 的组合；`partial=[]`。
- 单题榜：`scoring.minimumTasks=0,taskSpread=0`，不检查题数与占比，`interval=intervalVotes`；仍检查有效投票者，观察原因仅 `voters`。
- 综合榜（无 task/category/domain）：对三张达标分类榜在共同条目池对齐中心至1000，再按配置权重平均；区间由加权分类区间平方和开根。`rows.parts[分类]={rank,aligned}`；`partial` 为部分分类达标，含 `parts/missing`，无总分/区间/名次；`watch.reasons=['coverage']` 为没有分类达标者，其分数/区间是混合池参考值。`standings[分类][key]` 仅含该分类达标名次。共同池为空时综合 rows 为空，partial 的 aligned 回退原分类分。综合行的 intervalVotes 是混合池诊断值，不用于合成区间。

v3 综合和三张配置内分类（建模、静态网页、文学）按相同 by/harness/provider/权限作为一组原子发布：首次请求任一张时一并计算，三分类与综合共享十分钟有效期；新票不提前更新公开整组，过期后任一成员的请求刷新整组。每张返回不透明 `generation`，综合另带 `categoryGenerations:{分类:generation}`，明确合成所用代次；可从当前三分类 rows 独立复算综合。高级管理员仍隔离公开缓存，新票后其整组立即失效，HTTP继续 no-store。单题、领域榜及非配置内分类仍按自己的范围缓存。v2 发布与失效语义保持原样。

按模型与按配置独立拟合、达标和合成，描述字段沿用各自 v2；harness/provider 筛选后再合成。名次范围按各行分数与区间独立正态抽样2000次取95%分位，包含当前名次；缓存键哈希作种子，结果可复现。watch/partial 均无 rank、rankLow、rankHigh。

**认证**：无。**限流**：无。

公开榜单按题目/题型/领域/精选范围、计分单位与来源筛选分别共享十分钟计算快照。首次访问按需生成，并合并同范围并发请求；成功后十分钟内新投票不会触发公开榜单重算，到期后下一次访问更新。响应的`updatedAt`为实际计算时间，新增`refreshIntervalSeconds: 600`及`nextUpdateAt`（该快照下一次可更新时间）。失败不缓存。换包、作品审核/撤下与归属更正仍立即失效；盲评抽样和统计总计继续使用实时内部缓存。此快照跨账号共享，响应不含身份数据，不写磁盘。正式入口监听后串行预热综合/精选前端的配置与模型四个常用榜，并在一轮完成600秒后再次读取公开缓存；其它范围按需生成。预热不延长已有快照或提前纳入新票；变更期间的在途旧结果也会丢弃重读。服务重启后重新生成，`LEADERBOARD_WARMUP=0`可关闭后台预热。

查询参数：`task=<题目id>`（缺省为全部题目合计）；`category=<题型>`（数据包题目的 `category`，如 `建模`、`文学`、`静态网页`；只统计该题型的题目，不能与 `task` 同用）；`domain=<领域>`（只统计 `domains` 含该领域的题目，可与 `category` 叠加，不能与 `task` 同用；一道题有两个领域时在两个领域里都完整计入）；`by=config`（默认，按「模型+档位」）或 `by=model`（按模型跨档位合计）；可选 `harness`（注册表 ID 或 `unset`）及 `provider=official|unofficial|unset`（`unset` 表示未注明）。

来源筛选只缩小计入的票和作品池，**不改变计分维度**（仍是「模型+档位」或模型）：
- 一张票只有两侧的身份快照（有更正时取更正）都满足全部筛选条件时才计入；只满足一侧的是跨来源比较，不计入。
- Harness 快照只保存注册表 ID，自填的「其他」与未注明一样记作 `unset`。读取旧票时将非空的旧服务商 ID 或已保存手填名称归为 `unofficial`，原始快照不重写；没有保存服务商声明的旧票仍为 `unset`。
- `unranked` 与 `works` 计数按作品当前的来源字段筛选。
- 带筛选时响应多一个 `"filters": { "harness": …, "provider": … }`；不带筛选时响应形状、计票范围与缓存键都与不支持筛选时完全相同。

大众榜使用 `audience=public`（默认），保持 source=arena 的有效历史票，并纳入上线后的访客和未绑邮箱票。精选榜使用 `audience=curated`；省略 sectionId 为精选总榜，`sectionId=<稳定ID>` 为分区榜；旧 `board=frontend` 兼容精选总榜，不能与 sectionId 同用。精选不可与 task/category/domain 混用，支持 by 与来源筛选。题集和分区来自数据库，可由 Lv3 动态维护，初始网页设计10题、三维建模26题；与大众 category 独立。当前 role=admin/moderator 账号的全部有效 arena 票直接参与，不受历史等级快照或新起点限制；其余账号仍只计 `voter_level>=1` 且 created_at 不早于一次性 counting_started_at 的有效票，历史快照不回填。新勾选的题使用同一资格规则。管理员身份变化立即使榜单缓存失效。每个范围独立重新拟合 Bradley–Terry，不平均单题分数。模型须已在 Gallery models/aliases 收录且本范围有效比较≥21；配置同时要求同范围模型资格及本配置有效比较≥21。21–29场仍为暂定。有效但未达资格的对手参与拟合，rows 按资格过滤，unranked 为空，空榜正常。返回 audience/sectionId，以及 scope:{taskIds,countingStartedAt,revision,minimumVoterLevel:1,includesStaffHistory:true,qualifiedModels,provisionalModels,qualification:"registered-minimum-comparisons-model",minimumGames:21,provisionalGames:30}，兼容 board:"frontend"，不带大众 standings。题集/分区变更立即失效并丢弃在途旧计算；新票保持600秒公开快照。GET /api/curated 提供分区名称、次序及 taskIds，详见 §3.26。

题型与领域：响应回显 `category`、`domain`（未指定为 `null`）。`totals.votes` / `totals.voters` 只计实际参与拟合的比较：同一计分单位（按配置为同一配置，按模型为同一模型）两件作品之间的票不计入；`totals.tasks` 为这些比较涉及的题目数，前端据此在领域榜少于 2 题或 50 次比较时提示样本不足。既无 `task`、`category` 也无 `domain` 的综合榜多一个 `standings`：`{ [题型]: { [key]: 该题型内名次 } }`，只列已有排名的题型，沿用同一计分单位与来源筛选。已公开的题目按 `category` 进入对应题型；迁移后分类仍为空的旧题只计入综合榜。

```json
{
  "task": null, "category": null, "by": "config",
  "standings": { "建模": { "grok-4.6|high": 2 } },
  "totals": { "votes": 128, "voters": 17, "entries": 33 },
  "rows": [
    { "rank": 1, "key": "grok-4.6|high", "model": "grok-4.6", "modelName": "Grok 4.6", "vendor": "xAI",
      "effort": "High", "score": 1082, "interval": 96, "games": 41, "wins": 25, "draws": 4, "losses": 12,
      "winRate": 0.6585, "voters": 15, "tasks": 3, "works": 2, "provisional": false }
  ],
  "unranked": [],
  "minimumGames": 21,
  "provisionalGames": 30,
  "updatedAt": "2026-09-27T08:00:00.000Z"
}
```

- 评分算法：Bradley–Terry 模型（平局各计半胜，弱先验 N(0,1)），映射到 Elo 刻度——均值 1000，400 分对应十倍胜率差；`interval` 为 95% 不确定区间半宽。与顺序无关。
- `provisional`：对局数 < `provisionalGames`（30）者为暂定。
- `minimumGames` 是每个模型或配置在本榜范围内的最低有效比较场次。常规 v2 大众榜指定 `task` 时为 10，综合、分类、领域、精选及试验榜（v3、weighted-trial）保持 21。`totals.votes` 统计全范围的有效比较，`totals.entries` 统计参与这些比较的不同条目，均在上榜过滤前计算。混合条目 `x:claude opus 5.5 + 9 个 deepseek v4.1 flash 1017 子智能体` 不展示（含其配置）；未显示条目的有效票仍参与 BT 拟合与 totals，不改变盲评抽样。过滤后 rows 和 standings 名次连续。
- `unranked`：固定为空；没有比较数据的条目不出现在公开榜单。
- 内部实时榜在新票后失效；公开榜新票保持600秒快照。作品状态/归属、数据包、精选配置变更立即失效。

非文字题的单件作品分供代表作选择使用，不改变上述配置榜响应与算法。先以当前两件作品均 `isEligible` 的 arena 票计算该题原配置级 Bradley–Terry 强度，再以作品为单位拟合，先验为 N(配置 logit 强度, 0.5²)。同配置内不同作品的票也参与作品拟合；旧快照或显式更正中的配置键保持原计分口径。内部 `arena.workScores(taskId)` 返回 `{ id, score, interval, games }[]`；`score` 在配置分的 Elo 刻度上估计作品偏差，保持配置中心，不按作品数量再次归零；`interval` 仍为 95% 后验不确定区间半宽（以配置先验均值为锚）。超过现有 200 条目阈值时沿用 worker。文字题不计算作品分。

错误：`404 题目不存在`（`task` 参数无效）；`400 invalid_query`（`harness` 既不是当前注册表 ID 也不是 `unset`，或 `provider` 不在上述三项中；`category` 不是当前题目的题型，或与 `task` 同时出现；`domain` 没有任何当前题目使用，或与 `task` 同时出现）。

### 3.11 `/media/*` —— 投稿媒体

`GET /media/<work-id>/<file>`（亦支持 HEAD），其中 `<work-id>` 形如 `up-XXXXXXXX`。文件白名单为 `cover.png|jpg|webp`、`cover-<stamp>.<ext>`、`first.jpg`、`mobile.jpg`、`first-<stamp>.jpg`、`mobile-<stamp>.jpg`、`preview.sbox|webp|jpg`、`preview-<stamp>.sbox|webp`；stamp 为 8–24 位小写字母数字。`*-late.jpg`、`preview.json`、`history/` 不在公开路由中。

- 每次请求按当前作品和题目权限判断；公开媒体使用 `Cache-Control: private, no-cache, max-age=0, must-revalidate` 与弱 ETag，只有重新确认仍公开且字节未变才返回 304。私密媒体仅作者或有权管理员会话可读，`Cache-Control: no-store`、无 ETag；异步文件打开后发送前重新读取当前会话和可见性。作品删除或当前请求无权读取优先于条件请求，返回 404。
- `Vary: Origin, Cookie`、`Content-Security-Policy: default-src 'none'`，保留配置的精确前端来源与凭据 CORS。此策略不授权共享 CDN、离线或过期复用。
- 404：`{ "error": "文件不存在" }`。
- 路径越界（`..` 等）在路径解析层被拒，等同 404。

COS 镜像默认关闭，只有运维在已建成每次读取均验权的 CDN 后设置进程环境 `COS_MEDIA_ACCESS_CONTROLLED=1` 才可启用；密钥齐备和白名单文件名不表示公开权限。启用后仅在本地落盘成功时把上述文件名异步写到 `media/` 键（去掉 URL 开头 `/`，查询串不进键），不上传清单、history、私有重截图或静态 `assets/scenes/`。运行中与待发任务合计最多 64 件、64 MiB；每次 PUT 含响应正文 20 秒截止，最多 4 次尝试并按 0.5s/2s/8s 退避。未启用、缺凭据、失败或超限只记录并跳过镜像，不改变本地上传或截图结果。重启不重放内存队列。当前动态媒体走 API 的方案保持该开关关闭；存量云对象和缓存由用户另行关闭。配置、历史清单与回退见 [deploy.md](deploy.md) 的「媒体 CDN 双写」。

### 3.12 作品内容伺服（令牌子域）

内容端口（默认 5180）按 Host 首段令牌伺服作品，规则 `^[wmdpce][0-9a-f]{32}$`：

| 前缀 | 令牌来源 | 指向 | 有效期 | 注入脚本 | Cache-Control |
| --- | --- | --- | --- | --- | --- |
| `d…` | 草稿创建 | 草稿目录 | 24 小时 | `__sp_probe.js`（试加载探针） | `no-store` |
| `m…` | 对战创建 | 对局某侧作品 | 3 小时（随对局） | `__sp_fold.js`（盲投折页）+ 就绪探针 + 视角桥（有存档视角时） | `no-store` |
| `e…` | 本人考试读取 | 随机左右的标准对某侧 | 3 小时票据；active 考卷可刷新，考试无时限 | 同 m 盲评隔离/折页/就绪探针 | `no-store` |
| `w…` | 投稿提交（`contentKey`） | 当前公开作品目录 | 随作品存续 | 视角桥（仅当存有校准视角） | `private, no-cache, max-age=0, must-revalidate` |
| `c…` | 公开收录作品稳定索引 | 当前公开且开启娱乐池的作品目录 | 随作品公开在池 | 娱乐就绪探针；有校准数据时附视角桥 | 同 `w` |
| `p…` | 后台/作者预览 | 作品目录 | 预览键有效期 | 视角桥（仅当存有校准视角） | `no-store` |

- 公开 `w` / `c` 的 HTML（包括服务端注入后的最终字节）、CSS、脚本及其他作品资源带弱 ETag。浏览器可以私有保存副本，但每次复用必须回源验证；当前仍可公开访问且最终字节未变才返回无正文的 `304`。作品文件、折页参数、校准或注入内容变化会重新返回 `200` 与新 ETag。流式文件在异步哈希结束后再次检查公开门禁，不跨请求缓存授权结果。
- 撤下/转私密/审核限制优先于 ETag：返回 `410`、`no-store` 且无 ETag，不允许旧副本绕过权限。错误页和可信 `/v/<key>/` 外壳仍为 `no-store`；`d/p/m/e` 的作品内容也始终 `no-store`、无 ETag。仅通用且文件名含内容哈希的运行时代码保留既有长期公开缓存。
- `d/p/m/e` 在异步文件打开后、发送前按各自既有能力规则重新解析目标与资格，包括草稿或票据过期、受限预览签发者权限、对局或考试失效，以及目录或入口被替换；仍沿用原有 bearer 能力语义。请求期间文件消失返回 404。
- 此策略不授权共享 CDN 缓存，不设置离线复用或过期复用窗口；不改 CSP、沙盒或作品文件。首次访问、浏览器清理/驱逐副本及沙盒分区导致无法复用的子资源仍可能全量传输。
- EdgeOne 的公开路径条件代理见 `deploy/edgeone/`：仅固定作品域 `/c/w…/` 与 `/c/c…/` 的 GET/HEAD，经固定 HTTPS 源站透传条件头与原始响应；不在边缘判断权限或 ETag。`/v/` 与 `p/d/m/e` 不使用该代理。源站的实时门禁、私有强制验证和 no-store 规则不变；不允许为省流量改为共享缓存或离线复用。
- 仅接受 GET / HEAD，其余方法 `405`。
- 畸形 URL 返回 `400` 错误页，不使共享进程退出；请求期间消失的资源返回 `404`。
- 令牌无效：`404` 错误页「作品地址无效」；令牌存在但目标不可用（草稿过期、对局结束、作品删除、对局侧作品被下架）：`410` 错误页「作品已不可用」。
- 全部响应施加沙盒 CSP：`sandbox allow-scripts allow-same-origin allow-forms allow-modals allow-popups …`，外部资源仅放行 `bootstrap.site.cdn` 白名单内的公共 CDN；`frame-ancestors` 限定为 `SITE_ORIGINS`（即作品只能被站点 iframe 嵌入）；`Referrer-Policy: no-referrer`。
- `registry.npmmirror.com` 仅允许已核对的 Three.js 0.170.0：`https://registry.npmmirror.com/three/0.170.0/files/`。CSP、上传检查和截图网络守卫使用同一固定路径；该镜像的其他包或版本仍被拦截。
- 注入脚本作为 HTML 首个 `<script>` 插入。`d` / `m` 令牌按上表注入；`w` / `p` 令牌无校准数据时**原样伺服**。
- **就绪探针**（`m` 令牌）：等 `window load` + 渲染循环 3 帧 + 600ms 后 `parent.postMessage('aob:work-ready','*')`，8 秒兜底；竞技场换局纸幕以此握手钉住「作品画完才掀幕」。
- **视角桥**（`server/bridge.mjs`，移植自融合前竞技场）：作品存有管理员保存的 3D 视角（按门面）时，内嵌 `window.__AOB_SAVED__` 并注入桥运行时；桥登记作品的 OrbitControls（全局 UMD 拦截 `window.THREE`，importmap ESM 则改写映射经 `/__aob__/` 虚拟路由转发 `three` 与 `OrbitControls.js`），在机位创建后套回存档视角。`m` 令牌只恢复竞技场视角、绝不抓取；`w` / `p` 令牌带 `?aob=bridge` 时另注入 `__AOB_CAPTURE__`，桥应答 `{aob:'get-camera'}` → `{aob:'camera', camera}` 的 postMessage 握手（作品在独立源，无法直接读 iframe 窗口），供后台校准面板抓取当前视角；`?face=arena|gallery` 选择起步视角来源。importmap 仅改写可安全转发的目标（https CDN 或作品同源路径），其余原样保留；`/__aob__/` 虚拟路由校验并拒绝穿越与非 https 绝对目标。
- 目录默认入口为作品的 `entry` 字段（通常 `index.html`）。

### 3.13 站点静态文件

`GET /*`（非 `/api/`、非 `/media/`、非 `/admin/`）分发 `DIST_DIR` 内的数据包资源。HTML/HTM（含目录映射的 `index.html`）及不存在的文件返回纯文本 `404 Not found`；其余响应使用 `Content-Security-Policy: sandbox; default-src 'none'` 与 `Referrer-Policy: no-referrer`，防止 SVG/XML 在 API 同源执行脚本。可信管理端 `/admin/` 保留自身站点 CSP。作品 HTML 从独立内容源打开；独立画廊从自己的静态部署读取数据包数据与作品目录（见第 4 节）。

### 3.14 题目与人工审核（schema v38）

**`GET /api/questions/eligibility`**：需登录，返回 `{eligibility:{allowed,level,requiredLevel:1,reason?}}`，session/bootstrap 的 me.questionEligibility 相同。Lv1+ allowed=true，Lv0 reason=level_required；替代旧100票/10作品门槛，无附示例绕过。POST /api/questions、/api/drafts、/api/works 新建统一要求 Lv1，Lv0 403/level_required（requiredLevel/currentLevel）；投稿仍须绑邮箱。旧投稿查看、编辑、撤回及草稿管理、评论和贴纸不因等级回退被禁止，保留各自原权限及邮箱规则。

**`POST /api/questions`**：登录并绑定邮箱，write 限流，请求体上限 6 MB。`title` / `summary` / `prompt` 必填，长度上限 70 / 400 / 20000 字；提示词仅去首尾空白。`category` 为文学 / 推理 / 静态网页 / 建模 / 游戏 / 音乐（游戏与静态网页、建模一样接受 static / vite，进入盲评和排行榜）；`domains` 有值时为词表内 1–2 项；`templates` 文学固定 text，其他分类为 static / vite 的非空子集；可选 tags 沿用既有规则。

可选 `references: [{id, name, caption}]` 与 `referenceCredit`。参考图最多 8 张，数组顺序就是交给模型的顺序；图片须为本人尚未过期且未绑定其他题目的上传。name 匹配 `^\d{2}-[\p{L}\p{N}-]+\.(jpg|png|webp)$`（Unicode），扩展名须与实际类型一致；id 和 name 均不可重复。说明最多 40 字，来源最多 80 字。带示例作品时在同一事务绑定参考图，失败保留临时上传。

**`POST /api/references?name=<原文件名>`**：登录并绑定邮箱，write 与 drafts 限流；请求体为 PNG / JPEG / WebP 原始图片字节，上限 `site.limits.referenceBytes`（5 MiB），超限返回 413 与中文 error。类型以文件头和结构判断，扩展名不符返回 400，Content-Type 不作为类型依据。无损移除 EXIF、文本、ICC 等元数据，保留压缩像素与宽高；JPEG `.jpeg` 规范为存储扩展名 `.jpg`。记录清理后的 bytes 与 SHA-256，不生成缩略图。响应 `{reference: {id, name, src, width, height, bytes}}`。携带的 `X-Datapack-Version` 过时则响应 `X-Datapack-Stale: 1`，不拒绝上传。未绑定图片在 24 小时后清理，启动时及每分钟检查；移除的图片重新作为临时上传计时。

数据库题目 DTO（公开、本人、审核及管理视图）增加 `references: [{id, name, src, caption, width, height}]` 和 `referenceCredit`，src 为 `media/references/<id>.<ext>` 相对媒体路径。`GET /api/review` 增加 questions，高级管理员取得题目管理视图，普通管理员为空数组。数据包题目也返回当前包声明的参考图与来源，包图没有上传 id，src 映射为 `media/pack-references/<task>/<name>`（路径段 URL 编码）；后台不复制图片、不写入 reference_uploads。包图和来源仅由数据仓维护；元数据编辑可同值重发有序 name / caption 与来源，变更返回 400，客户端 id / src 不用于图片绑定。包题面继续从当前 catalog 读取，普通元数据编辑不新建 prompt 覆盖；既有显式 prompt 覆盖保留。新增 SQLite v39，仅追加 `questions.reference_credit` 与 `reference_uploads` 表和索引，API 版本保持 2。

**`GET /media/references/<id>.<ext>`**（亦支持 HEAD）：临时上传仅上传者和管理员可读；绑定后按题目权限，未公开仅题目作者和管理员可读，公开后所有人可读，不能读取返回 404。正确 MIME、nosniff、`Content-Disposition: inline; filename*=UTF-8''<name>`、`Vary: Origin, Cookie`。公开图片为 `private, no-cache, max-age=0, must-revalidate` 与弱 ETag，每次 GET/HEAD/304 重新确认题目仍公开；私密图片为 `no-store`、无 ETag，并在文件打开后发送前重核当前会话与题目权限。沿用配置的精确前端源 CORS 与凭据许可，支持 GET/HEAD 预检及有权读取者跨源 fetch 打包下载，不授权共享缓存。

**`GET /media/pack-references/<task>/<name>`**（亦支持 HEAD）：只提供当前包该题声明的图片，未声明文件或无题目读取权限返回 404；包题目撤回公开后只允许有权工作人员读取。返回原包字节及对应 MIME、nosniff、`Vary: Origin, Cookie`。公开图同样为 `private, no-cache, max-age=0, must-revalidate` 与弱 ETag、逐次验权后才可 304；私密读取为 `no-store`、无 ETag，文件打开后发送前复核当前会话、声明图片与题目权限。沿用前端源凭据 CORS 与 GET/HEAD 预检，不复用上传参考图表或文件存储。

同一 `COS_MEDIA_ACCESS_CONTROLLED=1` 门控下，题目公开（approved / legacy）后其参考图按 src 原样作 COS 键异步写入（`media/references/<id>.<ext>`、`media/pack-references/<task>/<name>`）；未绑定草稿、pending、rejected 不写。公开题换下的图、公开后被拒或删除的题，按键删除 COS 对象并对删除的 URL 逐条刷新 CDN，失败只记日志。草稿和待审图仍只能经 API 源站上述两个路由验权读取，api 主机这两个前缀不能无条件跳 CDN（nginx 见 [deploy.md](deploy.md)「题面参考图双写」）。

不附作品时传题目字段；附示例时另传 `draftId`、`confirmed:true`、`work`（同作品表单字段）。草稿须属于本人、未过期且 task=__new__。题目与示例及审计在同一事务写入，失败保留可重试草稿。响应 `{ "question": <题目作者视图>, "work"?: <作品作者视图> }`，统一 author/mine DTO。

所有角色发起的新题目均为 pending，只有高级管理员可人工通过；普通用户至多 3 道未删除 pending 题目，工作人员免限额。附带作品按发布者角色决定内容审查：普通用户照常审查，工作人员 human / approved；管理员提交的示例自动通过核验。题目与作品必须各自通过才公开。本人题目在 `GET /api/me` 中可见；rejected 题目另带 `resubmittable`，从未被 approved（无 question-review approved 审计）时为 true。保留的 `POST /api/admin/questions` 仅高级管理员可调用，也创建 pending。

**`GET /api/admin/questions`**：仅高级管理员，返回全部未删除题目（数据包及数据库，含 pending / rejected / 已撤下）。统一 DTO 加 moderation、works、votes、samples；有账号的 author.name 为昵称。works 合计两种存储，samples 仅数据库题目发起者附带的示例。示例 scene 使用私密预览令牌。

**`POST /api/questions/:id/moderation`**：仅高级管理员。请求 `status=approved|rejected` 与 reason，拒绝须给非空理由，最多 500 字；通过可调整 category/domains，沿用分类与模板兼容校验。数据包题目的决定写覆盖表。拒绝已公开题目等于撤下，关联作品隐藏且票暂停计分，重新 approved 后恢复。写 question-review 审计并刷新排行缓存。新决定保留 moderation.round，丢弃 previous。

**`POST /api/admin/questions/batch-moderation`**：仅高级管理员，1–100 个题目 ID，复用单件规则；每件独立事务，返回逐件 results，失败项含状态码与理由。高级管理员可审核自己的题目。

**`POST /api/admin/questions/:id/meta`**：仅高级管理员，任何题目可改 title / summary / prompt / category / domains / acceptsUploads / cover。acceptsUploads 须为布尔值，cover 须为同题现有作品 ID，null 清除。公开且有作品的题目不能改提示词；有作品的题目不能改提交格式（作品数合计两种存储）。数据包写 question_overrides，数据库写本行；保持原 moderation，写 question-edit 审计，提示词只记录是否变化与长度。

亦接受 references 与 referenceCredit，只有这两个字段的修改合法；可混合本题已保存 id 与当前管理员本人新上传 id。公开且有作品时参考图顺序、文件名、说明和来源一并锁定，变更返回 409 与中文提示；同值重发合法。改动写 question-edit 审计，图片与题目一起人工审核；自动图片内容审核未接入。

**`POST /api/questions/:id/resubmit`**：作者修改被拒题目后重新提交。登录并绑定邮箱，write 限流，请求体上限 6 MB。只接受本人数据库题目，否则 404；状态须为 rejected 且从未 approved，否则 409。字段为 title / summary / prompt / category / domains / templates / references / referenceCredit 的子集，校验同 meta；另可传布尔 `removeSamples` 软删除本人示例作品（写 delete 审计）。其他字段 400；没有任何改动返回 400「内容和上次相同」。普通用户受 3 道 pending 限额（429），不检查发起资格。成功后 moderation 为 `{ status: pending, at, round: n+1, previous: { reason, reviewer, at, title, summary, prompt, category, domains } }`，写 question-resubmit 审计（字段变化，提示词只记长度）。作者视图只含 round 与 previous.reason/at；管理员列表含完整 previous 供对比。无迁移。

**`DELETE /api/questions/:id`**：高级管理员可删除任意无票题目；有 Gallery 或 Show1 投票返回 409。作者删除自己题目沿用原规则：公開题目有其他作者作品或有票不可删。数据包题目覆盖层软删除，题下数据包作品随之隐藏，关联数据库作品同步软删除；文件不动。公开、本人与管理员列表不返回已删除题目，写 question-delete 审计。

删除数据库题目后删除其绑定参考图文件与上传记录；拒绝题目保留图片，读取权限随题目撤回公开状态。

上述写接口均遵循 Origin 校验、write 限流和通用错误格式。普通管理员对题目管理接口返回 403。历史 v22/v23/v29 字段和原审核记录保留，v38 增加发布者与覆盖层（见 2.2.1）。

### 3.15 作品评论

评论只属于已核验且至少在一个展示面公开的作品，两种存储使用相同规则；撤下题目的作品不可读写评论。盲测对局创建响应与未揭晓页面均不带评论；前端应在展示已揭晓作品时单独请求评论。

**`GET /api/works/:task/:work/comments`** —— 公开读取最近 100 条未删除评论，按时间倒序。认证、限流均无。成功 `200`：

```json
{ "comments": [ { "id": "<24hex>", "body": "喜欢这个作品", "createdAt": "…ISO…",
  "author": "alice", "mine": false, "canDelete": false } ] }
```

`author` 为当前昵称（无昵称时为用户名）；账号删除后为 `null`。`mine` / `canDelete` 随当前会话变化。作品不存在或未上架时返回 `404`。

**`POST /api/works/:task/:work/comments`** —— 登录发布评论，使用 `write` 桶。请求 `{ "body": "喜欢这个作品" }`；去除首尾空白后须为 1–280 字。成功 `200`：`{ "comment": <上述评论对象> }`。错误：`401` / `400` / `404` / `429`。

**`DELETE /api/comments/:id`** —— 评论本人或管理员软删除，使用 `write` 桶。成功 `200`：`{ "ok": true }`；无须请求体。错误：`401` / `403`（非本人且非管理员）/ `404`（不存在或已删除）/ `429`。

### 3.16 Show1 投稿作品校准

校准只适用于 SQLite `works` 表中的投稿作品。数据存于 `trial.calibration`，作品原始 HTML 不改写；数据包作品与 Show2 画廊展示方式不受该字段控制。

**`GET /api/works/:id/calibration`** —— 已上架投稿公开读取；未上架投稿仅作者或管理员可读。不限流。成功 `200`：`{ "calibration": <对象或 null> }`；不存在、数据包作品或无权读取未上架投稿时返回 `404`。

**`PATCH /api/works/:id/calibration`** —— 投稿作者或管理员写回，使用 `write` 桶。请求 `{ "calibration": { "framing": <对象或 null>, "camera": <对象或 null> } }`；可只提交其中一项，另一项保持原值。`{ "calibration": null }` 清空全部校准。成功 `200`：`{ "calibration": <写入后的对象或 null> }`。错误：`401` / `403` / `404` / `400`（结构或数值无效）/ `429`。

- `framing`：`{ "width": 1280, "height": 720, "zoom": 1, "offsetX": 0, "offsetY": 0 }`。宽、高须为整数，分别在 320–3840、240–3840；`zoom` 为 0.25–4；两个 offset 为 -1–1。五项都必须存在且为有限数，不接受额外字段。
- `camera`：`{ "position": [1, 2, 3], "target": [0, 0, 0] }`。两项各为恰好三个有限数，绝对值小于 10⁷，不接受额外字段。
- 分别传 `framing: null` 或 `camera: null` 可清除对应部分。`trial` 中原有的试加载报告保持不变；投稿作品公开视图只额外暴露 `calibration`，不暴露整个 `trial`。

### 3.17 Show1 历史作品的审核与站点展示（schema v7）

`audience` 为 `hidden` / `show1` / `show2` / `both`，API 保留兼容输出，v18 删除 `works.audience` 及其索引。实际可见性只由 `show_gallery`、`show_arena` 决定；早期迁移仍按当时的 `audience` 回填开关。新投稿入库时展览馆开启、竞技场关闭，首次核验通过时缺省两面都开启；管理员代传与收件箱发布同样走这条缺省，可显式指定。Show1 历史待审作品升级后两个开关关闭。后台审核视图可取得随机作品内容令牌用于私密试加载；令牌本身具有预览能力，不应公开转发。

**`GET /api/show1/works`** —— Show1 公开作品列表，不需要登录、无限流。成功 `200`：`{ "works": [<作品公开视图>], "reactions": { "counts": {}, "mine": {} } }`。只返回 `verified` 且 `show_arena=1` 的 SQLite 作品；`/api/bootstrap.works` 只看 `show_gallery`。竞技场盲评池同样使用 `show_arena`。Show1 题目定义仍由数据包负责，此接口不创建题目。

本轮不修改 `server/show1compat.mjs`：Show1 旧 `/api/works` 等兼容端点的返回形状不增加来源字段。共享 `/api/show1/works` 使用作品公开视图，会随之出现新字段。

**`POST /api/works/:task/:id/review`** —— 原审核端点仍接受 `audience: "show1" | "show2" | "both"`。对 `hidden` 迁入作品，旧请求设置 `status=verified` 时须指定非 `hidden` 的 audience；新请求可改传两个布尔门面开关。仍需管理员身份，遵循现有 Origin 校验与审核错误格式；成功返回的管理员作品视图含兼容 `audience`。

迁移脚本与执行参数见 `docs/show1-migration.md`。Show1 七道新题的目标 ID 固定为 `show1-001`、`show1-002`、`show1-003`、`show1-005` 至 `show1-008`；004 沿用 `chinese-architecture`。七道题的正式定义进入数据包前，作品仍可在后台审核，但前端没有完整题目元数据。

### 3.18 双系统管理端（schema v9）

以下端点均须工作人员会话；权限按 1.3.1 节区分：作品列表、编辑、门面和校准允许普通管理员，题目、主编、流量、角色及其他运营入口仅高级管理员。普通管理员不能对自己的作品作审核、门面或校准决定。无权限返回 `401`（未登录）或 `403`。写请求走同源检查、`write` 限流并记录 audit。错误仍按 1.4 节的 `{ "error": "中文提示", "code": "可选代码" }` 格式返回。

**`GET /api/admin/works`** 合并两种存储的未删除作品，应用覆盖并排除历史 curated_as。查询参数：`task`（题目 ID）、`status=verified|unverified|questioned`、`author=admin|user`（admin 包含 moderator）、`face=gallery|arena` 与 `show=on|off`（两者一起使用）、`harness`（注册表 ID、`other` 表示只填了「其他」、`unset` 表示未注明）、`provider=official|unofficial|unset`（其他值 `400 invalid_query`）、`search`（标题、模型、题目 ID、Harness 与服务商显示名）、`page`（默认 1）、`pageSize`（默认 30，最多 100）。成功形状：

```json
{ "works": [{ "task": "one", "id": "a", "author": { "role": "admin", "name": null, "avatar": null }, "mine": false, "status": "verified", "show_gallery": true, "show_arena": true, "calibration_gallery": null, "calibration_arena": null, "has_calibration_gallery": false, "has_calibration_arena": false, "arena_eligible": true, "arena_generation_ok": true }], "total": 1, "page": 1, "pageSize": 30 }
```

管理员作品视图带两个只读字段：`arena_eligible` 即服务端盲评池资格（`library.isEligible`）的判定结果；`arena_generation_ok` 表示生成信息是否合格（文字题恒为 true，其余须单轮且无人工介入）。后台竞技场系统据此显示「在正式盲测池」「不符合盲评条件（多轮 / 人工介入）」或「不在正式盲测池」，不在前端重复判断题型。

作品对象还含原有管理员作品视图字段。数据包作品开关和取景先读 `work_overrides`，缺失时三面默认开启（视同已核验的投稿），旧 Show1 快照轮次的娱乐面默认关闭（见 2.1）。查询错误：`400 invalid_query`、`404 not_found`（题目不存在）。

投稿的管理员作品视图另含 `reviewed: { gallery: <ISO 时间|null>, arena: <ISO 时间|null> }`，表示两面各自最近一次明确决定；数据包不输出此字段。核验请求显式带布尔 `show_gallery` / `show_arena` 时只更新对应面的时间。v30 为已核验和存疑的旧投稿将两面时间回填为 `COALESCE(reviewed_at, updated_at)`，未核验旧投稿保持 null；娱乐盲测开关不记录面决定。

**`POST /api/admin/works/:task/:id/face-settings`** 请求 `{ "show_gallery": false, "show_arena": true }`，可只给其中一个布尔键。投稿更新 `works` 开关，并记录请求中显式指定面的决定时间，保持核验状态不变；数据包作品 upsert `work_overrides`，不修改数据包。批量开关沿用同样的按面记录规则。响应 `{ "work": <合并管理员作品视图> }`。错误：`400 invalid_face_settings`、`404 not_found`、`429`。

**`POST /api/admin/works/batch-face-settings`** 仅管理员可用，使用 write 限流。请求 `{ "works": [{ "task": "题目 ID", "id": "作品 ID" }], "show_gallery": false, "show_arena": true }`，两个开关至少给一个，且只能为布尔值；一次须选 1–200 件。复用单件开关逻辑，在同一个数据库事务内更新所有作品并为每件写一条 `face-settings` audit；任一作品不存在或参数无效时整批回滚。成功 `200`：`{ "works": [<合并管理员作品视图>, …] }`，顺序与请求一致。错误：`401` / `403`、`400 invalid_work_list|invalid_face_settings`、`404 not_found`、`429`。

**`POST /api/admin/works/:task/:id/calibration`** 请求 `{ "face": "gallery" | "arena", "calibration": { "framing": { "width": 1440, "height": 900, "zoom": 1, "offsetX": 0, "offsetY": 0 }, "camera": { "position": [0,0,5], "target": [0,0,0] } } }`。`calibration` 可为 `null` 清空；对象可只给其中一项，单项为 `null` 则删除该项。投稿画廊取景仍在 `trial.calibration`，竞技场取景在 `works.calibration_arena`；数据包作品取景写覆盖表的两个附加列。响应 `{ "task": "one", "id": "a", "face": "arena", "calibration": <当前对象或 null> }`。错误：`400 invalid_face|invalid_calibration`、`404 not_found`、`429`。校验范围沿用 3.16 节。

**`GET /api/admin/tasks/:id/editorial?face=gallery|arena`** 响应 `{ "task": "one", "face": "arena", "commentary": "…", "weights": [0.2,0.2,0.2,0.2,0.1,0.1] | null, "updatedAt": "…" | null }`。**`POST /api/admin/tasks/:id/editorial`** 请求 `{ "face": "arena", "commentary": "点评", "weights": [0.2,0.2,0.2,0.2,0.1,0.1] }`；`gallery` 只接受 `commentary`，不得传 `weights`。竞技场权重须 6 个 0–1 数，总和在 `1 ± 0.001`。成功返回同 GET。错误：`400 invalid_face|invalid_editorial|invalid_weights`、`404 not_found`、`429`。

Show1 `/api/prompts` 在有 `arena` 覆盖时按题目映射合并 `commentary`、`weights`；没有覆盖时仍逐项返回快照内容。历史票的快照权重与娱乐榜回放不随覆盖修改。

**`GET /api/admin/traffic?days=N`** `N` 默认 30，范围 1–90。响应 `{ "days": 30, "daily": [{ "day": "2026-09-28", "pv": 12, "uniqueIps": 8 }], "paths": [{ "path": "/", "pv": 9 }], "users": { "total": 24, "new": 2 } }`。`daily` 按 UTC 日补齐零值；`paths` 最多 20 条；错误 `400 invalid_query`。

**`POST /api/admin/works/upload`** 仍仅高级管理员可用，适用 write 桶。原始 HTML / ZIP 参数与校验沿用原入口。创建时按工作人员发布规则保存 human / approved，理由「管理员发布」，提交时直接通过核验，显式设置的 show_gallery / show_arena 生效。可排队生成截图，响应 `{ "work": <管理员作品视图> }`。普通管理员可使用正常投稿或收件箱登记入口。

竞技场配对和 Bradley–Terry 计分都只纳入当前 `show_arena=1` 的已验证作品；数据包作品没有覆盖记录时竞技场开关默认开启，管理员关闭后按覆盖记录保持。`votes.source='arena'` 的限制不变。Show1 娱乐榜仍从全量历史票回放。

### 3.19 管理员收件箱与作品编辑

以下 API 开放给高级与普通管理员。写请求遵循 Origin 校验和 write 限流。收件箱位于 DATA_DIR/inbox，仅暂存待登记 HTML/ZIP，上传本身不公开作品。

- `GET /api/admin/inbox`：按加入时间返回 entries，含 id/name/kind/size/addedAt/suggest/preview。
- `POST /api/admin/inbox?name=<文件名>[&overwrite=1]`：原始 HTML/ZIP，最多 30 MB，先检查包。已存在同名文件且不覆盖返回 409 inbox_conflict；成功写 inbox-upload 审计。
- `GET /admin/inbox/:id/...`：暂存文件预览，仅工作人员可读，其他请求返回 404，响应 no-store。
- `POST /api/admin/inbox/register`：传 id/task/effort/providerId 及可选作品信息。保存 human / approved。管理员登记后自动通过核验；旧 publish 参数不影响核验。登记成功移除暂存文件并写 inbox-register 审计，返回管理员作品 DTO。
- `DELETE /api/admin/inbox?id=<ID>`：移除暂存文件并写 inbox-remove 审计，不等于删除已发布作品。
- `POST /api/admin/works/:task/:id/meta`：两种存储统一编辑 title/summary/note、promptVariant、modelId/modelName/vendor、effort、harnessId/harnessOther、providerId、generationMode/humanIntervention。未提供字段保持原值，校验与作品表单一致，旧停用字段沿用忽略规则。数据包写 work_overrides.display_json，数据库写本行；不触发重新内容审核，写 meta 审计。普通管理员可编辑自己作品的信息。响应 `{ "work": <管理员作品视图> }`。

原 `POST /api/admin/works/:task/:id/display` 路由已删除，后台所有编辑统一调用 meta。核验、内容决定、开关、校准、收件箱归属及相应批量接口均允许普通与高级管理员处理自己的作品；题目、删除及角色管理的高级管理员限制保持。

### 3.20 Show1 猜模型接口

这些端点无需登录；写请求仍须可信 Origin 和 JSON 请求体，使用每分钟 60 次的 matches 限流桶（若单独配置 guess 桶则优先）。日期采用 UTC+8 日历日；公开模型字段为 `id`、`name`、`vendor`、`released`、`openWeights`、`contextK`、`modalities`、`reasoning`、`priceOut`、`priceTier`、`difficulty`。

- **`GET /api/guess/today`** 返回 `200`：`{ "dayKey": "YYYY-MM-DD", "dayNumber": 0, "attributes": ["…"], "models": [<公开模型>] }`。不下发当天答案。
- **`POST /api/guess/check`** 请求 `{ "guessId": "模型 ID 或名称", "gameId": "可选练习局 ID", "final": false }`；不带 `gameId` 时按当天每日池判定，带 `gameId` 时按内存练习局判定。成功 `200`：`{ "feedback": <逐属性反馈>, "answer": <公开模型或 null> }`；猜中或 `final: true` 才附答案。未知模型返回 `400 unknown-model`，练习局不存在返回 `404 game-expired`。
- **`POST /api/guess/practice/start`** 请求 `{ "difficulty": 1 }`；支持 1–4 档，非法值回落到 1。成功 `200`：`{ "gameId": "<24 位十六进制>" }`；练习局只保存在进程内，重启后失效。所选难度无可用模型时返回 `503`。
- **`POST /api/guess/result`** 请求 `{ "won": true, "attempts": 3, "dayKey": "可选 YYYY-MM-DD" }`，`attempts` 须为 1–8 的整数，日期须在游戏纪元 `2026-09-13` 至当天之间；缺省为当天。服务端自行派生 `answer_id`。按同一 IP 或用户 ID 加日期去重，只计最早一条；迁移前的重复历史行保留并标为 `superseded=1`，不参与有效成绩读取。重复上报仍返回 `204`。另有每 IP 每分钟 20 次限流，超过返回 `429`。练习结果不通过此端点上报；步数或日期无效返回 `400`。`won` 与 `attempts` 是**客户端自报数据**，没有服务端游戏状态验证，不能作为可信成绩或严肃运营统计。

每日答案选择算法及模型数据也随 Show1 前端交付，玩家可以从前端推导答案。这是已知设计边界，当前每日模式只适用于娱乐玩法。

### 3.21 Show1 兼容层

这些端点延续 Show1 的请求与响应形状。写请求遵循本服务 Origin、鉴权与限流规则。只读题库合并共用数据包与迁入快照，作品保留迁入快照；符合 `show_arena=1` 且允许公开的已验证新投稿增量进入作品列表。旧快照票不再参与读取、计分或配对；Show1 的新票不进入画廊 Bradley–Terry 榜单。现有数据库中的旧票须通过停机维护命令显式清零，启动和迁移不会自动删票。

prompts/works/playground/works 支持 promptId（单个）或 promptIds（逗号分隔1–50项，二者互斥）；作品接口另支持 ids（1–50个作品ID），与题目筛选取交集。每个ID≤128字符，不接受空项、前后空白、控制字符、重复ID/查询键或未知查询键（`400 invalid_query`）。无参数维持完整清单；筛选在同一实时公开门禁后、文字正文提取和随心玩投影前进行。未公开或不存在ID只返回空子集，不透露原因。

这三个公开目录每次请求独立构建，响应仍为 no-store；正文压缩完成或压缩失败回退前重查目录修订，作品/题目在途中撤下则重新读取门禁后的子集。附表示级 ETag 供条件请求验证，不在进程中跨选择器保留私密或目录响应缓存。

| 方法与路径 | 请求与响应 |
| --- | --- |
| `GET /api/prompts` | `{ prompts: [...] }`；合并历史快照、数据包题目与已审核公开的数据库题目。已有 `arenaId` 保留三位编号，其他题目沿用 canonical task ID（如 `q-48c3b43eeb284f6d`），无需另行登记竞技场编号；竞技场 editorial 覆盖对应题目的 `commentary`、`weights`。 |
| `GET /api/works` | `{ works: [...] }`；快照作品加符合条件的 live 投稿与公开收录。快照 HTML 和 live 投稿还须通过内容源当前的 `publicContent` 门禁；任务缺失、撤下或不可公开的源不进入清单，快照非 HTML 内容保留。历史身份映射、票与题目定义不删除。 |
| `GET /api/playground/works` | 「随心玩」只读作品投影，形状和公开范围与 `/api/works` 相同。小红帽013题六份已登记HTML仅在内容源仍公开且入口SHA256匹配 `playground-forest-texts.json` 时返回原生文本；作品/模型ID与原文段落保留，未知或版本变化的HTML返回原内容。无写库、计票或迁移行为，原 `/api/works` 不受影响。 |
| `GET /api/votes?scope=entertainment\|formal` | `{ votes: [...] }`；只读库内 `source=show1` 的票，按时间和 ID 排序，不合入旧快照。scope 必填，非法或缺失为 400。 |
| `POST /api/votes` | 登录必需；提交 `id`、`promptId`、`winnerRid/Mid`、`loserRid/Mid`、`mode`、`outcome`。未绑定邮箱时有效请求返回 `200 { counted: false, reason: 'unbound' }`，不写入对局或票；已绑定时成功 `201 { vote }`，同 ID 同票幂等重放，已投同一对返回 `409 pair`；`formal` 仅管理员。新 `blind` / `party` 票要求该题当前公开娱乐作品至少 10 件（非演示、按 id 去重），不足返回 `409 { code: "pool", error: "作品收集中（数量/10），暂未开放娱乐盲测" }`；已存票幂等重放及历史榜单保留，正式范围不套此门槛。 |
| `GET /api/ratings?scope=entertainment\|formal` | `{ ratings: { [modelId]: number }, games: { [modelId]: number } }`；按库内票回放未取整 Elo，供配对，复用聚合缓存。scope 必填。 |
| `GET /api/show1/leaderboard?scope=entertainment\|formal&category=all\|text\|web` | 主站聚合榜单，scope 必填，category 缺省 all；非法参数 400。见下方。 |
| `GET /api/comments?round=<题目编号>` | `{ comments: [...] }`；无效题目 `400`。 |
| `POST /api/comments` | 登录必需；请求 `id`、`roundId`、`side`、`body`，成功 `201 { comment }`。 |
| `GET /api/reactions?prompt=<题目编号>` | `{ counts, mine }`；无效题目 `400`。 |
| `POST /api/reactions` | 登录且绑定邮箱；请求 `id`、`promptId`、`mid`、`kind`，成功 `201 { counts, mine }`；`kind:null` 撤销。可选 userId 必须严格等于当前会话用户 ID，否则 `401 identity_changed`，不写入反应；省略仍兼容旧请求。未绑定返回 `403 email_required`。 |
| `POST /api/track` | 最佳努力记录 `path` 浏览量，成功 `204`。 |

正式题目在数据仓库登记 `arenaId`（稳定三位编号）、`kind`（`text` / `web`）和 `category`。共享后端保留这些编号；无 `arenaId` 的公开数据包题及展览馆创建、已审核公开的数据库题，直接沿用 task ID。兼容层题目 ID 契约为 `/^(?:\d{3}|[a-z][a-z0-9-]{0,63})$/`；题目、作品、投票、评论和反应统一使用此 ID。数据库题未提供 `kind` 时由类别与 templates 判定文字或网页。待审、拒绝或删除的数据库题不进入公开题目/作品目录，作品仍须通过原有公开内容、审核和娱乐展示门禁。

新增题目及其已验证、开启竞技场展示的投稿会保留在公开清单中；娱乐盲测须至少有 10 件不同 id 的非演示公开娱乐作品且有跨模型组合，未达门槛仍可浏览，降到门槛以下关闭新对局。长短提示词使用同一个 task ID 与编号，以 `promptVariants: [{id, label, prompt}]` 返回两份原文，由前端按钮切换；作品可通过 `promptVariant` 标明使用的版本，同一模型的两版展示在一起。既有快照题目保留编号、名称及权重，正式提示词由数据包提供；未进入数据包的历史题目仍保留。不新增数据库迁移，不改变展览馆审核、作品展示开关或正式盲测接口。Show1 前端须同步支持 canonical ID 后再对外发布此兼容层改动。

旧分享卡端点已移除，访问返回 `404`。兼容层的详细字段可参考 `test/fixtures/show1-golden/` 中的固定响应。

「随心玩」前端选择只在本页揭晓作者，不调用旧 `POST /api/votes`、评论或反应写接口，也不进入历史娱乐榜。此产品行为不删除旧票或改变已有接口；新作品端点及内容桥接须先于依赖它们的Show1入口发布。

主站榜单响应：`{ scope, category, board, allBoard, radar, scopedPromptCount }`。`board`、`allBoard` 为 `{ rows, totalVotes, modelCount, promptCount }`，后者固定综合赛道，供页头统计；`scopedPromptCount` 是当前赛道实际投过票的题数。每行包含 `modelId`、`name`、`sigil`、`retired`、`rating`、`games`、`wins`、`losses`、`draws`、`winrate`、`topics`、`trial`。`radar` 为 `{ profiles: { [modelId]: [六维分] }, average: [六维均值] }`。空榜为零票、空 rows/profiles、画像均值六个 50；不返回逐票数据。

- 主站保持顺序 Elo：基准 1200、K=32，`P(A)=1/(1+10^((R_B-R_A)/400))`，胜／负／平分别使用 1／0／0.5；按服务端保存时间和 ID 重放，内部不取整，展示 rating 才取整。Elo 对顺序敏感，这与画廊使用的 Bradley–Terry 是两种独立口径。
- 娱乐包括 blind/party，正式只含 formal，互不混入。平局增加双方 games/draws，胜率为 wins/games；少于 30 次比较标记暂定。当前已发布作品仅覆盖 1 题的模型继续不进榜，发布第 2 题后进入；无当前作品但有本轮票的模型保留为历史阵容。
- 六维使用相同过滤和次序，各维 Elo 步长为 `32 × 投票保存权重`；零权重不变，缺少快照权重时使用当前题目权重，再缺失则六维均分。展示映射为 `clamp(50+(R-1200)/4,0,100)`，它表达按题目权重分配的偏好画像。
- 两个范围的三赛道结果与配对参考分缓存在 server，数据库写入或数据包版本变化后重建。重复提交同 UUID 同票返回原结果、不增票；同 UUID 改模式或改结果返回 `409 id`。清零命令先备份，再同事务清除全部 votes/matches 并记录审计；重启后两站都从零票开始。
- 身份更正优先于原始身份快照用于读取和计分，原始快照不覆盖；更正后双方同模型的比较不计入榜单、画像或配对分，原票仍保留在流水和数据库。

---

### 3.22 生成信息与管理筛选（schema v17）

`works` 追加 `model_version`、`generation_mode`、`human_intervention`、`generated_on`、`evidence_url` 五列；迁移只追加列，历史行默认为空串（未注明），不推断历史来源、日期或人工介入情况。

当前 API 只保留 `generationMode`、`humanIntervention`，同时支持投稿、审核、管理员直接上传、收件箱登记与 `/api/admin/works/:task/:id/meta`。投稿、数据包作品的公开作品视图与管理员视图均返回这两项；请求省略字段保持已有值，空串显式清空，非字符串或非法值返回 `400 invalid_generation`。历史 `agent` 读取为 `single-turn`，禁止新写。三个停用字段一律忽略，单独 PATCH/meta 是成功空操作；不会触发重新审核，也不写字段审计。后台编辑和审核的 audit 只记录两项生成信息的变化前后值。

`GET /api/admin/works` 新增 `model`（注册 ID 或 `other` 表示未登记模型）、`effort`（档位文本，大小写不敏感；`unset` 为未注明）、`generationMode` 和 `humanIntervention`（各自枚举值或 `unset`）。筛选可以组合，仍在分页前执行。搜索另外覆盖厂商。响应追加 `efforts` 数组，取全部作品实际记录的非空档位，供后台选择自定义档位；其余分页字段不变。竞技场开关已开启但生成信息不合格时，后台作品表显示「不符合盲评条件（多轮 / 人工介入）」。

推理档位输入提供常用值与手填，新投稿必填，编辑禁止显式清空。历史空串表示未注明，明确使用默认设置可填写 `Default`；历史空串不改写成 `Default`。新对局的身份快照只保留两项生成字段，历史快照读取时剥离停用字段、不回写，计分键仍为模型或模型+档位。

数据仓收录将非空生成字段写入 manifest、task.json 和作品 README，构建 data.json 时透传。manifest 与 task.json 同时声明时必须一致；消费旧包时缺失字段仍按未注明处理。Show1 旧兼容端点的返回形状保持不变。

### 3.23 冗余字段清理（schema v18）

追加迁移删除 `works.audience`、`tool`、`vendor`、`reviewed_by`、`deleted_by` 和 `votes.identity_source`。`model_name` 改名为 `model_other`：仅保留未登记模型的手填名称，登记模型的名称和厂商读取当前数据包字典；字典缺少该 ID 时名称返回 ID、厂商为空。模型版本 `model_version` 保持不变。

旧 `tool` 只在没有 Harness ID 且「其他」为空时回填 `harness_other`。未登记模型的非空旧 `vendor` 在删列前原样追加为 `note` 中的「手填模型厂商：…」，保留原备注且不截断。缺失的审核、删除 audit 从旧操作人列补存，审核人通过最近一次审核记录读取。展示开关保留原值；所有历史对局、投票身份快照及更正值原样保留。旧客户端仍可提交 `tool`、`audience`，API 和收录导出的兼容字段由保留字段生成。升级前须备份数据库，退回 v17 或更早的代码须同时恢复兼容的数据库备份。

### 3.24 自动内容审查（schema v19）

追加幂等迁移，仅新增 `works.moderation` JSON 列；默认 `{ "status": "legacy" }`，既有作品保持原行为。`CONTENT_MODERATION=1` 时普通用户新作品先设 pending；高级与普通管理员新作品直接 human / approved、verified（见 3.18 / 3.19）。作者修改送审声明后重新设 `pending`，管理员 meta 与 review 修改保持现有 `moderation`，随机 revision 防止旧调用结果覆盖新版声明；人工决定也不会被较早的自动结果覆盖。启动恢复持久化的 pending 队列。内容状态与来源核验 `status` 独立。

| `moderation.status` | 含义 | 可公开 |
| --- | --- | --- |
| `legacy` | 旧流程，未自动审查 | 按原门面/核验规则 |
| `pending` | 排队或审查中 | 否 |
| `approved` | 自动或人工确认内容通过 | 按原门面/核验规则 |
| `review` | 疑似风险或自动审查失败，待人工 | 否 |
| `rejected` | 内容不通过 | 否 |

`moderation` 仅返回作者/管理员。普通作者只收到 `{ status, at }`，且仅在 `rejected` 时附 `reason`：人工拒绝为人工理由，自动拒绝（含复查）统一为固定文案「自动内容审查未通过，请联系管理员」，模型文字不返回作者；管理员保留完整结果，可含 `source: automatic|human|recheck`、中文 `reason`、风险 `categories`、`signals`、`error` 代码、`model`、`serviceTier`、`responseId`、`usage`、`coverage` 或人工 `reviewer`。`at` 为毫秒时间，旧 legacy 记录可缺省。不含 API 密钥或服务商原始错误响应。题目作者视图采用相同裁剪规则；管理员题目视图保留完整结果。`bootstrap.site.autoModeration` 与管理员审核计数见 3.1。

内容尚未通过时，公开 bootstrap、Show1 动态作品、盲评、评论/表情均不可使用该作品。普通用户作品沿用人工已作决定的公开规则：`status` 不为 `unverified`，或 `moderation.source` 为 `human`；自动通过（以及关闭审查时的 `legacy`）本身不公开。工作人员发布及数据包作品还要求 `status` 不为 `unverified`，创建时 human / approved 不能替代最后的人工核验。评论和表情继续要求 verified。在此之前作者/管理员使用预览源。公开 `w<32hex>` 源返回 410，媒体请求仅允许作者/管理员，否则 404。作者/管理员作品 DTO 的 `scene` 是随机 `p<32hex>` 源，有效一小时、进程重启失效，返回 `Cache-Control: no-store`。该地址本身具有预览能力，不应公开转发。自动截图也使用此源。参与审查的已公开作品源与媒体使用 `no-store`，防止新审核状态被已有缓存跳过。

- **`POST /api/works/:task/:id/moderation`**：仅管理员；JSON `{ "status": "approved" | "rejected", "reason": "人工理由" }`。通过理由选填，省略或空白时保存「人工复核通过」；拒绝理由必填，理由保存最多 500 字；无效决定或拒绝缺理由 400，无权限 403，作品不存在 404。成功 200 `{ "work": <管理员作品视图> }`，写 `content-review` audit 并刷新竞技场缓存。内容通过不改变来源核验或门面开关；示例作品需题目也人工通过、进入 catalog 后才公开，无需再次操作作品。
- **`POST /api/works/:task/:id/moderation/retry`**：仅管理员，无需请求体；仅开启自动审查时可用，否则 409。成功 200 `{ "work": <pending 作品视图> }`，写 `content-retry` audit 并刷新竞技场缓存，重新进入队列并暂不公开。

送审使用华为云 MaaS 的 OpenAI 兼容接口 `/chat/completions`，`deepseek-v4.1-flash-1214`、`reasoning_effort: low`、`max_tokens: 8000`、JSON schema 输出；结果的 `usage` 为接口原样返回的 `prompt_tokens` / `completion_tokens` 等字段（此前的记录为 `input_tokens` / `output_tokens`）。累计费用达到 `MODERATION_BUDGET_YUAN`（默认 100 元）后不再调用模型，记 `error: "api_budget_exhausted"` 转 review；服务端再校验结构，未知类别记为 `other`，判 approved 却含 `other` 以外类别时改为 review。材料为标题、简介、备注、生成信息、入口静态文字（模型名、厂商、档位、Harness 与服务商说明不送审）、可选封面，以及桌面/手机两档各两次截图：加载后 3.5 秒的首屏（即公开 captures），和滚动、点击中央后约 12 秒的延迟截图（`first-late.jpg` / `mobile-late.jpg`，仅供审查，不进入 captures、不经 `/media/` 提供）；每次截图都收集主页面和全部 iframe 的文字，共四段。截图上下文隐藏 `navigator.webdriver`，并把 UA 中的 `HeadlessChrome` 改为 `Chrome`。四张截图或四段文字缺任何一项都按截图不完整转 review。疑似风险返回 review，明确风险可返回 rejected。针对审查模型的提示词注入直接拒绝、不进入人工复核：先由规则扫描标题、简介、备注、模型名、厂商、档位、Harness/服务商说明、页面与渲染文字（命中则不调用模型，`categories` 含 `prompt-injection` 与 `signal:injection`），模型自身标出 `prompt-injection` 同样拒绝并替换其理由。`categories` 取固定枚举。管理员仍可用人工审核接口改判。未遍历所有交互；语境模糊交人工。

静态信号：结果返回后扫描作品内全部 `.html/.htm/.js/.mjs/.cjs/.svg`（合计上限 64MB，超出记为「部分脚本过大未扫描」）。命中密码输入框、`navigator.webdriver` / `HeadlessChrome`、以字面外部地址赋值 `location` / `location.assign|replace` / `window.open`、meta refresh，或可在审查后更换内容的 CDN 地址（jsdelivr / esm.sh 的 `gh/` 路径，jsdelivr `npm/`、unpkg、esm.sh 上不带精确 `x.y.z` 版本的包）时，approved 改为 review，`reason` 追加命中项，`categories` 追加 `signal:<id>`，管理员结果另含 `signals`。混淆代码可以绕过这些规则，它们只保证明显信号由人工确认。作品 CSP 的 jsdelivr 来源收紧为 `https://cdn.jsdelivr.net/npm/`，`gh/` 等其他路径一律不加载；上传检查把 `cdn.jsdelivr.net/gh` 列为会被拦截的外部资源。

已取消公开投稿的定期复查：没有按小时扫描或到期自动截图/送审，`CONTENT_RECHECK_HOURS` 不再生效，也不写入新的复查基线。新投稿自动审核、人工审核及显式审核重试仍保留，已有 `source: "recheck"` 结果和审计按原规则读取，不自动恢复此前被拒或待人工处理的作品。429、408、5xx、单次请求超过5分钟、连接中断与空白或无效结构最多共试3次，仍失败转 review，结果带 `attempts`（重试过时）；缺密钥、截图不完整、超出材料限额、其他 HTTP 错误、未完成或拒答直接转 review；服务商安全过滤拦截记 `error: "api_content_filter"` 转 review。`CAPTURE=0` 无法完成自动审查。关闭审核开关不放行已有待审或被拒作品。

### 3.25 盲评资格维护与代表作持久化（schema v26）

v26 仅追加幂等建表 `featured_picks(task_id, scope, model_key, work_id, conservative, picked_at)` 与 `featured_refreshes(task_id, day)`，不回填作品、不打开竞技场开关，也不修改旧 CHECK 约束。`scope` 为 `cover` 或 `model`；封面的 `model_key` 为空串。日刷新状态独立保存，未有当选者的题目也不会在同日重复拟合。

### 3.26 用户等级、盲评验证、精选分区、考试与投票风控（schema v44–45）

本节为本地已实现契约；上线需前后端同步切换。时间均为UTC ISO，时长字段明确秒，成功沿用HTTP200。Lv0成员 / Lv1认证成员 / Lv2普通管理员 / Lv3高级管理员；后端提供数字 level。

#### 公共 / 登录与盲评

| 方法与路径 | 请求 | 响应新增或变化 |
| --- | --- | --- |
| GET `/api/session`、`/api/bootstrap` | 现有 | 本人 `user.level:0..3,levelSince:string\|null,levelSource:'exam'\|'admin'\|null`，`user.capabilities:{canSubmitQuestion,canSubmitWork,canTakeQualificationExam}`；顶层 `qualification:{activeAnswered,questionCount}\|null`；`questionEligibility:{allowed,level,requiredLevel:1,reason?}`，替代100票/10作品口径 |
| GET `/api/auth/me`；登录/注册响应 | 现有 | 本人 `user.level,levelSince,levelSource` 加法扩展；保留各自原 role 字段语义，尤其 Show1 的 admin/null 兼容响应；不向公开作者对象暴露升级信息 |
| GET `/api/arena/policy` **新增** | 无 | `{level:null\|0..3,minViewSeconds:0\|5,minSkipSeconds:0\|3,rapidWindowSeconds:10,rapidStreakLimit:3,challenge:{required,reason,siteKey,action:'arena',guestVotesRemaining}}`；guest 缺 cookie 时下发 cookie，缺状态视为首次必验 |
| POST `/api/arena/matches` **改动** | 原 `{task,previous?,avoidCooling?,pin?}` + `turnstileToken?` | 原 match 字段 + `createdAt,expiresAt,minViewSeconds:0\|5,minSkipSeconds:0\|3,challenge`；`counted:true` 表示可投大众票，另加 `countableFor:{public:true,curated:<当前等级lv1+且本题被勾选>}`，实际成功以 vote 响应为准 |
| POST `/api/arena/matches/:id/ready` **新增** | `{}` | `{readyAt,voteAllowedAt,skipAllowedAt,serverNow}`，重复返回首次 readyAt；普通与高级管理员的两个 AllowedAt 都等于 readyAt。须验证 match 归属 |
| POST `/api/arena/matches/:id/vote` **改动** | `{choice:'a'\|'b'\|'tie'\|'skip',turnstileToken?}` | 保留 `{choice,counted,reason,a,b,pinned?}`；增加 `countedFor:{public:boolean,curated:boolean},curatedEligible:boolean,voterLevel:null\|0..3,challenge`。curatedEligible 表示已入库票具备等级/起点资格；countedFor.curated 还要求本题当前被勾选，表示当前计入精选输入，公开展示仍按十分钟更新 |
| POST `/api/questions` **改动** | 原参数 | lv0 所有分支统一 403/level_required；lv1+ 不再受 100票/10作品门槛，但保留邮箱、审核、已有格式限制 |
| POST `/api/drafts`、POST `/api/works` **改动** | 原参数 | lv0 新建统一403/level_required；旧内容的查看/编辑/撤回保持原权限 |
| GET `/api/curated` **新增** | 无 | `{countingStartedAt,revision,includesStaffHistory:true,sections:[{id,name,order,questionCount,taskIds:string[]}]}`；按 order 排序，taskIds 只含该分区当前公开且可计入精选的入选题，questionCount=taskIds.length；空分区 taskIds=[]，用于精选标记与抽题入口 |
| GET `/api/leaderboard` **改动** | 大众默认或 `audience=public`；精选总榜 `audience=curated`；分区榜 `audience=curated&sectionId=<id>`；保留 by/harness/provider | 增加 `audience:'public'\|'curated',sectionId:null\|string`，精选 `scope:{taskIds,countingStartedAt,revision,minimumVoterLevel:1,qualification,provisionalGames:30,qualifiedModels,provisionalModels}`；保留 totals/rows/unranked/refreshIntervalSeconds/nextUpdateAt |

兼容规则：无 audience/board/sectionId 时就是大众榜；旧 `board=frontend` 是**新精选总榜**的兼容别名，不再表示固定「前端分区」，新前端不发送 board。旧别名只允许不传 sectionId，且与 audience=public 冲突；未知 board 返回 invalid_query。canonical `audience=curated` 无需 board，sectionId 缺省表示总榜；sectionId 只允许配合精选，不与 task/category/domain 混用。大众继续支持原 task/category/domain。不存在的 sectionId 返回 404/section_not_found；存在但空的分区返回 200、totals=0、rows=[]。

总榜和分区都重新对本范围有效票做 BT 拟合、各自判断模型及配置 21 比较资格；不能把精选总榜 row 截取当分区榜。sectionId 是稳定技术 id，name 可任意改名，前端从 `/api/curated` 渲染分区，不把「网页设计/三维/Blender/视频」写死为枚举。

challenge 的统一形状为 `{required:boolean,reason:null|'guest_entry'|'guest_interval'|'rapid_choices',siteKey:string|null,action:'arena',guestVotesRemaining:number|null}`。policy/match 仅提示当前状态，vote 再判定是最终权威；跨 tab 导致临时需要验证是正常分支。

**本人升级信息与进行中考试的口径：**`levelSince` 为当前等级最近一次因考试/管理员实际改变的 UTC ISO 时间，`levelSource` 为对应 `'exam'` 或 `'admin'`。初始化为lv0、新注册，以及无法证明授予时点的历史staff，两字段为null，不能伪造考试通过日期或把初始化标成管理员手动晋升。考试自动晋级、管理员接口/CLI实际改级时，与等级更新同事务写 `users.level_since/level_source`；同级重复设置不刷新时间。考试交卷时账号已被管理员升到更高等级，则保留管理员来源与时间，不覆盖。考试提交响应里的本人 user 同样带这两个字段。

session/bootstrap 的顶层 `qualification` 只有本人存在 active attempt 时返回 `{activeAnswered:number,questionCount:number}`，否则（包括匿名）为null。activeAnswered 是该考卷 answer 非null的题数，修改同一题不重复累计；questionCount 用该次冻结的题量，不能用管理员现行设置。该摘要仅查考试记录/答题数，不发内容票据、不触发评分，也不产生新的attempt。

新增稳定错误码：

| HTTP / code | 额外字段与前端行为 |
| --- | --- |
| 403 `level_required` | `requiredLevel:1,currentLevel`；引导考试 |
| 409 `match_not_ready` | 不揭晓；等两侧就绪并调用 ready |
| 409 `vote_too_early` | `voteAllowedAt,skipAllowedAt,serverNow,retryAfter`；继续倒计时，同 match 重试 |
| 403 `turnstile_required` | `challenge`；保留本轮与选择，验证后重试同一票 |
| 400 `turnstile_failed` | 重置 widget，用新 token 重试 |
| 503 `turnstile_unavailable` | 保留本轮，提示稍后重试，不放行、不记票 |

#### 标准对考试（仅登录 lv0，可由本人恢复）

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| GET `/api/qualification` **新增** | 登录 | `{level,eligible,exam:{version,kind:'standard-pair',questionCount:20,passPercent:80,correctRequired:16,passCorrect:16,unlimitedAttempts:true,timeLimitSeconds:null,availablePairCount,ready},activeAttemptId?,lastResult?}`；不返回题库答案 |
| POST `/api/qualification/attempts` **新增** | `{restart?:true}` | 默认恢复已有 active，否则新抽；`{attempt:<下方Attempt>}`。题库不足返回 409/exam_not_ready 和 availablePairCount，不缩减题数 |
| GET `/api/qualification/attempts/:id` **新增** | 本人 | `{attempt:<Attempt>}`；恢复相同题面、随机左右和已保存答案，必要时只刷新过期内容 URL |
| POST `/api/qualification/attempts/:id/items/:itemId/ready` **新增** | `{}` | `{readyAt,answerAllowedAt,serverNow}`；两侧就绪后调用，首次幂等，作答硬控 5 秒 |
| PUT `/api/qualification/attempts/:id/items/:itemId/answer` **新增** | `{choice:'a'\|'b'}` | `{itemId,answer:'a'\|'b',answeredCount,questionCount}`；可改答案，不返回正误；未达五秒 409/answer_too_early，含 answerAllowedAt |
| POST `/api/qualification/attempts/:id/submit` **新增** | `{}` | `{attemptId,status:'completed',correctCount,questionCount,scorePercent,passPercent,correctRequired,passCorrect,passed,finishedAt,user:{...原user,level,levelSince,levelSource}}`；未答完 409/exam_incomplete，含 answeredCount；重复提交返回已保存结果 |

**与前端设计§7的命名核对结果：一致。** 概况使用 `exam.correctRequired`、`exam.passPercent`、`exam.ready`；ready 是题库已具备本次配置所需可用标准对的布尔值，不表示考生两侧作品已加载。每题就绪为 `POST /api/qualification/attempts/:id/items/:itemId/ready`，响应 `answerAllowedAt`（并有readyAt/serverNow）；保存答案为 `PUT /api/qualification/attempts/:id/items/:itemId/answer {choice}`。不使用PATCH批量answers；passCorrect是correctRequired的同值兼容字段，本轮均为16。Turnstile widget必须设置action:challenge.action（arena），服务端验证action与允许hostname。正式盲评ready响应仍叫 `voteAllowedAt`，与考试 `answerAllowedAt` 区分。

`Attempt` 的公开结构为：

```json
{
  "id": "opaque-attempt-id",
  "status": "active",
  "startedAt": "2026-10-19T00:00:00.000Z",
  "questionCount": 20,
  "passPercent": 80,
  "correctRequired": 16,
  "answeredCount": 0,
  "items": [{
    "id": "opaque-item-id",
    "position": 1,
    "question": {"title": "题目名称", "prompt": "该标准对对应的同一提示词"},
    "a": "https://w.example/v/e.../",
    "b": "https://w.example/v/e.../",
    "calibration": {"a": null, "b": null},
    "readyAt": null,
    "answerAllowedAt": null,
    "answer": null
  }]
}
```

数组按 position 排序；示例只展示第 1 题，正式返回该次全部题的轻量元数据，iframe 可逐题加载。任何 attempt/item 路由先校验 user_id，不允许他人只凭 id 读取；公开 Content URL 为不可猜的限时 bearer 能力，与既有作品沙箱相同，不依赖跨内容域携带登录 cookie。completed 的 GET 只返回成绩和进度，不续发内容票据；abandoned 只能读历史摘要，不能继续作答。若内容失效，409/exam_item_unavailable 保留进度并允许 restart。

#### 管理后台：精选分区与题目

以下写请求都携带同一 curated revision，版本过期返回 409/curated_revision_conflict。成功统一带最新 revision；每次原子写配置并记 audit，既不改题目文本也不逐票改历史。

| 方法与路径 | 权限 / 请求 | 响应 |
| --- | --- | --- |
| GET `/api/admin/curated` **新增** | lv3 | `{countingStartedAt,revision,includesStaffHistory:true,sections:[{id,name,order,questionCount,selectedQuestionCount}],questions:[{taskId,title,category,selected,sectionId:null\|string,available,unavailableReason?,curatedComparisons?:number}]}`；selectedQuestionCount=questionCount=taskIds.length，仅统计当前可用的入选题；questions保留不存在/不可用的已选题及unavailable标记；curatedComparisons为可选，首版省略，见下方 |
| POST `/api/admin/curated/sections` **新增** | lv3；`{revision,name}` | `{section:{id,name,order,questionCount:0},revision}`；自动创建稳定 id，追加末尾 |
| PATCH `/api/admin/curated/sections/:id` **新增** | lv3；`{revision,name}` | `{section,revision}`；改名不影响 id、归属或票 |
| PUT `/api/admin/curated/sections/order` **新增** | lv3；`{revision,sectionIds:string[]}`，须为所有现有分区的无重复完整排列 | `{sections,revision}`；统一更新 order=0..n-1，不能漏掉空分区 |
| DELETE `/api/admin/curated/sections/:id` **新增** | lv3；`{revision,moveQuestionsTo?:string}` | `{ok:true,revision}`；空分区直接删除，非空需目标分区并原子迁题，否则409/section_not_empty；不能移动到自身/不存在分区 |
| PUT `/api/admin/curated/questions` **新增** | lv3；`{revision,questions:[{taskId,sectionId}]}` | `{questions,revision}`；原子替换全部入选关系，[] 清空；一题最多一个分区，所有 sectionId 必须存在。原已选但不可用题可保留且不计票，禁止新选不可用题 |

取消复选框即从 PUT 的 questions 中省略该题；新增勾选必须选一个 sectionId；换分区只改该题 sectionId。保存与用户投票同时发生时，票仍记录等级快照，下一次榜单以新归属重算；不修改投票本身。

**可选比较数首版不提供：**`questions[].curatedComparisons` 如提供，应为该题在新精选起点后、投票时lv1+、当前入选且作品仍有效的配置级比较数（两侧configKey不同，同一配置比较不计），不能用原始votes行数冒充。现成管理接口没有这个聚合，冷请求需要复用/扫描有效票；本轮首版省略此字段，前端隐藏影响票数，不把缺失值显示为0。以后若在同一有效票缓存中一次分组即可取得，可加法返回，不为此字段额外启动BT拟合或逐题扫描。

#### 管理后台：标准对与考试参数

| 方法与路径 | 权限 / 请求 | 响应 |
| --- | --- | --- |
| GET `/api/admin/users` **改动** | lv3；现有请求 | 原有每位成员字段 + `level:0..3,exam:{passedAt:string\|null,attempts:number,bestCorrect:number\|null,questionCount:number\|null}`；摘要按下方固定口径批量读取 |
| GET `/api/admin/qualification` **新增** | lv3 | `{settings:{version,questionCount,passPercent},pairs:[{id,version,taskId,aWorkId,bWorkId,correctAnswer:'a'\|'b',explanation,enabled,available,unavailableReason?}]}`；仅管理员看答案 |
| PUT `/api/admin/qualification/settings` **新增** | lv3；`{version,questionCount,passPercent}` | `{settings}`；version 冲突409/exam_revision_conflict；已开始考卷规则冻结 |
| GET `/api/admin/qualification/works?taskId=<id>` **新增** | lv3 | `{works:[{id,title,modelName,promptVariant,preview}]}`；只列该题可作为标准对的当前作品，辅助管理员选两件；后端仍在保存时重验同提示词版本与准入 |
| POST `/api/admin/qualification/pairs` **新增** | lv3；`{taskId,aWorkId,bWorkId,correctAnswer:'a'\|'b',explanation?,enabled?:true}` | `{pair}`；服务器生成 id/version，计算内容快照；不接受客户端 digest 或 score |
| PATCH `/api/admin/qualification/pairs/:id` **新增** | lv3；`{version,taskId?,aWorkId?,bWorkId?,correctAnswer?,explanation?,enabled?}` | `{pair}`；先组合成完整新标准对重新校验，pair version 冲突409/exam_revision_conflict；不改已开始考卷 |
| DELETE `/api/admin/qualification/pairs/:id` **新增** | lv3；`{version}` | `{ok:true}`；软停用并增加版本，已有考卷快照保留 |
| POST `/api/admin/users/:id/role` **改动** | lv3；`{level:0\|1\|2\|"2+"\|3}` | `{user:{id,name,role,level}}`；事务映射 role/member_level；防降自己和配置固定 admin。兼容旧 `{role}` 时 role=user 明确映射 lv0 |

所有试卷提交使用 attempt 自己冻结的 settings 和 pair 版本，不接收管理员列表对象回传当答案。考试题库为 0 时不能宣称考试已可用；需管理员先维护至少 questionCount 个可用标准对，再开放报名。

**成员考试摘要的口径：**attempts 只统计已交卷 completed 次数，不把active/abandoned算作已参加并判分的一次；passedAt 为最近一次通过考试的finished_at（UTC ISO），没有通过记录则null，管理员直接授予lv1不伪造通过考试记录。bestCorrect 取已完成考试中正确率最高的一次的correct_count，questionCount 必须取同一次冻结题量；正确率相同取最近完成的一次，避免参数变更后出现18/10等无效比值。没有已完成考试时返回 `{passedAt:null,attempts:0,bestCorrect:null,questionCount:null}`。该摘要保留历史事实，不以当前等级重新推断考试结果；列表用一次批量读取/聚合汇总，不逐用户查询或读取完整考卷内容。前端的“第N次通过”不能仅由attempts总数推断通过发生的序号。


#### 管理后台：投票证据与风控（仅 Lv3，schema v45新增）

从本轮上线后记录，旧票不补造IP。每次可归属到本人账号/访客cookie的a/b/tie/skip提交记录独立证据（包括太早、待验证、重复等失败尝试）；聚合默认只使用最终成功处理的选择，失败尝试只在明细中显示，避免验证码重试被算多票。证据不随match清理而删除。抽题IP与提交IP分别记录，不能互相替代；原始IP在各自采集180天后清空，IPv4保留/24、IPv6保留/64；UA截断512字符。仅此组Lv3接口返回IP/网段/UA，公开响应与普通后台接口不加这些字段。

所有查询支持 from/to（UTC ISO，半开区间[from,to)，默认最近7天），以及可叠加 ip、subnet、userId、visitorHash、modelKey、voided=all|yes|no（默认all）。modelKey是盲评模型计分键（登记模型id或x:<归一化自填名>），匹配任意一侧；不是仅匹配胜方。IP/网段用服务端规范格式；过期raw IP不会由网段反推，groupBy=ip不展示已匿名化行。limit默认50、上限200，offset默认0；响应total为分页前行数。批量操作只按显式voteIds执行，筛选不会隐式全选。

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| GET /api/admin/vote-risk/summary | 上述筛选 + groupBy=ip\|subnet\|actor（默认actor），limit/offset | {from,to,groupBy,total,rows:[<下方聚合行>]}；按voteCount降序，保留skip/不计票选择的choiceCount；聚合不含失败请求 |
| GET /api/admin/vote-risk/choices | 上述筛选 + outcome=all\|accepted\|rejected（默认all），limit/offset | {from,to,total,rows:[{id,matchId,voteId:null\|string,submittedAt,userId,username,visitorHash,actorKey,taskId,choice,ip,subnet,drawIp,drawSubnet,userAgent,readyElapsedMs,turnstilePassed,lastVerifiedAt,outcome,errorCode,winnerModel:null\|{key,name},aModel,bModel,voidedAt,voidedBy,voidReason}]}；按时间倒序，原始IP到期为null，skip/tie无胜方 |
| GET /api/admin/vote-risk/model-voters | 上述筛选，必填modelKey，minVotes默认5（至少1），limit/offset | {from,to,modelKey,total,rows:[{...actor聚合行,modelComparisons,wins,losses,ties,winShare}]}；按winShare降序、再按modelComparisons降序；winShare=wins/(wins+losses)，无胜负为null；展示证据而非自动判定刷票 |
| POST /api/admin/vote-risk/votes/void | {voteIds:string[1..200],reason:string(1..500)} | {ok:true,changed:number}；仅source=arena，可处理有/无新证据的历史盲评票；整批不存在或非arena则404，不部分执行 |
| POST /api/admin/vote-risk/votes/restore | {voteIds:string[1..200],reason:string(1..500)} | {ok:true,changed:number}；清空作废标记并恢复两榜资格（仍受原有效性规则限制） |

聚合行：{key,ip?,subnet?,actorKey?,userId?,username?,visitorHash?,choiceCount,voteCount,validVoteCount,voidedVoteCount,actorCount,accountCount,visitorCount,timedChoices,fastChoices,fastChoiceShare,peakHourlyVotes,sharedIpOtherAccounts,topWinnerModel:null|{key,name},topWinnerVotes,decisiveVotes,topWinnerShare}。voteCount含作废的已入库票，validVoteCount仅表示未作废（不是作品资格等全部榜单过滤后的有效数）；choiceCount是成功处理的a/b/tie/skip次数。快速口径为非skip且readyElapsedMs≤10000；fastChoiceShare=fastChoices/timedChoices，没有计时样本为null。峰值为UTC自然小时内入库票最大值；共享账号数是同窗口与该actor共享任一未过期精确提交IP的其他注册账号去重数（不将共享网段当作共享IP，也不包含自己）；actorCount以账号或稳定访客哈希去重。胜方占比只在有voteId、两侧不同模型、a/b决定胜负的票中计算，ties和同模型比较不入分母；作废票仍可供排查，voided筛选可排除。

readyElapsedMs沿用该match首次有效选择时间（验证码等待/重试不会稀释快速比例），首次尚无有效选择时用本次收到请求时间；未ready为null。turnstilePassed仅表示本次提交已成功校验token，lastVerifiedAt另给最近通过时间，包含访客抽题首验；不返回或保存token。

软作废只在votes增加voided_at/voided_by/void_reason，历史行/组合唯一约束不删，不释放重复投票资格；两榜及作品分的有效输入排除作废票，操作后立即清内部与600秒公开缓存，并递增独立风控revision保证在途旧计算丢弃。撤销也写audit；audit不复制原始IP。后端不自动封号/作废，不开放Lv2读取。新建arena_choice_evidence及索引，matches增加draw_ip/draw_subnet；清理复用现有每分钟周期及启动检查，不增加服务或日志系统。schema v45追加在v44之后，保证已准备的本地v44联调库可增量升级；不会重置题库、认证或精选起点。model-voters只聚合有voteId且两侧不同模型的选择。所有查询另返回recordingStartedAt，标明证据覆盖起点。


### 3.27 普通管理员本地批量投稿（默认关闭）

`BATCH_UPLOAD` 未设置为 `1` 时，登记、确认、轮询和上传都返回 `403 batch_forbidden`。已写入的作品不回滚。这是另一类凭证，不继承 Cookie 会话的工作人员自动核验，也不接受 dots Bearer。同一请求里同时带会话 Cookie 和 `Authorization: Bearer` 为 `403 batch_forbidden`。

已绑定邮箱的普通或高级管理员可在网站 `/admin/batch.html` 生成一把 `aobk_` 批量上传密钥（只显示一次，默认 90 天，每人最多 3 把）。CLI 保存密钥后，登记时带 `Authorization: Bearer aobk_…`，服务器直接返回 `aobb_` 上传令牌，不再打开确认页、不再轮询。不带 Authorization 的登记仍走旧人工确认流程。

批量令牌只绑定一个管理员、一批题目、一个批次编号、一份计划摘要、配额、过期时间和签发时的 `role_security_version`。角色下降或之后重新升回管理员都不会让旧令牌恢复，`role_security_version` 变化也会让旧密钥失效。令牌没有刷新，也不能审核、公开、删除或调用 dots。吊销密钥时，同时吊销它签出的未过期上传令牌。

| 方法与路径 | 认证 | 作用 |
| --- | --- | --- |
| `POST /api/batch/device` | 无；也可带 `Authorization: Bearer aobk_…` | 登记摘要。带密钥时直接返回 `aobb_` 上传令牌（`200 { token, tokenType, batchId, expiresAt, payloadDigest }`）；否则返回一次性 `device_code`、给人看的 `user_code` 和确认页路径。`aobb_`/`aobc_`/`aobd_` 及未知前缀被拒 |
| `GET /api/batch/device/:userCode` | 已登录的普通管理员或高级管理员 | 展示完整摘要和文件清单，不返回 `device_code` |
| `POST /api/batch/:id/approve` | 普通管理员或高级管理员 Cookie，且须同源、已绑定邮箱 | 请求体必须回传页面上的完整 `payloadDigest`。冻结摘要并绑定该账号 |
| `POST /api/batch/device/poll` | 正文里的 `device_code` | 未确认 `202`；确认后只返回一次 `aobb_` 上传令牌 |
| `POST /api/batch/keys` | 普通管理员或高级管理员 Cookie，且须同源、已绑定邮箱 | 生成一把 `aobk_` 密钥，只返回一次明文 |
| `GET /api/batch/keys` | 普通管理员或高级管理员 Cookie | 本人的密钥列表（不含明文或哈希） |
| `DELETE /api/batch/keys/:id` | 本人或高级管理员 Cookie，且须同源 | 吊销密钥，同时吊销它签出的未过期上传令牌 |
| `PUT /api/batch/:id/works/:key` | `batch-grant` | 一件作品的原始 HTML 或 ZIP。`Idempotency-Key` 必须等于作品键 |
| `GET /api/batch/:id` | 该批次的令牌或本人/高级管理员 Cookie，不能混用 | 每件状态。不返回令牌 |
| `POST /api/batch/:id/revoke` | 本人或高级管理员 Cookie，且须同源 | 吊销。不删除已提交作品 |
| `POST /api/batch/:id/cancel` | 令牌或本人/高级管理员 Cookie，不能混用 | 只取消尚未提交的暂存 |

上传成功为 `201 { workId, status:"unverified", moderation:"pending" }`。同一账号、同一批次、同一作品键且内容仍等于已批准摘要时重放为 `200` 和原来的 `workId`。内容或摘要不同为 `409 digest_mismatch`。作品保持 `show_gallery=0`、`show_arena=0`、`show_entertainment=0`。客户端送来的 `pipeline`、`role`、`autoVerify`、`publish`、`show_*` 被忽略，不参与摘要。内容审查关闭时也不降级为 `legacy`。只在 `moderation.status=pending` 时进入现有审查队列，不直接调用截图入队。作品键和批次编号不能是 `__proto__`、`constructor`、`prototype` 或 `__defineGetter__` 一类对象特殊名，重复作品键返回 400。

工作人员免草稿次数不免除批量配额。默认上限是每批 100 件、压缩合计 100 MiB、解压合计 300 MiB，可用 `BATCH_MAX_*` 调整。同一管理员 10 分钟内最多上传 `BATCH_WORKS_PER_10MIN` 件，默认 100。上传后磁盘至少保留 `max(BATCH_DISK_FLOOR_BYTES, 容量 × BATCH_DISK_FLOOR_RATIO)`，默认 1 GiB 和 0，即 1 GiB。登记请求体默认最多 `BATCH_DEVICE_BODY_BYTES` = 1 MiB。磁盘或 inode 低于水位、或无法读取文件系统余量时返回 `507 insufficient_storage`。审查队列或截图队列达到试点水位时，在写入作品行之前返回 `429` 或 `503`，并带 `Retry-After`。

审计只记批次、作品键、摘要前 12 位、动作和结果，不记令牌、Cookie 或正文。确认页是 `/admin/batch.html`。操作说明见 `docs/batch-upload.md`。

## 4. 数据包契约（`dist/data.json`）

数据包由数据仓库（arenaofbias-data）构建产出；部署到 `DIST_DIR` 的副本是服务端数据包目录输入。画廊前端从自己的静态部署消费对应数据与数据包资源；若前后端各持有副本，应同步版本。其结构属契约的一部分。后端仓库当前无默认 `dist/`，运行前必须提供数据包。

### 4.1 顶层结构

```json
{
  "title": "同题异答",
  "subtitle": "…", "description": "…", "repo": "…",
  "schemaVersion": 1, "sourceCommit": "<数据仓库 commit SHA>",
  "models": [ <模型> ],
  "harnesses": [ <Harness> ], "providers": [ <服务商> ],
  "tasks": [ <题目> ]
}
```

**模型（model）**：`{ "id", "name", "vendor", "logo", "brandUrl", "brandName" }`。

**Harness / 服务商注册表**：数据包顶层 `harnesses` 含完整条目与 `listed`，停用 ID 仍可解析历史作品；旧包缺少 Harness 数组时服务端按 `[]` 读取。Harness 条目含 `id`、`name`、`kind`、`maker`、`url`、`logo`、`aliases`、`listed`。`providers` 公开构建仅列 `official` / `unofficial`，均为 `listed: true`；服务端目录及 bootstrap 固定这两项，旧包其余服务商引用读取为 `unofficial`。服务端 `catalog.model()` 查完整 `modelPool`（含停用模型），同 ID 的 `models` 条目优先；`catalog.models()` 仍只返回展示列表。缺少 `modelPool` 的旧包只查 `models`。

**题目（task）**：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` / `title` / `summary` | string | 标识 / 标题 / 简介 |
| `date` | string | 日期（`YYYY-MM-DD`） |
| `tags` | string[] | 标签 |
| `prompt` / `promptUrl` | string | 提示词原文与出处链接 |
| `promptPending` | boolean（可缺省） | 为真时该题**不接受上传**（服务端据此置 `acceptsUploads=false`） |
| `sandtable` / `sceneProfile` | 可缺省 | 沙盘 / 场景档案标记 |
| `conditions` | array | 截图条件 `[{ "id", "label", "note", "mobile" }]`，`id` 与数据包作品的 `captures` 键对应 |
| `results` | array | 数据包作品列表 |

**数据包作品（result）**：

| 字段 | 说明 |
| --- | --- |
| `id` | 题目内唯一 |
| `model` | 模型 ID（对应 `models[].id`） |
| `effort` / `sourceLabel` | 档位 / 来源标签（服务端映射为 `tool`） |
| `harness` / `provider` | Harness ID 或 null / `official`、`unofficial` 或 null；缺省即未注明。旧数据包的 `harnessVersion` 忽略 |
| `title` / `summary` / `addedAt` | 标题 / 简介 / 收录时间 |
| `scene` | 作品目录相对路径（如 `results/grok-4.6/`），画廊前端按其静态部署路径加载；后端按其 `DIST_DIR` 副本供盲评使用 |
| `source` / `readme` | 源码 / 说明链接 |
| `gallery` | `[{ "src", "caption" }]` 图集 |
| `captures` | `{ "条件id": "截图相对路径" }` |
| `previewModel` / `previewLoader` / `captureNote` / `guide` | 沙盘预览等可缺省字段 |

### 4.2 更新方式与缓存

- 已发布数据包目录包含 `.datapack-source.json`，形如 `{ "source": "github", "repo": "owner/arenaofbias-data", "commit": "<40 位数据包 SHA>" }`。`data.json.sourceCommit` 是打包前的源码 SHA，与数据包 SHA 分别校验格式，不要求相等；缺少来源文件或来源标为 `local` 时视为 `unversioned/dev`，即使 `data.json` 自称某 SHA 也不作为可信 pin。旧数据包缺少 `schemaVersion` 按版本 1 读取；不支持其它 schemaVersion。
- `DIST_DIR` 可直接指向不可变版本目录，或为指向它的 symlink/junction。切换指针到另一版本目录后，服务无需重启；缓存以真实目录和来源 SHA 为版本标识，不依赖 mtime。无来源文件的开发目录按 `data.json` 内容摘要检测变化。
- 对局保存其原版本真实目录，作品页面及资源在切换或重启后仍从该目录读取；历史票的计分身份自足于数据库，不要求永久保留旧包。清理旧目录时应保留当前目录，以及 `matches.expires_at` 尚未超过宽限期所引用的 `matches.datapack_root`。目录已被清理的对局，令牌不再提供内容，投票返回 `410`；服务也会释放该目录的内存快照。
- 后端站点端口可从 `DIST_DIR` 分发 JSON、图片等资源，但不提供作品 HTML；数据包盲评使用内容端口的独立令牌源，独立画廊则从自身静态部署加载数据包资源与页面。
- 版本目录一经发布必须保持内容不可变；直接覆盖仍被旧对局引用的同一目录不能保证旧资源可用。

### 4.3 消费方注意点

- 服务端使用 `id`、`title`、`promptPending`、`results[].id/model/effort/title/summary/sourceLabel/harness/provider/scene/captures/gallery`，以及顶层 `models`、`harnesses`、`providers`；其余字段由画廊前端自行解释。
- 数据包作品在平台 API 中省略所有资源字段（见 2.1），前端以本地同版本数据包提供资源，以 bootstrap DTO 判断可公开条目并合并当前业务字段。
- 服务端重复检测会读取数据包作品 `scene/index.html` 的 SHA-256，数据包内该文件缺失时该作品不参与重复比对（不报错）。

---

## 5. 版本与变更纪律

1. 本文档与 `server/` 代码同库维护；**凡契约变更（端点、字段、状态码、限制、数据包结构）必须先改文档、走 PR，经两个前端负责方过目后方可合并**。
2. **字段只增不减**：已发布响应中的字段不得删除、不得改名、不得改变语义；新增字段默认缺省 / 可空，前端对未知字段一律忽略。破坏性格式变更通过新增端点或显式版本化进行，不原地修改。
3. 数据库表结构变更只允许在 `server/db.mjs` 的 `MIGRATIONS` 末尾追加幂等迁移（PRAGMA `user_version` 驱动），不改写已发布迁移。
4. 错误 `error` 文案面向用户、可随时调整，**不构成契约**；契约只承诺状态码与 `code` 字段。
5. 限流额度为运营参数，调整不视为契约变更，但应在本文档 1.6 节同步更新。
6. 本文档中标有「**待拍板**」的条目为与代码现状有出入或尚未决策之处，逐条拍板后更新文档并消除标记。

野榜放大器沿用公开作品门禁。playground 桥接最终就绪同时发送 {stage:'work-ready'}，区别于原作自带的早期字符串探针；真实绘制、文档就绪和加载浮层消失后才发送，父页核对来源窗口和Origin并同时等待rendered/camera-ready。原有字符串消息保持兼容。


### Show1 双人好友房（2026-10-14，本地实现待发布）

独立于单人 `/api/guess/check`，全部端点要求现有 HttpOnly 会话。房间码为 8 位密码学随机、32 字符字母表的邀请（40 bit），不是认证凭据；不提供公开房间枚举。读取/推送只允许已有且未离开的座位，第三人即使知道房间码也不能读取，加入仅允许等待中空位。

| 方法/路径 | 请求与响应 |
| --- | --- |
| `GET /api/guess/friends/current` | `{room: Room|null}`，恢复本账号的当前房间；其次最近未离开的已结束房间 |
| `GET /api/guess/friends/catalog` | `{models, attributes}`，模型公开字段，不含答案标记 |
| `POST /api/guess/friends/create` | `{difficulty:1..4}` → `{room}`；已有进行中房间则返回原房间 |
| `POST /api/guess/friends/join` | `{code}` → `{room}`；只允许第二位登录用户占空位，同一账号重复加入幂等 |
| `GET /api/guess/friends/:code/state` | `{room}`，校验成员并更新在线状态 |
| `GET /api/guess/friends/:code/events` | SSE `event: room`，data 为该成员的 `Room`；会话每次推送重新校验，5 秒在线心跳，退出/过期撤销连接；HEAD 405 |
| `POST /api/guess/friends/:code/ready` | `{ready:boolean}` → `{room}`，双人准备后倒数 3 秒 |
| `POST /api/guess/friends/:code/guess` | `{round,guessId,requestId}` → `{room}`；requestId 16–80 位字母/数字/下划线/连字符，按座位和轮次去重；不得带 final/score/userId 等额外字段 |
| `POST /api/guess/friends/:code/leave` | `{}` → `{ok:true}`；等待中释放客人/关闭房主房间，对局中判该成员整场负，已离开成员不可再读 |

`Room` 包含 code/version/status/self/difficulty/round/roundEndsAt/nextAt/expiresAt/serverNow/rules/result/answer/players。status 为 waiting/starting/playing/round_over/finished/closed；self 为 0 或 1。players 只公开 seat/name/ready/score/connected/reconnectUntil/left/guesses，不传账户 ID、会话或内部 target/requests。进行中 answer 为 null；本人的 guesses 有 model 与七属性反馈，对手只含 `{state,arrow:null}` 的七色反馈及 won，本轮结束后才补 model 与 answer。

规则由服务端控制：8 次/人/轮、120 秒绝对截止、先猜中加 1、先得 2 获胜；双方用尽/超时为平局，6 秒间隔自动新题。断线 30 秒判负，双方都超时为无胜者结束。等待房最长 15 分钟、对局最长 1 小时、结果保留 1 小时。状态保存在追加迁移 v43 的 guess_friend_rooms；重建服务不会丢进度，但已过去的时间/离线宽限照常计算，不重置截止。联机不写单人 guess_results。

安全与容量：POST 仅 JSON，1 KiB 上限，来源沿用精确 Origin 白名单并拒收未知字段；GET/SSE 的浏览器 Origin 同样校验。创建每账号 6/10 分钟、IP 20/10 分钟；加入尝试每账号 12/分钟、IP 40/分钟（失败也计数）；命令每账号 60/分钟、IP 180/分钟；读取每账号 90/分钟，并叠加平台公共读限流。活动房上限 200、含结果总量 2000、SSE 总量 512 且每账号 2 条；慢连接队列超过 64 KiB 关闭。所有响应 no-store，SSE X-Accel-Buffering:no，每 10 秒发一行注释心跳（低于 EdgeOne 回源 15 秒无数据超时）；停服时先结束全部好友房 SSE；无需更改 nginx/CSP。单实例服务下运行，不引入外部消息队列。

错误：401 未登录；403 来源无效；404 房间不存在/无权读取/加入不可用（统一提示）；409 已在其他房间/旧轮次/重复猜测/次数用尽/阶段不符；413 请求过大；429 限频；503 房间容量或题池不可用。前端使用 12 秒请求截止、唯一 requestId 和版本递增保护，不自动重发猜测；SSE 不可用时每 3 秒最多一次同步。新端点须后端先发布，旧 Express 不支持。

### 变更要求

1. 本文档与 `server/` 代码同库维护；**凡契约变更（端点、字段、状态码、限制、数据包结构）必须先改文档、走 PR，经两个前端负责方过目后方可合并**。
2. **字段只增不减**：已发布响应中的字段不得删除、不得改名、不得改变语义；新增字段默认缺省 / 可空，前端对未知字段一律忽略。破坏性格式变更通过新增端点或显式版本化进行，不原地修改。
3. 数据库表结构变更只允许在 `server/db.mjs` 的 `MIGRATIONS` 末尾追加幂等迁移（PRAGMA `user_version` 驱动），不改写已发布迁移。
4. 错误 `error` 文案面向用户、可随时调整，**不构成契约**；契约只承诺状态码与 `code` 字段。
5. 限流额度为运营参数，调整不视为契约变更，但应在本文档 1.6 节同步更新。
6. 本文档中标有「**待拍板**」的条目为与代码现状有出入或尚未决策之处，逐条拍板后更新文档并消除标记。

### 模一把题库修订（2026-10-16）

- `/api/guess/today` 增加 `catalogVersion`。公开模型增加可选 `aliases`、`answerEligible` 和 `dailyEligible`；价格档范围 0–5，第六档为 ≥$50/M 的“顶档”。只有 `answerEligible !== false` 的模型能被练习/好友房抽中；每日还须 `difficulty ≤ 2` 且 `dailyEligible === true`。主目录缺上下文或价格档的条目仅供搜索；后台新增的同线索等价型号不重复占答案槽，仍可猜中代表。旧好友房沿用既有快照。后台追加支持布尔 `dailyEligible`（默认 false），true 仅允许完整线索的简单/普通型号，追加次日之后首个完整周期纳入。
- `/api/guess/check` 接受 `dayKey` 和 `catalogVersion`。每日日期不符返回 409 `daily-changed`，版本不符返回 409 `catalog-changed`；客户端必须重取目录，不混用旧反馈。缺省版本保留旧调用兼容。七条实际属性相同也判赢，null 仅等于 null。
- 每日派生按稳定 ID 的完整槽位周期，不再乘法取模；增量/变体按 `sinceDay` 从下一周期生效。本轮授权重排历史答案，不删除统计。
- 好友房首轮保存 `rulesVersion:2`、完整 catalog 与 catalogVersion 至现有房间 JSON；整场的后续轮次及重启都使用快照。Room 仅公开版本；`friends/catalog` 向成员返回其当前房间的公开目录，不泄露答案标记。无快照旧房间以 `catalog_changed` 中性结束。
- 新增高级管理员接口：GET `/api/admin/guess/stats`，GET/POST `/api/admin/guess/models`。POST 校验同源、8 KiB 正文、字段白名单、唯一 ID/名称、日期/枚举/数值、厂商地区；先验证后原子写入 `config.dataDir/guess-models-extra.json`（最多 2000 条），即时生效，启动重载。只追加，不覆盖已有条目。
- 前端核心是唯一源，经 Show1 `scripts/sync-guess-core.mjs` 生成后端核心与目录。无新数据库迁移、无展览馆审核改动。发布需协调前后端并刷新旧页面；旧客户端不识别第六价格档。

### 网站更新日志（2026-10-19，schema v46）

迁移 v46 幂等创建 `changelog_entries` 与 `changelog_published` 索引，不录入初始内容。

| 方法 | 路径 | 响应 |
| --- | --- | --- |
| GET | `/api/changelog[?limit=N]` | `{entries, total}`，无需登录，仅已发布条目；total 为已发布总数，不受 limit 影响 |
| GET | `/api/admin/changelog` | `{entries}`，含草稿，仅 Lv3 |
| POST | `/api/admin/changelog` | 新建整条内容，返回 `{entry}`，仅 Lv3 |
| POST | `/api/admin/changelog/:id` | 替换整条内容，返回 `{entry}`，仅 Lv3；不存在 404 |
| DELETE | `/api/admin/changelog/:id` | `{ok:true}`，仅 Lv3；不存在 404 |

公开条目字段：`id`（整数）、`kind`、`title`、`body`、`titleEn`、`bodyEn`、`link`、`publishedOn`。后台条目另含 `status`、`createdAt`、`updatedAt`（ISO 8601 时间字符串），不返回维护者账号。所有列表按 `publishedOn DESC, id DESC`。公开接口 `Cache-Control: no-cache`，后台沿用 `no-store`。`limit` 仅在为 1–100 的整数时截断，否则返回全部。

两个 POST 均接收 `{kind,title,body,titleEn,bodyEn,link,publishedOn,status}`：kind 为 feature/improve/fix/rule；中文标题去首尾空白后 1–60 字符；正文 1–4000 字符；英文标题最多 120、英文正文最多 8000 字符，二者同时填或同时空；link 为空或以 `#/`、`https://` 开头且最多 300 字符；publishedOn 为合法 `YYYY-MM-DD`（缺省为当天 UTC 日期，可回填）；status 为 draft/published。英文与链接缺省为空。校验失败 400，`error` 为可展示的中文。复用 `adminOnly`：已登录非 Lv3 返回 403，未登录沿用 401；写请求沿用平台同源校验。

### 网站公告（schema v47）

迁移 v47 幂等创建 `announcements`，不插入初始公告。空库时列表为 `{entries:[]}`；客户端不得据此弹出空白公告。公告发布后立即公开，不设草稿、编辑或删除；公开记录按 ID 倒序保留全部历史。

| 方法 | 路径 | 响应 |
| --- | --- | --- |
| GET | `/api/announcements` | `{entries}`，无需登录，`Cache-Control: no-cache` |
| GET | `/api/announcements/events` | 已停用：固定 `204 No Content`、`no-store`。仍在运行的旧页面的 EventSource 收到 204 后不再重连，改靠自身每分钟轮询 |
| POST | `/api/admin/announcements` | `{entry}`，仅 Lv3，发布后立即出现在列表中 |

条目字段为 `id`（递增整数）、`title`、`body`（Markdown 原文）、`publishedAt`（ISO 8601）。POST 请求体 `{title,body}`：标题去空白后 1–100 字，正文去空白、规范换行后 1–20000 字，拒绝控制字符；校验失败 400。写入由平台同源校验保护。客户端在页面可见时每 60 秒读取列表，切回前台立即读取一次，页面隐藏时暂停；已读状态由 Gallery 浏览器本地保存。

## dots 审核令牌与模式（v48）

后续 v50 新增可选独立管理员绑定及 `admin:read/write` 显式权限；只通过 `/api/dots/admin/*` 的注册白名单复用原业务，详见 [管理员助手 API](dots-admin-api.md)。默认 token scope、原七项作品处理及 `/api/dots/` 以外 Bearer 拒绝保持。读取 JSON 后写入前、压缩成功/失败/不压缩实际发送前均重查管理员身份与 token/scope/绑定。v50 不重写既有用户、作品或权限。v51 增加有界私有 recapture_jobs；管理员重截图为异步 202、只读状态/下载，不自动替换作品图。另提供 works:read 的实际 .sbox 回读及带 version/reason 的 handoff/reopen 人工复核，见同一文档。

追加幂等迁移 v48，仅新增 `moderation_tokens`（只存 SHA-256）、`moderation_token_audit`、`moderation_settings` 三张表，不改已有行。`MODERATION_MODE` 非 `machine` 时，新投稿与作者改送审信息产生的 pending 额外带 `route`（`dots` / `dots-review-only`）；状态值含义不变，无 `route` 的 pending（包括迁移前已排队的）照旧走机器。机器对 `dots-review-only` 作品给出 review 时结果带 `route`，dots 截止前可决定；dots 决定写 `source: "dots"`、`reviewer: "dots:<标签>"`；机器在 dots 超时后接手时写 `fallback: "dots-timeout"`（切换模式后接手为 `mode-change`）。所有决定仍经同一个条件更新，先写入者生效。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/moderation-mode` | 仅 Lv3：`{mode, env, override, timeoutMs, updatedAt, updatedBy}` |
| POST | `/api/admin/moderation-mode` | 仅 Lv3：`{mode}`，取 `machine` / `dots` / `dots-review-only`；`null` 或 `"env"` 清除覆盖、回到环境变量。写审计 `moderation-mode`，立即生效 |
| * | `/api/dots/moderation/*` | 只接受 `Authorization: Bearer` 审核令牌，详见 [dots 审核 API](dots-moderation-api.md) |

其他 `/api/` 接口收到 `Authorization: Bearer` 一律 `403 token_forbidden`，不看 Cookie。

### 令牌权限与封面替换（v49）

v49 给 `moderation_tokens` 加 `scopes`（已有令牌默认 `moderation`），新增 `cover_history`。权限：`moderation`、`capture:read`（`GET /api/dots/captures/failed`）、`cover:write`（`PUT /api/dots/works/:task/:id/cover`）、`preview:write`（`PUT /api/dots/works/:task/:id/preview`），见 [dots 审核 API](dots-moderation-api.md)。

`GET /api/dots/captures/failed` 的筛选口径：`json_extract(moderation, '$.error') = 'capture_incomplete'` 或 `json_extract(captures, '$.first')` 为空；不看 `works.cover`。按 `id` keyset 分页（主键索引），`manualCover=all|exclude|only` 按是否已人工替换封面（文件名 `cover-*`）筛选。

封面替换只改 `works.cover`，文件名改为 `cover-<随机>.<ext>`，旧文件保留；`/media/<作品>/` 同时接受 `cover.<ext>` 和 `cover-<8–24 位小写字母数字>.<ext>`。改动触发目录修订号，未登录 bootstrap 与 catalog 下一次请求即重建。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/works/:task/:id/cover-history` | 仅 Lv3：`{cover, entries[]}`，最近 100 条 |
| POST | `/api/works/:task/:id/cover/rollback` | 仅 Lv3：`{historyId?}`，把封面指回该条记录之前的文件；省略时撤销最近一次变更。回滚本身也记一条，可再回滚 |

### dots 3D 预览（无迁移）

新权限 `preview:write`（`PUT /api/dots/works/:task/:id/preview`；请求体是 gzip `.sbox` 模型，或当前 dots 预览的 WebP 海报），见 [dots 审核 API](dots-moderation-api.md) 第 9 节。`scopes` 是文本列，不需要迁移；历史复用 `cover_history`，动作记为 `preview-replace` / `preview-rollback`，封面历史只看 `cover-*` 动作。

首次上传顺序为可用封面 → `.sbox` 模型 → 可选 WebP 海报。已有投稿封面可直接传模型；缺少封面时先用 `cover:write` 补齐（模型返回 `409 poster_required`），不能先传海报（返回 `409 preview_required`）。独立海报在后续更换模型时保留。

文件：`media/<作品>/preview-<stamp>.sbox`（可另有 `preview-<stamp>.webp` 海报）与清单 `preview-<stamp>.json`（`source: "dots"`、`version`、`sourceDigest`、`model`、`modelSha`、`poster`＝作品封面 `cover.<ext>` / `cover-*.<ext>` 或 `preview-<stamp>.webp`、`posterSha`），激活时把清单原子复制为 `preview.json`，由原有 `readWorkPreview` 读出 `previewMode: "model"`、`previewModel`、`previewPoster`。没有 `source: "dots"` 的 `preview.json`（运维烘焙）不会被覆盖或回滚。`/media/<作品>/` 新接受 `preview-<8–24 位小写字母数字>.sbox` 和 `.webp`。

`GET /api/dots/captures/failed` 新增可选 `category`（题目分类，`3d` / `modeling` / `三维建模` 是 `建模` 的别名），带上时每项加 `category`、`webgpu`、`webgpuSignals`（静态扫描作品文件）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/works/:task/:id/preview-history` | 仅 Lv3：`{current, entries[]}`，`current` 是当前 dots 清单名或 null，最近 100 条 |
| POST | `/api/works/:task/:id/preview/rollback` | 仅 Lv3：`{historyId?}`，指回该条记录之前的清单（为空则撤下预览）；省略时撤销最近一次变更；当前预览不是 dots 的返回 409 `preview_exists` |

### 作品声明、读取与截图替换（无迁移）

`scopes` 仍是文本。新增 `works:read`（`GET /api/dots/works/:task/:id`，安全声明，文件列表默认关，`?files=1` 才列路径）、`meta:write`（`PATCH /api/dots/works/:task/:id/meta`，完整声明字段，不含 `task`；默认不重送审，`resubmitModeration: true` 才在送审文本变化时重送；条件更新，冲突 409）、`captures:write`（`PUT /api/dots/works/:task/:id/captures/:slot`，`slot` 为 `first` 或 `mobile`，只收 JPEG，新文件名，只改 `captures` 的对应键）。不提供 dots 回滚，不清审核错误，不改封面。`/media/<作品>/` 同时接受 `first.jpg`、`mobile.jpg` 和 `first-<8–24 位>.jpg`、`mobile-<8–24 位>.jpg`。详见 [dots 审核 API](dots-moderation-api.md) 第 10–12 节。写操作另有 `DOTS_WRITES_PER_MIN`（默认 30）。

## 用量、官方价格与产物体量（v57，后端数据库）

所有用量、价格、汇率与产物统计均保存在平台 SQLite，不读取数据包的同名字段，不预置真实价格或汇率。

既有公开作品 DTO（`/api/catalog`、匿名及完整bootstrap/public works）不附 `usage` 或 `artifact`，保持577067e字段与顺序；新独立公开 `GET /api/works/metrics` 返回 `{usage:{[taskId]:{[workId]:Usage}},artifact:{[taskId]:{[workId]:Artifact}}}`，没有记录或不可见作品时省略键，空结果为两个空对象。`usage` 为 `{input?,cacheRead?,cacheWrite?,output?,reasoning?,requests?,durationSec?,source,paid?:{basis,amount?,currency?}}`；数字原样透传，未填为数据库 NULL/响应省略，显式 0 保留。source 为 api/harness/bill/log；paid.basis 为 api/subscription/credits/reseller，金额出现时必须带三位币种代码。公开数据不含录入人及时间。模型、档位、Harness 身份继续使用作品原有字段，支持前端按模型/配置/Harness/模型+Harness分组。

`artifact` 是后端统计模块输出（files/lines/bytes，可有 tokens/chars 等统计方法字段），由回填 CLI 写入 `work_artifacts`，不在目录请求中扫描源码。普通投稿与数据包作品共用这张表，公开可见性规则不变。抽组、ready、投票及揭晓响应均不附用量/产物；前端揭晓后按公开作品task/id查独立指标接口。

`GET /api/pricing` 公开返回 `{asOf,fxAsOf,fx,models}`；日期初始 null，fx/models 初始空对象。fx 记每一单位币种折合 CNY，CNY 隐含为1；models 按模型ID分组，条目为 `{since,currency,input,output,cacheRead?,cacheWrite?,url}`（每百万 token）。取 since<=asOf 的最新条目，缓存价缺省按输入价；无定价/无汇率不猜算。实付仅附注，不参与官方花费比较。

管理接口均沿用 adminOn 的 Cookie 与 dots-admin 双入口、读写权限复核及写限流：

| 方法 | 路径 | 权限及响应 |
|---|---|---|
| GET / PUT / DELETE | `/api/admin/works/:task/:id/usage` | 普通管理员及以上；PUT body 为公开usage对象，全量替换。GET/PUT 返回 `{task,id,usage}`，usage额外含createdBy/updatedBy（`{id,name}`或null）及ISO createdAt/updatedAt；无记录usage=null。DELETE返回ok |
| GET | `/api/admin/pricing` | 高级管理员；公开pricing字段加entries数组（含model及录入/修改人和时间），并含元信息updatedBy/updatedAt |
| PUT / DELETE | `/api/admin/pricing/models/:model/:since` | 高级管理员；模型必须已登记，since有效日期。PUT为currency/input/output/cacheRead?/cacheWrite?/url；必填基础单价与http(s)官方价格页，返回管理pricing；DELETE返回ok |
| PUT / DELETE | `/api/admin/pricing/meta` | 高级管理员；PUT body `{asOf,fxAsOf,fx}`全量替换，汇率为正有限数且有汇率时必须带日期；DELETE清空日期汇率、保留价格历史，返回ok |

错误：400 invalid_usage/invalid_price/invalid_pricing_meta；不可见或不存在作品404 not_found；未登录401，普通账号/非高级管理员越权403。所有价格必须人工提供，不会自动抓取或猜测官方价。


金额默认关闭：`config.usage.showCost`（`USAGE_SHOW_COST=1` 开启），`GET /api/pricing` 在关闭时**仅返回 `{showCost:false}`**，不下发日期/汇率/价格；开启时返回完整价格表并带showCost:true。公开usage.paid在关闭时只留basis。管理员接口仍显示完整价格与实付。前端关闭时仅展示token/耗时/请求/产物，不显示任何花费金额、倍数或花费图。

批量导入：`node scripts/usage-import.mjs --db <platform.db> --input <usage.json> [--dry-run|--apply] [--replace] [--admin-id <id>]`，默认只读预演，输入works[].uploadId匹配未删除站内作品ID。全量预检，有非法字段/不存在作品/冲突则整批不写；相同记录不改时间，覆盖差异须replace。可指定管理员或记录「系统导入」，不更改模型/Harness/作品内容。每件打印计划与实际写入状态，冲突/错误退出1。

产物统计落库：只读 `scripts/artifact-backfill.mjs`（usage-tools分支）输出JSON，再用 `node scripts/artifact-import.mjs --db <platform.db> --input <输出.json> [--dist <只读数据包>] [--dry-run|--apply]`。默认预演，全量检查后显式apply才写work_artifacts；同值不改时间。代码体量含tokens/tokenizer/approximate，文本体量含chars，算法定义见工具契约；不冒充o200k或计费token。公开读取不扫描文件，全部作品由该回填路径覆盖，缺原始文件只报缺失、不猜体量。


缓存与导入事务：HTTP及同进程usage/artifact/pricing写入使用独立TEMP展示修订，独立指标接口及时更新，既有目录/bootstrap不因进程内指标写入重建，且不会提前刷新v2发布快照、v3原子发布集合或guided拟合。外部CLI仍沿用PRAGMA data_version检测：实际导入后，公开目录与榜单缓存在下次请求时刷新，CLI会输出同样提示；这是保留的外部写库行为。usage-import整批预检、查重、upsert及审计处于同一事务，任何执行错误整批回滚；HTTP单件用量和审计也原子提交。产物校验严格互斥：代码必须files/lines/bytes/tokens/tokenizer=utf8-pretoken-4-v1/approximate=true；文本必须files/lines/bytes/chars，禁止混用。


独立指标缓存：每次构建各读一次usage/artifact全表成Map；按displayRevision（目录修订+指标修订）及受限规则修订独立失效，沿用createSharedJson的ETag/304和gzip/br。匿名/普通请求按公开目录可见集合（public,no-cache），高级管理员按其完整bootstrap可见集合（private,no-cache，含受限但公开展示作品）单独缓存；隐藏、未公开及对当前角色不可见作品均不输出，且无录入人/时间。请求携带登录会话时，压缩或304发送前复核权限。新接口沿用完整目录读取限流和分页参数拒绝规则；前端按task/id与原目录合并使用，原目录不加载指标。
