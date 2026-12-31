# 部署到服务器

把衣序跑在一台自己租的 Linux 服务器上，只给自己和家人用，试穿用商业 API，不在服务器上跑模型。按 2026-12-28 定下的情况写：服务器在境外或香港，系统是 Ubuntu 或 Debian，手机通过 Tailscale 访问。

跑在自己电脑上的做法见 [部署步骤](deploy-steps.md)，这份文档只讲服务器。

- **我没有服务器，服务器上的命令没有在真的服务器上跑过。** 能在这台电脑上模拟的都模拟过，Docker、GitHub 和 FASHN 的部分对照了官方文档。哪些跑过、哪些没有，见[最后一节](#哪些步骤实际跑过)。
- 服务器不用大，1 核 2 GB 内存就够，不需要显卡。
- 服务器不对公网开放网页，只有登录了你 Tailscale 账号的设备能打开。
- 镜像由 GitHub 自动打包，服务器直接拉取，不用在服务器上放源代码，也不用装 Node 和 Python。GitHub 打包不了或者连不上时，还有一个在电脑上打包再传过去的办法。
- 仓库在 2026-12-29 改成了公开的，打包出来的镜像也是公开的，服务器不用登录就能拉取。公开的只有程序和文档；访问口令、密钥和照片不在仓库里，也不在镜像里。
- 商业 API 现在能直接用的只有 FASHN 一家，选哪家、怎么配置见[第 6 节](#6-商业-api)。
- 口令、令牌和密钥都不要发到聊天里，不要截图。

```
你的电脑 ── 推送代码 ──▶ GitHub ── 自动打包 ──▶ 镜像（公开）
                                                │ 服务器拉取
                                                ▼
手机（装了 Tailscale）                  衣序的两个容器：接口和网页、任务进程
   │  HTTPS，只在你的 Tailscale 网络里          ▲            │ HTTPS
   ▼                                            │            ▼
服务器上的 Tailscale ── HTTP，只在服务器内部 ───┘         FASHN（生成试穿照片）
```

## 1. 选服务器

| 项目 | 要求 |
|---|---|
| 处理器 | x86-64（也叫 amd64），1 核就能跑。**不要选 ARM 的机型**，打包出来的镜像是 x86-64 的 |
| 内存 | 2 GB。1 GB 会偏紧 |
| 磁盘 | 20 GB 以上 |
| 系统 | Ubuntu 24.04 LTS。22.04 LTS 和 Debian 也可以 |
| 入站端口 | 只留 SSH（22）。**不要开 8000、80、443**，手机走 Tailscale，不需要它们 |
| 带宽 | 越大越好。照片先传到服务器，再由服务器发给 FASHN |

内存和磁盘的依据是 2026-12-28 在这台电脑的 Docker 里量的：

| 项目 | 量到的结果 |
|---|---|
| 镜像 | 按 GitHub 的方式打包是 259 MB；在这台电脑上打包是 342 MB（基础镜像不同），导出成文件是 85 MB |
| 空闲时 | 接口容器约 63 MB 内存，任务容器约 39 MB，处理器占用接近 0 |
| 上传 12 张照片（6 张是 1200 万像素） | 接口容器最高 229 MB，处理时占满一个核，大照片每张约 1.4 秒 |
| 这 12 张照片占的磁盘 | 141 MB（合成的测试图，真实照片会小一些） |

试穿用的照片和结果图默认每个使用者最多 2 GB、所有人合计 10 GB，结果保留 30 天。

## 2. 准备镜像

两种办法，选一种。推荐办法一。

### 办法一：GitHub 自动打包，服务器直接拉取

每次把代码推送到 `master`，GitHub 会自动构建镜像，先检查它能启动，再放到 `ghcr.io/engineemomo/yixu`。配置在 `.github/workflows/image.yml`。

仓库是公开的，镜像也是公开的，任何人不用登录都能拉取（2026-12-29 实测）。镜像里只有程序，和公开的仓库里的一样；访问口令、FASHN 的密钥和照片在服务器的 `secrets` 文件夹和数据卷里，不在镜像里。想让镜像只有自己能拉，在 GitHub 上这个镜像自己的页面里把它改成私有的，然后要做 2.2。

GitHub 的官方计费页写着（2026-12-28 读的）：容器镜像的存储和流量目前免费；公开仓库用普通的机器运行自动打包是免费的。仓库改回私有的话，运行自动打包会用每月的免费额度：免费账户每月 12 美元，普通的 Linux 机器每分钟 0.006 美元，合 2000 分钟；额度用完以后，账户里没有有效的付款方式就不再运行，到下一个计费周期恢复。

**2.1 确认打包成功**

打开 GitHub 上这个仓库的 Actions 页，找名字是 Image 的那一项，最新一次是绿色的对勾就好了。2026-12-29 的那一次是绿色的，一次不到一分钟。

是红色的叉时，点进去看。失败在最后的发布那一步时，页面上会有一条红色的提示，写着镜像仓库的回答；把提示的原文告诉我。

仓库还是私有的时候（2026-12-28），这一项没有启动，GitHub 提示 `The job was not started because recent account payments have failed or your spending limit needs to be increased`。这是 GitHub 账户计费的问题，不是打包流程的问题，做法见[出问题时](#出问题时)。仓库改成公开以后它就能运行了。

**2.2 镜像改成私有以后才要做：生成一个只读的令牌**

现在镜像是公开的，这一步跳过。

镜像是私有的时，服务器要凭令牌拉取。GitHub 的镜像仓库只认 classic 这一种令牌。

1. 在 GitHub 点右上角头像，进 Settings → Developer settings → Personal access tokens → Tokens (classic)。
2. 点 Generate new token，选 Generate new token (classic)。
3. Note 填 `yixu server`。Expiration 选一个你能接受的期限。
4. 权限**只勾 `read:packages`**，别的都不勾。
5. 点 Generate token，复制出来。**它只显示这一次**，先留在页面上，做完 4.1 再关。

这个令牌只能下载你的镜像，不能改代码。过期以后服务器拉不到新版本，已经在跑的不受影响，到时候重新生成一个、在服务器上重新登录就行。

### 办法二：在电脑上打包，再传过去

GitHub 打包不了、或者服务器连不上 GitHub 时用。在这台电脑的 PowerShell 里运行，位置是项目根目录 `D:\ccfile\AI_try_on`。先打开 Docker Desktop，等它显示正在运行。

**2.3 构建网页应用**

```powershell
npm run build
```

**2.4 构建镜像**

这台电脑连不上 Docker Hub，先设两项（已经按 [部署步骤](deploy-steps.md) 方式二写过 `deploy\docker\.env` 的话，这两条可以跳过）：

```powershell
$env:YIXU_PYTHON_IMAGE = "ghcr.io/astral-sh/uv:python3.12-trixie-slim"
```

```powershell
$env:YIXU_WEB_STAGE = "web-prebuilt"
```

```powershell
docker compose -f deploy/docker/compose.yml build
```

**2.5 导出成一个文件**

```powershell
docker save yixu:local -o deploy/docker/yixu-image.tar
```

文件大约 85 MB，不会进版本库。

**2.6 传到服务器**

把下面这一行里的用户名和地址换成你服务器的，以后的几条命令都用它：

```powershell
$server = "用户名@服务器地址"
```

在服务器上建一个文件夹：

```powershell
ssh $server "mkdir -p yixu/secrets && chmod 700 yixu/secrets"
```

把镜像和两个配置文件传过去：

```powershell
scp deploy/docker/yixu-image.tar deploy/docker/compose.yml deploy/docker/compose.fashn.yml "${server}:yixu/"
```

路径要照这样写成相对的，不要写成 `D:\...`，带盘符的路径 `scp` 可能认错。

## 3. 在服务器上装 Docker

登录服务器，把用户名和地址换成你的：

```powershell
ssh 用户名@服务器地址
```

从这里到第 6 节，命令都在服务器上运行。你是用 root 登录的话，命令前面的 `sudo` 可以去掉。

下面是 Docker 官方文档里 Ubuntu 的装法（2026-12-28 读的），整段复制运行：

```bash
sudo apt update
sudo apt install ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF

sudo apt update
```

系统是 Debian 时，把上面两处 `linux/ubuntu` 换成 `linux/debian`，把 `Suites:` 那一行换成：

```
Suites: $(. /etc/os-release && echo "$VERSION_CODENAME")
```

然后安装：

```bash
sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

确认装好了：

```bash
sudo docker run hello-world
```

看到 `Hello from Docker!` 就好了。Ubuntu 和 Debian 上 Docker 会随系统自动启动，不用另外设置。

## 4. 在服务器上启动

**4.1 取得镜像和配置文件**

用的是办法一：

```bash
mkdir -p ~/yixu/secrets && chmod 700 ~/yixu/secrets && cd ~/yixu
```

镜像是公开的，不用登录，直接拉取：

```bash
sudo docker pull ghcr.io/engineemomo/yixu:latest
```

以后把镜像改成私有的，拉取之前要先登录：运行 `sudo docker login ghcr.io -u EngineeMoMo`，它问 Password 时把 2.2 的令牌粘贴进去再回车，粘贴的内容不会显示出来，看到 `Login Succeeded` 就好了。Docker 会提示令牌没有加密地存在服务器上，这是它的正常提示；这个令牌只能下载镜像。

配置文件也在镜像里，取出来：

```bash
sudo docker run --rm --entrypoint cat ghcr.io/engineemomo/yixu:latest /srv/yixu/deploy/compose.yml > compose.yml
```

```bash
sudo docker run --rm --entrypoint cat ghcr.io/engineemomo/yixu:latest /srv/yixu/deploy/compose.fashn.yml > compose.fashn.yml
```

告诉它用哪个镜像：

```bash
echo "YIXU_IMAGE=ghcr.io/engineemomo/yixu:latest" >> .env
```

用的是办法二：

```bash
cd ~/yixu
```

```bash
sudo docker load -i yixu-image.tar
```

应该看到 `Loaded image: yixu:local`。

**4.2 生成访问口令**

先让后面的命令知道镜像叫什么。以后新开一个窗口、要用到 `$IMAGE` 时，也先运行这一条：

```bash
IMAGE=$(sudo docker compose -f compose.yml config --images | head -1)
```

```bash
sudo docker run --rm "$IMAGE" python -c "import secrets; print(secrets.token_urlsafe(32))" > secrets/access-token.txt
```

```bash
chmod 644 secrets/access-token.txt
```

口令不会显示在屏幕上。最后一条不能省：容器里的程序用的是另一个用户，文件要设成 644 它才读得到；外面的文件夹是 700，服务器上别的用户进不去。

**4.3 只有 1 核的服务器，先写一行配置**

默认给每个容器 2 核的上限，1 核的机器上 Docker 会拒绝启动。

```bash
echo "YIXU_CPUS=1" >> .env
```

**4.4 启动**

```bash
sudo docker compose -f compose.yml up -d --no-build
```

**4.5 确认**

```bash
sudo docker compose -f compose.yml ps
```

`api` 和 `worker` 都应该是 `healthy`，端口一栏只有 `127.0.0.1:8000`，没有 `0.0.0.0`。

```bash
curl http://127.0.0.1:8000/api/health
```

应该看到 `"status":"ok"` 和 `"authentication_configured":true`。

服务器重启以后两个容器会自己恢复。

## 5. 让手机连上

准备工作和自己电脑上的一样：注册 Tailscale，在管理后台的 DNS 页面打开 MagicDNS 和 HTTPS 证书，手机装 Tailscale 并登录同一个账号。见 [部署前的准备](deploy-prep.md#必须有要在手机上用)。

在服务器上安装 Tailscale（官方的安装脚本）：

```bash
curl -fsSL https://tailscale.com/install.sh | sh
```

登录。它会给一个网址，在你电脑的浏览器里打开，用你的 Tailscale 账号确认：

```bash
sudo tailscale up
```

把衣序交给 Tailscale：

```bash
sudo tailscale serve --bg --https=443 http://127.0.0.1:8000
```

看它给的地址，样子是 `https://服务器名.你的网络名.ts.net`：

```bash
sudo tailscale serve status
```

手机上接着照 [部署步骤的第 4 节](deploy-steps.md#4-手机上第一次使用) 做。安卓手机装了安装包的（[本机部署的第四部分](deploy-local.md#四安卓安装包)），在应用的“试穿服务”里填下面这个地址；服务器上的镜像要是 2026-12-30 以后的版本，旧版本上应用会写“这个服务的版本还不支持安卓应用”。要填的访问口令在服务器上，这条命令会把它显示在你自己的屏幕上：

```bash
cat ~/yixu/secrets/access-token.txt
```

注意四点：

- **只用 `serve`，不要用 `funnel`。** `funnel` 会把服务公开到公网。
- `.env` 里不要写 `YIXU_TRUST_PROXY`。
- 服务器在 Tailscale 里的登录默认过一段时间会过期，过期以后手机就连不上了。在 Tailscale 管理后台的设备列表里，给这台服务器关掉过期（Disable key expiry）。这一条是凭我对 Tailscale 的了解写的，这次没有读到官方原文。
- 手机在国内、服务器在境外时，Tailscale 可能慢或者不稳，没有试过。这台电脑就打不开 Tailscale 的官网首页。

## 6. 商业 API

### 6.1 选哪家

| 厂商 | 现在能不能用 | 价格 | 说明 |
|---|---|---|---|
| **FASHN** | 能，照 6.2 到 6.4 配置就行 | 每张 0.075 美元（1 credit）。最少买 100 credit，7.5 美元 | 推荐 |
| 阿里云百炼 AI 试衣 | 不能，要我先写接入的代码 | 每张 0.20 或 0.50 元（搜索结果，没有核实） | 机房在国内。它要求图片是公网能打开的网址，要另外解决 |
| Google Vertex AI | 不能，要先写代码 | 约每张 0.06 美元（没有核实） | 要 Google Cloud 项目 |
| Amazon Nova Canvas | 不能，要先写代码 | 没有核实 | 要 AWS 账号 |

推荐 FASHN，理由是：

- 它是唯一已经接好的一家，不用再写代码。我们发的请求格式、状态值和错误码，2026-12-28 对照它的官方文档核对过，是一致的。
- 按张付费，没有月费。
- 服务器在境外，连它不用绕路。

要说清楚的两点：**我没有比较过几家出图的效果**，推荐它不是因为它效果最好；**也还没有用真实的账号跑过**，第一次用请照 6.4 做。想用别的厂商，告诉我是哪一家，要先有它的账号和一个小额度的密钥，接入要点见 [接入商业试穿 API](commercial-api-integration.md#3-厂商一览)。

FASHN 官方文档里和你有关的几条（2026-12-28 读的，以它网站上现在写的为准）：

- **钱**：credit 买了以后 12 个月过期，没用完的不退。失败的任务不扣 credit。后台有“自动充值”，不要打开。
- **照片**：写明不用你的图片训练模型，除非你另外签协议同意。我们发过去的照片它处理完就删，最晚一天内清掉。结果图在它那边留 60 分钟，衣序会在这之前取回来。
- **记录**：每次请求的时间、参数和结果状态会留在它的后台，里面没有图片，不会自动删除，也没有删除的接口，要删得发邮件给 legal@fashn.ai。
- **第三方**：它会把图片交给自己的基础设施和 AI 服务商处理，名单在它的网站上。
- **模型**：我们用的是 `tryon-v1.6`，官方标的是稳定版，同时写明它不再加新功能。它有更新的 `tryon-max`，衣序还没有接。
- **尺寸**：照片会按 864 × 1296 像素处理。
- **不能试的衣服**：衣序发请求时用的是最严的内容审核，内衣、泳装和比较暴露的衣服会被拒绝。按官方的规则，被拒绝的不扣 credit。

### 6.2 注册并拿到密钥

1. 在 <https://app.fashn.ai> 注册。
2. 进 Billing，选 FASHN API 那一页，买 credit。要先买了才能创建密钥，最少 100 credit。
3. 进 Developer API，点 Create new API key。**密钥只显示这一次**，窗口关掉就看不到了，先留在窗口里，做完 6.3 再关。

### 6.3 在服务器上配置

先看服务器能不能连上 FASHN。这一条不带密钥，不花钱：

```bash
curl -sS -o /dev/null -w "%{http_code}\n" https://api.fashn.ai/v1/status/test
```

显示一个三位数（比如 `401`）就是连得上。显示 `000` 或者一直没有反应，就是连不上，后面先不用做。

把密钥存成文件：

```bash
cd ~/yixu
```

```bash
nano secrets/fashn-api-key.txt
```

把密钥粘贴进去，只有这一行。按 Ctrl+O、回车保存，按 Ctrl+X 退出。

```bash
chmod 644 secrets/fashn-api-key.txt
```

定一个额度，是个整数，意思是总共最多生成多少张。第一次先写 3：

```bash
nano .env
```

加一行，保存退出：

```
YIXU_CLOUD_CREDIT_LIMIT=3
```

带上 FASHN 的那个文件重新启动：

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml up -d --no-build
```

**以后每次运行 `up` 都要带上这两个 `-f`。** 少带了后面那个，容器会被重建成没有 FASHN 的样子，数据不受影响，带上再运行一次就回来了。

额度是累计的，不会每个月重新算。用完以后把 `.env` 里的数字改大，再运行一次上面的启动命令。

### 6.4 确认和第一次使用

手机上打开衣序，进“AI 试穿”，在“试穿服务”里选“FASHN 照片试穿（可选）”。默认选的是“本机模型”，服务器上没有模型，所以要手动选一次。

- 下面出现“每张 1 credit，实际价格以服务商的账单为准。”和第二个勾选框，“生成试穿照片”可以按，说明密钥文件和额度生效了。**这里看不出密钥对不对。**
- 选一张本人或已经同意的人的照片，选一件上装，两个勾选框都勾上，生成一张。
- 提示“云端拒绝请求，请检查额度、密钥和素材。”，多半是密钥粘贴错了，或者 FASHN 那边的 credit 用完了。这种情况不扣衣序里的额度。
- 任务停在“提交结果待核对”，**不要再点一次生成**，先到 FASHN 后台的请求记录里看有没有这一次。
- 出图以后到 FASHN 的后台看这一次扣了多少，应该正好是 1 credit。

完整的联调清单见 [接入商业试穿 API](commercial-api-integration.md#7-测试)。做完把结果告诉我，哪一步和上面写的不一样，就说明代码或文档要改。

## 7. 日常使用

下面的命令都在服务器的 `~/yixu` 里运行。没有开通 FASHN 的话，去掉 `-f compose.fashn.yml`。

**看状态和日志**

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml ps
```

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml logs --tail 50
```

**更新到新版本**

先备份（见下面）。

用的是办法一：代码推送到 `master`，等 Actions 页上 Image 那一项变成绿色，然后在服务器上运行两条：

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml pull
```

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml up -d --no-build
```

新版本改了 `compose.yml` 或 `compose.fashn.yml` 时，先重新运行 4.1 里取配置文件的那两条，再运行上面两条。

用的是办法二：在电脑上重做 2.3 到 2.5，把新的镜像文件传过去：

```powershell
scp deploy/docker/yixu-image.tar "${server}:yixu/"
```

在服务器上：

```bash
sudo docker load -i yixu-image.tar
```

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml up -d --no-build --force-recreate
```

**备份**

衣橱、搭配和衣服的照片默认保存在每部手机自己的浏览器里，不在服务器上，要用应用里的“我的 → 备份与导出”。服务器上只有试穿用的照片、结果图和任务记录，备份它们：

```bash
IMAGE=$(sudo docker compose -f compose.yml config --images | head -1)
```

```bash
mkdir -p backups
```

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml stop
```

```bash
sudo docker run --rm -u 0 -v yixu_yixu-data:/data:ro -v "$PWD/backups":/backup --entrypoint sh "$IMAGE" -c "tar czf /backup/yixu-data.tgz -C /data ."
```

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml start
```

恢复的做法和注意事项见 [Docker 部署手册](docker-deployment.md#备份与恢复数据卷)，那里的 `<你的Python基础镜像>` 在服务器上换成 `"$IMAGE"`，并在 `docker run --rm` 后面加上 `-u 0`。

**换访问口令**

重新运行 4.2 的三条命令，再运行：

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml up -d --no-build --force-recreate
```

旧口令马上失效，手机上要重新填。

**停止**

```bash
sudo docker compose -f compose.yml -f compose.fashn.yml down
```

数据还在。**不要加 `-v`**，加了会把数据一起删掉。

## 出问题时

| 现象 | 原因和做法 |
|---|---|
| Actions 页上 Image 那一项没有启动，提示 `The job was not started because recent account payments have failed or your spending limit needs to be increased` | 只有仓库是私有的时才会遇到，2026-12-28 遇到过；仓库改成公开以后不受影响。原因是 GitHub 账户的计费被锁住了，或者这个月的免费额度用完了。在 GitHub 点右上角头像，进 Settings → Billing & Licensing：看 Payment information 里的付款方式是不是扣款失败，看 Budgets and alerts 里 Actions 的预算和用量。GitHub 的官方文档写着，开通 Copilot 或者调高预算时银行卡验证没通过，也会把账户锁住，连免费的额度都用不了；更新付款方式、扣款成功以后会自动解开，最长要 24 小时。页面上看不出哪里有问题时，要到 <https://support.github.com> 请他们检查。解开以后回到 Actions 页，点进失败的那一次，点 Re-run all jobs。**银行卡的信息不要发给我。** 解开之前先用办法二 |
| Actions 页上 Image 那一项失败在 Publish 这一步 | 镜像构建好了，往镜像仓库放的时候失败。运行页上会有一条红色的提示，写着镜像仓库的回答。2026-12-29 遇到过一次，原因没有查到，下一次运行就成功了。先点进失败的那一次，点 Re-run all jobs 再试一次；还是失败，把那条提示的原文告诉我 |
| 拉取镜像时提示 `denied` 或 `unauthorized` | 镜像是公开的时不会遇到。镜像改成了私有的：没有登录，或者令牌过期了、没有勾 `read:packages`。重做 2.2，再运行 4.1 里的登录命令 |
| 拉取镜像时提示找不到（`not found`、`manifest unknown`） | GitHub 上还没有成功打包过，看 2.1；或者镜像的名字写错了，用户名那一段要全小写 |
| 启动时提示 `range of CPUs is from 0.01 to 1.00` | 服务器只有 1 核，做 4.3 |
| `api` 一直起不来，日志里有 `PermissionError: [Errno 13] Permission denied: '/run/secrets/yixu_access_token'` | 口令文件容器读不到，运行 `chmod 644 secrets/access-token.txt` 再启动 |
| 日志里同样的错误，文件名是 `yixu_fashn_api_key` | 密钥文件读不到，运行 `chmod 644 secrets/fashn-api-key.txt` 再启动 |
| 启动时提示拉取 `yixu` 失败，或者找不到镜像 `yixu:local` | 办法一：`.env` 里没有 `YIXU_IMAGE` 那一行，做 4.1 的最后一条。办法二：还没有载入镜像 |
| 启动时提示 `exec format error` 或者平台不匹配 | 服务器是 ARM 的，镜像是 x86-64 的，换一台 x86-64 的服务器 |
| 手机打不开 | 在服务器上运行 `sudo tailscale status` 和 `sudo tailscale serve status`；看管理后台里这台服务器是不是过期了 |
| “试穿服务”里 FASHN 提示“还没有填写 FASHN 的密钥，或者额度是 0。” | 启动时没有带 `-f compose.fashn.yml`，或者 `.env` 里没有写额度 |
| 提交以后提示“云端拒绝请求，请检查额度、密钥和素材。” | 密钥不对，或者 FASHN 那边的 credit 用完了 |
| 提示“本地设置的云端测试额度已用完，不会自动充值。” | 衣序这边设的额度用完了。把 `.env` 里的数字改大，再运行 6.3 的启动命令 |

别的情况，把提示的原文告诉我。口令、令牌和密钥不要发出来。

## 哪些步骤实际跑过

没有写在哪里跑的，都是在这台电脑上（Windows 11，Docker Desktop 29.8.0）跑的；没有写日期的是 2026-12-28。**没有任何一步在真的 Ubuntu 或 Debian 服务器上跑过。**

| 步骤 | 情况 |
|---|---|
| 1 资源占用 | 量过，数字在第 1 节 |
| 办法一：GitHub 上的自动打包 | **在 GitHub 上跑通了**（2026-12-29，仓库改成公开以后）：构建 34 秒，“检查镜像能启动”通过，发布成功，整个任务不到一分钟。经过是：2026-12-28 仓库还是私有时任务没有启动（账户计费，原文在“出问题时”第一行）；改成公开后的第一次，构建和检查通过，发布那一步失败，日志要登录才能看，原因我没有读到；之后只加了“失败时把原因显示在运行页上”的几行，再运行就成功了。此前在本机照它的做法做过一遍：从一份只有会提交的文件的干净副本构建成功，检查的那段脚本原样跑过 |
| 镜像是公开的 | 2026-12-29 确认：不带任何登录，读得到镜像的清单，`docker pull` 也拉得下来。镜像 259 MB，linux/amd64，里面记的提交编号和推送的那一个相同 |
| 2.2 令牌，4.1 里的登录 | **没有跑**，现在也用不到：镜像是公开的。做法来自 GitHub 的官方文档 |
| 4.1 办法一：拉取、从镜像里取配置文件、写 `YIXU_IMAGE` | 2026-12-29 用 GitHub 上真的镜像跑过（在这台电脑的 Docker 里，没有登录）：取出来的两个配置文件和仓库里的相同；照 4.2 到 4.5 启动，两个容器 healthy，没有口令是 401，口令正确是 200，首页和本机构建的逐字节相同。当天晚些时候用带搭配图分享的那一版（`db528dc`）又照做了一遍，并让浏览器测试对着它跑，32 项通过，也在浏览器里用口令连上了服务。2026-12-30 用带新内置图片的那一版（`96b0c7a`）再做了一遍，浏览器测试 48 项通过。2026-12-28 用本机临时搭的镜像仓库也跑过 |
| 2.3 到 2.5 办法二：构建和导出镜像 | 跑过。导出、删掉、再载入，得到的是同一个镜像 |
| 2.6 `ssh` 和 `scp` | **没有跑**，没有服务器。只确认了这台电脑的 PowerShell 里有这两个命令，以及 `"${server}:yixu/"` 的写法是对的 |
| 3 装 Docker | **没有跑**。命令是 Docker 官方文档里的原文 |
| 4.1 办法二：载入镜像 | 在这台电脑的 Docker 里跑过。没有在 Ubuntu 的 Docker 上试 |
| 4.2 用镜像生成口令 | 跑过，得到 43 个字符的口令，服务认它。`$IMAGE` 那一条在口令文件还不存在时也能用 |
| 4.2 口令文件的权限 | 在 Docker 自带的 Linux 里试过：文件是 600 时容器读不到，报的就是“出问题时”里那一句；改成 644、文件夹是 700 时容器读得到，别的用户进不去 |
| 4.3 1 核时要写 `YIXU_CPUS=1` | 没有 1 核的机器。试过把上限设得比这台电脑的核数多，Docker 拒绝启动，提示的就是那一句 |
| 4.4、4.5 在一个只有配置文件的文件夹里启动 | 跑过：文件夹里只有两个 compose 文件、`.env` 和 `secrets`，没有源代码，两个容器都是 healthy，没有口令是 401，口令正确是 200 |
| 5 Tailscale | **没有跑**。安装命令来自官方安装脚本里的说明 |
| 6.1 FASHN 的价格、条款、请求格式 | 读了官方文档，和代码逐项对过。阿里云的文档页读不出正文，Google 的打不开，这两家和亚马逊的价格仍然没有核实 |
| 6.3 密钥文件和额度生效 | 用假密钥跑过，照片试穿显示可用，额度是设的数 |
| 6.3 检查能不能连上 FASHN 的那条命令 | **没有跑**。我没有向 FASHN 的接口发过任何请求 |
| 6.4 真实的 FASHN 请求、扣费 | **没有跑**，要真实的账号和付费。密钥不对时的提示是按代码和官方的错误码写的 |
| 7 更新，办法一 | 2026-12-29 用 GitHub 上真的两个版本跑过（在这台电脑的 Docker 里，没有带 FASHN 的覆盖文件）：先用上一个版本启动、存一张图，再运行那两条命令，两个容器换成了新镜像，图和口令都还在。重新打开的浏览器第一次就是新版本；一直开着的页面回到前台时提示“有新版本”，点“刷新”后用上新版本。2026-12-30 从 `db528dc` 更新到 `96b0c7a` 又做了一遍，旧版本里收下的衣服和存的搭配都在。2026-12-28 用本机临时的镜像仓库也跑过，那一次带着 FASHN 的额度，额度也还在 |
| 7 更新，办法二 | **没有跑** |
| 7 换访问口令 | 2026-12-29 用 GitHub 上真的镜像跑过（没有带 FASHN 的覆盖文件）：重新生成口令，运行那一条命令，旧口令马上是 401，新口令是 200，数据还在。2026-12-30 又做了一遍，结果相同 |
| 7 备份 | 命令在 Docker 自带的 Linux 里试过：不加 `-u 0` 写不进备份文件夹，加了可以；恢复到新的数据卷以后服务能读写 |

没有跑过的几步，第一次做时哪一步不对，把提示的原文告诉我。

## 来源

- [Docker 官方文档：在 Ubuntu 上安装](https://docs.docker.com/engine/install/ubuntu/)、[在 Debian 上安装](https://docs.docker.com/engine/install/debian/)
- GitHub 官方文档：[Working with the Container registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)、[GitHub Packages 的计费](https://docs.github.com/en/billing/concepts/product-billing/github-packages)、[GitHub Actions 的计费](https://docs.github.com/en/billing/concepts/product-billing/github-actions)、[Unlocking a locked account](https://docs.github.com/en/billing/how-tos/troubleshooting/locked-account)
- [Tailscale 官方安装脚本](https://tailscale.com/install.sh)
- FASHN 官方文档：[Try-On v1.6](https://docs.fashn.ai/api-reference/tryon-v1-6)、[API Fundamentals](https://docs.fashn.ai/api-overview/api-fundamentals)、[Data Retention & Privacy](https://docs.fashn.ai/api-overview/data-retention-privacy)、[Model Lifecycle](https://docs.fashn.ai/api-overview/model-lifecycle)、[Error Handling](https://docs.fashn.ai/api-overview/error-handling)、[API Setup](https://docs.fashn.ai/getting-started/api-setup)、[API On-Demand Pricing](https://help.fashn.ai/plans-and-pricing/api-pricing)、[Terms of Service](https://fashn.ai/legal/terms-of-service)
