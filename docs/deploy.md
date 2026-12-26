# 站点与共享后端部署、回滚

本页记录部署布局和操作步骤，**不代表此刻的线上版本**。最近已记录的发布为 2026-10-01 Brisbane 最新四仓发布：后端功能基线 `23574fb`、Gallery `e23d9a5`、Show1 `72c7f10`、数据包 `ba442b61`（源码 `997676d`，20 题 / 182 件）、数据库 v25；本轮后端 pin / 文档收尾提交同步正式源码，完整运行 SHA 见 `.server-version` / 公网 bootstrap。详见 [HANDOFF](../HANDOFF.md) 和 [发布归档](archive/2026-10-01-latest-release-wsnxxxs.md)。静态站的文档后继提交不改变已发布产物。历史上曾有 `5650315` 只在 PR 中、未合并 main，却差点被后续部署覆盖；每次部署仍须先按下节核实现场，不能把记录或本地 main 当作线上版本。

后端正式目录 `/www/wwwroot/arenaofbias-server` 不是 Git 仓库，代码版本写在 `.server-version`。systemd 服务 `arenaofbias-server` 监听 `127.0.0.1:5273`（API/管理端）和 `127.0.0.1:5180`（作品沙盒内容）。Cookie、真实 IP、SMTP、截图和审核由服务器环境或 systemd drop-in 配置；最近一次审核接通记录为 `CAPTURE=1`、`CONTENT_MODERATION=1`，通过专用 SSH tunnel 使用第 6.1 节 relay，仍应在部署前重新确认。已记录每日 03:30 的 cron 运行 `/root/archive-backup.sh`，使用 restic 加密归档；证书续期由 `/root/.acme.sh` 的 cron 处理。不要把凭据、私钥或 drop-in 的实际密钥值写入本文或仓库。

后端密钥（`MODERATION_API_KEY`、`SMTP_PASS`、`TURNSTILE_SECRET_KEY`）只放在 root 持有的 `0600` 文件 `/root/.config/arenaofbias/server-secrets.env`，每行一个 `KEY=value`，由下面的 drop-in 注入。不要把密钥写进 drop-in 的 `Environment=`：那里的值任何本机用户都能用 `systemctl show` 读到。这个文件不带 `-` 前缀，缺失时服务直接启动失败，不会静默关掉审核、邮件或人机验证。改动后 `daemon-reload` 并重启服务才生效。

```ini
# /etc/systemd/system/arenaofbias-server.service.d/85-secrets.conf
[Service]
EnvironmentFile=/root/.config/arenaofbias/server-secrets.env
```

## 0. 现场版本与合并门禁

**在任何线上文件、服务、Nginx 或数据包改动之前**，从公网读取 `https://api.arenaofbias.icu/api/bootstrap` 的 `serverVersion`，与操作者本人上次部署时记录的完整 SHA 对比。若没有可靠的个人记录，或值不一致，立即停止并调查是谁部署了什么、该提交是否已合并 main、现场是否含 PR 独有补丁；先把现场状态和来源弄清楚，再制定新部署。不能用本页历史 SHA 或本地 `main` 猜测线上状态。

```bash
curl -fsS https://api.arenaofbias.icu/api/bootstrap \
  | node -e 'let s=""; process.stdin.on("data", x => s += x); process.stdin.on("end", () => console.log(JSON.parse(s).serverVersion))'
cat /www/wwwroot/arenaofbias-server/.server-version
```

两者也应一致；若 `SERVER_VERSION` 环境变量覆盖了版本文件，先查清来源。只部署**已经合并到上游 `main` 的提交**，即使 PR 已通过审阅也不够。选定目标完整 SHA 后，在对应仓库执行 `git fetch origin main` 和 `git merge-base --is-ancestor <目标SHA> origin/main`；返回非 0 就停止。若当前现场含未合并补丁，须先使其进入 main 或另行明确处理，不能用 main 归档直接盖过。

### 只从提交上线、漂移检查与部署记录

线上代码只能来自已推送的提交。正式后端和正式 Gallery 只部署已合并 `main` 的提交；管理员试运行站 `gallery-guided-trial` 可以部署已推送的非 `main` 分支提交。不能用工作区、`/root/aob-*` 暂存目录、手改文件或「只替换几个模块、保留现场其他补丁」的方式上线。服务器上不直接改源码，紧急修复也先在分支提交、推送，再按本页部署。源码一律用 `git -c core.autocrlf=false archive` 导出，避免 Windows 换行进入现场。

部署前后都在本机运行漂移检查（零依赖，只读，经 SSH 在服务器上用 Node 计算 git blob 哈希）。部署前 `--ref` 取该站上次部署的提交，部署后取本次目标提交；退出码 1 表示现场与该提交不一致，部署前出现就按上一段停止调查。不带路径时只列出该提交已有目录的直接子文件，避免把数据包文件算作漂移。

```bash
# 后端（在 arenaofbias-server 目录）
node scripts/live-drift.mjs --host arena --live /www/wwwroot/arenaofbias-server --ref <SHA> server scripts admin tools deploy package.json
# 正式 Gallery；试运行站把 --live 换成 /www/wwwroot/gallery-guided-trial/guided-trial
node scripts/live-drift.mjs --host arena --repo ../ArenaGalleri --prefix site/ --live /www/wwwroot/gallery --ref <SHA> \
  --exclude index.html,runtime-config.js,version.json,data.json,sandtable-bridge.js
```

「Only line endings differ」只是 CRLF 差异，内容相同；「Only in git」是该提交里还没部署的文件。部署完成后，在服务器向 `/root/deploy-log.tsv` 追加一行：UTC 时间、站点、仓库、完整 SHA、操作者 GitHub 用户名、任务目录。下一次部署前的 `--ref` 就取该站最后一行。

```bash
printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$site" "$repo" "$sha" "$operator" "$job" >> /root/deploy-log.tsv
```

## 线上路由与 Nginx

配置目录为 `/www/server/panel/vhost/nginx`，可执行文件为 `/www/server/nginx/sbin/nginx`。改配置时先备份对应 `.conf`，编辑后测试，通过才重载：

```bash
conf=/www/server/panel/vhost/nginx/gallery.arenaofbias.icu.conf  # 换成实际文件
cp -a "$conf" "$conf.bak-$(date -u +%Y%m%dT%H%M%SZ)"
# 编辑 $conf
/www/server/nginx/sbin/nginx -t && /www/server/nginx/sbin/nginx -s reload
```

| 配置文件 | 域名与用途 | 目标 |
| --- | --- | --- |
| `114.66.27.88.conf` | `114.66.27.88`、`arenaofbias.icu`、`www.arenaofbias.icu`，独立总入口 | `root /www/wwwroot/arenaofbias-home` |
| `game.arenaofbias.icu.conf` | Show1 / 偏见试验场 | `root /www/wwwroot/show1-dist` |
| `gallery.arenaofbias.icu.conf` | Gallery 静态站 | `root /www/wwwroot/gallery`，SPA 回退 `try_files $uri $uri/ /index.html` |
| `api.arenaofbias.icu.conf` | API 和管理端 | 代理 `127.0.0.1:5273` |
| `w.arenaofbias.icu.conf` | `*.w.arenaofbias.icu` 作品沙盒 | 代理 `127.0.0.1:5180` |

`api.arenaofbias.icu` 与 `w.arenaofbias.icu`（含 `*.w`）的 `/robots.txt` 由 Node 直接返回 `User-agent: *` / `Disallow: /`，Nginx 只需照常反代，不要另放静态 robots.txt 覆盖。作品外壳 `/v/<key>/` 带 `noindex` 和指向 Gallery 分享图的 Open Graph 标签，供 QQ/微信分享卡片读取。三个静态站的 robots.txt 与 sitemap.xml 在各自前端仓库。

`TRUST_PROXY=1` 只信任本机单层反代的转发 IP。API 代理应覆盖客户端传入的头，例如 `proxy_set_header X-Forwarded-For $remote_addr;`，并设置 `proxy_set_header X-Forwarded-Proto $scheme;`、`proxy_set_header Host $host;`；后端继续只监听环回。若前面还有 CDN/负载均衡，先核实 Nginx 的真实 IP 信任范围，不直接把多层头当作客户端 IP。部署本轮代码后，API 数据包静态入口不再提供 HTML/HTM；画廊静态站照常提供自己的作品页面，后端作品从独立内容源打开。

旧 `/www/wwwroot/arenaofbias` 目录和 PM2 的 `arena` 进程已经退役，不能再使用旧 Show1 `deploy:vps` 路径。画廊现用 JS/CSS/JSON/HTML `Cache-Control: no-cache`；图片和字体 `expires 1d`。旧画廊配置只匹配 JS/CSS/WebP/PNG/JPG/SVG/WOFF2 并设 `immutable`，`index.html` 从未设为 `immutable`；修改前的备份在同目录 `gallery.arenaofbias.icu.conf.bak-<时间戳>`。**不带内容哈希的文件不能设置 `immutable`**。画廊构建为全部主站模块与样式生成版本 URL，页面仅包含一个合并 Three.js 映射的 import map；须整体发布该次 HTML 和资产，才能绕开旧的无版本 URL 缓存。

API HTTPS `server` 块包含 `include /www/wwwroot/arenaofbias-server/deploy/nginx/upload-timeout.conf;`，将上传请求体的空闲等待设为24小时，取消默认60秒断开。该时间按相邻两次读取计算，不是上传总时长；`0` 不是关闭开关。更改后备份、`nginx -t`、reload，并验证暂停超过60秒后仍可继续发送。文件大小上限及其他站点的超时保持原配置。

### 公开作品浏览器验证与代理层

公开 `w/c` 内容可用 `private, no-cache, max-age=0, must-revalidate` 和 ETag 让浏览器每次确认当前公开门禁后复用相同字节；私看、草稿、正式盲测、考试及可信外壳仍 `no-store`。这不是共享 CDN 缓存，不允许将公开资源设置为不经门禁即可复用的强缓存。

作品域反代 `location /` 必须显式设置 `proxy_cache off;`：若继承全局 `proxy_cache`，Nginx 会抑制浏览器条件请求头，后端无法 304。2026-10-21 生产仅为 `/www/server/panel/vhost/nginx/w.arenaofbias.icu.conf` 的既有代理加了这一行，备份在 `/root/aob-content-cache-20261021/before/nginx/`，经语法测试及平滑重载后直连 HTTPS 条件请求可 304。

验收需分别比较本机后端、直连源站 HTTPS 与 CDN 公网，再用真实 iframe 浏览器确认请求携带 If-None-Match、网络响应为 304。仅见 ETag 或浏览器渲染成功不能算复用。当天实测 EdgeOne 公网仍返回 200，实际条件头未到源站；限定公开路径的回源头转发规则虽然命中，动态校验值仍为空，已按授权撤回，规则数恢复 0。未改变 CDN 时长或缓存权限，不能称公网缓存已修复。后续应先由 CDN 支持确认条件头的处理阶段，勿直接留下空头覆盖或为解决此问题放开私密内容缓存。

### API 压缩与缓存头（无需改 Nginx / EdgeOne）

后端用 `node:zlib` 自行压缩 1 KiB 以上的 JSON：请求接受 br 时用 br（质量 5），否则 gzip（级别 6），压缩放在 libuv 线程池中，不占事件循环。响应带 `Content-Encoding` 与 `Vary: Accept-Encoding`（与 CORS 的 `Vary: Origin` 合并）。Nginx 的 gzip 过滤器遇到已有 `Content-Encoding` 的响应直接跳过，`deploy/nginx/api-proxy.conf` 的 `gzip_comp_level 6` 保留给小响应和静态文件即可；EdgeOne 原样透传已压缩的回源。不要再给 API 打开 Nginx `gunzip` 或 EdgeOne「回源解压后再压缩」类选项。

`/api/catalog` 保持 `public, no-cache`，`/api/bootstrap` 未登录为 `private, no-cache`、登录为 `no-store`。两者都要求每次回源验证，EdgeOne 当前对 API 不缓存（`eo-cache-status: MISS`），无需新增规则。若以后要让 CDN 缓存 catalog，缓存键必须包含 `Accept-Encoding` 与 `Origin`，并且只对 `/api/catalog` 生效，绝不覆盖 bootstrap、session、activity 的缓存头。

上线后验收：

```bash
curl -sS -o /dev/null -D - -H 'Accept-Encoding: br' https://api.arenaofbias.icu/api/bootstrap | grep -i -E 'content-encoding|vary|etag|cache-control'
curl -fsS -H 'Accept-Encoding: gzip' --compressed 'https://api.arenaofbias.icu/api/bootstrap?lite=1' | grep -o '"serverVersion":"[^"]*"'
```

第一条应看到 `content-encoding: br`、`vary` 含 `Accept-Encoding`、`cache-control: private, no-cache` 和 ETag；带该 ETag 的 `If-None-Match` 请求返回 304。

## 公开读取与反爬配置

2026-09-30 已记录在四个正式 HTTPS vhost 安装并验收本节规则，详见 [gallery-protection-deploy 归档](archive/2026-09-30-gallery-protection-deploy-wsnxxxs.md)。提交配置文件本身不代表部署；后续操作仍先完成第 0 节现场核对，再备份 Nginx 主配置与四个 vhost。

1. 将 `deploy/nginx/read-zones.conf`、`read-server.conf` 放到正式服务目录；在 Nginx 主配置的 `http {}` 中、vhost include 之前加入 `include /www/wwwroot/arenaofbias-server/deploy/nginx/read-zones.conf;`，仅加载一次。
2. 在 Show1、Gallery、API、作品泛域名四个 `server {}` 中分别加入 `include /www/wwwroot/arenaofbias-server/deploy/nginx/read-server.conf;`。保留现有 root、proxy、缓存、TLS 和 SPA 路由。如果某个 location 已有 `limit_req` / `limit_conn`，server 层配置不会自动继承，须合并这些限制到该 location。已有 429 error_page 也需核对冲突。
3. Nginx 限制按真实 `$binary_remote_addr` 跨四个域名共享，GET/HEAD 都计数：资源持续 20 次/秒（突发 200），整表/榜单/`data.json` 持续 30 次/分钟（突发 15），HTML/目录页持续 60 次/分钟（突发 30），模型包/ZIP 持续 120 次/分钟（突发 40），最多 64 个并发读取。超限返回 JSON 429、`Retry-After: 30` 和两个正式前端的错误 CORS 许可。写入不占这些边缘读取额度。Nginx 漏桶与后端固定窗口独立生效，后端额度见 README。
4. 保持 API 和作品 Node 端口只监听环回，代理覆盖客户端 XFF。前置 CDN 时先配置只信任该 CDN 地址段的真实 IP，否则共享桶会误把所有用户视为一个 IP；不要信任任意来源的真实 IP 头。学校/公司共用 IP 也共享额度，现场正常双站浏览后按日志调节突发值及额度。
5. 执行 `/www/server/nginx/sbin/nginx -t`，通过才 reload。在独立探针 IP 小量验证 429 与 Retry-After；普通浏览核对两个前端首屏、Show1 榜单、画廊模型包/盲评双 iframe、管理员登录和模型下拉。不要对生产做高频压测。
6. 从 ArenaGalleri 仓库取 `deploy/nginx/gallery-private-files.conf`，安装到网页根目录之外（现用 `/www/server/nginx/conf/aob-protection/`），在 Gallery、API、作品的 HTTPS `server {}` 中分别 include。共享限流不会自动阻止内部构建说明等文件；三处都须核对来源标记、私有配置、build-info、posters 清单及 `.map` 返回 404。Gallery 差异发布还须移除旧内部文件，不能仅依靠 Nginx 隐藏。
7. 正式画廊源码现为 `wsnxxxs/ArenaGalleri`，仅包含 Gallery。旧 Pages 已关闭、gh-pages 与 Actions 缓存已清理，旧 `wsnxxxs/same-prompt-gallery` 已 private 且 archived；认证 API 已确认数据仓 private。新公开 CI 不取私有包、不发布或缓存产物。后续发布不要恢复旧公开副本；权限变更无法收回此前已经下载的内容。

API 域完整 `data.json` 仅供管理员获取，匿名请求返回 404，`.datapack-source.json` 不公开；这不影响后台登录页或两个前端的展示目录。画廊展示字段使用白名单，裁掉完整模型池、源码入口和内部收录字段；完整提示词继续显示和复制。Show1 的聚合与 Gallery 计分均由后台执行，已发布投票逻辑本次未改。限制可以提高批量抓取成本，公开展示内容仍可被低频或分布式读取。CORS、CSP、随机作品 URL 不能替代这些读取额度。

收录导出接口 `/api/curate/export/` 已退役，后端对该路径返回 404 并计入通用读取桶；`read-zones.conf` 里对应的豁免映射暂留，下次修改 Nginx 时再删。

回滚时恢复四个 vhost 和主配置备份，`nginx -t` 后 reload；仅调后端 `READ_*` 环境变量不会撤销 Nginx 限制。若仍保留私有文件防护，只移除共享限流 include；先确认所有旧内部文件已删除，再考虑撤下私有文件规则。关闭的 Pages 不自动恢复。此次数据 pin 更新不含数据库迁移，回退本轮代码/数据时应保留当前 v19 数据库与新写入，不恢复上一轮投票清零前的库。

## 共用题库发布

2026-09-30 已完成新版共用题库切入和 Gallery 版本切换发布，详见 `docs/archive/2026-09-30-shared-question-release-wsnxxxs.md`。Show1 通过既有 API 读取 20 道共用题与 5 道历史题，静态站无需重新构建；Gallery 需要同时更新消费 pin 和前端。不能把数据源发布或消费端本地构建称为正式上线。

数据包变体的来源字段不用于公开展示，`/api/prompts` 与 Gallery 仅输出版本 id、标签和原文。题库卡片只对有解答的题读取榜单，避免空题并发消耗共享读取额度。新增作品应声明实际使用的 promptVariant，不拆题或改作品 ID。

本次没有数据库迁移，完整回退应一起恢复旧后端 pin、数据版本和 Gallery，保留当前 v19 数据库与后续写入；Nginx、Show1 和审核配置保持。不可变数据版本按消费方显式 pin 管理，不自动追随数据仓文档提交产生的新产物。

## 静态站差异部署（Show1 / Gallery）

Show1 发布目录是 `/www/wwwroot/show1-dist`，Gallery 是 `/www/wwwroot/gallery`；对应的上一版目录为 `show1-dist.prev`、`gallery.prev`。另有 `/www/wwwroot/show1-dist-backups/` 保存 Show1 历史备份。先执行第 0 节门禁，再在**各自前端仓库**确认目标 SHA 已进入上游 main。不要从工作树或 PR 分支直接构建上线。

下面以 POSIX shell 为例；本机若用 PowerShell，`git archive` 也要用 `--output=<绝对路径>` 写二进制 tar，不能把二进制流经 PowerShell 管道重定向。`site` 取 `show1` 或 `gallery`，`sha` 和 SSH 目标由操作者填入；`work` 使用新的本机临时目录。目标提交的完整 SHA 应记录到个人部署日志。

```bash
set -euo pipefail
site=gallery                         # 或 show1
sha='FULL_SHA_ON_MAIN'
host='user@server'
work='/tmp/static-build-unique-name'
job=/root/static-deploy-$site-$sha
git fetch origin main
git merge-base --is-ancestor "$sha" origin/main
mkdir -p "$work/src" "$work/out"
git -c core.autocrlf=false archive --format=tar --output="$work/source.tar" "$sha"
tar -xf "$work/source.tar" -C "$work/src"
cd "$work/src"
npm ci
if [ "$site" = gallery ]; then
  GITHUB_SHA="$sha" API_BASE_URL=https://api.arenaofbias.icu/ npm run build
else
  npm run build
fi
cp -a dist/. "$work/out/"
if [ "$site" = gallery ]; then
  node --input-type=module - "$work/out" <<'NODE'
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2];
const { assets } = JSON.parse(readFileSync(join(root, 'version.json'), 'utf8'));
const html = readFileSync(join(root, 'index.html'), 'utf8');
const versions = [...html.matchAll(/[?&]v=([^"'&\s<>]+)/g)].map(match => decodeURIComponent(match[1]));
if (typeof assets !== 'string' || !assets || !versions.length || versions.some(version => version !== assets)) {
  throw new Error('version.json assets must match every index.html asset version');
}
NODE
fi
(cd "$work/out" && find . -type f -print0 | sort -z | xargs -0 sha256sum) > "$work/manifest.sha256"
scp "$work/manifest.sha256" "$host:/root/static-deploy-$site-$sha.manifest"
```

game 的 `npm run build` 自动读取已入库的 `.env.production`（`VITE_API_BASE_URL=https://api.arenaofbias.icu`），也可显式使用 `VITE_API_BASE_URL=https://api.arenaofbias.icu npm run build`。game 的 `/api` 反代用于兼容上线前已打开的旧页面；移除条件、验收与回滚见[第 9 节](#9-移除-game-api-反代)，满足条件并获用户明确同意前保留。

Gallery 的 `GITHUB_SHA` 必须是该次前端源码 SHA，`API_BASE_URL` 设为 `https://api.arenaofbias.icu/`；前端请求层会把根地址规范化为 `/api/` 目录。两站产物都在各自 `dist/`。Gallery 根目录的 `version.json` 内容为 `{"assets":"<资产版本>"}`，`assets` 由该次构建生成，必须与该次 `index.html` 中所有 `?v=` 一致，用于旧标签页加载失败后判断是否可以刷新恢复。上传之前检查入口文件和构建结果。完整 manifest **先**上传，必须包含 `version.json`，不能从目标文件清单中排除它，否则会被误判为过时文件。在服务器上对比当前正式目录，产生变化及缺失列表、过时文件列表：

```bash
set -euo pipefail
site=gallery                         # 与本机构建一致
sha='SAME_FULL_SHA'
live=/www/wwwroot/gallery            # Show1 改为 /www/wwwroot/show1-dist
job=/root/static-deploy-$site-$sha
mkdir -m 700 "$job"
mv "/root/static-deploy-$site-$sha.manifest" "$job/manifest.sha256"
sed -n 's/^[0-9a-f]\{64\}  \.\///p' "$job/manifest.sha256" | sort > "$job/target-files.txt"
if [ "$site" = gallery ]; then
  grep -Fx version.json "$job/target-files.txt"
fi
find "$live" -type f -printf '%P\n' | sort > "$job/live-files.txt"
comm -23 "$job/live-files.txt" "$job/target-files.txt" > "$job/deleted.txt"
while IFS= read -r line; do
  hash=${line%% *}
  rel=${line#*  ./}
  if [ ! -f "$live/$rel" ] || [ "$(sha256sum "$live/$rel" | cut -d' ' -f1)" != "$hash" ]; then
    printf '%s\n' "$rel"
  fi
done < "$job/manifest.sha256" > "$job/changed.txt"
wc -l "$job/changed.txt" "$job/deleted.txt"
```

人工核对清单后，将 `changed.txt` 传回本机；从**已构建产物**仅打包所列新增或变化文件，上传差异包。Gallery 的完整 manifest 包含 `version.json`，变化比较也按完整 manifest 执行，只有资产差异包排除它：先上传完整资产和 `index.html` 的差异包，最后单独上传 `version.json` 到暂存任务目录，即使标记哈希未变也单独上传，避免漏传。删除清单不打包，保留在服务器。以下命令在本机执行：

```bash
scp "$host:$job/changed.txt" "$work/changed.txt"
if [ "$site" = gallery ]; then
  sed '/^version\.json$/d' "$work/changed.txt" > "$work/asset-changed.txt"
else
  cp "$work/changed.txt" "$work/asset-changed.txt"
fi
(cd "$work/out" && tar -cf "$work/changed.tar" -T "$work/asset-changed.txt")
scp "$work/changed.tar" "$host:$job/changed.tar"
if [ "$site" = gallery ]; then
  scp "$work/out/version.json" "$host:$job/version.json"
fi
```

服务器上用普通复制生成 `.next`，不能用硬链接；所有删除只对 `.next` 执行。核对完整 SHA-256 manifest 和**精确文件集合**均通过后才切换，留下 `.prev` 供快速回滚。Gallery 必须先上线完整资产和 `index.html`，最后独立发布 `version.json`；提前发布新标记会让旧标签页刷新到半套新版。下面先在 `.next` 校验完整目标，再暂留正式站的旧标记（首次发布无旧标记时暂不放标记），切换目录后才原子替换新标记。标记暂存在同一文件系统的兄弟路径，避免跨文件系统移动变成复制。已有 `.prev` 时先移入相应历史备份目录，不能覆盖。以下命令在服务器上执行：

```bash
next="${live}.next"
prev="${live}.prev"
test ! -e "$next"
cp -a "$live" "$next"
tar -xf "$job/changed.tar" -C "$next"
while IFS= read -r rel; do
  case "$rel" in ''|/*|..|../*|*/../*) exit 1;; esac
  rm -f -- "$next/$rel"
done < "$job/deleted.txt"
if [ "$site" = gallery ]; then
  cp -p "$job/version.json" "$next/version.json"
fi
(cd "$next" && sha256sum -c "$job/manifest.sha256")
find "$next" -type f -printf '%P\n' | sort | cmp - "$job/target-files.txt"
if [ "$site" = gallery ]; then
  marker="${live}.version-$sha.json"
  test ! -e "$marker"
  cp -p "$next/version.json" "$marker"
  if [ -f "$live/version.json" ]; then
    cp -p "$live/version.json" "$next/version.json"
  else
    rm -f "$next/version.json"
  fi
fi
if [ -e "$prev" ]; then
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  if [ "$site" = show1 ]; then
    mkdir -p /www/wwwroot/show1-dist-backups
    mv "$prev" "/www/wwwroot/show1-dist-backups/show1-dist.prev-$stamp"
  else
    mv "$prev" "${prev}.bak-$stamp"
  fi
fi
mv "$live" "$prev"
mv "$next" "$live"
if [ "$site" = gallery ]; then
  mv -f "$marker" "$live/version.json"
  (cd "$live" && sha256sum -c "$job/manifest.sha256")
  find "$live" -type f -printf '%P\n' | sort | cmp - "$job/target-files.txt"
fi
```

切换后核对首页、JS/CSS/JSON 的响应与缓存头，并在桌面和窄屏检查关键页面。Gallery vhost 的 `/version.json` 必须返回 `Cache-Control: no-cache` 或 `no-store`，不能进入长缓存或 `immutable`；前置 CDN / 反代也不得缓存这个路径。本地已有文档与历史 vhost 样本中的 JSON `no-cache` 规则满足此要求，无需另加 location；这些记录不代表当前生产已验收，应在发布时核对实际响应。若为 `version.json` 确需新增 location，其中必须 include `security-headers.conf`，避免丢失安全头；本文不新增配置。Nginx 配置若需同步修改，按上节备份、`-t`、reload。

本地配置核对：`static-private-paths.conf`、`read-zones.conf` 和 ArenaGalleri 的 `gallery-private-files.conf` 均不阻止 `version.json`；它走普通资源限流 20 次/秒、突发 200，不加入 catalog 限流。

Gallery 发布验收增加以下请求（由获准发布的操作者执行）：

```bash
curl -I https://gallery.arenaofbias.icu/version.json
curl -fsS https://gallery.arenaofbias.icu/version.json
curl -fsS https://gallery.arenaofbias.icu/index.html
```

HEAD 应为 HTTP 200、包含 `no-cache`（或 `no-store`），无 `immutable`；GET 的 `assets` 必须与返回 HTML 的 `app.js?v=` 及其他全部资产版本一致。还须验证旧标签页的加载失败恢复提示和刷新后的关键页面，不能只凭构建或 HTTP 200 宣称交互通过。

若验收失败，先保留新目录作调查。Show1 沿用 `mv "$live" "${live}.failed-$sha"`、`mv "$prev" "$live"`。Gallery 回退 `gallery.prev` 时也先恢复完整资产和 `index.html`，最后恢复旧 `version.json`；复制到独立回滚暂存目录，不直接修改 `.prev`：

```bash
set -euo pipefail
rollback="${live}.rollback-next"
rollback_marker="${live}.rollback-version-$sha.json"
test ! -e "$rollback"
test ! -e "$rollback_marker"
test -f "$prev/version.json"
cp -a "$prev" "$rollback"
cp -p "$rollback/version.json" "$rollback_marker"
if [ -f "$live/version.json" ]; then
  cp -p "$live/version.json" "$rollback/version.json"
else
  rm -f "$rollback/version.json"
fi
mv "$live" "${live}.failed-$sha"
mv "$rollback" "$live"
mv -f "$rollback_marker" "$live/version.json"
```

若 `.prev` 来自尚无 `version.json` 的旧构建，上述 Gallery 回滚脚本会停止；须先确认该旧版不支持版本恢复，再使用整目录切换回退，不能伪造或沿用新版标记。回滚后重新核对标记与 HTML 版本和缓存头。不要在正式目录上直接解包或删除资产文件。此流程描述操作方法，本页修改本身不执行发布。

两站登录互通验收：在 game 登录后，打开 Gallery 应显示已登录；在 Gallery 登出后，切回 game 应显示未登录。DevTools 中新会话 Cookie 只出现在 `api.arenaofbias.icu`。首次上线后，原本在 game 上登录的用户需要重新登录一次；旧 game Cookie 自然过期，不需要清理。

## 1. 备份与检出

部署前确认 `df -h` 有足够空间，并记录旧版本、数据包指针和数据库版本。以下命令在服务器上以有权限的账号执行。备份目录只保存在服务器受限路径，不传到仓库。

```bash
set -euo pipefail
live=/www/wwwroot/arenaofbias-server
backup=/root/arenaofbias-predeploy-$(date -u +%Y%m%dT%H%M%SZ)
mkdir -m 700 "$backup"
cat "$live/.server-version" > "$backup/server-version"
readlink -f "$live/.datapack/current" > "$backup/datapack-current"
node -e 'const {DatabaseSync}=require("node:sqlite"); const db=new DatabaseSync(process.argv[1],{readOnly:true}); const target=process.argv[2].replaceAll("\u0027","\u0027\u0027"); db.exec("VACUUM INTO \u0027"+target+"\u0027"); db.close();' "$live/.data/platform.db" "$backup/platform.db"
tar -C "$live" --exclude='./.git' --exclude='./.data' --exclude='./.datapack' --exclude='./output' -czf "$backup/code.tar.gz" .
```

数据库先做一致性快照，代码另行打包。投稿文件、媒体和题目参考图由每日 restic 归档保存；若本次变更会改动它们，另做同步文件备份。当前仓库的 `scripts/archive-backup.sh` 已先 `VACUUM INTO`，再把 `works`、`media`、已存在的 `references`、数据包和快照交给 restic。参考图存于 `DATA_DIR/references`，与数据库 `reference_uploads` 一起备份和恢复；部署新脚本时按第 5 节同步 `/root/archive-backup.sh`。恢复较早数据库时，多出的作品目录会在服务启动时移至 `.data/orphans`。

在服务器克隆到临时目录、检出明确的目标 SHA 并运行门禁：

```bash
target_sha='FULL_SHA_ON_MAIN'
stage=/root/arenaofbias-deploy-$target_sha
git clone https://github.com/kme7kme7-prog/arenaofbias-server.git "$stage"
git -C "$stage" fetch origin main
git -C "$stage" merge-base --is-ancestor "$target_sha" origin/main
git -C "$stage" checkout --detach "$target_sha"
(cd "$stage" && npm run check && npm test)
old_sha=$(cat "$backup/server-version")
git -C "$stage" cat-file -e "$old_sha^{commit}"
git -C "$stage" diff --name-status --diff-filter=DR "$old_sha" "$target_sha"
```

最后一条命令列出被删除或改名的旧文件。若有输出，先逐项确认、记录并安排清理；直接 tar 覆盖不会移除旧文件。确认清单为空或已完成处理后才覆盖。`.server-version` 在覆盖完成并确认代码 SHA 后写入：

```bash
tar -C "$stage" --exclude='./.git' --exclude='./.data' --exclude='./.datapack' --exclude='./.server-version' --exclude='./output' -cf - . | tar -C "$live" -xf -
printf '%s\n' "$target_sha" > "$live/.server-version"
```

## 2. 数据包

优先从数据仓的不可变发布包安装。`datapack.json.commit` 须为本次目标产物 SHA；安装完成后先检查目录，再激活。

**生产现状（2026-11-29 核对）：** 生产 `.datapack/current` 自 10-13 起一直是本地构建包（`*-local`）。其中 998 个文本文件是 CRLF 换行，数据仓和 CI 正式包是 LF。作品指纹按入口文件的原始字节计算（`server/catalog.mjs`），换成正式包会改变 338 件策展作品的指纹，影响对局、资格票和票数归属。换行以哪边为准定下来之前，不要对生产执行 `fetch:datapack`、`activate:datapack` 或 `scripts/datapack-sync.sh`。模型登记继续用本地覆盖包，并把同样的登记补进数据仓 main。

```bash
cd "$live"
npm run fetch:datapack
npm run activate:datapack
```

服务器从 GitHub 下载约 150 MB 数据包可能卡住，本机上传也只有约 20 KB/s。此时在本机用**两个已安装版本目录**生成仅含变化文件、删除清单、旧树与目标树 SHA-256 的差异包；先在本机试应用一次。示例路径须改为实际绝对路径，目标目录不能已存在：

```bash
node scripts/datapack-delta.mjs create <旧版本目录> <新版本目录> <差异包.gz>
node scripts/datapack-delta.mjs apply <旧版本目录> <差异包.gz> <本机临时目标目录>
node scripts/datapack-delta.mjs verify <本机临时目标目录> <差异包.gz>
```

把差异包传至服务器后，使用服务器已安装的旧版本重建新版本。不要在当前链接指向的目录上原地覆盖。应用命令在完整目录树校验失败时删除暂存目录并拒绝生成目标版本；激活前再校验一次。

```bash
old_pack=$(cat "$backup/datapack-current")
new_pack="$live/.datapack/versions/$(node -p "require('$live/datapack.json').commit")"
delta=/root/<差异包.gz>
node "$live/scripts/datapack-delta.mjs" apply "$old_pack" "$delta" "$new_pack"
node "$live/scripts/datapack-delta.mjs" verify "$new_pack" "$delta"
(cd "$live" && npm run activate:datapack)
```

若目标目录已有半成品，先调查来源；差异脚本会拒绝覆盖。传输或文件被篡改时校验失败，不能激活。以后定期运行 `npm run prune:datapack` 预览，再按需运行 `npm run prune:datapack -- --apply`；它会保留当前、pin 和仍被对局引用的版本。

## 3. 重启和验收

```bash
systemctl daemon-reload
systemctl restart arenaofbias-server
systemctl status arenaofbias-server --no-pager
journalctl -u arenaofbias-server -n 100 --no-pager
curl -fsS http://127.0.0.1:5273/api/bootstrap
```

检查 JSON 的 `serverVersion` 等于目标代码 SHA，`datapack` 等于目标产物 SHA，并核对 `catalogDigest`、作品数和关键登录/榜单接口。代码部署目录没有 `.git`，所以 `.server-version` 是 `serverVersion` 的依据。但生产 drop-in `zz-fixed-content-origin.conf` 里另有 `SERVER_VERSION`，它会覆盖版本文件；部署时先备份该文件，只把这一行改成目标完整 SHA，再执行上面的 `daemon-reload` 和重启。若从旧会话 Cookie 升级到 `COOKIE_SECURE=1` 下的 `__Host-sp_session`，会让现有用户登出一次。若本轮含数据库迁移，重启时自动执行追加迁移，部署前须另核对迁移版本；数据库不能靠切回旧代码自动降级。

题目参考图首次发布追加 v39：在生产一致性快照的独立副本上运行目标代码的 `openDatabase`，确认 `user_version=39`、`foreign_key_check` 无行、`integrity_check=ok`，并逐表核对所有旧列和旧行。v1–v38 不改；v39 只新增 `questions.reference_credit`、`reference_uploads` 及索引。正式切换前停服后再保存数据库快照，避免把演练后新增的业务写入漏掉。参考图需人工审核，未接入自动图片内容审核，图片校验不做完整像素解码。

查询优化 v53 只在迁移末尾追加四个幂等索引：有效 arena 票的 `created_at`、投票 `user_id/task_id`、可清理对局的 `expires_at`，以及审计 `action/id`。不改历史迁移、表列、业务行、排名或权限规则。发布前在最新一致副本验证 52→53、全部旧行哈希、quick/integrity check 与外键，并验证旧代码可重开 v53；正式切换仍需最新备份。回退代码保留 v53 与当前业务库，不用演练或部署前的旧库覆盖后续投票。

引导式盲评测试版 v54 只新建 `guided_matches`、`guided_trial_votes` 及一个索引，不改旧表、旧行。发布前同样在最新一致副本上验证 53→54、旧行哈希、integrity check 与外键，并确认旧代码可重开 v54。测试页是另一份 `GUIDED_VOTING=1` 构建，放在正式画廊的单独目录，不替换正式画廊。

投稿模型预览不需要数据库迁移，但必须另安装已经审阅的运行媒体，步骤见 [投稿预览安装](upload-preview-adaptations.md)。每件先核对运行库记录所指入口 HTML 的 SHA-256 等于 `preview.json.sourceDigest`，再安装清单与模型 / 海报，保持原作字节不变；不安装临时 `extract/`。发布后核对 API 预览字段及实际媒体 GET / HEAD、权限和文件 SHA；只更新源码不会自动带上这些生成物。显式 `PENDING_PER_USER` 会覆盖新的默认 8，发布前核对服务环境中的额度值。

## 4. 回滚

先停止服务，把当前 `.data/platform.db` 和现有代码另存以便调查。恢复备份的代码和数据库，恢复旧数据包链接，确认 `.server-version`，再启动服务。若新版本已经产生业务写入，恢复旧数据库会丢弃这段时间的写入；应先决定是否做人工数据恢复。跨数据库版本回滚必须使用兼容旧代码的备份。

```bash
systemctl stop arenaofbias-server
tar -C "$live" -xzf "$backup/code.tar.gz"
cp "$backup/platform.db" "$live/.data/platform.db"
ln -sfn "$(cat "$backup/datapack-current")" "$live/.datapack/current"
cp "$backup/server-version" "$live/.server-version"
systemctl start arenaofbias-server
systemctl status arenaofbias-server --no-pager
curl -fsS http://127.0.0.1:5273/api/bootstrap
```

若新版本删除或改名了旧代码文件，回滚前按第 1 节记录的清单恢复或清理；tar 解包也不会自动删除新增文件。`.data/works`、`.data/media` 与 `.data/references` 不随代码覆盖，必要时从同一数据库备份对应的 restic 快照恢复。

## 5. 运维文件

仓库更新归档脚本后，安装到 cron 现用位置并检查权限。它使用 `/root/.archive-restic-password` 和现有 restic 仓库，部署不应重写密钥。

```bash
install -m 700 "$live/scripts/archive-backup.sh" /root/archive-backup.sh
```

Turnstile 是否启用以部署时环境和 `/api/auth/turnstile` 为准，不使用 2026-09-29 的旧状态推断。官方测试密钥做过 `siteverify` 连通性验证：返回 `success: true`，约 0.7 秒；这只证明测试链路，当次真实密钥配置与端到端注册流程仍须另验。启用时使用受限的 systemd drop-in；下列值仅是占位符，不记录真实密钥：

```ini
# /etc/systemd/system/arenaofbias-server.service.d/turnstile.conf
[Service]
Environment="TURNSTILE_SITE_KEY=<site-key>"
# TURNSTILE_SECRET_KEY 写入 server-secrets.env（见本文开头），不写在这里。
```

写入后执行 `systemctl daemon-reload`、重启服务，并通过 `/api/auth/turnstile` 核对站点密钥。SMTP 仍由现有 `smtp.conf` 提供，其中的 `SMTP_PASS` 同样在 `server-secrets.env`。

## 媒体 CDN 双写（COS，Phase B）

投稿媒体镜像由 `server/cos-dual-write.mjs` 异步 `PutObject` 到私有桶，但默认关闭。只有实际建成每次读取均核验当前权限的 CDN 链路后，运维才可在进程环境设置 `COS_MEDIA_ACCESS_CONTROLLED=1`；配置密钥或命中文件名白名单不表示允许公开。该开关本身不建立云端鉴权。未显式启用、缺少凭据或队列超限都只跳过镜像并记日志，不改变本地上传或截图成功结果。不新增 npm 依赖；本功能不改表结构。

动态 `/media/`（含投稿模型、截图与题目参考图）必须走 `https://api.arenaofbias.icu` 当前权限检查。API HTTPS server 使用 `deploy/nginx/protected-media.conf` 替换旧 `/media/` 无条件 CDN 301，包含 `api-proxy.conf` 关闭继承缓存并保留条件请求。公开媒体与参考图使用 `private, no-cache, max-age=0, must-revalidate` 和 ETag，每次 GET/HEAD/304 前重新验权；私密读取为 `no-store`、无 ETag，异步文件打开后发送前重核当前会话及可见性。客户端可附稳定 `access=20261026` 避开已缓存的旧 301，这不是授权参数。本服务不拼绝对媒体 URL，也不读取 `MEDIA_CDN_BASE_URL`；Gallery 此开关只影响静态 `assets/scenes/`，不改 API `/media/`（见 [api-contract.md](api-contract.md) 1.2）。

既有 COS 对象与 EdgeOne 缓存不会因代码更新而收回。用户在 API 和前端安全路径上线后执行：拒绝 COS `media/*` 匿名读取、阻断 CDN `/media/` 路径并清理旧缓存，保留静态 `assets/scenes/`。当前方案不启用 `COS_MEDIA_ACCESS_CONTROLLED`。只有云端匿名 GET/HEAD 已拒绝、API 公开媒体 200/304、撤下或未授权媒体 404、静态场景仍可读均验收后，才能认定存量直链已关闭；实际执行状态以本轮发布 receipt 为准。

对象键沿用运维 Phase A 已经写入桶 `agi-1419403229` 的前缀，没有开头的 `/`，也不含 `?v=`。Put 主机是 `https://<COS_BUCKET>.cos.<COS_REGION>.myqcloud.com`。Phase A（2026-10-25，源站 coscli 直推，线上文件未删）的清单：

| 源路径 | COS 键前缀 | 对象数 | 体积 |
| --- | --- | ---: | --- |
| `.data/media/**/*.jpg` | `media/` | 11664 | 755.78 MB |
| `.data/media/**/preview.sbox` | `media/` | 291 | 301.24 MB |
| `gallery/assets/scenes/**/*.sbox` | `assets/scenes/` | 170 | 157.49 MB |

合计 12125 个对象，约 1.21 GB；这是 Phase A 历史清单。画廊场景的键是 `assets/scenes/…`，不是 `gallery/assets/scenes/…`。本服务不写 `assets/scenes/`。只有满足上面的启用条件后，镜像才为之后新落盘、命中文件名白名单的投稿媒体追加 `media/` 键；文件名和键不承诺公开权限。磁盘 `DATA_DIR/media/up-duj5bt74/first.jpg` 对应键 `media/up-duj5bt74/first.jpg`。

Phase A 的 jpg 是当时 `.data/media` 下的全部 `*.jpg`；`preview.sbox` 只包含路径以 `preview.sbox` 结尾的对象，不含 `preview-<stamp>.sbox`，也不含 webp / png。本服务新写入只双写 `/media/<workId>/` 实际放行的文件名。`*-late.jpg`、`preview.json`、`history/` 即使曾作为 jpg 进过桶，之后也不再上传。

只使用下面这些变量名。凭据配置由进程环境优先、缺项从文件补齐；两个文件不合并：先看 `/root/.config/arenaofbias/cos.env`，没有再看安装目录里的相对路径 `cos.env`（已在 `.gitignore`，不要提交）。启用开关只认进程环境，不由模块自行读取该文件来授权；systemd 的 `EnvironmentFile` 注入仍属于进程环境。

| 变量 | 说明 |
| --- | --- |
| `COS_MEDIA_ACCESS_CONTROLLED` | 默认关闭。仅进程环境精确为 `1` 时允许镜像，且须先建成每次读取均验权的 CDN；当前 API 读取方案保持不设置。 |
| `COS_BUCKET` | `agi-1419403229`。缺失或格式不对则跳过双写。 |
| `COS_REGION` | `ap-shanghai`。文件和环境都没写时按 `ap-shanghai`。 |
| `COS_SECRET_ID` | 腾讯云 SecretId。日志不打印。缺失则跳过双写。 |
| `COS_SECRET_KEY` | 腾讯云 SecretKey。日志不打印。缺失则跳过双写。 |
| `MEDIA_CDN_BASE_URL` | 仅 Gallery 静态 `assets/scenes/` 的读切换，本进程不读；空或不设置保持画廊同源。动态 `/media/` 始终走 API。 |

密钥放在 root 持有的 `0600` 文件里，由 systemd 注入。行首的 `-` 表示文件还不存在时服务照常启动，此时双写跳过并警告，不会把 API 停掉：

```ini
# /etc/systemd/system/arenaofbias-server.service.d/cos-dual-write.conf
[Service]
EnvironmentFile=-/root/.config/arenaofbias/cos.env
```

```
# /root/.config/arenaofbias/cos.env
COS_BUCKET=agi-1419403229
COS_REGION=ap-shanghai
COS_SECRET_ID=<secret-id>
COS_SECRET_KEY=<secret-key>
```

本地没有这份绝对路径时，把同样的 `cos.env` 放在安装目录即可。改完执行 `systemctl daemon-reload` 并重启 `arenaofbias-server`。

停用镜像：移除 `COS_MEDIA_ACCESS_CONTROLLED` 或设为 `0` 后重启；也可撤销镜像凭据。若回退到不识别此开关的旧代码，必须同时撤销 COS 密钥或保留安全开关修复，避免重新自动镜像。修改 drop-in 后执行 `daemon-reload`。新文件只留在源站，既有对象仍须按云端方案关闭匿名读取与清缓存；不要把 API `/media/` 回退为公开 CDN 直跳。

写入点：投稿封面、截图服务生成的 `first.jpg` / `mobile.jpg`（不含 `outputDir` 私有重截图，也不含 `*-late.jpg`）、`cover:write`、`captures:write`、dots 预览的 `.sbox` / `.webp`。封面或预览回滚只改指针，不重新上传。运行中与待发任务合计最多 64 件、64 MiB，单次 PUT 尝试含连接、上传和响应正文最长 20 秒；每对象最多 4 次尝试，退避 0.5s、2s、8s，重启不重放队列。成功日志 `COS dual-write ok <key> <bytes>B`，耗尽后 `COS dual-write failed <key> after 4 attempts:`；默认停用日志为 `COS dual-write disabled:`，启用后缺密钥为 `COS dual-write skipped:`，每进程只警告一次。源站文件保留，需要时另行同步。

Phase A 抽测（2026-10-25 16:45 UTC+8）曾返回 200，仅为历史键和字节证据，不代表当前应继续匿名可读，也不是本轮已关闭直链的证据：

| URL | HTTP | 字节 | 对照 |
| --- | ---: | ---: | --- |
| `https://media.arenaofbias.icu/media/up-duj5bt74/first.jpg` | 200 | 338225 | image/jpeg |
| `https://media.arenaofbias.icu/media/up-duj5bt74/preview.sbox` | 200 | 4181873 | application/octet-stream |
| `https://media.arenaofbias.icu/assets/scenes/show1-005/claude-opus-5.5-max.sbox` | 200 | 831817 | application/octet-stream |
| `https://api.arenaofbias.icu/media/up-duj5bt74/first.jpg` | 200 | 338225 | 与 CDN 上的 first.jpg 同大小 |

当前方案从 API 读取动态媒体，CDN `/media/` 在用户完成云配置后应拒绝匿名 GET/HEAD；保留公开静态 `assets/scenes/`。未来若另建每次读取都验权的 CDN，须分别验证公开、撤下、私密、会话撤销与条件请求，不能以单个对象 200 作为启用镜像的依据。本服务不把对象设为 public-read，云策略和 CDN 仍须独立保证权限。

### 题面参考图双写与 api `/media/` 例外（方案 A，2026-10-30）

现状（site-ops 记录）：api vhost `/www/server/panel/vhost/nginx/api.arenaofbias.icu.conf` 里的 `location ^~ /media/ { return 301 https://media.arenaofbias.icu$request_uri; }` 对全部 `/media/**` 无条件跳 CDN（10-25 22:31 上线，10-26 15:30 被 `aob-performance-20261026` 的 `proxy` 步骤盖回反代，10-27 20:35 恢复 301 并给该发布脚本加护栏）。Gallery 也把 `media/` 全部拼到 CDN。草稿和待审题的参考图不在桶里，因此经 CDN 为 404。

代码（本节对应 PR）：同一门控 `COS_MEDIA_ACCESS_CONTROLLED=1`、同一队列与重试，不新增变量。

| 事件 | COS |
| --- | --- |
| 上传参考图（未绑定草稿）、新建题目、重新提交（都是 pending） | 不写 |
| 审核通过（approved/legacy 才算公开） | Put 该题当前全部参考图，键 = src：`media/references/<r-id>.<ext>`；数据包题为 `media/pack-references/<taskId>/<name>`（键里是原始名，URL 再编码），文件取当前数据包快照 |
| 公开题编辑换图 | 新图 Put，换下的旧图 DeleteObject + 单 URL 刷新 |
| 公开题被拒、删除 | 上传图按已知键 DeleteObject；数据包题 List `media/pack-references/<taskId>/` 后逐个删除；随后只对删掉的对象发 `PurgeUrlsCache` |

CDN 只用 `PurgeUrlsCache`（每次最多 100 条），不做目录或全站刷新；失败只写日志，不影响题目操作。`COS_DELETE_ON_REMOVE=0` 关删除，`MEDIA_CDN_PURGE_HOST=off` 关刷新，与作品一致。新数据包里新增的公开包题不会自动补传，仍由运维发包时补传。存量公开参考图（12 题 37 张）已于 10-28 18:47–18:51 由运维补传，草稿 `r-4e0532a1…` 未上传。

nginx 例外（运维执行，研发不改线上）：

1. 位置：上面那个 vhost 的 443 `server {}`，现有 `location ^~ /media/` 301 块所在处。若同一文件里还有 80 或其它 `server` 块也写了 `/media/` 301，是否同改需运维确认。
2. 内容：仓库 `deploy/nginx/reference-media.conf`，两个 `location ^~ /media/references/`、`location ^~ /media/pack-references/` 反代 `127.0.0.1:5273` 并 include `api-proxy.conf`。在该 server 块中加一行 `include /www/wwwroot/arenaofbias-server/deploy/nginx/reference-media.conf;`。线上仓库实际路径与 `api-proxy.conf` 的 include 路径需运维确认，不一致就把两个 location 直接贴进 vhost。现有 `/media/` 301 块不改，`/media/up-*` 等其余路径继续 301。
3. 优先级：nginx 先选最长匹配前缀，`^~` 命中后不再看正则。两个新块前缀比 `/media/` 长，所以写在 301 块之前或之后都行。不要写成不带 `^~` 的普通前缀，否则宝塔默认的 `location ~ .*\.(gif|jpg|jpeg|png|bmp|swf)$` 一类正则块会抢走图片请求；也不要用 `~` 正则版本替代。
4. 备份与生效：

```bash
TS=$(date +%Y%m%d-%H%M%S); V=/www/server/panel/vhost/nginx/api.arenaofbias.icu.conf
mkdir -p /root/backup-api-reference-media-$TS && cp -a "$V" /root/backup-api-reference-media-$TS/
cp -a "$V" "$V.bak-reference-media-$TS"
# 编辑 $V：在 443 server 块里加 include 行
/www/server/nginx/sbin/nginx -t && /www/server/nginx/sbin/nginx -s reload
```

5. 回滚：`cp -a /root/backup-api-reference-media-$TS/api.arenaofbias.icu.conf "$V"`，再 `nginx -t && nginx -s reload`，即回到全部 301。代码不必回退：回滚后公开题照样能从 CDN 读，只是待审题的参考图又会 404。
6. 防覆盖：
   - `/root/aob-performance-20261026/` 的 `release/payload/nginx/api.conf`、`api.arenaofbias.icu.conf.candidate`、`nginx-candidate/api.arenaofbias.icu.conf` 要同步加入这行 include（或两个块），否则再跑 `release-apply.py proxy` 会把例外抹掉。
   - 该脚本的护栏要求 `/media/` 块必须含 `return 301` 且禁止 `proxy_pass`。护栏是否会把 `/media/references/` 块也当成 `/media/` 块、从而拒绝写入或误判，需运维确认。确认后把护栏改成只检查精确的 `location ^~ /media/ {`，并在 `DO-NOT-OVERWRITE-MEDIA-301.txt` 里写明这两个例外要保留。
   - 宝塔：这个 vhost 由面板管理。在面板里保存站点配置、改 SSL、加反代或伪静态时，是否会重写或保留手写的 include 行，需运维确认。改完后在宝塔里不要再点该站点的「配置文件」保存旧内容；每次改面板后 `grep reference-media "$V"` 复查。
7. 冒烟（`<pub>` 取匿名 `/api/bootstrap` 里已公开题的 `references[].src`，`<pending>` 取一张待审题参考图）：

| 请求 | 期望 |
| --- | --- |
| `curl -sSI https://media.arenaofbias.icu/<pub>` | 200 |
| `curl -sSI https://api.arenaofbias.icu/<pub>` | 200（不再 301），`Cache-Control: private, no-cache…` |
| `curl -sSI https://api.arenaofbias.icu/<pending>`（匿名） | 404（不是 301） |
| 同上带作者或管理员 Cookie | 200，`Cache-Control: no-store` |
| `curl -sSI https://media.arenaofbias.icu/<pending>` | 404（桶里没有） |
| `curl -sSI https://api.arenaofbias.icu/media/<任一 up-* 作品文件>` | 仍 301 → media 同路径 |
| `curl -sSI https://api.arenaofbias.icu/api/bootstrap` | 200 |
| 新题审核通过后 journal | `COS dual-write ok media/references/r-…`；拒绝或删除后 `COS purge references: deleted n/n` 与 `CDN purge ok` |

EdgeOne 和浏览器可能缓存了旧的 301（301 是永久重定向）。是否需要对这两个前缀在 EO 刷新 api 主机缓存，需运维确认；刷新时只按单个 URL 刷，不做目录或全站刷新。Gallery 目前仍把所有 `media/references/` 拼到 CDN，所以作者在 Gallery 里看自己待审题的参考图仍会 404（与现状一致，不是本次回归）；直接访问 api 主机的页面（如后台，是否全部走相对路径需确认）可正常显示。要彻底修好 Gallery 需另改前端：非公开题的参考图不走 CDN。

## 6. 自动内容审查（DeepSeek V4.1 Flash）

实际运行状态以 HANDOFF 最新部署记录为准。首次启用时，按本文版本门禁与备份流程先发布配套后端（启动追加 v19），再发布前端。密钥只放受限服务器环境文件，不写入仓库、前端构建变量或验收日志：

```ini
# /etc/systemd/system/arenaofbias-server.service.d/moderation.conf
[Service]
Environment="CONTENT_MODERATION=1"
Environment="CAPTURE=1"
Environment="MODERATION_BASE_URL=https://api.modelarts-maas.com/openai/v1"
Environment="MODERATION_MODEL=deepseek-v4.1-flash-1214"
Environment="MODERATION_REASONING_EFFORT=low"
Environment="MODERATION_BUDGET_YUAN=100"
# 可选：MODERATION_CONCURRENCY（默认 2）、MODERATION_PRICE_INPUT / MODERATION_PRICE_OUTPUT（默认 2 / 8 元每百万 token）。
# MODERATION_API_KEY 写入 server-secrets.env（见本文开头），不写在这里；不再读取 OPENAI_API_KEY。
```

调用华为云 MaaS 的 OpenAI 兼容接口 `POST https://api.modelarts-maas.com/openai/v1/chat/completions`（该地址没有 `/responses`）。`deepseek-v4.1-flash-1214` 支持图片输入和 `json_schema` 输出；思考强度 `reasoning_effort=low`，`max_tokens=8000`。接口限流为每秒 4 次。正式服务器能直连 `api.modelarts-maas.com` 时不需要 6.1 的 relay 与 SSH tunnel；从 relay 切回直连时，把 moderation.conf 的 `MODERATION_BASE_URL` 改回上面的地址，并在 `server-secrets.env` 换上对应密钥，daemon-reload 后重启。

费用上限 `MODERATION_BUDGET_YUAN` 是累计值，不按月清零。已用金额存在 `moderation_spend` 表，按 `MODERATION_BASE_URL` 分别累计，单位为百万分之一元。每次请求（含重试）前先按最坏情况预扣，返回后按实际 token 结算；超时、断线、被安全过滤拦截或响应没有 usage 时保留预扣。单价固定按高峰价、不计缓存折扣，所以记账不低于账单，停用时实际花费通常还没到上限。剩余额度放不下一次最坏情况时不再调用模型，结果记 `api_budget_exhausted` 转人工，日志写「自动审核费用已达上限」。继续使用就调高该值并重启，已用金额接着累计。上限只管本服务的调用，同一密钥在别处的消费不计入。查看已用金额：

```bash
node -e 'const {DatabaseSync}=require("node:sqlite");console.log(new DatabaseSync("/www/wwwroot/arenaofbias-server/.data/platform.db",{readOnly:true}).prepare("SELECT provider, micro_yuan/1e6 AS yuan FROM moderation_spend").all())'
```

生产启用截图和自动审核时，必须安装能被后端进程 `import('playwright')` 解析的 Playwright 及 Chrome，并保证服务账号可以启动浏览器；只在其他前端目录安装 Playwright 不保证后端可用。本服务不新增 npm 依赖声明，截图所需组件作为部署环境单独准备。`CAPTURE_BROWSER` 默认 `chrome`，对应本机 Chrome；所装 Playwright 必须支持 `routeWebSocket`。启动会实际探测导入和浏览器启动，并打印一次「自动截图可用」「自动截图不可用」或「自动截图已关闭」。

浏览器启动失败后 `site.capture=false`，冷却五分钟后的下一件作品再尝试启动，恢复成功后变回 true；单个视口截图失败会用新 context 重试一次，两档仍需齐备才能送审。`CAPTURE=0` 始终关闭截图。配置后 daemon-reload 并重启，在 bootstrap 同时核对 `site.capture`、`site.contentModeration` 和 `site.autoModeration`：后者只有审核开启、密钥已配置且截图当前可用时才为 true。审核开启但自动能力为 false 时，新作品转人工，前端应提示「管理员检查内容」。

`newContext` 没有 Playwright 自带超时。单件截图另有总时长和分步上限，超时后这一件按失败结束（该视口仍重试一次；材料不齐则审核记 `capture_incomplete` 并转人工），关闭 context 与 page，截图队列和审核队列都继续下一件。这些调用无响应，或浏览器连接断开时，平台丢弃当前连接，下一件重新连接；配置了 `CAPTURE_ENDPOINT_FILE` 时会重新读取端点。这种丢弃不进入五分钟冷却。`0`、空值和非法值都退回默认值，不能把上限关掉。加载后 3.5 秒和延迟截图前 8.5 秒是固定等待，不是这些上限。路由安装、鼠标操作和页面文字还有内部上限（15 秒、10 秒、45 秒），同样受单件总时长约束。

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `CAPTURE_TASK_TIMEOUT_MS` | `180000` | 单件截图总时长，约 3 分钟 |
| `CAPTURE_NEW_CONTEXT_TIMEOUT_MS` | `45000` | `browser.newContext` |
| `CAPTURE_NEW_PAGE_TIMEOUT_MS` | `30000` | `context.newPage` |
| `CAPTURE_GOTO_TIMEOUT_MS` | `45000` | 作品页导航 |
| `CAPTURE_SCREENSHOT_TIMEOUT_MS` | `60000` | 单张截图。正常约 25–30 秒，不要设到这个附近 |
| `CAPTURE_CLOSE_TIMEOUT_MS` | `15000` | 关闭 page、context 或浏览器连接 |
| `CAPTURE_CONNECT_TIMEOUT_MS` | `30000` | 连接独立截图服务，或本地启动浏览器 |
| `CAPTURE_WEBGL_TASK_TIMEOUT_MS` | `300000` | 创建了 WebGL 上下文的页面，单件总时长 |
| `CAPTURE_WEBGL_SCREENSHOT_TIMEOUT_MS` | `120000` | WebGL 页面的单张截图 |
| `CAPTURE_WEBGL_FPS` | `8` | WebGL 页面的动画帧上限，截图时暂停 |
| `CAPTURE_RETRY_BASE_MS` | `5000` | 连不上独立服务时第一次等待 |
| `CAPTURE_RETRY_MAX_MS` | `60000` | 等待间隔上限 |
| `CAPTURE_UNAVAILABLE_MAX_MS` | `1800000` | 连续连不上超过此时长，排队作品转人工 |
| `CAPTURE_MAX_PAGE_BYTES` | `5242880` | 入口 HTML 上限，超过不截图、直接转人工 |

WebGL 作品在截图机上走 SwiftShader 软件渲染，本身就慢。截图 context 注入的脚本在页面请求 WebGL 上下文后，把 `requestAnimationFrame` 限到每秒 `CAPTURE_WEBGL_FPS` 次，每次截图前暂停、截完恢复；没有用 WebGL 的页面不受影响。截图前探测到 WebGL（或页面 5 秒内不响应探测）时，这一件的总时长放宽到 `CAPTURE_WEBGL_TASK_TIMEOUT_MS`，单张截图放宽到 `CAPTURE_WEBGL_SCREENSHOT_TIMEOUT_MS`。导航改为等 `domcontentloaded`，再最多等 `CAPTURE_GOTO_TIMEOUT_MS` 的 load；load 到点未完成时按当前画面截图，不再整档失败。

配置了 `CAPTURE_ENDPOINT_FILE` 时，端点文件不存在或连接失败（例如 `arenaofbias-capture` 正在重启）不再写五分钟冷却，也不让排队作品立即失败：队列保留当前这一件，按 5 秒起、翻倍、最多 60 秒的间隔等待重连，连上后从头截这一件。连续连不上超过 `CAPTURE_UNAVAILABLE_MAX_MS` 后，排队作品逐件记 `capture_unavailable` 转人工（每件仍先试连一次），服务恢复后自动回到正常截图。本地 Chrome（未配置端点）或 Playwright 导入失败仍是五分钟冷却。

审核在截图前先看入口 HTML 的文件大小：超过 `CAPTURE_MAX_PAGE_BYTES` 直接记 `page_too_large`，入口文件不存在记 `page_missing`，都转人工且不进截图队列。普通截图（非审核）遇到超大入口页同样跳过，作品显示文字封面。判断依据是入口文件，与原来送审时的 5MB 检查一致，不是整个作品包的大小。

先在隔离环境确认两档截图及 审核接口的结构化响应；真实调用会计费，本地回归可使用模拟接口。用测试投稿确认公开列表/原作品源/媒体均被限制，作者与管理员可预览，自动通过后公开，疑似与错误转人工。后台人工通过内容理由选填，空白保存「人工复核通过」；拒绝理由必填。

管理员直传与收件箱「登记并发布」视为管理员已完成人工内容审核：保存 approved / human、管理员名与「管理员上传」理由，写审计后一步核验发布，不送模型审查。仅登记收件箱仍走自动内容审核。普通作品核验接口在内容未放行时返回 409「请先完成内容审核」。

截图机器需能显示中文；Debian 可安装 `fonts-noto-cjk`，用 `fc-list :lang=zh` 确认可用，并用实际截图核对。缺少中文字体时，页面 innerText 仍可能正确，但图片中的文字会显示为方框，导致模型交人工；安装后需让截图浏览器重新启动。

429、5xx、单次 5 分钟超时、连接中断和空白或无效 JSON 最多共试 3 次（间隔 10 秒、20 秒），仍失败转人工；400/401/402/422、未完成、拒答不重试。服务商自身安全过滤拦截（`finish_reason=content_filter` 或错误码 `ModelArts.81011`）记 `api_content_filter` 转人工。模型判通过却标出具体风险类别时按自相矛盾转人工。最多 2 件同时等模型，截图仍逐件进行。密钥缺失、余额不足、费用到上限（`api_budget_exhausted`）、`CAPTURE=0`、浏览器不可用均会进入人工队列；不要以「上传成功」判断审查完成。旧作品标记 legacy，默认不批量重审。送审涵盖声明、页面文字、封面和两档首屏，不覆盖整包及全部交互。

关闭 `CONTENT_MODERATION` 会停止自动队列，新作品走旧流程，已有待审/拒绝作品仍保持限制。退回不理解 v19 内容状态的旧代码会公开这些作品，不能直接只回滚代码；须先停写并按备份流程恢复兼容数据库及文件，或保留支持内容访问限制的版本。

本轮上传审核收口可先发布后端，再发布 Gallery；新前端对缺少 `autoModeration` / `review.content` 有兜底，旧前端发送的 `harnessVersion` 会被忽略，因此前端也可先发布。不新增数据库清理迁移，`harness_version` 列和存量值保留；私有数据仓同轮更新来源脚本，后续构建不输出 Harness 版本。消费者 pin 仍按不可变数据包发布流程另行切换。

### 6.0 dots 审核（v48）

- 需要 `CONTENT_MODERATION=1`。`MODERATION_MODE` 默认 `machine`，代码发布后行为不变；上线时在 drop-in 设 `Environment="MODERATION_MODE=dots"` 后重启，或不重启由管理员 `POST /api/admin/moderation-mode {"mode":"dots"}`（也可在服务器上 `node scripts/moderation-token.mjs mode dots`）。数据库覆盖值优先于环境变量；`mode env` 清除覆盖。
- 回滚：`mode machine`（或清除覆盖且环境变量为 `machine`）立即生效，已交给 dots 的待审作品在下一分钟内交回机器；已在 `dots-review-only` 人工队列的作品原样留在人工队列。退回旧代码也安全：旧代码忽略 `route`，pending 作品照常由机器审核，v48 的三张表闲置即可。
- 令牌只在服务器上用服务账号和服务的 `DATA_DIR` 生成（`systemctl cat arenaofbias-server` 查看），先发布并重启让 v48 迁移完成：

```bash
cd /www/wwwroot/arenaofbias-server
sudo -u <服务用户> DATA_DIR=<服务的 DATA_DIR> node scripts/moderation-token.mjs create dots
sudo -u <服务用户> DATA_DIR=<服务的 DATA_DIR> node scripts/moderation-token.mjs list
sudo -u <服务用户> DATA_DIR=<服务的 DATA_DIR> node scripts/moderation-token.mjs revoke <id>
sudo -u <服务用户> DATA_DIR=<服务的 DATA_DIR> node scripts/moderation-token.mjs audit 50
```

  `create dots moderation,capture:read,cover:write` 一次给多项权限（默认只有 `moderation`）；`grant <id> <scope>` / `withdraw <id> <scope>` 单项增减，`revoke <id>` 整个作废，都在下一个请求生效。紧急情况下 `DOTS_API=off` 关闭全部 dots 接口，`DOTS_DISABLED_SCOPES=cover:write` 对所有令牌关闭某项（改环境变量需重启）。
  完善作品信息的默认权限是 `moderation,capture:read,cover:write,works:read,meta:write,preview:write,captures:write`（封面走 `cover:write`，截图走 `captures:write`，不要并成一项）。已有令牌用 `grant` 逐项补，不要整仓覆盖或改线上令牌明文。`DOTS_WRITES_PER_MIN` 默认 30，只限制封面 / 预览 / 信息 / 截图写入。
  3D 预览（`preview:write`，需单独 `grant <id> preview:write`，可用 `DOTS_DISABLED_SCOPES=preview:write` 全局关闭）：`PUT /preview` 收 ≤2 MB 的 gzip `.sbox`，海报默认用作品封面，也可再传 ≤2 MB 的 WebP 海报；`preview-history <作品 id>` 查看，`preview-rollback <作品 id> [记录 id]` 指回旧版本或撤下；运维烘焙的 `preview.json` 不受影响。管理员也可调用 `POST /api/works/:task/:id/preview/rollback`。旧版本 `preview-*.sbox/webp/json` 不会被自动删除。
  封面回滚：`cover-history <作品 id>` 查看，`cover-rollback <作品 id> [记录 id]` 指回旧文件；管理员也可调用 `POST /api/works/:task/:id/cover/rollback`。旧封面文件和截图快照（`media/<作品>/history/`）不会被自动删除。
  `mode` 命令输出里的 `env` 是当前 shell 的环境变量，服务实际值以管理端 `GET /api/admin/moderation-mode` 为准。明文只打印一次，库里只存哈希。不要贴进聊天记录、工单或日志；交给 dots 的使用者走端到端加密的一次性渠道，或由他本人在服务器上生成。丢失即吊销重发。
- 部署时已在队列里的作品不受影响：它们的 pending 不带 `route`，照旧走机器；状态值含义不变。

### 6.1 独立审查服务器与 SSH 连接

正式站无法直连审核接口时，可以在可用的审查服务器运行 `scripts/moderation-relay.mjs`。它只接受已配置 Key 的 `/v1/chat/completions` 请求，限定 `MODERATION_MODEL`（默认 `deepseek-v4.1-flash-1214`）和非流式响应；只连接 `https://api.modelarts-maas.com/openai/v1/chat/completions`，保留上游 HTTP 状态，自身不重试（重试由平台做）。请求最多 81 MiB、上游时限 15 分钟，客户端断开会取消上游请求。未记录 Key、请求正文或提供商错误消息。

审查服务器用独立的 Node ≥ 22.13 运行环境与 systemd `arenaofbias-review-relay`，监听 `127.0.0.1:5280`。`/etc/arenaofbias-review.env` 为 root 持有的 0600 文件，配置 `MODERATION_API_KEY`（华为云 MaaS 密钥）、`MODERATION_MODEL=deepseek-v4.1-flash-1214`、`REVIEW_PORT=5280`。服务以无登录 shell 的 `arena-review` 用户运行。无需新增 npm 依赖、公开 HTTP 端口、域名或修改已有 Nginx / Xray。

正式服务器通过 systemd `arenaofbias-moderation-tunnel` 维护 SSH 本地转发：

```sh
ssh -NT -i /root/.ssh/arenaofbias-review-154.36.185.169 \
  -o BatchMode=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile=/root/.ssh/arenaofbias-review-known-hosts \
  -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
  -L 127.0.0.1:5280:127.0.0.1:5280 arena-review@154.36.178.229
```

当前审查服务器地址为 `154.36.178.229`；私钥文件名中的旧 IP 仅为历史命名，继续使用原有密钥。地址变化时，先核对新地址的主机公钥、relay 健康状态与专用账号，再备份并更新 tunnel 的远端地址及 known-hosts，重启 tunnel 后验证本机 `/health`。

SSH 使用独立 Ed25519 身份并固定主机公钥；远端授权公钥限制为 `restrict,port-forwarding,permitopen="127.0.0.1:5280"`，用户无登录 shell。上述两项新服务设为开机启动、失败后恢复，既有 Xray、443 监听及全局 Node 均不改动。

先在正式服务器请求 `http://127.0.0.1:5280/health`，再用隔离作品跑实际截图和内容审查模块、确认模型响应。成功后将现有 moderation.conf 的 `MODERATION_BASE_URL` 改为 `http://127.0.0.1:5280/v1`，保留审核/截图开关，密钥仍在 `server-secrets.env`；daemon-reload、重启正式服务，再核对运行进程设置和公网 bootstrap。loopback HTTP 由上述 SSH 通道加密跨机传输。

回滚该连接仅需恢复备份 moderation.conf 并重启平台，再停止专用 tunnel/relay；不涉及数据迁移，也不删除 Xray 或修改共享端口。当前部署、实际验证与备份位置以 HANDOFF 最新记录为准。

## 7. 安全加固（2026-10-02 红队报告后续）

以下步骤由站长在 VPS、DNS 控制台执行；仓库只提供代码开关和说明。每一步都先备份要改的文件，改完先校验语法再重载。

### 7.1 SSH

1. 本机 `ssh-keygen -t ed25519`，`ssh-copy-id root@<VPS>`，在新窗口确认免密码登录可用。
2. 保持一个已登录会话，写入 `/etc/ssh/sshd_config.d/10-hardening.conf`：

```
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
```

3. `sshd -t` 无输出后 `systemctl restart ssh`，从新窗口确认仍可登录，再关闭旧会话。
4. `apt install fail2ban`，`/etc/fail2ban/jail.d/sshd.local`：

```
[sshd]
enabled = true
maxretry = 3
findtime = 10m
bantime = 1d
```

### 7.2 平台与截图分别降权和隔离

平台用 `arenaofbias` 用户写业务库；执行投稿脚本的 Chrome 用独立的 `aob-capture` 用户，在 systemd 文件系统沙盒中运行。截图服务不挂载平台数据，不继承 SMTP、审核或 Turnstile 环境；它只返回截图字节与页面文字，仍由平台写 `.data/media` 和数据库。这里不要求安装 Docker。

部署顺序如下，先完成第 0 节版本门禁、备份原配置和源码，并在临时目录验收：

1. 创建两个无登录 shell 的系统用户和对应同名组：`arenaofbias` 的 HOME 为 `/var/lib/arenaofbias`，`aob-capture` 的 HOME 为 `/var/lib/aob-capture`。保留已有账号，不重建。
2. 保持 `/opt/arenaofbias-capture/node_modules` 的既有 Playwright 运行时；把本次已合入 main 的 `scripts/capture-browser.mjs` 安装为 root 所有的 `/opt/arenaofbias-capture/capture-browser.mjs`。平台的 `node_modules` 仍指向相同运行时，客户端与服务端 Playwright 版本必须一致。Chrome 使用系统 `/opt/google/chrome`，不依赖 `/root` 缓存。
3. 将 `deploy/systemd/arenaofbias-capture.service` 安装为 `/etc/systemd/system/arenaofbias-capture.service`。此服务绑定环回，开启 Chromium 系统沙盒，隐藏 `/www`、平台 drop-in 和平台 HOME；限制 1 GiB 内存（只设 `MemoryMax`，不设 `MemoryHigh`：本机无 swap，`MemoryHigh` 回收不了 Chrome 的内存，只会把进程长期节流在 D 状态，既不触发 OOM 也不重启；超过 `MemoryMax` 时由内核 OOM 结束，`OOMPolicy=stop` 与 `Restart=on-failure` 自动拉起）、1 CPU 和 256 tasks，CPU/IO权重10、Nice10让前台请求优先。2026-10-21 源站升 8 核后，生产另装 `deploy/systemd/arenaofbias-capture.service.d/` 的 drop-in，放宽到 3 GiB 上限、600% CPU、权重100、Nice0；`50-memory.conf` 里 2 GiB 的 `MemoryHigh` 自 2026-12-05 起由 `80-no-memory-high.conf` 取消。不要增加 `RestrictNamespaces` 或 `MemoryDenyWriteExecute`，Chrome 沙盒和 V8 需要相应能力。保留主机网络供受控 `route.fetch()` 读取作品和批准的 CDN。
4. `systemctl daemon-reload && systemctl enable --now arenaofbias-capture`。服务在发布 `/run/aob-capture/endpoint` 后才通知 ready；该文件为 `aob-capture:aob-capture 0640`，目录为 0750。端点含浏览器控制令牌，不打印、不写入日志或仓库，不公开控制端口。
5. 停止平台后，把 `.data` 的所有者改为 `arenaofbias:arenaofbias`，根目录权限改为 0700；源码和 `.datapack` 仍由 root 持有、平台用户可读。将 `deploy/systemd/arenaofbias-server-hardening.conf` 安装到平台服务 drop-in 的 `hardening.conf`，保留现有 SMTP、审核、Turnstile 配置，daemon-reload 后启动平台。
6. 配置 `CAPTURE_ENDPOINT_FILE=/run/aob-capture/endpoint` 时，平台只连接独立服务；连接失败转人工，不退回本地 Chrome。未配置此项时保留开发环境的本地截图路径；本地路径的 `CAPTURE_SANDBOX=1` 仍要求非 root 用户。

只分离截图资源时，可先安装 `deploy/systemd/arenaofbias-server-capture.conf` 为平台drop-in；它仅添加服务顺序与端点文件，不改变平台既有User/Group、数据owner或密钥配置。平台若已为非root用户，须先确认它能通过既有 `aob-capture` 组读取端点。完整身份迁移按前述步骤独立验收，不与资源隔离捆绑。

正式入口监听后会串行预热综合/精选前端的配置榜与模型榜，每轮完成600秒后再次访问相同公开缓存；`LEADERBOARD_WARMUP=0` 可关闭后台预热。公开快照仍以各自成功计算后600秒为边界，新票不提前刷新，审核/作品/包修订立即失效，计算期间发生变更则丢弃旧结果重新读取。其他筛选继续按需计算，不持久化榜单或跨进程共享。关停会等待当前预热计算结束后再关闭数据库。

验收实际进程 UID、Chrome 不带 `--no-sandbox`、`chrome://sandbox` 的 namespace/seccomp 状态、两档首屏与延迟截图、页面/iframe 文字、外站 HTTP/WebSocket 阻断，以及截图用户无法读取业务库、平台密钥配置与平台进程环境。先用合成页面和临时媒体目录，不为验收创建生产投稿。

root 的备份 cron 与审核 SSH tunnel 保持独立。确认备份快照能读取降权后的数据库；后续 root 停服维护若产生 SQLite WAL/SHM，重新核对 owner。数据包目录与 root 同步任务生成的文件应允许平台读取，使用 `umask 022`，不得为此给平台开放 `/root`。

回滚时先停平台和截图服务，恢复本轮备份的源码、版本标记和 drop-in，再重启平台；保留当前数据库与后续业务写入，不恢复旧数据库。若恢复 root 本地截图，同时恢复旧 `CAPTURE_SANDBOX` 设置。按备份恢复 `.data` owner 和根目录权限，避免只撤销一半配置。

### 7.3 截图沙盒与 Chrome 更新

- 独立截图服务固定开启 Chromium 沙盒；用 `systemctl status arenaofbias-capture` 和实际 Chrome 进程核对。截图服务故障由 systemd 重启，平台保留五分钟重试冷却与人工审核路径，不自动降级为无沙盒执行。
- 若 Chrome 大量处于 D 状态、负载高而 CPU 空闲、截图持续 `new_context` 超时，先看 `systemctl status arenaofbias-capture` 的内存与 `/sys/fs/cgroup/system.slice/arenaofbias-capture.service/memory.events`；`systemctl restart arenaofbias-capture` 即可恢复，平台在下一件截图时重读端点自动重连，无需重启平台。
- `apt update && apt install --only-upgrade google-chrome-stable`；在 unattended-upgrades 的 `Origins-Pattern` 加入 Google 源，保持 Chrome 自动更新。

### 7.4 上线本轮代码前

本轮起，投稿要在人工作出决定（核验 / 存疑，或人工内容审查通过）后才出现在公开列表和公开作品源。部署前列出受影响的作品，建议先在后台处理：

```sql
SELECT task_id, id, title FROM works
WHERE status = 'unverified' AND deleted_at IS NULL
  AND json_extract(moderation, '$.status') IN ('approved', 'legacy')
  AND json_extract(moderation, '$.source') IS NOT 'human';
```

不对已公开作品进行定期复查。新投稿仍截图并进行自动内容审核；人工处理和明确发起的审核重试照常保留。`CONTENT_RECHECK_HOURS` 已移除，遗留环境变量不再生效。不涉及数据库迁移，不清理既有基线、复查截图或审核历史。

### 7.5 DNS 与 Nginx

- **SPF / DMARC**：验证码发件地址不在本域时加 `TXT @ "v=spf1 -all"`；在本域时改为 `v=spf1 include:<SMTP 服务商给出的值> -all` 并按服务商说明加 DKIM。两种情况都加 `TXT _dmarc "v=DMARC1; p=quarantine; rua=mailto:<站长邮箱>"`，观察两周无误后改 `p=reject`。
- **主域与 game 安全头**（gallery、api 同样补齐；带自己 `add_header` 的 location 不继承 server 层，需逐个补）：

```nginx
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header X-Frame-Options "SAMEORIGIN" always;
```

  CSP 先用 `Content-Security-Policy-Report-Only` 观察一周再改为正式头。
- **主域只跳首页**：`114.66.27.88.conf` 中改为 `location = / { return 301 https://game.arenaofbias.icu/; }` 与 `location / { try_files $uri $uri/ =404; }`，以现有配置为准合并。
- **埋点单独限流**：`http {}` 加 `limit_req_zone $binary_remote_addr zone=aob_track:10m rate=20r/m;`；api 的 server 块加 `location = /api/track { limit_req zone=aob_track burst=10 nodelay; <照抄现有 /api 的 proxy 配置> }`。后端自身上限为 600 次/分/IP，超限仍回 204。
- 每次改完 `nginx -t` 再 `systemctl reload nginx`。

### 7.6 管理员用户名

`grep -r ADMIN_USERNAMES /etc/systemd/system/arenaofbias-server.service.d/` 查看保留名；本轮起没有有效验证码的注册请求不再暴露保留名或已有账号。若保留名是 `admin` 这类易猜名字，换成不易猜的用户名；若确有 `admin` 账号，按 `npm run admin` 建新管理员后删除旧号。

### 7.7 验收

| 检查 | 期望 |
| --- | --- |
| 密码方式 SSH | `Permission denied (publickey)` |
| `systemctl show arenaofbias-server -p User` | `arenaofbias` |
| `ps -o user,args -C chrome` | 非 root，无 `--no-sandbox` |
| 自动审核通过但未人工处理的投稿公开源 | 410 |
| 人工核验或人工内容通过后 | 200 |
| 带 `type="password"` 的测试投稿 | 转 review，理由列出命中信号 |
| 已注册邮箱发注册验证码 | 与正常发码相同的响应，邮箱收到注册提醒 |
| `curl -sI https://arenaofbias.icu/xxx` | 404 |
| 主域、game 响应头 | 含 HSTS、nosniff |
| DoH 查询 `_dmarc` TXT | 有 DMARC 记录 |

## 8. 2026-10-02 红队复核与登录加固

以下是候选修复的发布步骤，不表示已上线。先按第 0 节核实现场版本并确保目标提交进入上游 main。后端、管理端与两个前端必须配套发布：生产配置 Turnstile 后，所有密码登录都需提交 `turnstileToken`，服务端在验密前校验，验证不可用时返回 503。沿用现有 `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`，不得在仓库保存密钥。管理员页面 CSP 已放行 `challenges.cloudflare.com`，两个前端也须保留脚本与 iframe 许可。

- 同一账号跨 IP、同一 IP 跨账号 15 分钟内 5 次错误密码后，登录临时封禁 15 分钟；全站最多 32 个在途登录流程，超额立即返回 429 与 Retry-After。管理员失败与触发封禁记入 audit，封禁同时写 journal。封禁状态为进程内状态，重启清除；不自动给任何管理员降权，也不按用户名永久封禁。
- 登录撤销请求中唯一的旧会话 Cookie；普通账号与管理员均闲置 7 天失效（原为普通 24 小时、管理员 30 分钟，已放宽），绝对有效期仍为 30 天。上线前备份 SQLite；启动自动追加 v32 `sessions.last_seen_at`，旧会话按原创建时间回填，部分用户需重新登录。回滚代码时保留新库与之后写入，不恢复旧业务库。
- 匿名对局已有 3 小时过期时间，改为启动与每分钟确定清理无正式票引用的过期行，匿名无票对局最多 10000 条。练习模式始终只存内存，原有 5000 局上限，新增 3 小时 TTL；不强制练习登录。
- 部署 `deploy/nginx/security-headers.conf`、`static-private-paths.conf` 与更新的 `read-zones.conf` / `read-server.conf`。主域、game、gallery、API 在 server 级加入 security-headers include；自带 `add_header` 的 location 同样加入，避免丢失 HSTS / nosniff / CSP。CSP 按 host 在 read-zones 中定义，API / 作品域不叠加前端 CSP。作品沙箱保持原策略。Gallery 的 `/results/`、`/_sandtable/`、`/_scenes/` 和 game 的 `/art/pelican-cover.html` 题库封面及 `/works/` 内置作品路径仅使用 `frame-ancestors 'self'`，允许各自同源嵌入；其他页面保留对应 host 的原 CSP（包括 game 顶层 `frame-ancestors 'none'`）。发布此映射后核对 game 题库封面 iframe，以及顶层、API 和上传作品响应头。
- 三个静态站在其他正则 location 之前 include `static-private-paths.conf`，隐藏文件与仓库配置返回 404，ACME 路径保留。Gallery 使用 hash 路由，`try_files $uri $uri/ =404`；game 静态导出用 `try_files $uri $uri/ $uri.html =404`，保留实际导出页面。`robots.txt` 仅返回真实文件，不回退 HTML。主域到 game 的既有旧路径跳转按原用途保留。
- game `/api` 反代保留期间覆盖 XFF 为 `$remote_addr`，移除流程见[第 9 节](#9-移除-game-api-反代)。现有读取限流均带 `nodelay`，后端固定窗口也直接拒绝；本次不因报告中超时现象猜测并调整限流额度。429 错误 CORS 补齐 game 来源，安全头同时覆盖限流错误页。

每次改 Nginx 前备份原 vhost 与 game 反代 include，`nginx -t` 成功才 reload。发布验收应包含三个首屏、安全头、game 合法静态路由、未知路径 / `.git` / `.env` / `robots.txt` 的状态码，以及三个登录 UI 的 token 获取、失败后重置、正常登录。不得用生产管理员错误密码或批量请求做压测。

复核报告的实际差异：会话原先已有绝对过期和新 token，只缺旧会话撤销及闲置超时；练习局不落库；后台 traffic paths 已通过 `esc()` 输出，报告的 canary 不会作为 HTML 渲染。服务仍以 root 运行、SSH 允许 root 密码登录属于独立基础设施风险；修改它们前须确认新的运维登录通道与截图服务权限，不能直接关闭现有唯一通道。

## 9. 移除 game /api 反代

game `/api` 反代只用于兼容上线前已打开的旧页面；配置仅在服务器的 game vhost 或其 include 中，仓库没有这段配置。执行前必须同时满足：Show1 共用会话版本已发布并通过“两站登录互通”验收；上线后已完成用户指定时长的观察；用户在聊天中明确同意修改生产 Nginx。缺一项就只维护文档，不连接服务器或修改配置，不自行决定观察时长。

1. 先按第 0 节核对现场版本与来源，并核对已发布的 Show1 产物确实直接请求 `https://api.arenaofbias.icu`。核对两站登录互通的验收记录和观察期起止。
2. 只读查看 game vhost 及其实际引用的 include，必要时用 `/www/server/nginx/sbin/nginx -T` 核对有效配置。列出所有匹配 `/api` 的精确、前缀与正则 location，连同 XFF 覆盖、限流、429 错误 CORS 和安全头的相关配置；确认哪些 include 被其他站点共用。按现场 `access_log` 路径和 `log_format`，只读统计观察期内 game 主机 `/api` 的近期请求量与 UA，确认只剩零星旧页面请求；共享日志须按 game 主机筛选，不能把 api 主机流量算入。仍有持续使用者或来源不明就停止并报告。
3. 将拟删除的配置原文、涉及的 vhost / include 路径、日志结论、备份位置与修改计划先发给用户看，取得针对这份计划的明确同意后再执行。备份 game vhost 及所有将修改的 include，记录路径；共用文件只改 game 对应的配置，不删除其他站点使用的规则。
4. 删除 game 中代理 `/api` 的 location，让该路径回到既有静态站 404 规则（game 为 `try_files $uri $uri/ $uri.html =404`），不加入首页回退。保留其余静态路由、安全头和 CSP。`deploy/nginx/read-zones.conf` 的 CORS 映射必须保留 game 来源，因为 game 页面仍会跨域请求 api 主机；api 主机的代理、XFF 与 429 CORS 配置不随此次删除而撤下。
5. 执行 `/www/server/nginx/sbin/nginx -t`，通过后才执行 `/www/server/nginx/sbin/nginx -s reload`；失败时恢复备份，不重载无效配置。按下表验收，并如实记录执行时间、配置差异、语法检查与验收结果。

| 检查 | 期望 |
| --- | --- |
| `https://game.arenaofbias.icu/api/bootstrap` | HTTP 404 |
| game 首屏、登录、投票、评论 | 正常，API 请求发往 api 主机 |
| Gallery 首屏与登录状态 | 正常；game 登录后 Gallery 已登录，Gallery 登出后切回 game 未登录 |
| DevTools 新会话 Cookie | 只出现在 api.arenaofbias.icu |
| game 安全头与 CSP | 与修改前一致 |

回滚时恢复本次备份的 vhost 与 include，执行 `/www/server/nginx/sbin/nginx -t`，通过后 reload，再确认 game `/api/bootstrap` 恢复代理且两个前端正常。此次操作不改后端代码、Cookie 或生产数据。


## 固定内容域名传输（默认关闭）

`CONTENT_PATH_ORIGIN=https://w.arenaofbias.icu` 让新签发的作品、草稿、私有预览和盲评票据使用同一个内容主机。`/v/<key>/` 为可信外壳，`/c/<key>/` 为不透明源作品沙箱；旧 `CONTENT_ORIGIN_TEMPLATE` 与令牌子域名保留兼容。该配置必须使用与受信任站点不同的主机名，不能设置为主站/API源。现有w域DNS、证书和Nginx作品监听可复用，不增加服务或付费套餐。

启用前必须配套部署 `content-path.mjs`、`content-shell.js`、`content-runtime.js` 及相关调用方，并在两个前端的 `frame-src` 中显式允许固定w域（通配子域名许可不涵盖w域自身）。截图守卫必须使用带能力路径的版本；不能沿用“整个内容主机就是当前作品”的检查。先备份、核对现场来源并完成组合验证，再添加systemd环境并重启。生产发布只取已推送上游main的目标，保留现场额外功能。

公共运行脚本使用内容哈希和长期不可变缓存，不含业务数据；盲评和受保护作品不改成公共长期缓存。新方案多一个轻量外壳文档，但不再随每场盲评增加DNS主机名。整个网站仍会访问API、验证码及作品所用的第三方CDN，不能声称全站只产生一次DNS查询。存储/模块/Worker等兼容范围和验证限制见 [本轮说明](archive/2026-10-18-fixed-content-origin.md)。

回滚必须考虑已经签发的新路径：撤回路径处理代码时，同时为 `/v/<key>/...` 与 `/c/<key>/...` 准备只匹配合法票据格式的临时跳转到原令牌域名。不能仅取消环境项而使新共享链接失效。正式发布和回滚清单应记录在私有release目录，不把凭据写进仓库。
