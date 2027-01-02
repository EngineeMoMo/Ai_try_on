# 衣序

私人衣橱、搭配规划与AI试穿应用的开发版。**安卓优先；当前已有可运行的 H5 与 App 资源工程，本机模型已完成公开样例的真实 GPU 推理验证；安卓安装包是把网页版装进一个壳里做的，在 [GitHub 的发布页](https://github.com/EngineeMoMo/Ai_try_on/releases/latest)下载，装好以后在应用里更新；在模拟器里试过 Android 10 到 16，没有在真机上验收。**

代码推送和拉取请求可通过 `.github/workflows/ci.yml` 执行前后端、模型 HTTP、类型与构建检查，并检查锁定依赖的安全公告。工作流使用固定的官方 Action 提交和只读仓库权限；本地 Python 依赖检查入口是 `python tools/audit-dependencies.py`。真实支付、对象存储、GPU 长时间负载和安卓设备验收另行执行，参见 `docs/reviews/2026-11-23/follow-up/FIXES.md`。

## 当前可用

- 添加衣服照片、编辑分类、标签、搜索、喜欢、送洗/收起；已有的和想买的分开放。
- **28 件内置款式**：没拍过照片也能搭配和试穿，断网也能用。每件有一张照片和一张抠图，是在自己的电脑上用 AI 生成的，不是商店的商品图，见 [内置图片的来源和重做方法](docs/pictures.md)。
- **挑衣服**：先穿上看看，喜欢再去京东、天猫、亚马逊搜同款；在商店里看中的，把链接或分享文字粘贴回来，加入“想买”。衣序自己不联系商店，点了才打开。以后接入在线商品的位置已经留好，见 [挑衣服与去商店购买](docs/shopping.md)。
- **搭配**：点衣服、裤子、鞋、围巾、帽子和包，摆到人台上看效果，手机上左右滑换一件，保存以后可以反复改；你的衣服照片会在本机自动抠图（不用模型、不上传），木地板、花床单上的也行，没有把握时会说明。这是摆放预览，不是AI试穿。
- 把搭配安排到周/月日历；“计划穿”和“实际穿过”分别记录。
- 浏览器图片持久保存与加密备份；示例衣橱与真实衣橱隔离；删除和移除以后可以马上撤销。
- 登录账号后需阅读并主动勾选《衣序用户协议》，同一账号只需确认一次当前版本。不同意可退出，继续使用本机衣橱；试穿照片的授权、云处理和付费仍需单独确认。
- 衣橱统计（穿得最多、很久没穿、平均每次多少钱、类别/颜色/季节构成）；每日推荐会参考穿着记录、颜色搭配和季节，并说明理由。季节跟着日历走，也可以手动选；气温可以选填，只算当天。
- 存储清理：识别并清理不再使用的照片；可作为PWA安装到手机主屏幕。第一次打开时会把整个应用存进手机，之后断网、电脑关机时衣橱也能打开。
- 批量修改与批量删除；衣服清单可以用 CSV 导入和导出。
- 私有FastAPI任务后端：鉴权、媒体校验、幂等提交、预算预留、取消、重启恢复和删除；另有自动过期清理、存储额度、限速与错误口令锁定、访问审计日志。
- 单来源HTTPS部署：服务可同时托管网页应用，配合Tailscale或Caddy给手机使用，见[部署指南](docs/deployment.md)。
- **AI 试穿**分三步选：人像（本人照片，或 4 位 AI 生成的示例模特，不是真人）、姿势、服饰（自己的衣服或内置款式）。做不了的试穿方式不出现，并写明原因，不回传假生成结果；自己的照片只发送抠好的衣服，也可以换回原照片；用本机模型时，可以一次选一件上装和一件下装；任务状态自动更新。

## 尚未完成

- 本地照片模型：已在开发机上评估运行 FASHN VTON v1.5（权重来自魔搭副本，约 20 秒出一张），并写好 `/health` `/photo` 服务、通过了真实 API + worker 的端到端任务；**衣服试过内置款式、示意插画和 14 张公开的真实手机照片；人像只用过合成的人（模型作者的示例照片、应用自带的示例模特），没有用真实的本人照片评估画质，也不是默认功能**。外套、鞋、帽子和包不能试穿。默认模式已经不需要那个“仅限研究或评估”的人体解析组件，见 [AI 试穿方案调研](docs/tryon-options.md)。
- 原视频换装、图生动态适配器及真实效果验证；没有下载视频模型或进行付费调用。
- 安卓安装包的真机验收：网页外壳的安装包能在模拟器里安装、使用和更新（打包和发布见 [docs/android-build.md](docs/android-build.md)），没有在真机上装过。uni-app 原生安装包没有做：官方工具下载入口 403，尚缺真实 AppID。
- 商店里的商品直接出现在应用里：需要各家联盟的账号和审核，现在只能打开商店搜索或粘贴链接。
- 自动识别衣服的类别和颜色（现在手动选）、App 端的加密备份。
- 多设备自动合并：可选的云存储已经能在几台设备间同步，但两边都改过时要由你选一份。

## 开始使用

需要 Node.js 22.12+（推荐受支持的 Node 24 LTS）、npm 10.x 与 Python 3.11+。依赖安全修复、已验证工具链及旧数据库升级注意事项见 `docs/reviews/2026-11-23/FIXES.md`。

在项目根目录运行：

```bash
npm ci
```

```bash
npm run dev
```

浏览器打开 `http://localhost:5173/`。衣橱还空着时就能用内置款式搭配；也可以先看示例衣橱，或添加自己的衣服照片。数据默认保存在当前设备。

后端启动、私有口令、本地模型连接和安全边界见 [快速开始](docs/quickstart.md)；手机访问见 [HTTPS部署](docs/deployment.md)。

## 验证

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

```bash
npm run build:app
```

前端648项单元测试、后端536项测试通过（2027-01-02），本机模型服务44项测试通过（2026-12-24），另有228步浏览器端到端测试（`npm run test:e2e`，使用本机Edge/Chrome；另有9步需要显卡和本地模型的可选测试，设置 `YIXU_E2E_MODEL=1` 才运行）；H5和App资源可编译。`build:app` **只生成App资源，不是APK**。测试中的模拟provider不代表真实模型已经运行。

## 说明文档

- **官网与使用手册**：[site/index.html](site/index.html) · [site/manual/index.html](site/manual/index.html)（静态页面，预览方法见 [site/README.md](site/README.md)） · [使用手册的 Markdown 版](site/manual/README.md)（在 GitHub 上直接看，带图）

- **要部署**：[本机部署](docs/deploy-local.md)（启动、手机访问、安装到手机，写得最细；Windows 上双击 `start-local.bat` 就能启动，双击 `autostart-local.bat` 可以改成登录时自己启动） · [部署前的准备](docs/deploy-prep.md) · [部署步骤](docs/deploy-steps.md) · [部署到服务器](docs/deploy-server.md)
- [待办清单](docs/todo.md) · [需要申请与准备的事项](docs/prerequisites.md)
- [许可核查清单](docs/licenses.md) · [多设备同步方案（设计稿）](docs/sync-design.md)
- [验收记录与剩余阻塞](docs/verification.md)
- [产品设计](docs/product.md) · [架构与接口](docs/architecture.md) · [挑衣服与去商店购买](docs/shopping.md) · [内置图片的来源和重做方法](docs/pictures.md)
- [接入商业试穿API](docs/commercial-api-integration.md) · [Docker部署手册](docs/docker-deployment.md) · [HTTPS部署与手机访问](docs/deployment.md) · [安卓打包](docs/android-build.md) · [本地照片模型](docs/local-ai.md)
- [隐私与删除边界](docs/privacy.md)

使用本人照片前需获得同意，云处理要单独确认；密钥仅放服务端，费用默认关闭。试穿只能参考视觉搭配，不保证真实尺码、松紧或面料效果。当前是家庭测试版，不适合未经审查直接开放公网注册。
