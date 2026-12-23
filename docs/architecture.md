# 架构与接口

## 应用层
`apps/mobile` 使用uni-app Vue3/TypeScript。`domain`描述衣物、套装、计划、穿着记录和素材；`repositories/state.ts`验证完整状态并保留上次提交；`platform/media.ts`封装浏览器IndexedDB与App-Plus文件。

前端不直接调用AI供应商。`platform/api.ts`绑定口令来源并访问私有API；`platform/submission.ts`先持久保存精确生成请求再发送，超时恢复沿用相同编号。

网页版的离线打开：`npm run build` 结束时，`offlineFiles.ts` 把这一版的全部文件和内容指纹写进 `sw.js`。Service Worker 要么存齐整版，要么不算安装成功；打开时先向电脑要新页面，电脑没开、报错或几秒没回应就用存好的那版。「离线打开已就绪」只在它确认每个文件都在时显示。照片和 `/api/` 的内容从不进这份缓存。

季节和气温统一由 `domain/conditions.ts` 判断：季节默认跟日历，手动选的用到下次换季；气温只算填写当天，没填就按季节判断，不编数字。

试穿服务商是一张注册表（`providers.py`）：每家一个适配器类加一份 `ProviderSpec`（同步/异步、单位、每次预留的费用、隐私和价格说明、已知不计费的错误码），任务、预算、worker 和前端都只按服务商编号访问，新增一家厂商不需要改它们。付费服务商各有自己的额度和账本。接入步骤和规则见 [接入商业试穿API](commercial-api-integration.md)。

三种试穿模式独立：`photo_tryon`、`video_tryon`、`image_to_video`。当前只有照片模型的本地HTTP及可选FASHN适配代码；没有模型服务/云密钥时全为不可用。本地模型服务的参考实现在 `services/local-models/fashn-vton/`（FASHN VTON v1.5，已在开发机上评估并通过真实 API + worker 的端到端任务，见 [调研文档](tryon-options.md)）。

## 后端
`services/api/app` 使用FastAPI/Pydantic2和Python标准库sqlite3，WAL、外键与事务。家庭规模采用显式SQLite schema version，而非引入额外ORM/迁移框架；当前schema v10，拒绝修改较新数据库。

`worker.py` 独立进程：事务领取、心跳租约、单任务串行；远端ID已知时只查状态；无法确定是否提交时暂停为`submission_unknown`。本机的免费模型例外：中断后没有账单要核对，直接标为`failed`，可以删除或重新生成，同样不会自动重提。预算台账与任务内容分离，删除任务不重置付费额度。幂等请求摘要保留，防止重放已删除的请求。

## HTTP API
除`GET /api/health`外，全部需`Authorization: Bearer <private token>`。

| 方法/路径 | 用途 |
|---|---|
| GET /api/health | 进程存活和鉴权配置状态，不证明模型就绪 |
| GET /api/capabilities | provider、三种mode、ready与限制/不可用原因 |
| GET /api/storage | 素材数量、已用字节、额度与保留期设置 |
| GET /api/budget | 本地设定的限额及预留/已用额；前四个字段是 FASHN 的原有形状，`providers` 数组列出每个付费服务商（各用自己的单位） |
| POST /api/media | multipart file与kind：person_image/garment_image/person_video |
| GET /api/media/{id} | 私有素材字节 |
| GET /api/media/{id}/info | MIME、大小和尺寸 |
| DELETE /api/media/{id} | 删除无任务引用的素材 |
| POST /api/jobs/estimate | 校验所选输入及能力/费用，不运行推理 |
| POST /api/jobs | 精确请求+idempotency_key+本人/云处理同意；照片试穿可再带`bottoms_media_id`，见下 |
| GET /api/jobs | 当前家庭最近200个任务 |
| GET /api/jobs/{id} | 任务状态与输出ID |
| POST /api/jobs/{id}/cancel | 排队取消；运行中只记录请求，不虚构终止 |
| POST /api/jobs/{id}/resume-status | 仅恢复已知远端ID的查询，不重交付费POST |
| DELETE /api/jobs/{id} | 删除终态任务并返回可清理的无引用素材ID |

上装和下装一起试：`category=tops` 的照片任务可以带 `bottoms_media_id`，只有能力里标了 `pairs` 的服务商接受（目前是本机模型）。worker 先换下装，再在那张图上换上装，对外只是一个任务、一张结果。

限速返回429（带Retry-After），存储额度满返回507；已生成的结果不受额度拒绝。除 `/api/health` 外的访问写入 `<数据目录>/audit/audit.jsonl`（不含口令、内容、文件名）。设置 `YIXU_WEB_ROOT` 时，服务在 `/` 托管已构建的网页应用（无缓存敏感数据，`/api/*` 始终 `no-store`）。

结果仅在解码/验证、私有文件保存和引用提交成功后标为succeeded。测试provider只在tests下存在，不对用户返回伪造试穿结果。

## 当前简化与待办
- 默认是单家庭口令。账号、端到端加密的云存储和多设备同步是可选功能，默认关闭，见 [账号与云存储](storage-design.md)；它们没有经过独立安全审查，不等于可以直接开放到公网。
- 衣物类别仍要手动选；抠图在浏览器里自动完成，不用模型；视频AI未接。
- 服务端已结束任务及素材按保留期自动过期（默认30天），并有存储额度、限速、错误口令锁定和访问审计，见 [部署指南](deployment.md)；本机照片需手动在「我的→存储与清理」中清理。
- 不依赖Redis/Kubernetes；SQLite足够首版，但长远公开多用户应重新设计部署与配额。
- 原生文件/安全存储/备份、安卓签名安装、鸿蒙与iOS需要分别验收，不能由H5通过推断。
