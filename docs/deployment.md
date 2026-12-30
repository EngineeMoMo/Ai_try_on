# HTTPS 部署与手机访问

> 第一次部署，先看 [部署前的准备](deploy-prep.md)，再照着 [部署步骤](deploy-steps.md) 做。本文是细节：参数、运维命令和排障。
>
> 用 Docker 部署（接口、网页应用、任务进程、数据卷、安全选项）见 [Docker 部署手册](docker-deployment.md)。本文讲不用 Docker、直接在本机运行时的做法，HTTPS 部分两者通用。

手机要用到私有服务时，必须通过**受信任的 HTTPS**：

- 应用只允许把本人素材发送到 HTTPS 地址（`localhost` 调试除外）。
- 手机上的 `localhost` 是手机自己，不是你的电脑。
- PWA 安装、Service Worker 和相机权限都要求安全上下文。

应用与 API 由同一个服务提供，手机只访问**一个 HTTPS 地址**，不存在跨域配置。唯一的例外是安卓安装包：它里面的页面有自己的来源，服务默认已经允许，见 [安卓构建](android-build.md#服务端要认识这个应用)。

```
手机浏览器 / 已安装的 PWA
        │  HTTPS（受信任证书）
        ▼
Tailscale Serve 或 Caddy         ← 只在你的电脑上终止 TLS
        │  HTTP，仅本机回环
        ▼
127.0.0.1:8000  衣序服务（API + 已构建的网页应用） + 任务进程
```

> 本文的命令按官方文档整理。**这台开发机没有安装 Tailscale 和 Caddy，没有实际跑通过 HTTPS 链路**；服务本身（单来源静态托管、限速、审计、存储额度）有自动化测试覆盖。第一次部署请按「验证」一节逐项确认。

## 1. 准备

在项目根目录构建网页应用，并创建访问口令（已有口令文件会拒绝覆盖）：

```bash
npm run build
```

```bash
python tools/create-access-token.py
```

一条命令同时启动 API 和任务进程（只监听 `127.0.0.1`，口令不会被打印；检测到已构建的网页应用会自动托管）：

```bash
python tools/start-server.py
```

本机先验证：浏览器打开 `http://127.0.0.1:8000/`，应能看到衣序界面。

## 2. 方案 A：Tailscale Serve（推荐）

适合家庭自用：只有登录你的 Tailscale 账号、加入同一 tailnet 的设备能访问，证书由 Tailscale 自动签发，手机无需手动安装证书，也不需要打开路由器端口。

1. 电脑和手机都安装 Tailscale，并登录同一个账号。
2. 在 Tailscale 管理后台的 DNS 页面先启用 **MagicDNS**，再启用 **HTTPS 证书**。
3. 在电脑上把本机 8000 端口以 HTTPS 提供给 tailnet：

```bash
tailscale serve --bg --https=443 http://127.0.0.1:8000
```

4. 查看实际地址（形如 `https://<电脑名>.<tailnet名>.ts.net`）：

```bash
tailscale serve status
```

5. 手机连上 Tailscale 后，用浏览器打开这个地址。

停止对外提供：

```bash
tailscale serve --https=443 off
```

注意：

- **只用 `serve`，不要用 `funnel`**。Funnel 会把服务暴露到公网。
- 使用 Tailscale 时，`start-server.py` **不要**加 `--trust-proxy`。所有请求在服务看来都来自 `127.0.0.1`，限速和错误口令锁定按整个家庭计算。
- 电脑关机、睡眠或 Tailscale 断开时，手机无法使用试穿服务；衣橱本身仍可离线使用。

## 3. 方案 B：Caddy

适合你有自己的域名，或只在家里局域网使用。参考配置见 [`tools/deploy/Caddyfile`](../tools/deploy/Caddyfile)。

- **有域名且电脑可从公网访问**：Caddy 自动申请并续期证书。这等于把私人服务放到公网，务必保留口令、限速和锁定，并先读完本文的「上线前检查」。不建议没有运维经验时这么做。
- **仅局域网**：使用 `tls internal`，Caddy 自己签发证书。**手机需要信任 Caddy 的根证书**（在 Caddy 数据目录的 `pki/authorities/local/root.crt`），而且要给电脑固定局域网 IP。手动安装根证书会让手机信任一个本地 CA，只安装你自己生成的这一份。

使用 Caddy 时，启动服务要加 `--trust-proxy`，限速和锁定才能按真实来源地址区分：

```bash
python tools/start-server.py --trust-proxy
```

只有在反向代理由你自己控制、并且会把真实客户端地址追加到 `X-Forwarded-For` 末尾时才加这个参数（Caddy 默认如此）。服务只采用最右一跳，客户端自己伪造的左侧内容无效；并且只有**直连对端是本机或私有网络地址**时才会采信这个头，来自公网地址的转发头一律忽略。

> 2026-11-18 修正：此前的版本在真实服务里会被 uvicorn 的默认代理头处理绕过——客户端自己带的 `X-Forwarded-For` 会被当成来源地址，轮换它就能躲开限速和锁定。现在服务关闭了 uvicorn 的代理头处理，只由上面的规则决定是否采信转发头，并有真实服务的回归测试。

**不要**直接把 8000 端口做路由器端口转发，那样没有 TLS。

## 4. 手机首次使用

安卓手机装了安装包的，从第 2 步开始，在应用里做；第 4、5 步不用做。安装包只认手机系统本来就信任的证书：Tailscale 的可以，`tls internal` 那种要手动装到手机上的不行。见 [本机部署的第四部分](deploy-local.md#四安卓安装包)。

1. 手机浏览器打开 HTTPS 地址。
2. 进入“我的 → 试穿服务”，服务地址填**同一个 HTTPS 地址**（不带路径）。
3. 填入访问口令，点“保存并连接”。口令不写入备份，应用重启后需要重新输入。
4. 把应用添加到主屏幕：“我的 → 添加到主屏幕”，或者用浏览器菜单里的同名选项。先等那一页出现“离线打开已经准备好”，之后没有网络、电脑关机时衣橱也能打开（试穿仍需要网络和电脑）。
5. 在“我的 → 存储空间”里开启“防止浏览器自动清除”，降低浏览器在空间不足时清除照片的风险；浏览器可能拒绝，仍请定期导出备份。

## 5. 存储、限速与审计（环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `YIXU_RETENTION_DAYS` | `30` | 已结束的试穿任务及其素材保留天数；`0` 表示永不自动清理 |
| `YIXU_UNATTACHED_MEDIA_HOURS` | `24` | 上传后一直没有被任务使用的素材保留小时数 |
| `YIXU_MEDIA_TOTAL_QUOTA_MB` | `10240` | 所有账号的试穿素材合计上限（开启多账号后，每人各有自己的 `YIXU_MEDIA_QUOTA_MB`，合计不能超过这个数）；`0` 不限 |
| `YIXU_MEDIA_QUOTA_MB` | `2048` | 服务端素材总额度；`0` 不限。满额时上传返回 507，**已生成的结果不会因额度被丢弃** |
| `YIXU_RATE_LIMIT_PER_MINUTE` | `240` | 每个来源地址每分钟 API 请求数；`0` 不限 |
| `YIXU_UPLOAD_LIMIT_PER_MINUTE` | `20` | 每个来源地址每分钟上传次数 |
| `YIXU_AUTH_FAILURE_LIMIT` | `10` | 10 分钟内错误口令达到此次数后，暂时拒绝该来源里**错误或没有口令**的请求；带正确口令的请求不受影响（`YIXU_LOCKOUT_EXEMPTS_VALID_TOKEN=0` 可改回连正确口令也拒绝）；`0` 不限 |
| `YIXU_VAULT_LIMIT_PER_MINUTE` | `1200` | 已登录用户的云存储请求每分钟上限（仅在管理员开启账号与服务器存储后有意义） |
| `YIXU_S3_ACCESS_KEY_ID` / `YIXU_S3_SECRET_ACCESS_KEY`（及 `*_FILE`） | 空 | S3 兼容云存储的访问密钥，只能由环境或文件提供，后台不保存；Docker 方式见 [Docker 部署手册](docker-deployment.md) 与 [账号与云存储](storage-design.md) |
| `YIXU_STRIPE_SECRET_KEY` / `YIXU_STRIPE_WEBHOOK_SECRET`（及 `*_FILE`）、`YIXU_PUBLIC_URL` | 空 | 在线支付（Stripe Checkout，可选）：密钥只来自环境或文件；`YIXU_PUBLIC_URL` 是付款后用户回到的 https 地址；详见 [账号与云存储](storage-design.md) |
| `YIXU_S3_ALLOW_PRIVATE_ENDPOINTS` | 关 | 允许云存储地址指向内网/本机（自建 MinIO） |
| `YIXU_TRUST_PROXY` | 关 | 见上文；也可用 `--trust-proxy` |
| `YIXU_WEB_ROOT` | 自动 | 已构建网页应用目录；`start-server.py` 会自动使用 `apps/mobile/dist/build/h5` |

过期清理由任务进程每小时自动执行一次。清理**只处理已结束**的任务；排队中、运行中、取消中和“等待确认”的任务及其素材不会动。费用台账和请求回执会保留：清理不会重置云端额度，旧的付费请求也不能被重放。

## 6. 日常运维

```bash
services/api/.venv/Scripts/python.exe -m app.maintenance status
```

```bash
services/api/.venv/Scripts/python.exe -m app.maintenance sweep --dry-run
```

```bash
services/api/.venv/Scripts/python.exe -m app.maintenance audit --tail 50
```

（前两条在 `services/api` 目录运行，或设置 `PYTHONPATH` 指向它；与服务使用同一个 `YIXU_DATA_DIR`。）

访问审计日志在 `<数据目录>/audit/`，每个进程一个文件（接口 `audit.jsonl`，任务进程 `audit-worker.jsonl`，维护命令 `audit-tools.jsonl`），避免两个进程同时轮换同一个文件；每个单文件 5MB，最多保留 4 个。`python -m app.maintenance audit` 会把它们按时间合并显示。记录时间、来源地址、方法、路径、状态码、耗时，以及口令错误、限速、锁定、清理事件。**不记录口令、请求内容、文件名和查询参数。** 路径里的素材/任务编号是随机编号。

备份：定期复制整个数据目录（含 `wardrobe.db`、`media/`）。口令文件不要放进同一份备份。

## 7. 验证

本机：

```bash
curl http://127.0.0.1:8000/api/health
```

应返回 `"status":"ok"` 和 `"authentication_configured":true`。

手机或另一台设备：

1. 打开 HTTPS 地址，浏览器地址栏应显示正常的锁（无证书警告）。
2. 在“我的 → 试穿服务”里点“保存并连接”，应显示“已连接”。没有配置模型时，下面的几种试穿都写着“不可用”和原因，这是正确的。
3. 故意输入错误口令十次，之后应收到“错误次数过多”的提示。等待 10 分钟或重启服务后恢复。
4. 看 `app.maintenance audit`，应能看到上述访问记录。

## 8. 排障

2026-11-23 安全复查修复后的并发写入、任务容量预留、未知任务核对终结和数据库升级说明，见 [第二轮修复记录](reviews/2026-11-23/recheck/FIXES.md)。其中 `YIXU_MEDIA_DISK_RESERVE_MB` 默认保留 64 MiB 磁盘余量，素材配额同时包含待生成结果预留；API 和 worker 需要一起更新。

| 现象 | 可能原因 |
|---|---|
| 手机提示证书不受信任 | 用了 `tls internal` 但手机没安装根证书；或访问了 IP 而不是证书对应的域名 |
| 页面能打开，但提示“连不上服务” | 电脑睡眠、服务未启动、Tailscale 断开，或服务地址与浏览器地址不一致 |
| 提示“请求过于频繁”或“错误次数过多” | 触发限速或锁定；没有反向代理时所有设备共用一个来源地址 |
| 上传提示“存储额度已满” | 先删除不需要的任务，或等待自动清理，或调高 `YIXU_MEDIA_QUOTA_MB` |
| 反向代理后限速把所有人算成一个 | Caddy 场景漏了 `--trust-proxy` |
| 页面空白，控制台提示 404 | 没有先运行 `npm run build`，或 `YIXU_WEB_ROOT` 指错目录 |

## 9. 上线前检查（尤其是公网）

- [ ] 访问口令至少 24 字符，来自 `tools/create-access-token.py`，没有出现在聊天、仓库或截图中
- [ ] 服务只绑定 `127.0.0.1`，8000 端口没有被转发或在防火墙放行
- [ ] 全程 HTTPS；没有使用 Tailscale Funnel，除非你明确要公开
- [ ] 做过一次备份恢复演练
- [ ] 云端额度保持为 0，或为明确的小额预算
- [ ] 清楚这只是单家庭口令身份，没有多用户隔离、没有账号找回、没有独立安全审计

## 来源

- [tailscale serve 命令参考](https://tailscale.com/docs/reference/tailscale-cli/serve)
- [Caddy 自动 HTTPS 与 `tls internal`](https://caddyserver.com/docs/automatic-https)
