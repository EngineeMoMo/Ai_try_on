# 衣序

私人衣橱、搭配规划与AI试穿应用的开发版。**安卓优先；当前已有可运行的 H5 与 App 资源工程，本机模型已完成公开样例的真实 GPU 推理验证；尚未产出可安装 APK。**

代码推送和拉取请求可通过 `.github/workflows/ci.yml` 执行前后端、模型 HTTP、类型与构建检查，并检查锁定依赖的安全公告。工作流使用固定的官方 Action 提交和只读仓库权限；本地 Python 依赖检查入口是 `python tools/audit-dependencies.py`。真实支付、对象存储、GPU 长时间负载和安卓设备验收另行执行，参见 `docs/reviews/2026-11-23/follow-up/FIXES.md`。

## 当前可用

- 衣物照片导入、编辑分类、搜索、喜欢、洗护/收起；已有衣橱与网购候选分开。
- 搭配台：在衣帽架上挑衣服、裤子、鞋、围巾、帽子和包，挂到人台上预览，保存并反复修改搭配；你的衣服照片会在本机自动抠图（不用模型、不上传）。这是摆放预览，不是AI试穿。
- 用真实衣物组合搭配，安排周/月日历；“计划穿”和“实际穿过”分别记录。
- 浏览器图片持久保存与加密备份；示例插画与真实衣橱隔离。
- 登录账号后需阅读并主动勾选《衣序用户协议》，同一账号只需确认一次当前版本。不同意可退出，继续使用本机衣橱；试穿素材授权、云处理和付费仍需单独确认。
- 衣橱统计（穿得最多、该多穿穿了、单次穿着成本、类别/颜色/季节构成）；每日推荐会参考穿着记录、颜色搭配和季节，并说明理由。季节跟着日历走，也可以手动选；气温可以选填，只算当天。
- 存储清理：识别并清理不再使用的照片；可作为PWA安装到手机主屏幕。第一次打开时会把整个应用存进手机，之后断网、电脑关机时衣橱也能打开。
- 批量修改与批量删除；衣物清单可导出为CSV。
- 私有FastAPI任务后端：鉴权、媒体校验、幂等提交、预算预留、取消、重启恢复和删除；另有自动过期清理、存储额度、限速与错误口令锁定、访问审计日志。
- 单来源HTTPS部署：服务可同时托管网页应用，配合Tailscale或Caddy给手机使用，见[部署指南](docs/deployment.md)。
- 三种试穿入口分开显示，未配置能力会明确禁用，不回传假生成结果。照片试穿用本机模型时，可以一次选一件上装和一件下装；任务状态自动更新。

## 尚未完成

- 本地照片模型：已在开发机上评估运行 FASHN VTON v1.5（权重来自魔搭副本，约 20 秒出一张），并写好 `/health` `/photo` 服务、通过了真实 API + worker 的端到端任务；**但只用作者示例图和示意插画验证过，没有用真实衣物照片和人像评估画质，也不是默认功能**。默认模式已经不需要那个“仅限研究或评估”的人体解析组件，见 [AI 试穿方案调研](docs/tryon-options.md)。
- 原视频换装、图生动态适配器及真实效果验证；没有下载视频模型或进行付费调用。
- Android APK、签名和真机权限/文件/备份测试；官方工具下载入口403，尚缺真实AppID与签名配置。
- 自动识别衣物类别和颜色（现在手动选）、App 端的加密备份。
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

浏览器打开 `http://localhost:5173/`。可先体验示例衣橱，也可以导入自己的衣物图片；数据默认保存在当前设备。

后端启动、私有口令、本地模型连接和安全边界见 [快速开始](docs/quickstart.md)；手机访问见 [HTTPS部署](docs/deployment.md)。

## 验证

```bash
npm run typecheck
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

前端385项单元测试、后端453项测试、本机模型服务31项测试通过（2026-12-23），另有118步浏览器端到端测试（`npm run test:e2e`，使用本机Edge/Chrome；另有7步需要显卡和本地模型的可选测试，设置 `YIXU_E2E_MODEL=1` 才运行）；H5和App资源可编译。`build:app` **只生成App资源，不是APK**。测试中的模拟provider不代表真实模型已经运行。

## 说明文档

- **官网与使用手册**：[site/index.html](site/index.html) · [site/manual/index.html](site/manual/index.html)（静态页面，预览方法见 [site/README.md](site/README.md)）

- [待办清单](docs/todo.md) · [需要申请与准备的事项](docs/prerequisites.md)
- [许可核查清单](docs/licenses.md) · [多设备同步方案（设计稿）](docs/sync-design.md)
- [验收记录与剩余阻塞](docs/verification.md)
- [产品设计](docs/product.md) · [架构与接口](docs/architecture.md)
- [接入商业试穿API](docs/commercial-api-integration.md) · [Docker部署手册](docs/docker-deployment.md) · [HTTPS部署与手机访问](docs/deployment.md) · [安卓打包](docs/android-build.md) · [本地照片模型](docs/local-ai.md)
- [隐私与删除边界](docs/privacy.md)

本人素材使用前需获得同意，云处理要单独确认；密钥仅放服务端，费用默认关闭。试穿只能参考视觉搭配，不保证真实尺码、松紧或面料效果。当前是家庭测试版，不适合未经审查直接开放公网注册。
