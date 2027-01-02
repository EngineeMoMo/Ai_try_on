# 快速开始（Windows）

本项目当前是可运行的前端与私有任务后端，不含已部署的AI模型。安卓上有一个把网页版装进壳里的安装包，在电脑上的模拟器里试过，没有在真机上验收，见 [安卓构建](android-build.md)。具体状态见 [验收记录](verification.md)。

## 1. 查看衣橱界面
先确认 Node.js 版本至少 22.12（推荐 Node 24 LTS）并使用 npm 10.x；本轮实际验证为 Node 24.22.3 + npm 10.8.3。使用锁文件安装，勿用 `npm audit fix --force` 把 uni-app 回退到其他发布线；npm 11 的工作区覆盖识别异常见 [修复记录](reviews/2026-11-23/FIXES.md)。

在项目根目录：

```bash
npm ci
```

```bash
npm run dev
```

打开 `http://localhost:5173/`。默认是真实空衣橱：“今天”页会用内置款式搭一套给你看，试衣间和“挑衣服”里也能直接用它们。可以添加自己的衣服照片，或点“看看示例”看一个装满衣服的衣橱；示例不写入真实衣橱。

## 2. 后端环境
如果本地已有 `services/api/.venv` 且依赖已装，可跳过环境安装。

```bash
python -m venv services/api/.venv
```

```bash
services/api/.venv/Scripts/python.exe -m pip install -r services/api/requirements.lock
```

若官方PyPI无法访问，可根据自己的网络使用信任的包索引。本次已使用HTTPS的清华PyPI镜像安装依赖，未关闭证书验证或修改全局pip设置。

## 3. 设置访问口令与启动
生成独立口令文件（已有文件时拒绝覆盖，口令不会打印）：

```bash
python tools/create-access-token.py
```

在本地编辑器打开 `services/api/.data/access-token.txt`，把内容填入应用的“我的 → 试穿服务”。不要发到聊天、云图床或代码仓库。

以下是Git Bash命令，每条都显式带配置，不依赖前一个工具调用保留环境变量：

```bash
YIXU_ACCESS_TOKEN_FILE="D:/ccfile/AI_try_on/services/api/.data/access-token.txt" services/api/.venv/Scripts/python.exe tools/run-api.py
```

另一个终端启动worker（只有存在已确认的任务才会执行；无模型配置时不能提交生成）：

```bash
YIXU_ACCESS_TOKEN_FILE="D:/ccfile/AI_try_on/services/api/.data/access-token.txt" PYTHONPATH="D:/ccfile/AI_try_on/services/api" services/api/.venv/Scripts/python.exe -m app.worker
```

一条命令同时启动API和任务进程（口令不会打印；已构建网页应用时由同一端口托管，先运行过 `npm run build`）：

```bash
python tools/start-server.py
```

之后浏览器直接打开 `http://127.0.0.1:8000/` 即可，应用会自动填入同源服务地址。手机访问需要HTTPS，见 [部署指南](deployment.md)。

下面是分开启动的方式。网页设置服务地址 `http://127.0.0.1:8000`，填入口令后点“保存并连接”。如果显示“已连接”，但几种试穿都写着“不可用”，表示 API 已连通、模型还没有配置，不是假成功。

API和worker必须使用同一个数据目录。默认 `services/api/.data`；可通过 `YIXU_DATA_DIR` 更改。不要同时把一个数据目录给多个独立家庭使用。

## 4. 真实AI接入
- 本地：完成 [本地模型说明](local-ai.md) 中的实际部署与样本验证，再设 `YIXU_LOCAL_MODEL_URL`；模型服务使用本项目已定义协议。
- 可选云照片：把 FASHN 的密钥存成服务端的一个文件，设置 `FASHN_API_KEY_FILE` 和 `YIXU_CLOUD_CREDIT_LIMIT`，一步一步的做法见 [部署步骤](deploy-steps.md#6-开通云端试穿fashn可选)。默认额度0；启用前确认真实价格、境外处理与数据保留政策。当前只是适配代码与协议测试通过，未做付费验收。
- 原视频/动态视频：当前未接入，“试穿服务”里写明不可用。

本地失败不会自动发送到云端。付费任务必须在App中确认图片和费用后才提交。

## 5. 手机使用与安卓包
手机访问自己的 `localhost` 不等于电脑。真实手机应连接受信任HTTPS的私有API；当前服务启动脚本只绑定loopback，避免默认暴露私人照片。局域网部署需单独配置TLS与配对，不建议直接公网转发8000端口。

```bash
npm run build:app
```

上面只编译App资源，编出来的不是安装包。能装到手机上的安卓安装包是另一条路：做好的在 [GitHub 的发布页](https://github.com/EngineeMoMo/Ai_try_on/releases/latest)，自己打用 `python tools/android/build-apk.py`，见 [安卓构建](android-build.md)。

## 6. 测试

```bash
npm run typecheck
```

```bash
npm run lint
```

```bash
npm test
```

```bash
PYTHONPATH="D:/ccfile/AI_try_on/services/api" services/api/.venv/Scripts/python.exe -m pytest services/api/tests -q
```

```bash
npm run build
```

浏览器端到端测试（需要本机已装 Edge 或 Chrome，会先构建应用并临时启动一个只绑定本机、使用临时数据的 API）：

```bash
npm run test:e2e
```

测试fake provider只存在于测试中，不会作为真实模型启动，也不会花费云API费用。
