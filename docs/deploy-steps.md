# 部署步骤

把衣序跑在自己的电脑上，给自己的手机用。动手前先看 [部署前的准备](deploy-prep.md)，里面有现在能不能部署的结论和要准备的东西。要跑在租来的服务器上，看 [部署到服务器](deploy-server.md)。

只打算用“直接运行，加本机模型”这一种做法的话，看 [本机部署](deploy-local.md) 就够了：它把启动、装 Tailscale、手机上打开和添加到主屏幕一步一步写开了。这一份是简版，另外多了 Docker 和云端试穿。

- 命令都在 PowerShell 里运行，位置是项目根目录 `D:\ccfile\AI_try_on`。
- 第 2 步有两种方式，选一种，区别见 [部署前的准备](deploy-prep.md#先决定三件事)。
- 第 1、2 步在这台电脑上实际跑过（2026-12-26）。第 3、4 步需要 Tailscale 和手机，**没有跑过**，命令来自 Tailscale 的官方文档。哪些跑过、哪些没有，见[最后一节](#哪些步骤实际跑过)。
- 第 6 步是可选的：开通按张收费的云端试穿（FASHN）。不做也能用。

## 1. 构建网页应用

```powershell
npm run build
```

看到 `DONE  Build complete.` 就好了，结果在 `apps/mobile/dist/build/h5`。换了电脑，或者更新代码后 `package-lock.json` 有变化，先运行一次 `npm ci`。

构建要 Node.js 22.12 或更新的版本。2026-12-29 这台电脑默认的是 22.9.0，直接构建会失败，提示 `require() of ES Module ... not supported`；先换成 24.24.0，做法见 [本机部署](deploy-local.md#11-构建网页应用)。已有的构建和现在的代码一致，代码没有更新时可以跳过这一步。

## 2. 启动服务

### 方式一：直接运行

**2.1 生成访问口令**

```powershell
python tools/create-access-token.py
```

口令写在 `services/api/.data/access-token.txt` 里，不会显示在屏幕上。提示文件已经存在、没有覆盖，说明以前生成过，接着用就行。

**2.2 启动模型服务**（不要 AI 试穿就跳过）

另开一个终端窗口：

```powershell
cd services\local-models\fashn-vton
```

```powershell
.venv\Scripts\python.exe server.py
```

出现 `model ready` 就好了，这台电脑上大约 7 秒。它只监听 `127.0.0.1:9000`。这个窗口要一直开着。

**2.3 启动衣序**

回到项目根目录的那个窗口。要 AI 试穿，先告诉它模型在哪（不要就跳过这一条）：

```powershell
$env:YIXU_LOCAL_MODEL_URL = "http://127.0.0.1:9000"
```

然后启动：

```powershell
python tools/start-server.py
```

出现 `Yixu private server: API http://127.0.0.1:8000, serving app from ...` 就好了。这个窗口也要一直开着，按 Ctrl+C 停止。

**2.4 在电脑上确认**

```powershell
curl.exe http://127.0.0.1:8000/api/health
```

应该看到 `"status":"ok"` 和 `"authentication_configured":true`。再用浏览器打开 <http://127.0.0.1:8000/>，能看到衣序。

### 方式二：Docker

**2.1 打开 Docker Desktop**，等它显示正在运行。

**2.2 访问口令**

这台电脑上 2026-11-18 已经生成过一个，在 `deploy/docker/secrets/access-token.txt`，可以接着用。想换新的，先删掉这个文件，再运行：

```powershell
python tools/create-access-token.py --path deploy/docker/secrets/access-token.txt
```

**2.3 写配置文件**

这台电脑连不上 Docker Hub，要换一个能连上的基础镜像，并让它直接用第 1 步构建好的网页应用。

```powershell
notepad deploy\docker\.env
```

记事本问要不要新建文件，选“是”，写进下面两行后保存：

```
YIXU_PYTHON_IMAGE=ghcr.io/astral-sh/uv:python3.12-trixie-slim
YIXU_WEB_STAGE=web-prebuilt
```

要 AI 试穿，再加两行。模型服务跑在电脑上，不在容器里，这两行让容器找到它：

```
YIXU_LOCAL_MODEL_URL=http://host.docker.internal:9000
YIXU_LOCAL_MODEL_HTTP_HOSTS=host.docker.internal
```

**2.4 更新基础镜像**

2026-12-29 更新过一次，这台电脑上现在是官方 2026-12-17 发布的那一份（Debian 13、Python 3.12.16）。隔了几个月再部署时，重新下载一次：

```powershell
docker pull ghcr.io/astral-sh/uv:python3.12-trixie-slim
```

下载不动也可以先跳过，用本机已有的那一份。

以前这里写的是 `python3.12-bookworm-slim`（Debian 12）。那个标签在官方仓库里从 2026 年 2 月起没有再更新，重新下载拿到的还是旧的那一份，所以换成了上面这个；`deploy\docker\.env` 里要是还写着旧的名字，照 2.3 改过来。

**2.5 构建并启动**

```powershell
docker compose -f deploy/docker/compose.yml up -d --build
```

**2.6 在电脑上确认**

```powershell
docker compose -f deploy/docker/compose.yml ps
```

`api` 和 `worker` 都应该是 `healthy`，端口一栏只有 `127.0.0.1:8000`，没有 `0.0.0.0`。

```powershell
curl.exe http://127.0.0.1:8000/api/health
```

应该看到 `"status":"ok"` 和 `"authentication_configured":true`。再用浏览器打开 <http://127.0.0.1:8000/>，能看到衣序。

**2.7 启动模型服务**（不要 AI 试穿就跳过）

和方式一的 2.2 一样，另开一个终端窗口运行。容器不用重启，模型好了它自己会发现。

## 3. 让手机通过 HTTPS 访问

手机只能通过受信任的 HTTPS 使用。下面用 Tailscale：只有登录了你账号的设备能打开，证书自动签发，不用开路由器的端口。准备工作见 [部署前的准备](deploy-prep.md#必须有要在手机上用)。

在电脑上运行：

```powershell
tailscale serve --bg --https=443 http://127.0.0.1:8000
```

看它给的地址，样子是 `https://电脑名.你的网络名.ts.net`：

```powershell
tailscale serve status
```

注意三点：

- **只用 `serve`，不要用 `funnel`。** `funnel` 会把服务公开到公网。
- 用 Tailscale 时，启动衣序**不要**加 `--trust-proxy`，Docker 的配置文件里也不要写 `YIXU_TRUST_PROXY`。
- 不再给手机用时关掉它：

```powershell
tailscale serve --https=443 off
```

## 4. 手机上第一次使用

1. 手机打开 Tailscale 并连上，用浏览器打开第 3 步的地址。地址栏应该有正常的锁，没有证书警告。
2. 进“我的 → 试穿服务”。服务地址填浏览器地址栏里的那个地址，不带后面的路径。
3. 填访问口令，点“保存并连接”，应该显示“已连接”。口令在电脑上的这个文件里：方式一是 `services/api/.data/access-token.txt`，方式二是 `deploy/docker/secrets/access-token.txt`。
4. “我的 → 添加到主屏幕”。等那一页出现“离线打开已经准备好”再离开，之后断网或电脑关机时衣橱也能打开。
5. “我的 → 存储空间”里打开“防止浏览器自动清除”。

手机上的衣橱和电脑浏览器里的衣橱是各自独立的两份，手机第一次打开是空的。要把一边的搬到另一边，用“我的 → 备份与导出”。

安卓手机也可以不用浏览器，装安装包，见 [本机部署的第四部分](deploy-local.md#四安卓安装包)。服务要是 2026-12-30 以后的版本，旧版本不回答安装包里的页面。

## 5. 验收清单

- [ ] 电脑上 `/api/health` 返回 `"status":"ok"`
- [ ] 手机地址栏有正常的锁
- [ ] “我的 → 试穿服务”显示“已连接”
- [ ] 开了模型服务：照片试穿写着可用，用一张本人或已经同意的人的照片试一件上装，能出图
- [ ] 没开模型服务：几种试穿都写着“不可用”和原因。这是对的，不是出错
- [ ] 添加到主屏幕以后，打开飞行模式，衣橱还能打开
- [ ] 故意填错口令十次，之后提示错误次数过多；等 10 分钟或重启服务后恢复
- [ ] 导出一次加密备份，再恢复一次，确认能恢复

## 6. 开通云端试穿（FASHN，可选）

不做这一节也能用。本机模型已经能试穿，云端是备选，默认关着，开了才会花钱。先知道四件事：

- **从来没有用真实的账号和付费请求跑过。** 代码只用模拟的请求测过。这次验证到“密钥和额度生效、能估价”为止，用的是假密钥，见[最后一节](#哪些步骤实际跑过)。第一次真的用，照 6.5 做，额度设小。
- **图片会发给境外的第三方。** FASHN 的官方文档写明不用你的图片训练模型，发过去的照片处理完就删，结果图留 60 分钟；每次请求的记录（没有图片）不会自动删除。这是 2026-12-28 读到的，摘要和链接见 [部署到服务器](deploy-server.md#61-选哪家)，开通前请自己再看一遍它网站上现在的条款。
- **每张 1 credit，额度是所有人合计的。** 1 credit 是 0.075 美元，最少买 100 credit。额度用完就不能再提交，不会自动充值。
- **本机模型失败不会自动换成云端。** 用哪个由你在页面上选。云端一次只能试一件。

### 6.1 准备密钥和额度

1. 在 FASHN 注册，买少量 credit，在它的后台生成 API Key。
2. 把 Key 存成一个文件，两种方式都用它：

```powershell
notepad deploy\docker\secrets\fashn-api-key.txt
```

记事本问要不要新建文件，选“是”，把 Key 粘贴进去，只有这一行，保存。这个文件夹不进版本库。换了电脑、还没有这个文件夹时，先新建它。**Key 不要发到聊天里，不要截图。**

3. 定一个额度，是个整数，比如 5，意思是最多生成 5 张。

### 6.2 方式一：直接运行

在启动衣序的那个窗口里，运行 2.3 的启动命令之前，多设两项：

```powershell
$env:FASHN_API_KEY_FILE = (Resolve-Path deploy\docker\secrets\fashn-api-key.txt).Path
```

```powershell
$env:YIXU_CLOUD_CREDIT_LIMIT = "5"
```

然后照 2.3 启动。这两项只在当前窗口里有效，每次新开窗口启动都要再设一遍。

### 6.3 方式二：Docker

在 `deploy/docker/.env` 里加一行额度：

```
YIXU_CLOUD_CREDIT_LIMIT=5
```

启动时多带一个文件：

```powershell
docker compose -f deploy/docker/compose.yml -f deploy/docker/compose.fashn.yml up -d --build
```

以后每次运行 `up`（更新、换口令）都要带上这两个 `-f`。少带了后面那个，容器会被重建成没有 FASHN 的样子，数据不受影响，带上再运行一次就回来了。

### 6.4 确认生效

打开衣序，连上试穿服务，进“AI 试穿”，在“试穿服务”里选“FASHN 照片试穿（可选）”。下面出现价格说明“每张 1 credit，实际价格以服务商的账单为准。”和第二个勾选框“同意把这次的图片发送给 FASHN 照片试穿（可选），并了解它的保留政策”，“生成试穿照片”可以按，就是生效了。

提示“还没有填写 FASHN 的密钥，或者额度是 0。”，“生成试穿照片”按不了，说明没有生效：密钥文件是空的或者位置不对，或者额度没有设、设成了 0。

这里只能看出密钥文件读到了、额度大于 0，**看不出密钥对不对**。密钥填错了，要到 6.5 真的提交一次才会知道。

### 6.5 第一次真的使用

这一步要花钱，只能你来做。

1. 额度先设成 2 或 3。
2. 选一张本人或已经同意的人的照片，选一件上装，“试穿服务”选 FASHN，两个勾选框都勾上，点“生成试穿照片”。
3. 出图以后，到 FASHN 的后台看这一次扣了多少，应该正好是 1 credit。
4. 任务如果停在“提交结果待核对”，**不要再点一次生成**。这表示不确定对方收没收到，先到 FASHN 的后台看有没有这一次的记录和扣费。

完整的联调清单（故意失败一次看扣不扣费、断网一次看会不会重复扣费）见 [接入商业试穿 API](commercial-api-integration.md#7-测试)。做完把结果告诉我，哪一步和上面写的不一样，就说明代码或文档要改。

### 6.6 关掉

方式一：不设 6.2 的两项，重新启动。方式二：把 `.env` 里的额度改成 0 或者删掉那一行，启动命令不带 `compose.fashn.yml`。不再用的话，把密钥文件删掉，并在 FASHN 的后台作废这个 Key。

## 日常使用

**每次开机后**

- 方式一：先启动模型服务（2.2），再启动衣序（2.3）。
- 方式二：打开 Docker Desktop，两个容器会自己恢复；要 AI 试穿再启动模型服务（2.2）。
- Tailscale 的 `serve` 带了 `--bg`，设置应该会一直保留，这一点没有在这台电脑上试过。重启后手机打不开时，运行 `tailscale serve status` 看一下，没有了就把第 3 步的命令再运行一次。

**停止**

- 方式一：在两个窗口里各按一次 Ctrl+C。
- 方式二，停下来但保留数据：

```powershell
docker compose -f deploy/docker/compose.yml stop
```

不要用 `down -v`，它会把数据卷一起删掉，恢复不了。

**备份**

- 衣橱在手机的浏览器里。定期在“我的 → 备份与导出”里导出，存到手机以外的地方。这一份最重要。
- 服务端只有试穿用的照片、生成的图和任务记录。方式一：停掉服务，把 `services/api/.data/` 整个复制走，不要带上里面的 `access-token.txt`。方式二：见 [Docker 部署手册](docker-deployment.md#备份与恢复数据卷)。

**更新到新版本**

先停掉服务并备份，数据库只会向前升级，退不回旧版本。然后：

```powershell
git pull
```

```powershell
npm run build
```

方式一重新启动衣序；方式二重新运行 2.5 的命令。手机上的应用会在页面顶部提示“有新版本”，点“刷新”。

如果这次更新改了 `package-lock.json`，在构建前先运行 `npm ci`；改了 `services/api/requirements.lock`，方式一还要更新后端环境，做法见 [快速开始](quickstart.md)。

**换口令**

删掉口令文件，重新生成，再重启服务（方式二用 `docker compose -f deploy/docker/compose.yml up -d --force-recreate`）。旧口令马上失效，手机上要填新的。

## 出问题时

| 现象 | 多半是 |
|---|---|
| 启动时提示 `No access token found` | 还没有生成访问口令，做 2.1 |
| 浏览器打开是空白页或 404 | 没有先运行 `npm run build` |
| 启动时提示端口被占用 | 8000 被别的程序用了。方式一加 `--port 8001`，方式二在 `.env` 里写 `YIXU_PORT=8001`，第 3 步的地址也跟着改 |
| Docker 构建报 `auth.docker.io` | `deploy/docker/.env` 没有写，或者文件名不对（要正好是 `.env`，不是 `.env.txt`） |
| 试穿写着“试穿模型没有启动” | 模型服务的窗口关了，重新做 2.2 |
| 试穿写着“电脑上还没有安装试穿模型” | 启动衣序前没有设 `YIXU_LOCAL_MODEL_URL`（方式一的 2.3），或者 `.env` 里少了那两行（方式二的 2.3） |
| 手机打不开地址 | 电脑睡眠了，衣序没有启动，手机上的 Tailscale 没有连上，或者 `tailscale serve` 被关掉了 |
| 手机提示证书不受信任 | Tailscale 后台没有打开 HTTPS 证书，或者用了 IP 地址而不是 `ts.net` 的地址 |
| 页面能打开，但提示连不上服务 | “试穿服务”里填的地址和浏览器地址栏里的不一样 |
| 提示错误次数过多、请求过于频繁 | 触发了锁定或限速。等 10 分钟，或者重启服务 |

更多情况见 [HTTPS 部署与手机访问](deployment.md#8-排障) 和 [Docker 部署手册](docker-deployment.md#10-故障排查)。

## 哪些步骤实际跑过

在这台电脑上（Windows 11，Node 24.24.0，Python 3.12.10，Docker Desktop 29.8.0）。没有写日期的是 2026-12-26 跑的。

| 步骤 | 状态 |
|---|---|
| 1 构建 | 跑过 |
| 2 方式一：生成口令、启动、健康检查、口令校验 | 跑过，用的是临时的口令和数据目录，端口 8011 |
| 2 方式一，加模型：一次真实试穿 | 跑过，23 秒出图 |
| 2 方式二：构建镜像、启动、健康检查、口令校验、删掉容器再建后数据还在 | 跑过，用的是单独的项目名、临时数据卷和端口 8012 |
| 2 方式二，加模型：容器连电脑上的模型，一次真实试穿 | 跑过，22 秒出图 |
| 2 方式二的 2.4：更新基础镜像 | 2026-12-29 跑过：新的基础镜像一次下载成功，在它上面重新构建、启动检查过，见 [验收记录](verification.md) |
| 3 Tailscale | **没有跑**，这台电脑没有装 Tailscale |
| 4 手机上使用、添加到主屏幕 | **没有跑**，需要真机 |
| 6 开通 FASHN：密钥文件和额度生效，照片试穿变成可用，估价 1 credit，没有同意云处理的提交被拒绝，额度是 0 时不可用 | 2026-12-28 跑过，两种方式各一次，用的是**假密钥**，没有向 FASHN 发任何请求。密钥文件故意存成带 BOM 的格式，也能读对 |
| 6.4 页面上选 FASHN 以后的样子 | 2026-12-28 在浏览器里看过，额度 5 和额度 0 各一次，用的是假密钥，页面没有向衣序以外的地址发请求。页面是把“试穿服务”预先设成 FASHN 打开的，**没有用手在选择器里点选** |
| 6.5 真实的 FASHN 请求、扣费、对账 | **没有跑**，要真实的账号和付费 |
| 更新到新版本、换口令 | 这次没有跑。Docker 的升级和回滚 2026-11-18 练习过，见 [Docker 部署手册](docker-deployment.md#升级)。换口令 2026-12-29 按方式二的写法跑过一次，用的是 GitHub 上打包的镜像：旧口令马上失效，新口令能用，数据还在；方式一的没有跑 |

没有跑过的几步，第一次做时请按第 5 节的验收清单逐项确认，哪一步不对，把提示的原文告诉我。口令不要发出来。
