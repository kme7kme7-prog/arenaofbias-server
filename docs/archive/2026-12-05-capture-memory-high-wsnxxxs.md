# 2026-12-05 · 截图服务取消 MemoryHigh · wsnxxxs

- 负责人：wsnxxxs ｜ 执行 AI：Claude Opus 5.5（Claude Code 桌面版）

## 本轮目标

另一轮数据分析时发现，生产负载约 28，CPU 却约 75% 空闲，8 个截图用的 Chrome 进程处于 D 状态。本轮只读调查原因，并在用户确认后修复。随后用户要求同步仓库，并提交、推送、上线。

## 改动

- 原因：截图服务 cgroup 用量 2.28 GiB，超过 `50-memory.conf` 的 `MemoryHigh=2G`。本机无 swap，2.22 GiB 匿名内存（其中透明大页 1.6 GiB）回收不了，内核只能把 Chrome 线程一次次停在 `mem_cgroup_handle_over_high`。这种等待可被杀死，所以显示为 D 状态、计入负载却不占 CPU；内核的卡死检测也不报告它。用量到不了 `MemoryMax=3G`，不会 OOM，systemd 认为服务正常，也不会重启。主要占用是自 12-01 起常驻的 GPU 进程（SwiftShader，约 987 MiB），以及 12-04 19:43 部署后第一件 WebGL 作品 `up-cs1xpxop` 的渲染进程（约 1010 MiB）。19:47 起每件截图都卡在 `new_context`，按 240 秒单件上限失败。11-25 至 12-01 日志症状相同，当时有人重启截图服务后恢复；那次没有内存快照，同一原因是推断。
- 生产（09:19 CST，用户确认）：新增 `/etc/systemd/system/arenaofbias-capture.service.d/80-no-memory-high.conf`（`MemoryHigh=infinity`），daemon-reload 后重启 `arenaofbias-capture`，平台当时未重启。保留 `MemoryMax=3G`；以后超限由内核 OOM 结束，`OOMPolicy=stop` 与 `Restart=on-failure` 拉起新浏览器，平台按既有逻辑重连并重截当前作品。
- 仓库：`deploy/systemd/arenaofbias-capture.service.d/80-no-memory-high.conf` 与生产逐字节一致。`deploy/systemd/arenaofbias-capture.service` 删除 `MemoryHigh=768M` 并注明原因。`docs/deploy.md` 7.2 第 3 步改写内存限制说明，7.3 增加排障步骤。HANDOFF 加本轮记录。

## 验证

- 修复前：主机 28 个 D 线程中 27 个在截图服务，内核栈均为缺页返回用户态时进入 `mem_cgroup_handle_over_high`。`memory.events` 中 high 为 35,053,856，max/oom 为 0；cgroup 内存压力约 98%，IO 压力 0。
- 修复后：D 线程 0，`memory.high=max`，`memory.events` 全为 0，1 分钟负载约一分钟内从 28 降到 7.3。合成页面脚本按平台方式连接端点，newContext、WebGL（SwiftShader）与截图共 548 ms 成功，中文字体正常；Chrome 无 `--no-sandbox`。
- 本提交只改 unit、drop-in、文档与 HANDOFF，运行代码与 12-04 已测的 60d81e5 相同。`npm run check` 通过；未跑 `npm test`，因为没有代码改动。
- 上线按 `docs/deploy.md` 第 0 节执行；本节写于提交前，实际结果以服务器回执 `/root/aob-capture-memhigh-20261205/` 和 `/root/deploy-log.tsv` 为准。

## 明确没做

- 没有补截受影响作品：12-04 19:43 后 17 件 `capture_incomplete` 待重新审查，18 件管理员上传没有封面截图。
- 没有处理审核隧道：`arenaofbias-moderation-tunnel` 自 11-30 23:15 起 SSH host key 校验失败，12-01 以来有截图的自动审核全部 `request_failed` 转人工。
- 没有加定时重启截图服务，没有改透明大页设置，没有加 swap。

## 遗留物

- 服务器 `/root/aob-capture-memhigh-20261205/`：修复前后快照、合成验证脚本与截图、上线回执和备份。

## 下一步建议

- 线下核对审核中继的新 host key 指纹，再更新 known_hosts 并重启隧道；之后批量重新审查 12-01 以来停在人工审核的作品。
- 为 18 件管理员上传补截图封面。
- 观察截图服务内存；若因 OOM 频繁重启，再考虑每日低峰定时重启。
