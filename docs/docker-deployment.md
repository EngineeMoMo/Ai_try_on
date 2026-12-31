# Docker 部署手册

用 Docker 把衣序的接口、网页应用和任务进程跑起来，只在本机回环地址对外提供，再由 Tailscale 或 Caddy 给手机提供 HTTPS。

第一次部署，先看 [部署前的准备](deploy-prep.md)，再照着 [部署步骤](deploy-steps.md) 做。要跑在租来的 Linux 服务器上，看 [部署到服务器](deploy-server.md)。本文是细节：配置、运维、安全设计和排障。

> **先看这三点**
> 1. **默认情况下衣服照片不在服务器上。** 衣橱、搭配、计划和每件衣服的照片都保存在使用者**自己浏览器的本地存储**里，换设备靠“我的 → 备份与导出”。**只有管理员在后台开启“服务器存储”后**，用户才可以选择把照片和衣橱数据**端到端加密**后存到服务器（本地磁盘或 S3 兼容云存储），此时数据卷里还会有账号、密文和订单记录，详见 [账号与云存储](storage-design.md)。不开启时，卷里只有试穿素材、任务、审计日志和数据库。
> 2. **试穿模型不在容器里。** 不另外启动模型服务，部署后试穿入口会显示“不可用”，这是预期的。要用本机模型，在电脑上启动模型服务，再按第 7 节设置 `YIXU_LOCAL_MODEL_URL` 和 `YIXU_LOCAL_MODEL_HTTP_HOSTS`（2026-12-26 在 Docker Desktop 上实测过一次真实试穿）。
> 3. 这是面向家庭/小范围的私有服务。多用户账号和云存储是**可选**功能（默认关闭），没有经过独立安全审计，也没有在公网环境验证，不要直接开放到公网。

## 实测状态（2026-11-18，Windows 11 + Docker Desktop 29.8.0 / Compose v5.5.1）

| 项目 | 状态 |
|---|---|
| 镜像构建（后端依赖按 `requirements.docker.txt` 逐文件校验哈希安装，网页应用使用本机已构建的版本） | ✅ 已实测，含“错误哈希会让安装失败” |
| 启动 api + worker，健康检查通过 | ✅ 已实测 |
| 非 root 运行（uid 10001）、只读根文件系统、丢弃全部能力、no-new-privileges | ✅ 已实测 |
| 访问口令来自 Docker secret 文件，不在环境变量、镜像层和日志里 | ✅ 已实测 |
| 鉴权、错误口令锁定（含“锁定期间正确口令仍可用”）、上传下载、重启与重建镜像后数据仍在 | ✅ 已实测 |
| 轮换 `X-Forwarded-For` 无法绕过限速（在真实容器里） | ✅ 已实测 |
| 两个容器共用一个 SQLite 卷并发写入，完整性检查通过 | ✅ 已实测（见“已知限制”里的 503 说明） |
| 数据卷冷备份、恢复到全新卷并校验 | ✅ 已实测 |
| 浏览器端到端对着容器跑：主流程 13 步 + 搭配台 8 步 + 自动抠图 6 步（含 CSP 下的 blob 图片、备份恢复后抠图对应） | ✅ 已实测，27 步全部通过（用 `YIXU_E2E_BASE=http://127.0.0.1:8000`） |
| **（2026-11-19）** 账号 + 管理员后台 + 云存储：对着容器跑两设备端到端 9 步（注册、加密同步、错误存储密码、恢复码、改密码、冲突、清空云端），`/admin/` 返回 200 且带 CSP、X-Frame-Options: DENY；重启后云端数据仍在；`compose.s3.yml` 的密钥文件进入容器、不出现在接口响应和日志 | ✅ 已实测 |
| **（2026-11-19）** 在线支付与重置码：`compose.stripe.yml` 的密钥文件进入容器；Webhook 错误签名返回 400、正确签名返回 200；重置码单次可用；密钥和重置码不出现在日志里 | ✅ 已实测（用假密钥，**没有联系 Stripe**） |
| **（2026-12-26）** 用当前的代码和 2026-12-25 更新过的依赖重新构建镜像（“预构建网页”路径），镜像里的 19 个包和 `requirements.docker.txt` 逐个一致；api 与 worker healthy；非 root、只读、端口只在回环；口令不在环境变量和日志里；`down` 再 `up` 后数据仍在 | ✅ 已实测（单独的项目名和临时数据卷，测完已删除） |
| **（2026-12-26）** 容器经 `host.docker.internal` 连接宿主机上的模型服务（模型只监听 `127.0.0.1:9000`），完成一次真实照片试穿，22 秒出图 | ✅ 已实测（Docker Desktop；Linux 主机未测） |
| **（2026-12-28）** 云端试穿的密钥：`compose.fashn.yml` 的密钥文件进入 api 和 worker 两个容器，环境变量里只有文件的路径；额度大于 0 时照片试穿显示可用、能估价，额度是 0 时不可用；没有同意云处理的提交被拒绝；密钥不在 `docker inspect`、日志和镜像层里 | ✅ 已实测（用假密钥，**没有联系 FASHN**） |
| 对真实 FASHN 提交、扣费、对账 | ❌ **未实测**：需要你的 FASHN 账号和小额预算 |
| **（2026-12-28）** 为搬到服务器做的模拟：镜像导出成文件（85 MB）、删掉、再载入，得到同一个镜像；在一个只有 compose 文件、`.env` 和 `secrets` 的文件夹里用 `--no-build` 启动，两个容器 healthy；用镜像自己生成访问口令 | ✅ 已实测（Docker Desktop） |
| **（2026-12-28）** Linux 文件系统上的权限：口令文件是 600 时容器（uid 10001）读不到，644 时读得到，外面的文件夹是 700 时别的用户进不去；备份命令用 `yixu:local` 时要加 `-u 0` 才写得进备份文件夹 | ✅ 已实测（在 Docker Desktop 自带的 Linux 里，不是真的服务器） |
| **（2026-12-28）** 资源占用：镜像 342 MB；空闲时 api 约 63 MB、worker 约 39 MB 内存；上传 12 张照片时 api 最高 229 MB | ✅ 已实测 |
| 对真实 Stripe（含测试模式）下单、付款、收 Webhook | ❌ **未实测**：需要你的 Stripe 账号和公网 https 地址 |
| 对真实 S3 兼容服务（云厂商或 MinIO）读写 | ❌ **未实测**：拉不到 MinIO 镜像；只有 AWS 官方签名向量、botocore 交叉核对、和会校验签名的假服务测试 |
| 构建里的 Node 阶段（在容器里构建网页应用） | ✅ **2026-12-28 已实测**：这台机器连不上 Docker Hub，用的是 Docker 官方镜像放在 Amazon ECR Public 上的那一份（`public.ecr.aws/docker/library/node:22-slim` 和 `python:3.12-slim`）。从一份只有会提交的文件的干净副本构建成功，容器里构建出的首页和本机构建的逐字节相同 |
| **（2026-12-28）** 从镜像仓库拉取来部署和更新：`YIXU_IMAGE` 指向仓库里的镜像，从镜像里取出 compose 文件，`pull` 加 `up -d --no-build` 更新后容器换成新镜像、数据还在 | ✅ 已实测（用本机临时搭的镜像仓库）。**2026-12-29** 仓库改成公开以后，GitHub 上的自动打包跑通了，镜像是公开的，不登录就能拉取；从 GitHub 拉下来的镜像在本机启动正常。用令牌登录（镜像是私有的时才要）**没有实测** |
| **（2026-12-29）** GitHub 上打包的镜像（提交 `db528dc`）拉到本机运行：里面的程序、网页应用和配置文件与仓库逐个文件相同；api 与 worker healthy，非 root、只读、端口只在回环；浏览器端到端对着容器跑主流程 14 步 + 搭配 8 步 + 自动抠图 10 步；在浏览器里用口令连上服务；程序自己退出后容器自动重新启动；换口令后旧口令失效；从上一个版本（`31f2c46`）用 `pull` 加 `up -d --no-build` 更新，数据和口令还在，浏览器拿到新版本 | ✅ 已实测，浏览器测试 32 步全部通过（单独的项目名和临时数据卷，测完已删除；Docker Desktop，不是真的服务器） |
| **（2026-12-30）** 带新内置图片的镜像（提交 `96b0c7a`）拉到本机运行：镜像里的文件与仓库和本机构建逐个相同；从头启动、重启、程序自己退出、停了再起、换口令；浏览器端到端对着容器跑主流程 15 步 + 搭配 8 步 + 自动抠图 10 步 + 挑衣服 15 步；从 `db528dc` 更新，数据、口令和旧版本里收下的衣服都在 | ✅ 已实测，浏览器测试 48 步全部通过（Docker Desktop，不是真的服务器） |
| Tailscale Serve 给手机提供 HTTPS | ❌ 未实测（没有安装 Tailscale） |
| Caddy 覆盖文件 | ❌ 未实测（拉不到 `caddy` 镜像）；只校验了 compose 语法 |
| 真机访问、PWA 安装 | ❌ 未实测 |
| Linux 主机 | ❌ 未实测（只在 Docker Desktop 上练习） |

## 1. 结构

```
手机 / 浏览器 ──HTTPS──▶ Tailscale Serve 或 Caddy（在你的电脑上终止 TLS）
                                  │  HTTP，仅本机回环
                                  ▼
                       127.0.0.1:8000  ┌──────────────── Docker ────────────────┐
                                       │ api 容器：接口 + 网页应用（同一来源）   │
                                       │ worker 容器：任务进程 + 每小时过期清理   │
                                       │ 命名卷 yixu-data：/data                  │
                                       │   wardrobe.db、media/、audit/            │
                                       └──────────────────────────────────────────┘
```

- 两个容器用**同一个镜像**，只是启动命令不同。
- 接口只发布到 `127.0.0.1`，容器自己监听 `0.0.0.0` 是因为容器内部需要，不代表对外开放。
- 网页应用由接口服务托管，应用与接口是**同一个来源**，不需要跨域配置。

## 2. 文件

| 文件 | 作用 |
|---|---|
| `deploy/docker/Dockerfile` | 多阶段构建：网页应用 → 后端依赖 → 运行镜像 |
| `deploy/docker/compose.yml` | api 与 worker、数据卷、口令 secret、安全选项、环境变量 |
| `deploy/docker/compose.caddy.yml`、`Caddyfile.compose` | 可选：Caddy 反向代理（未实测） |
| `deploy/docker/compose.fashn.yml` | 可选：把 FASHN 云端试穿的密钥文件交给两个容器，用法见 [部署步骤](deploy-steps.md#6-开通云端试穿fashn可选) |
| `.github/workflows/image.yml` | 推送到 `master` 后由 GitHub 自动构建镜像，放到 `ghcr.io/<用户名小写>/yixu`（仓库公开时镜像也是公开的），服务器可以直接拉取，见 [部署到服务器](deploy-server.md)。镜像里的 `/srv/yixu/deploy/` 带着这几个 compose 文件 |
| `.dockerignore` | 不把口令、测试、数据库、`node_modules` 等放进构建上下文 |
| `deploy/docker/secrets/access-token.txt` | 访问口令（自己创建，已被 `.gitignore` 排除，**不要提交、不要发给别人**） |
| `deploy/docker/.env` | 可选：覆盖默认配置（同样被 `.gitignore` 排除） |

## 3. 前置条件

- Docker Desktop（Windows/macOS）或 Docker Engine（Linux），含 Compose v2 以上。
- 项目代码；如果走“预构建网页”的路径，还需要本机有 Node，用来先运行 `npm run build`。
- 能访问基础镜像的来源。**如果你的网络连不上 Docker Hub**（本次开发机就是这样），见下面 5.2。

## 4. 创建访问口令

在项目根目录运行（已有文件会拒绝覆盖，口令不会被打印）：

```bash
python tools/create-access-token.py --path deploy/docker/secrets/access-token.txt
```

- 口令是 43 个字符的随机串。把它填进网页应用“我的 → 试穿服务”的访问口令时，用文本编辑器打开这个文件复制，**不要发到聊天、截图或云盘**。
- Linux 主机上，容器内的用户（uid 10001）要能读到这个文件，可以 `chmod 644` 它；Docker Desktop 上不用。文件所在目录请只让你自己能进入（`chmod 700`）。2026-12-28 在 Docker Desktop 自带的 Linux 里试过：文件是 600 时服务启动失败，报 `PermissionError: [Errno 13] Permission denied: '/run/secrets/yixu_access_token'`；644 加上 700 的目录，容器读得到，别的用户进不去。
- 重新生成口令：删除旧文件后重新运行上面的命令，再 `docker compose ... up -d --force-recreate`，旧口令立刻失效。

## 5. 构建与启动

### 5.1 能访问 Docker Hub 时

```bash
docker compose -f deploy/docker/compose.yml up -d --build
```

这会在容器里用 Node 构建网页应用（`web-built` 阶段）。GitHub 上自动打包走的也是这条路径。

2026-12-28 在开发机上实测过这条路径，是直接用 `docker build` 跑的：这台机器连不上 Docker Hub，两个基础镜像换成了 Docker 官方镜像放在 Amazon ECR Public 上的那一份（`--build-arg PYTHON_IMAGE=public.ecr.aws/docker/library/python:3.12-slim --build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:22-slim`）。用 `docker compose` 加 `.env` 里的 `YIXU_PYTHON_IMAGE`、`YIXU_NODE_IMAGE` 来走这条路径没有单独试。

### 5.2 访问不了 Docker Hub 时（已实测的办法）

1. 先在本机构建网页应用：
   ```bash
   npm ci
   npm run build
   ```
2. 在 `deploy/docker/.env` 里写（跨 Shell 通用，PowerShell 和 Git Bash 都适用）：
   ```
   YIXU_PYTHON_IMAGE=ghcr.io/astral-sh/uv:python3.12-trixie-slim
   YIXU_WEB_STAGE=web-prebuilt
   ```
   - `YIXU_PYTHON_IMAGE`：官方来源（Astral）的 Python 3.12 + Debian 13 镜像，在 GHCR 上，开发机可以访问。以前用的是 Debian 12 的 `python3.12-bookworm-slim`，那个标签从 2026 年 2 月起没有再更新，2026-12-29 换成现在这个，并在它上面重新构建、启动检查过。你也可以换成你信任的其他 Python 3.12 基础镜像。**不要使用来源不明的镜像。**
   - `YIXU_WEB_STAGE=web-prebuilt`：直接复制本机 `apps/mobile/dist/build/h5`，不再需要 Node 镜像。
3. 构建并启动：
   ```bash
   docker compose -f deploy/docker/compose.yml up -d --build
   ```

> `Dockerfile` 里**故意没有** `# syntax=docker/dockerfile:1` 这一行：有这一行时，BuildKit 会先去 Docker Hub 拉取构建前端，在连不上 Docker Hub 的网络里构建会直接失败。

### 5.3 确认启动成功

```bash
docker compose -f deploy/docker/compose.yml ps
```

两个服务都应显示 `healthy`。再检查：

```bash
curl http://127.0.0.1:8000/api/health
```

应返回 `"status":"ok"` 和 `"authentication_configured":true`。浏览器打开 `http://127.0.0.1:8000/` 能看到衣序界面。

检查安全设置是否生效（可选）：

```bash
docker compose -f deploy/docker/compose.yml exec api id
```

应显示 `uid=10001(yixu)`。

## 6. 给手机用

### 2026-11-26 用户协议升级

先停止 API 和 worker，冷备份完整数据卷，再一并更新 API、worker 与 H5。首次启动自动升级至 schema 10，现有会话不会被视为已同意；用户和管理员下次打开时都要主动确认当前协议。回退需恢复升级前的数据卷与程序，不要手工降版本。协议换版步骤见[账号与云存储](storage-design.md)。

### 2026-11-23 安全修复升级

升级前停止 API 与 worker，冷备份完整数据卷（SQLite、媒体、保险库和待删除任务），再一并重建、更新 API、worker 与 H5。API 需要 Python 3.11+ 和锁定的 Pillow 13.0.0；首次启动自动升级至 schema 9，保留购买快照、支付收件箱、权益发放、保险库代次、认证代次和生成结果预留，并增加在途文件删除的磁盘预留与支付异常处理凭据。旧程序不能读取 schema 9；回退须同时恢复升级前的数据卷与配套程序，不能手动降低数据库版本。旧历史订单需人工核对，不能凭当前套餐重建购买条款。保险库进入协议二后旧客户端写入会被拒绝，刷新或重新打开网页获取新版。更换 S3 身份必须先迁到本地并完成待删除任务，操作顺序见 [存储说明](storage-design.md)。每次升级后验证登录、已有图片、排队任务和备份恢复；真实云服务与设备验收须单独执行。

手机需要**受信任的 HTTPS**。推荐用本机上的 Tailscale，不需要开路由器端口，也不需要给手机装证书（未实测，命令来自官方文档，细节见 [HTTPS 部署指南](deployment.md)）：

1. 电脑和手机都安装 Tailscale，登录同一账号，在管理后台启用 MagicDNS 和 HTTPS 证书。
2. 在电脑上（不是容器里）运行：
   ```bash
   tailscale serve --bg --https=443 http://127.0.0.1:8000
   ```
3. 手机连上 Tailscale，打开 `tailscale serve status` 显示的地址，在“我的 → 试穿服务”里填同一个地址和访问口令。装了安卓安装包的手机直接在应用里填（[本机部署的第四部分](deploy-local.md#四安卓安装包)）；镜像要是 2026-12-30 以后的版本。
4. **只用 `serve`，不要用 `funnel`**（那会公开到公网）。使用 Tailscale 时**不要**设置 `YIXU_TRUST_PROXY`。

**Caddy 方案**（局域网自签证书或自己的域名，未实测）：

```bash
YIXU_SITE_ADDRESS=https://192.168.1.50 docker compose -f deploy/docker/compose.yml -f deploy/docker/compose.caddy.yml up -d
```

- 覆盖文件会让 api 不再发布端口，只有 Caddy 能访问它，并设置 `YIXU_TRUST_PROXY=1`。
- 用 `tls internal` 时，**手机需要信任 Caddy 的根证书**；这会让手机信任一个本地 CA，请只安装你自己这台 Caddy 生成的那一份。
- 你需要自己给电脑固定局域网 IP，并把 `YIXU_LAN_BIND` 设成它。不要绑定 `0.0.0.0`。

## 7. 配置

在 `deploy/docker/.env` 里写（不写就用默认值），改完 `docker compose ... up -d` 即可生效：

| 变量 | 默认 | 说明 |
|---|---|---|
| `YIXU_PORT` | `8000` | 发布到本机回环的端口 |
| `YIXU_RETENTION_DAYS` | `30` | 已结束任务及素材的保留天数；`0` 不自动清理 |
| `YIXU_UNATTACHED_MEDIA_HOURS` | `24` | 上传后一直没被任务使用的素材保留小时数 |
| `YIXU_MEDIA_QUOTA_MB` | `2048` | 每个使用者（家庭口令或每个账号）的素材额度；满了返回 507；`0` 不限 |
| `YIXU_MEDIA_TOTAL_QUOTA_MB` | `10240` | 所有人合计的试穿素材上限，防止多个账号各拿一份额度；`0` 不限 |
| `YIXU_MEDIA_DISK_RESERVE_MB` | `64` | 预留磁盘安全空间；接收素材或任务时同时计算尚未生成的结果预留，API 与 worker 使用相同设置 |
| `YIXU_RATE_LIMIT_PER_MINUTE` | `240` | 每个来源地址每分钟请求数；`0` 不限 |
| `YIXU_UPLOAD_LIMIT_PER_MINUTE` | `20` | 每个来源地址每分钟上传次数 |
| `YIXU_AUTH_FAILURE_LIMIT` | `10` | 10 分钟内错误口令达到此数，暂时拒绝该来源里错误或没有口令的请求（正确口令不受影响，见 9） |
| `YIXU_LOCKOUT_EXEMPTS_VALID_TOKEN` | `1` | 设为 `0`：锁定期间连正确口令也拒绝（旧行为） |
| `YIXU_LOCAL_MODEL_URL` / `YIXU_LOCAL_MODEL_HTTP_HOSTS` | 空 | 本地模型地址，及允许明文 http 的精确主机名（如 `host.docker.internal`） |
| `YIXU_TRUST_PROXY` | `0` | 只在前面有你自己的反向代理（Caddy）时设为 `1`，见 9 |
| `YIXU_CLOUD_CREDIT_LIMIT` | `0` | FASHN 云端试穿额度（credit）；默认关闭。开通见 [部署步骤](deploy-steps.md#6-开通云端试穿fashn可选) |
| `YIXU_BUDGET_<服务商编号>` | 未设置即 `0` | 其他付费服务商的额度，用它自己的计费单位；编号大写、`-` 换成 `_`。见 [接入商业试穿API](commercial-api-integration.md) |
| `YIXU_KEY_<服务商编号>` / `YIXU_KEY_<服务商编号>_FILE` | — | 其他付费服务商的密钥，优先用 `_FILE`（Docker secret），不要写成明文环境变量 |
| `YIXU_MEM_LIMIT` / `YIXU_CPUS` | `1g` / `2` | 每个容器的资源上限 |
| `YIXU_VAULT_LIMIT_PER_MINUTE` | `1200` | 已登录用户的云存储请求每分钟上限（照片同步请求多，所以比普通限速高）；`0` 不限 |
| `YIXU_PUBLIC_URL` | 空 | 只在 `compose.stripe.yml` 里需要：对外的 https 地址（付款后用户回到这里）；Stripe 密钥通过 Docker secret 文件提供 |
| `YIXU_S3_ALLOW_PRIVATE_ENDPOINTS` | `0` | 只在 `compose.s3.yml` 里出现：允许云存储地址指向内网/本机（自建 MinIO）；公网云厂商不需要 |
| `YIXU_PYTHON_IMAGE` / `YIXU_NODE_IMAGE` / `YIXU_WEB_STAGE` | 见 5 | 构建参数 |
| `YIXU_IMAGE` | `yixu:local` | 两个容器用的镜像。服务器直接拉 GitHub 上打包好的镜像时，设成 `ghcr.io/<用户名小写>/yixu:latest` |
| `YIXU_TOKEN_FILE` | `./secrets/access-token.txt` | 口令文件路径（相对 `deploy/docker`） |

Stripe 密钥通过 `compose.stripe.yml` 叠加文件提供（`secrets/stripe-secret-key.txt`、`secrets/stripe-webhook-secret.txt`，容器内对应 `YIXU_STRIPE_SECRET_KEY_FILE` / `YIXU_STRIPE_WEBHOOK_SECRET_FILE`），用法见 [账号与云存储](storage-design.md#在线支付stripe-checkout可选默认关闭)。

S3 访问密钥通过 `compose.s3.yml` 叠加文件以 Docker secret 提供（`secrets/s3-access-key-id.txt`、`secrets/s3-secret-access-key.txt`，容器内对应 `YIXU_S3_ACCESS_KEY_ID_FILE` / `YIXU_S3_SECRET_ACCESS_KEY_FILE`），后台和数据库里都不存密钥。

FASHN 云端试穿的密钥通过 `compose.fashn.yml` 叠加文件以 Docker secret 提供（`secrets/fashn-api-key.txt`，容器内对应 `FASHN_API_KEY_FILE`），api 和 worker 都要有：api 用它判断云端试穿可不可用，worker 用它提交。额度写在 `.env` 的 `YIXU_CLOUD_CREDIT_LIMIT`。一步一步的做法见 [部署步骤](deploy-steps.md#6-开通云端试穿fashn可选)。

本地模型口令也支持 `*_FILE` 形式。这些密钥都不要写成明文环境变量，否则 `docker inspect` 能看到。本机模型只监听回环地址时不需要口令。

## 8. 日常运维

```bash
docker compose -f deploy/docker/compose.yml logs -f api      # 看日志（没有访问日志，访问记录在审计日志里）
docker compose -f deploy/docker/compose.yml ps
docker compose -f deploy/docker/compose.yml restart api
docker compose -f deploy/docker/compose.yml stop             # 停止，保留容器和数据
docker compose -f deploy/docker/compose.yml down             # 删除容器，保留数据卷
```

> ⚠️ **`down -v` 会删除数据卷（试穿素材、任务、审计日志）且无法恢复。** 只有在你确定要清空时才用。

服务端自带的运维命令（在 worker 容器里运行，与服务使用同一数据卷）：

```bash
docker compose -f deploy/docker/compose.yml exec worker python -m app.maintenance status
docker compose -f deploy/docker/compose.yml exec worker python -m app.maintenance sweep --dry-run
docker compose -f deploy/docker/compose.yml exec worker python -m app.maintenance audit --tail 50
```

过期清理由 worker 每小时自动运行一次；**worker 停了就不会自动清理**。

### 升级

```bash
docker tag yixu:local yixu:previous                       # 先留一个回滚点
git pull                                                  # 或更新你的代码副本
npm run build                                             # 走“预构建网页”路径时需要
docker compose -f deploy/docker/compose.yml up -d --build
```

数据卷不受影响（已实测：重建镜像后素材数量不变）。**回滚**：`docker tag yixu:previous yixu:local`，再 `docker compose ... up -d --no-build`。注意数据库只会向前升级，如果新版本改过数据库结构，旧版本会拒绝打开它，所以**升级前先做一次备份**。

### 备份与恢复数据卷

**冷备份**（先停服务，保证数据库文件一致；已实测）：

```bash
docker compose -f deploy/docker/compose.yml stop
docker run --rm -v yixu_yixu-data:/data:ro -v "$PWD/backups":/backup --entrypoint sh <你的Python基础镜像> -c "tar czf /backup/yixu-data.tgz -C /data ."
docker compose -f deploy/docker/compose.yml start
```

**先在一个临时卷里验证备份**（已实测：恢复后完整性检查通过，素材数量与文件数一致）：

```bash
docker volume create yixu_restore_test
docker run --rm -v yixu_restore_test:/data -v "$PWD/backups":/backup:ro --entrypoint sh <你的Python基础镜像> -c "tar xzf /backup/yixu-data.tgz -C /data && chown -R 10001:10001 /data"
docker run --rm -u 10001 -v yixu_restore_test:/data --entrypoint python <你的Python基础镜像> -c "import sqlite3,os; c=sqlite3.connect('/data/wardrobe.db'); print(c.execute('PRAGMA integrity_check').fetchone()[0], c.execute('select count(*) from media').fetchone()[0], len(os.listdir('/data/media')))"
docker volume rm yixu_restore_test
```

输出应是 `ok`，以及相等的素材记录数和文件数。

**真正恢复**（会**覆盖**现有数据，先停服务）：

```bash
docker compose -f deploy/docker/compose.yml stop
docker run --rm -v yixu_yixu-data:/data -v "$PWD/backups":/backup:ro --entrypoint sh <你的Python基础镜像> -c "find /data -mindepth 1 -delete && tar xzf /backup/yixu-data.tgz -C /data && chown -R 10001:10001 /data"
docker compose -f deploy/docker/compose.yml start
```

这条覆盖命令已在一个临时卷上实测：旧文件（含隐藏文件和子目录）被清空，数据库完整性检查通过；对真实数据卷操作前仍请先备份当前卷。

- 卷名是“项目名_卷名”，默认 `yixu_yixu-data`，用 `docker volume ls` 确认。
- Windows 的 Git Bash 里路径可能被改写，命令前加 `MSYS_NO_PATHCONV=1`。
- **不要用热拷贝**：数据库是 WAL 模式，服务运行时直接复制文件可能得到不一致的备份。
- **不要把数据卷换成 Windows、NFS 或网络盘的目录挂载**：SQLite 的 WAL 在这些文件系统上不可靠，这也是 `compose.yml` 用命名卷的原因。
- 备份文件含你上传的素材；**开启账号功能后还含有用户名、密码哈希、会话哈希、订单记录，以及（本地磁盘后端时）用户的加密照片和衣橱数据**，请当作隐私数据保管；访问口令文件不要和它放在一起。恢复旧备份会带回旧的账号状态和会话，必要时让管理员重置相关账号密码。
- 使用 S3 后端时，**数据卷备份里没有云端对象**，它们在云厂商那边；请同时按厂商的方式做好存储桶的版本控制/备份。数据库里记着每个块的元数据，两边要对得上才能恢复。
- 创建第一个管理员：`docker compose -f deploy/docker/compose.yml exec api python -m app.admin_cli create-admin 管理员名`（交互输入密码，不进命令行参数和日志）；其余命令 `create-user`、`promote`、`reset-password`、`list`。
- 检查数据库和存储是否一致（只读）：`docker compose ... exec api python -m app.maintenance check-storage [--deep] [--delete-orphans]`，见 [账号与云存储](storage-design.md)。
- 切换云存储后端后搬运已有数据：`docker compose ... exec api python -m app.maintenance migrate-storage --to s3|local [--dry-run] [--limit N]`，可中断续跑。

## 9. 安全设计与已知限制

**已经做到的**

- 容器以非 root（uid 10001）运行，根文件系统只读，`/tmp` 为内存盘，丢弃全部 Linux 能力，禁止提权，限制进程数、内存和 CPU。
- 访问口令通过 Docker secret 文件提供：不在环境变量、镜像层和日志里（已检查 `docker history` 和 `docker inspect`）。运行镜像里没有 `node_modules`、测试、`.env`、数据库、口令文件。
- 端口只发布到 `127.0.0.1`。口令错误会限速并临时锁定来源地址（不影响带正确口令的请求）；上传大小、图片格式和像素、存储额度都有限制。
- 网页应用有严格的内容安全策略（CSP）：只能加载自己的脚本，只能连接自己（所以本服务托管的网页应用只能连接本服务），不能被嵌入其他页面。接口回复使用 `default-src 'none'; sandbox`。
- 网页应用构建时已移除 uni-app 运行时每次启动都会请求 DCloud CDN 图片的行为；端到端测试会在应用访问任何其他来源时失败。
- 不信任客户端自带的转发头：服务关闭了 uvicorn 的代理头处理，只有设置了 `YIXU_TRUST_PROXY=1` **且**直连对端是私有/回环地址时，才采信转发头里最右一跳的合法 IP。

**设计取舍和已知限制（没有改，请知悉）**

| 项目 | 说明 | 建议 |
|---|---|---|
| 数据落盘未加密 | 数据库和素材文件是明文保存在卷里 | 给 Docker 所在的磁盘开启系统级加密（BitLocker / LUKS / FileVault） |
| 错误口令锁定按来源地址计 | Docker 下服务看到的来源都是网关地址（实测 `172.19.0.1`），所有访问者共用一个计数。**已改进（2026-11-19）**：带**正确口令**的请求不受锁定、也不占用别人的限速额度；只有错误或没有口令的请求会被锁定（实测：12 次错误猜测后返回 429，正确口令仍是 200）。代价：锁定期间攻击者仍可继续猜口令，只是拿到的都是 429，猜对了才会是 200，所以**口令必须足够随机**（用 `tools/create-access-token.py` 生成，43 字符，别自己编）。想恢复“锁定连正确口令也拒绝”的旧行为：`YIXU_LOCKOUT_EXEMPTS_VALID_TOKEN=0` | 用生成的口令；不要把服务暴露给不可信的人 |
| 账号登录锁定与限速同样在内存里 | 同一来源对同一用户名 5 次失败锁 15 分钟（别的地址不受影响），同一用户名跨所有来源累计 30 次失败也会暂时锁住（防分散猜密码，代价是被人刻意攻击时本人也会被短暂锁住）；已登录用户按用户 id 限速 | 单进程部署，用户很多时需重新设计 |
| 限速和锁定在进程内存里 | 重启即清零，也**不支持多进程** | 保持 api 单进程，不要加 `--workers` |
| 数据库繁忙时返回 503 | api 和 worker 共用一个 SQLite 文件。人为的高强度并发写入压测中出现过一次等待超时，现在会返回 `503 database_busy`（带 `Retry-After`，这次请求没有生效），不再是匿名的 500。正常使用的写入量远低于压测 | 收到 503 稍后重试 |
| 本地模型地址必须是 HTTPS 或回环 | 默认 `YIXU_LOCAL_MODEL_URL` 对非回环的 `http://` 一律拒绝。**已提供显式白名单（2026-11-19）**：模型跑在 Docker 宿主机上时，设 `YIXU_LOCAL_MODEL_URL=http://host.docker.internal:9000` 和 `YIXU_LOCAL_MODEL_HTTP_HOSTS=host.docker.internal`。白名单只认精确主机名，不接受 `*`、`0.0.0.0` 和网段；模型口令会明文走这一跳，所以只用于同一台机器。2026-12-26 在 Docker Desktop 上实测：模型服务在宿主机上只监听 `127.0.0.1:9000`，容器照这两项设置连上了它，并完成一次真实试穿；Linux 主机上没有测过 | 能用 HTTPS 就用 HTTPS |
| 审计日志由 api 和 worker 两个进程追加 | 轮换瞬间极小概率丢一行 | 影响很小，可接受 |
| 依赖哈希、基础镜像摘要 | **依赖已改为逐文件校验哈希（2026-11-19）**：镜像用 `services/api/requirements.docker.txt`（19 个包，由 `tools/lock-hashes.py` 从 PyPI 生成，`--require-hashes --only-binary=:all:`）。实测：给 `h11` 写一个错误的哈希，安装会报 “THESE PACKAGES DO NOT MATCH THE HASHES” 并失败。基础镜像仍默认按标签；想固定到摘要：`ghcr.io/astral-sh/uv@sha256:e5b65587bce7de595f299855d7385fe7fca39b8a74baa261ba1b7147afa78e58`（本次练习用的） | 改了依赖版本后用 `lock-hashes.py` 重新生成 |
| 没有 HSTS、没有 TLS | 这些由前面的 Tailscale/Caddy 负责（Caddy 覆盖文件里加了 HSTS 头） | |
| `npm audit` 有 40 条告警 | 多为 uni-app 固定版本的构建工具链传递依赖；只存在于构建阶段，不会进入运行镜像 | 构建环境只构建你自己的代码 |

## 10. 故障排查

| 现象 | 可能原因 |
|---|---|
| 构建报 `failed to fetch anonymous token ... auth.docker.io` | 连不上 Docker Hub。见 5.2；并确认 `Dockerfile` 第一行没有 `# syntax=` |
| `secret file ... not found` 之类 | 还没创建 `deploy/docker/secrets/access-token.txt` |
| api 启动后马上退出，日志里是 `ValueError` | 环境变量格式不对（例如 `YIXU_RETENTION_DAYS` 不是整数，`YIXU_LOCAL_MODEL_URL` 是非回环 http） |
| api 日志提示读不了口令文件（Linux） | 口令文件权限；容器用户 uid 10001 需要能读 |
| 手机提示“连接失败” | 电脑睡眠或 Tailscale 断开；服务地址与浏览器地址不一致；手机上不能填 `localhost` |
| 429 | 触发限速或口令锁定，等待或 `restart api`；见 9 |
| 503 `database_busy` | 数据库短暂繁忙，稍后重试 |
| 507 | 存储额度已满，清理任务或调高 `YIXU_MEDIA_QUOTA_MB` |
| `worker` 显示 `unhealthy` | 任务进程退出了，看 `logs worker` |
| 页面空白，控制台出现 CSP 报错 | 说明网页应用在访问其他来源；本服务托管的网页应用只能连接自己 |

## 11. 上线前检查清单

- [ ] 口令文件来自 `tools/create-access-token.py`，没有出现在聊天、仓库、截图里
- [ ] `docker compose ps` 里 `PORTS` 只有 `127.0.0.1:...`，没有 `0.0.0.0`
- [ ] 访问全程是 HTTPS；没有使用 Tailscale Funnel
- [ ] 使用 Tailscale 时没有设置 `YIXU_TRUST_PROXY`；使用 Caddy 时设置了，并且 api 没有发布端口
- [ ] 做过一次数据卷备份，并实际恢复验证过
- [ ] 清楚照片默认保存在浏览器里，换设备要用加密备份；若开启了云存储，已读 [账号与云存储](storage-design.md) 的限制，并且没有宣称“丢了密码也能找回”
- [ ] 开启账号功能时：第一个管理员已用命令行创建；注册方式符合预期（默认关闭）；S3 密钥文件权限正确、没有出现在聊天或仓库里
- [ ] Docker 所在磁盘已加密
- [ ] 云端额度保持为 0，或是你明确设定的小额预算
- [ ] 清楚没有邮件找回密码（只有管理员发的一次性重置码）、没有退款联动、没有独立安全审计，也没有对真实云厂商和真实 Stripe 做过联调
- [ ] 开启在线支付时：Webhook 地址 Stripe 能访问到；`/admin/` 没有无必要地暴露在公网；先用 Stripe 测试模式走通一遍

## 附：这次部署练习中发现并修复的问题

| 问题 | 影响 | 处理 |
|---|---|---|
| uvicorn 默认信任来自回环的 `X-Forwarded-For` | 限速和错误口令锁定可以被轮换这个头绕过（用测试客户端测不出来，只有真实服务才会出现） | 关闭代理头处理；只在受信任的私有对端采信；加了真实 uvicorn 的回归测试，并在容器里复测 |
| 网页应用每次启动 3 秒后会请求 DCloud 的 CDN 图片 | 一个未经请求的第三方连接，与“默认不联网”的说法不符 | 构建时移除；端到端测试禁止访问任何其他来源 |
| 数据库等待超时返回匿名 500 | 客户端无法判断请求是否生效 | 改为 503 `database_busy`，并有测试 |
| 模块导入时就读取环境并创建应用 | 导入即有副作用，容器启动入口不清晰 | 移除，改用 `app.server` 入口 |
| `# syntax=` 指令依赖 Docker Hub | 连不上 Docker Hub 的网络里无法构建 | 删除该指令 |
| 缺少 CSP 和 `*_FILE` 密钥支持 | 万一被注入脚本，口令可能被发往别处；容器里只能把密钥放进环境变量 | 增加 CSP 和 `*_FILE` |
