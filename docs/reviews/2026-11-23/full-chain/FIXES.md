# 全链路审查修复与验证

日期：2026-11-23（America/New_York）。工作目录：`D:\ccfile\AI_try_on`。

本轮报告确认的 **C01—C06 六项问题已修复**，同时完成浏览器 CI、后台异常队列、分页同步和交付说明四项改进。最终回归 **883 项通过，0 失败、0 跳过**；相比前轮 843 项新增 40 项回归。真实 GPU 浏览器流程、H5/App 资源构建、schema 8→9 容器升级及 schema 9 冷备恢复均通过。

原始 [REPORT.md](REPORT.md)、[VALIDATION.json](VALIDATION.json) 和缺陷复现证据完整保留。原始证据清单的 19 个文件哈希全部匹配；缺陷复现脚本继续断言修复前的错误行为，没有修改它们以制造“通过”。修复后的断言已放进项目常规测试入口。

本次修改仅在工作区和隔离测试服务中进行，没有部署现有业务服务、操作真实用户照片或执行真实支付。目录没有 Git 元数据，未创建提交。

## 六项修复

| 编号 | 修复后的行为 | 核心位置 |
| --- | --- | --- |
| C01 | 未登录编辑仍记录待同步状态；重载后用内容摘要检测遗漏通知的修改。同步基准按账号、来源和云端代次隔离，换账号不会丢掉原账号删除全部数据的记录。两端都变化时保留本机副本并进入冲突处理。 | `apps/mobile/src/platform/vaultSync.ts` |
| C06 | 结果下载绑定凭证代次与服务地址，在元信息、下载、流读取、持久化及衣橱提交前复核。换账号、切服务再切回、离开试穿页面都不能提交旧结果；已持久化但未提交的文件会清理。 | `platform/api.ts`、`pages/fitting/FittingPage.vue` |
| C05 | 停止同步或清空云端前，先保存并校验当前衣橱的全部本机照片副本；缺图、空间不足、冲突、准备期间编辑或云端版本变化都会阻止删除。删除在途时保护本机写入；服务端在删除事务内复核版本和代次。账号删除提示不再承诺未下载照片一定保留。 | `platform/vaultSync.ts`、`platform/media.ts`、`stores/wardrobe.ts`、`services/api/app/vault.py`、`vault_api.py` |
| C02 | 解码仍在事务外执行；媒体行、结果引用、任务成功状态、存储预留消费和预算结算在同一数据库事务内提交。文件及目录先同步落盘；提交前崩溃保留未知状态与预留，提交后崩溃仍能找到成功任务和结果，不自动重复提交模型请求。 | `services/api/app/media.py`、`worker.py` |
| C03 | 素材、生成预留、本地云存储在途写入、上传暂存及视频检查共同检查物理磁盘容量。删除尚在写入的对象时，其预留转移到删除队列，清理完成才释放；已写入但待删的文件继续占实际磁盘空间。S3 对象字节不冒充本地磁盘消耗，SQLite 文档仍检查本地空间。 | `services/api/app/disk.py`、`media.py`、`vault.py`、`deletions.py`、`main.py` |
| C04 | 中间件鉴权与上传预鉴权在线程池执行；保险库同步数据库路由采用线程池或显式卸载。会话时间更新不等待数据库写锁，失败时推迟更新但继续执行必需的鉴权；数据库繁忙响应保持 503。 | `services/api/app/accounts.py`、`database.py`、`main.py`、`vault_api.py` |

本机衣橱仍是设备共享的工作副本。C06 阻止的是旧异步操作在新会话下提交，不会在退出登录时删除已有本机衣橱。云端回填照片使用独立上下文检查，纯本机读取保留家庭口令模式与离线功能。

## 四项改进及复验补充

1. **浏览器 CI**：工作流创建 API 虚拟环境、安装与锁定依赖对应的 Chromium，并执行非 GPU 浏览器套件。浏览器启动支持 Chromium、Chrome、Edge；真实 GPU 流程保留独立环境开关。已校验 YAML 并在本机执行套件，尚未推送到 GitHub 运行。
2. **后台异常处理**：新增未知任务、文件删除、支付异常和未完成上传的数量、最老时间及明细。管理员可恢复原远端任务查询、核对无远端编号的未知任务、重试到期删除和支付对账。`paid_account_inactive` 等事件需要先完成外部处理再记录凭据，不会自动转账或补发权益；未匹配事件不能直接标记完成。
3. **大衣橱同步**：新增每页最多 500 项的游标接口，客户端每页请求 200 项，兼容空页后继续分页，并检查重复游标和代次变化。S3 自动同步最多复用 60 秒的成功对象探测，最多保留 20,000 条；手动同步强制重新检查，本地磁盘始终检查。保留最多四路并行检查、缺图修复和部分同步状态。尚未进行真实 S3 大规模压测。
4. **交付说明**：模板明确照片试穿已有真实 API/worker/GPU/浏览器验证，其他视频模式与 APK 仍需完成或验收；更新当前验收索引、存储说明及 schema 9 部署要求，保留历史记录。

最终浏览器复验还发现并修复两处问题：导航按下态对比度不足，以及后台快速切页时较晚返回的旧列表覆盖新页面。后者增加了故意延迟旧响应的浏览器回归。中间版本曾把云端上下文校验错误地应用于家庭口令的纯本机读取，最终已修正，并增加四项媒体读取回归，随后重新完成真实 GPU 全链路验证。

## 验证结果

| 检查 | 最终结果 | 日志 |
| --- | --- | --- |
| API 全量回归 | 423 通过 | `fixed-api-full-02.log` |
| 前端全量回归 | 334 通过，25 个文件 | `fixed-frontend-final-02.log` |
| 模型 HTTP 协议测试 | 18 通过，使用假引擎 | `fixed-model-http-02.log` |
| 浏览器全量回归 | 108 通过，14 个文件，包含 7 项真实 GPU 链路检查 | `fixed-browser-final-02.log` |
| TypeScript | 退出码 0 | `fixed-typecheck-complete.log` |
| H5 构建 | 通过 | `fixed-build-h5-final-03.log` |
| App 资源构建 | 通过；不是 APK | `fixed-build-app-final-02.log` |
| Docker 构建 | 通过 | `fixed-docker-complete.log` |
| schema 8→9 升级、schema 9 冷备恢复 | 通过 | `fixed-container-complete.log` |
| CI 配置校验 | 通过；未在 GitHub 托管环境执行 | `fixed-ci-validation-final.log` |

各类别测试只计一次，专项复跑不重复累计。原始和中间失败日志均保留；沙箱限制、等待时序、数据库繁忙映射和中间版本回归已处理，最终结果由 [FIXED_VALIDATION.json](FIXED_VALIDATION.json) 记录。

关键故障验证包括实际 `os._exit(73)` 子进程退出、真实 SQLite 写锁、同一磁盘余量下的并发上传与清空、账号切换时延迟的真实下载响应、没有本机照片的新设备清空云端，以及后台旧响应延迟返回。新回归集中在 `test_full_chain_fixes.py`、`vaultSync.test.ts`、`downloadContext.test.ts`、`mediaContext.test.ts`、`vaultTransport.test.ts`、`full-chain.e2e.ts` 和 `admin.e2e.ts`。

最终真实浏览器观察：

- C06：旧账号下载释放后，新账号本机结果数量为 0，云端也没有该旧结果。
- C05：云端照片数量为 0，本机记录和本机照片各保留 1 份，结果仍可显示。
- GPU：使用本机模型与样例图，10 步生成 576×864 结果，通过保存、对比和删除本机副本流程。
- 无障碍：16 个屏幕的自动化扫描及键盘操作通过；不等同于真人读屏验收。

## 升级与回退

数据库版本为 **schema 9**。新增删除队列的物理空间预留字段，以及支付异常处理凭据字段。升级前停止 API 和 worker，并冷备完整数据目录；同时更新 API、worker 和 H5。旧程序会拒绝 schema 9，回退需要恢复配套旧程序及升级前备份，不能手工降低版本号。

最终测试镜像：`yixu:fullchain-complete-20261123`。

镜像清单摘要：`sha256:2fe8e7265f06d0255fc27d1a385ef1be5eb6656b6961d59b108451bd4d74ed4e`。

容器验证采用 UID 10001、只读根目录、无网络、移除全部 Linux capabilities 和临时内存数据卷；检查登录、已有媒体、加密保险库、排队任务执行、幂等性、容量预留、独立恢复副本、H5/CSP 与 SQLite 完整性。没有挂载或迁移现有业务数据卷。

## 证据与未覆盖的外部验收

[fixed-source-manifest.json](fixed-source-manifest.json) 记录当前可交付源码哈希；[fixed-build-manifest.json](fixed-build-manifest.json) 记录 H5/App 构建哈希；[fixed-evidence-manifest.json](fixed-evidence-manifest.json) 记录修复证据哈希。`record_fixed_validation.py` 会核验最终日志及原始证据，再生成清单。

本轮没有新增或更新依赖，保留同日上一轮的依赖审计记录，没有冒称重新查询了漏洞公告。构建仍有上游 Zod 的 Rollup 注释告警，容器 TestClient 有 httpx 弃用告警，均未导致失败。

仍需真实外部环境完成：Stripe 测试模式收款/退款及可达 webhook、真实 S3/MinIO、Android APK/真机、公网 TLS/反向代理、长期 GPU 负载和全类别效果、GitHub 托管 CI。这些验收空白没有标记为已完成，也不等同于本轮六项缺陷尚未修复。
