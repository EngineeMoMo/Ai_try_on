# 衣序项目第二轮代码、安全与业务逻辑审查

审查日期：2026-11-23（America/New_York）。项目：`D:\ccfile\AI_try_on`。

本轮在已有修复基础上继续检查，记录 **12 项新增问题/风险：3 项 P1、9 项 P2**。其中 **11 项实现缺陷有确定性隔离复现，1 项是模型环境依赖的公开安全公告版本匹配**，后者没有证明可经当前 HTTP 图片接口利用。未确认 P0。

本轮没有修改业务实现、升级依赖或执行部署；新增内容是本目录中的复现、只读检查脚本、日志和报告。没有访问真实用户数据、Stripe 账号、S3 或付费模型。项目根目录没有 `.git`，结论针对当前工作目录；关键文件和复现脚本的 SHA-256 见 `D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\source-manifest.json`。

前轮报告与修复记录分别是 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\REPORT.md`、`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\FIXES.md`。本报告使用 N01—N12 编号，不将前轮已修复的 R01—R12 重复记为未修复问题。

## 1. 风险清单

P1 表示建议上线或扩大使用前处理，涉及会话失效、静默数据丢失或存储保护失效。P2 表示需要尽快安排，影响特定部署、异常恢复、账号生命周期或依赖安全。这里的优先级按项目实际使用条件评定，不直接照搬上游 CVSS。

| 编号 | 优先级 | 问题 | 证据类型 |
| --- | --- | --- | --- |
| N01 | P1 | 改密/重置与登录竞态，旧密码验证结果仍能换取有效新会话 | API + 受控交错复现 |
| N02 | P1 | 多标签页以旧快照覆盖衣橱，随后覆盖恢复副本 | 实际 repository + 共享存储复现 |
| N03 | P1 | 生成结果绕过用户和全局媒体配额，提交前又无空间预留 | 实际 jobs/worker + 假模型复现 |
| N04 | P2 | CORS 未放行新保险库协议头，前后端分离环境无法同步 | 三个真实 OPTIONS 预检用例 |
| N05 | P2 | 保险库物理文件丢失后，正常重新同步不能修复 | 隔离对象丢失复现 |
| N06 | P2 | 降配超额后，更新引用与删除照片互相阻塞 | 真实配额/引用检查复现 |
| N07 | P2 | 本地模型先解析并落盘 multipart，再检查身份 | 小文件落盘观测，未加载模型 |
| N08 | P2 | 无远端编号的未知任务没有终结路径，阻止删除任务和注销 | worker 故障注入 + API 复现 |
| N09 | P2 | 待核对生成请求未按账号隔离，换号后无法提交新任务 | 实际提交日志 + 模拟网络响应 |
| N10 | P2 | 访问管理后台会覆盖 PWA 离线衣橱首页缓存 | 执行实际 service worker 脚本 |
| N11 | P2 | 仅保留试穿结果时，首次同步显示完成但未上传内容 | 实际同步引擎 + 内存传输 |
| N12 | P2 | 模型环境 torch、setuptools、pip 命中安全公告 | 已安装版本 + OSV；可达性未证实 |

## 2. 范围和验证结果

检查覆盖前端衣橱/搭配/穿着计划/媒体关系、导入备份、账号与后台、会话及账号删除、试穿提交幂等/预算/worker 生命周期、图片输入、加密同步/恢复/回收、支付验签/事件重放/权益、SQLite 与本地/S3 存储、PWA、部署和依赖配置。检查手段包括源码追踪、现有测试、受控时序交错、故障注入、依赖公告匹配、类型检查与 H5 编译。

| 检查 | 本轮结果 | 本目录证据文件 |
| --- | --- | --- |
| API 既有测试 | **374 通过**，85.96 秒 | `backend-baseline.log` |
| 前端既有测试 | **295 通过**，21 个文件 | `frontend-baseline.log` |
| 本地模型 HTTP 测试 | **12 通过**，使用假引擎 | `model-http-baseline.log` |
| 新增后端问题复现 | **9 通过**，包含 3 个 CORS 参数用例 | `backend-repro.log`、`repro_backend.py` |
| 新增前端问题复现 | **4 通过** | `frontend-repro.log`、`repro_frontend.test.ts` |
| TypeScript/Vue 类型检查 | 退出码 **0** | `typecheck.log` |
| H5 构建 | **成功**；仅见上游 Zod 的 Rollup 注释位置提示 | `build-h5.log` |
| App 资源构建 | **本轮未执行**；自动审批未能完成 | `VALIDATION.json` |
| 浏览器 E2E | **本轮未执行**；自动审批未能完成 | `VALIDATION.json` |
| npm audit | 593 个依赖节点，**0 条告警** | `npm-audit.json` |
| API 依赖 OSV | 28 个包，**0 个命中包** | `api-osv.json` |
| 模型环境 OSV | 61 个包，**3 个命中包** | `model-osv.json`、`audit_model_dependencies.py` |
| API / 模型环境 pip check | 均通过 | `api-pip-check.log`、`model-pip-check.log` |

**681 项既有测试通过，不代表缺陷不存在。新增 13 项复现断言的是错误行为：其通过表示问题被复现，并不表示已经修复。** 这些复现使用独立配置，未混入常规回归测试；修复时应将相应用例改为断言正确行为，再迁入正常测试目录。

Python API 环境为 3.12.10，前端验证使用 Node 24.22.3；系统默认 Node 22.9.0 低于项目声明的最低 22.12.0。本轮 npm 检查使用 10.8.3。模型依赖检查只读取发行包元数据，没有导入 torch、启动 GPU 或加载权重。

App 构建和 E2E 的沙箱外执行均未获运行：自动审批反馈内容可能涉及网络安全风险，因而未能完成审查；这属于审批失败，不是命令已执行失败，也不是安全性判定。本轮不借用 `FIXES.md` 中以前的 App/E2E 成功记录冒充此次复跑。

## 3. 详细发现

### N01 [P1] 密码已变更，旧凭据仍可签发新会话

**位置**：`D:\ccfile\AI_try_on\services\api\app\accounts_api.py:113`、`D:\ccfile\AI_try_on\services\api\app\accounts_api.py:121`、`D:\ccfile\AI_try_on\services\api\app\accounts.py:129`、`D:\ccfile\AI_try_on\services\api\app\accounts.py:203`。

登录先读取用户并验证密码，再单独创建会话。改密事务更新哈希并删除已有会话，但 `create_session` 没有在插入时重新核对密码哈希或认证版本。若旧密码验证完成后发生改密，随后插入的会话逃过了撤销操作。FastAPI 同步处理器允许这类并发交错。

复现将重置操作插在验证成功与签发之间：新签发 token 访问 `/api/me` 返回 200；改密前的 token 返回 401，旧密码再次验证也失败。说明正常改密逻辑执行了，但在途登录仍绕过失效边界。攻击前提是持有旧密码并遇到改密并发窗口；不是无需凭据即可登录。

**修复建议**：认证结果携带密码版本/认证代次，在签发会话的同一事务中验证仍然匹配且账号有效；改密和重置原子递增该版本。不要仅在事务外补一次查询。

**回归要求**：分别在改密、重置、停用和注销交错下签发，旧认证结果不得产生可用会话。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_backend.py:53`。

### N02 [P1] 多标签页静默覆盖衣橱及恢复副本

**位置**：`D:\ccfile\AI_try_on\apps\mobile\src\repositories\state.ts:21`、`D:\ccfile\AI_try_on\apps\mobile\src\stores\wardrobe.ts:21`。

每个页面只初始化一次自己的 `ui.data`，修改时保存整个文档到共享键 `yixu.wardrobe.v1`。持久化没有修订号校验，也没有跨标签页协调；保存前读取当前内容只是用于轮换 `.previous`，不能检测过期写入。

复现让 A、B 从同一初始状态加载：A 新增衣物，B 只修改显示名，A 的衣物随即消失。B 再保存一次，恢复副本也不再包含该衣物。云端版本检查不能修复这个已经发生在本地共享存储层的覆盖。

**修复建议**：为本地文档建立修订号和跨上下文原子提交机制，例如 IndexedDB 事务配合跨标签页通知。过期编辑必须合并或明确冲突；仅监听 `storage` 事件仍不足以解决读写间的竞态。恢复副本不能被冲突保存轮换掉。

**回归要求**：两个独立页面分别编辑衣物、设置和删除记录，结果要么保留双方更新，要么明确拒绝过期提交。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_frontend.test.ts:38`。

### N03 [P1] 生成结果突破用户和全局媒体配额

**位置**：`D:\ccfile\AI_try_on\services\api\app\worker.py:102`、`D:\ccfile\AI_try_on\services\api\app\jobs.py:130`、`D:\ccfile\AI_try_on\services\api\app\media.py:119`。

worker 为避免丢弃已付费或已计算结果，以 `enforce_quota=False` 保存输出，同时跳过用户和全局媒体配额。任务提交只预留费用、限制活动任务数，没有预留结果存储空间。复用已有输入串行生成即可继续增加占用；本地生成没有云端费用预算作为间接上限。

复现将两个配额都设为现有输入图总大小，然后完成 3 个新任务；全部成功，媒体从 2 份增至 5 份，总大小超过全局限额的两倍。未制造真实磁盘耗尽。保留期可稍后回收内容，但不能替代生成前的容量保护。

**修复建议**：在接收/开始任务前按最大输出或保守估算原子预留空间，同时检查实际卷的安全余量；终结后结算或释放。对已经生成的结果保留可靠落盘和恢复策略，不要简单在最后一步拒收付费成果。

**回归要求**：用户/全局容量达到上限、并发任务、失败重试和过期租约回收时，预留与实际占用始终一致。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_backend.py:85`。

### N04 [P2] CORS 未同步支持新的保险库协议

**位置**：`D:\ccfile\AI_try_on\services\api\app\main.py:176`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultTransport.ts:78`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultTransport.ts:103`。

客户端写入已经发送 `X-Vault-Epoch` 和 `X-Vault-Protocol`，CORS 的 `allow_headers` 仍缺少两者；响应头白名单也没有 `X-Vault-Epoch`，允许方法缺少 PATCH。

来自已允许来源 `http://localhost:5173` 的 key PUT、state PUT 预检均返回 400；另一个 PATCH 预检也返回 400。前后端分离开发/部署时，浏览器会在业务处理前阻止这些调用。**同源生产部署不受跨域预检问题影响**；后台默认同源使用时，PATCH 缺项也不会阻断它。

**修复建议**：精确补齐协议请求头、需读取的响应头和实际 API 方法；保留来源限制。回归同时覆盖预检成功、浏览器读取 epoch 和不受信来源拒绝。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_backend.py:71`。

### N05 [P2] 丢失云端文件无法靠重新同步补回

**位置**：`D:\ccfile\AI_try_on\services\api\app\vault.py:137`、`D:\ccfile\AI_try_on\services\api\app\vault.py:153`、`D:\ccfile\AI_try_on\services\api\app\vault.py:190`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:143`。

列表只按数据库 `ready` 元数据返回 blob；客户端发现 ID 已在列表中就跳过上传。若底层文件丢失但元数据仍在，下载返回 `blob_missing`，同 ID 重新上传却返回 `blob_exists`，并且当前文档引用阻止直接删除该记录。

复现在隔离存储中删掉物理对象后，依次观察到“仍被列出 → 无法下载 → 无法补传”。`D:\ccfile\AI_try_on\docs\storage-design.md:91` 描述的从完好设备重新同步恢复，在当前流程中行不通。丢失前提可能是卷恢复不一致或对象存储故障；这里没有断言普通同步会主动丢文件。

**修复建议**：提供鉴权、版本/epoch 保护下的缺失对象修复路径，允许从持有本地数据的设备受控补传；不能将任意对象读取异常都当成可覆盖的“缺失”。修复时处理同 ID 的并发上传及引用。

**回归要求**：保留元数据/引用但丢失对象后，完整设备可修复，另一设备重新下载成功；旧代次不能覆盖新对象。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_backend.py:107`。

### N06 [P2] 超额用户无法选择性删除云端照片降占用

**位置**：`D:\ccfile\AI_try_on\services\api\app\vault.py:109`、`D:\ccfile\AI_try_on\services\api\app\vault.py:216`、`D:\ccfile\AI_try_on\services\api\app\vault.py:238`。

删除云端照片需要先提交不再引用它的文档，再回收 blob；但文档提交计算配额时仍包含这些 blob。降配后，如果超额部分大于缩小文档能释放的空间，前一步报 507；直接删 blob 又因仍被引用而报 409。

复现保存 200 字节对象和引用文档，将用户配额降到 100 字节，再提交更小、无引用的文档仍失败，直接删除也失败。测试将对象创建时间移到 2020 年，排除了新对象保护期干扰。整库清空依然可用，但不能实现保留其他内容的选择性清理。

**修复建议**：设计允许超额用户降低占用的原子更新/回收操作，或受限的引用移除提交；同时保留最新版本、epoch 和多设备保护，避免重新引入误删。

**回归要求**：降配、退款导致配额不足时，可以逐步删除部分数据直到恢复正常；不可借此增加净占用或删除其他设备仍引用的内容。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_backend.py:124`。

### N07 [P2] 本地模型鉴权发生在 multipart 解析落盘之后

**位置**：`D:\ccfile\AI_try_on\services\local-models\fashn-vton\server.py:141`、`D:\ccfile\AI_try_on\services\local-models\fashn-vton\server.py:157`。

中间件只检查 Content-Length，`authorise` 放在接收 `UploadFile` 的处理函数内部。框架调用处理函数前已经解析整个 multipart；因此配置模型 token 后，未授权请求仍可占用解析和临时文件资源。

复现设置非空 token，不发送凭据，上传约 1 MiB 的测试文件；最终收到 401，但解析器观测到上传文件已滚动到磁盘。未加载模型、未推理、未开展压力测试。默认回环地址限制了网络可达性；按支持方式暴露到 LAN/容器网络时，此问题才成为远程资源消耗入口，已有约 31 MiB 请求头限额仍然存在。

**修复建议**：对受保护路径在读取请求体之前验证 token，并限制实际读取字节、并发和临时空间。仅移动到会在表单解析后执行的依赖函数不足以修复。

**回归要求**：无/错 token 请求不进入 multipart 解析器；合法请求及大小限制继续正常。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_backend.py:141`。

### N08 [P2] 无远端编号的未知任务长期阻塞注销

**位置**：`D:\ccfile\AI_try_on\services\api\app\jobs.py:164`、`D:\ccfile\AI_try_on\services\api\app\jobs.py:173`、`D:\ccfile\AI_try_on\services\api\app\jobs.py:188`、`D:\ccfile\AI_try_on\services\api\app\account_removal.py:24`。

本地同步模型连接中断时可被标为 `submission_unknown`，且没有 remote_id。取消保留该状态，恢复查询要求 remote_id，删除要求终态，而注销拒绝任何未知/活动任务。现有 API/CLI 未提供人工核对后的终结操作。

复现注入本地连接结果不确定错误后，取消仍为 unknown，恢复返回 `cannot_resume`，删除返回 `job_active`，注销返回 `jobs_active`。这会使正常故障后的用户无法通过受支持流程完成删除；随着未知任务累积，还会占用活动任务名额。

**修复建议**：增加有审计记录、权限与明确确认条件的人工核对终结路径，并保留请求幂等记录和可能的费用责任。本地无计费任务可有专门恢复策略；不能以自动重新生成来代替核对，也不能在未处理在途输出时直接抹掉记录。

**回归要求**：没有 remote_id 的超时/进程中断可被安全核对到终态，之后可注销；保留云端费用不确定与防重复扣费保证。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_backend.py:172`。

### N09 [P2] 生成请求恢复日志跨账号混用

**位置**：`D:\ccfile\AI_try_on\apps\mobile\src\platform\submission.ts:26`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\submission.ts:44`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\submission.ts:64`。

日志键仅包含服务地址，不含账号身份。A 提交后响应丢失会保留请求；同一浏览器切到 B，仍读到 A 的日志。恢复使用当前身份，A 的媒体在 B 下返回 404，但恢复失败按保守规则保留日志。B 随后的新请求一直被“还有提交结果待核对”阻止。

复现同来源的两个 journal 实例，第二个请求模拟账号 B 的 404：原记录不清除、新请求不能提交。保留未知请求是必要的，但应保留在正确账号空间；本问题没有证明能读取到 A 的服务器图片。

**修复建议**：按稳定用户 ID + 服务来源隔离请求日志，并固定一次提交/恢复操作使用的身份与凭据。旧格式日志需要保守迁移和可理解的核对提示，不能通过退出登录直接抹掉未知的付费请求。

**回归要求**：A 未知请求不影响 B 提交，切回 A 仍能恢复且不重复创建；服务切换与迟到响应不能删除另一身份的日志。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_frontend.test.ts:74`。

### N10 [P2] 后台页面污染离线衣橱首页缓存

**位置**：`D:\ccfile\AI_try_on\apps\mobile\public\sw.js:25`、`D:\ccfile\AI_try_on\apps\mobile\public\sw.js:32`。后台挂载：`D:\ccfile\AI_try_on\services\api\app\main.py:279`。

service worker 排除了 `/api/`，却将每个同源导航成功响应都存到缓存键 `/`。在已被 root scope 控制的页面访问 `/admin/`，后台 HTML 会替换衣橱首页；随后断网打开首页，得到后台页面而非衣橱。

复现执行实际 `sw.js`，以浏览器接口替身模拟 Cache/Fetch，观察该覆盖与离线返回。没有把这个 VM 测试描述为真实浏览器 E2E。后台静态 HTML 不含用户业务数据，因此不将此项夸大为账号数据泄露。通用 cache-first 分支也没有限于带内容哈希的资源，修复时应一并核对后台固定脚本的更新行为。

**修复建议**：明确衣橱 app shell 的导航范围，排除后台及其他非衣橱页面；按资源类型制定更新策略，升级缓存版本并清理旧污染内容。

**回归要求**：访问后台、刷新、断网后仍能打开衣橱；上线新后台脚本能获取更新。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_frontend.test.ts:53`。

### N11 [P2] 只剩已保存试穿结果时首次同步漏传

**位置**：`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:68`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:183`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:236`。

`localIsEmpty` 只检查衣物、搭配、计划、穿着记录和本人档案，没有检查 media。已保存试穿结果本来就仅存在于 media 中，用户删除其他业务记录后仍可保留结果。首次设置同步时，空状态判定令 dirty/needsPush 为 false，直接更新同步完成时间。

复现创建一份已保存结果和实际本地 Blob 后首次启用保险库：状态为 idle、lastSyncAt 非空，服务端却仅有密钥，没有状态文档和文件。换设备无法恢复用户以为已经备份的成果。

**修复建议**：将所有需要持久化的有价值内容纳入空状态判断，至少包括保存的结果/媒体；首次同步完成的显示应以实际应备份内容已提交为依据。

**回归要求**：只有结果、只有媒体或只有需同步设置时，按明确产品规则同步或提示；只有结果的状态能在另一设备恢复。复现：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\repro_frontend.test.ts:104`。

### N12 [P2] 模型独立环境仍包含命中公告的依赖

**位置**：`D:\ccfile\AI_try_on\services\local-models\fashn-vton\README.md:27`、`D:\ccfile\AI_try_on\services\local-models\fashn-vton\requirements.txt:46`。实际库存和公告原始响应：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\recheck\model-osv.json`。

模型有独立虚拟环境，API 与 npm 的零命中没有覆盖它。本轮读取 61 个已安装发行包元数据并查询 OSV，3 个包有未撤回公告；CUDA 本地版本后缀在查询时去除，同时保留原始版本供核对。

| 已安装包 | 示例公告 / 命中范围 | 当前可达性判断 |
| --- | --- | --- |
| `torch==2.9.1+cu128` | `GHSA-63cw-57p8-fm3p` / CVE-2026-24747，另有 lstm_cell、jit.script 内存破坏公告 | 恶意 checkpoint 或特定本地代码调用前提；未证明图片上传可以触发 |
| `setuptools==78.1.0` | `GHSA-5rjg-fvgr-3xxf` / CVE-2025-47273，另有 Windows 旧 wheel 安装及 macOS sdist 相关公告 | 安装/构建路径风险；macOS 特定条件不应套用为本 Windows 主机已可利用 |
| `pip==25.0.1` | tar 解包、路径处理、入口脚本等 6 条 GHSA 记录 | 主要是安装时处理不受信包/索引的风险，未证明生产请求触达 |

例如 torch 的 `weights_only` checkpoint 公告注明 2.10.0 修复，但其他命中公告的修复版本不同；setuptools 的 PackageIndex 公告注明 78.1.1 修复，也不能据此声称升到该版本就覆盖全部命中项。完整受影响范围、修复事件、上游项目公告/修复提交 references 均保存在 JSON。GHSA/PYSEC 中存在同一 CVE 的重复记录，不能将原始记录条数当作独立漏洞数量。

当前推理主权重路径使用 safetensors；未执行恶意 checkpoint、安装恶意包或验证代码执行，不报告“已确认远程 RCE”。**已确认的是依赖版本落在公开受影响范围，实际业务利用链尚未确认。** API 与模型两套 `pip check` 均通过，但这个命令只检查依赖约束一致性，不检查安全性。

**修复建议**：单独维护并审核模型依赖锁，选择覆盖全部相关公告的版本；同时验证 torchvision/CUDA/设备架构与模型兼容性。固定来源和完整性校验，在隔离环境验证安装和真实推理后再升级；不要直接改生产 GPU 环境。本轮未升级任何包。

## 4. 已有控制与剩余验证边界

前轮修复的相关回归包含在本次 374 项 API、295 项前端测试中：输入图像限制及净化、同步上下文与编辑计数、epoch 和引用清单、支付事件持久重试及冻结权益、注销写入屏障、S3 身份变更限制、删除 outbox、源码打包清单。已存在的所有权校验、参数化 SQL、密码哈希/会话摘要、预算预留、worker 租约、AES-GCM 和私有对象读取也纳入检查。本报告的新问题说明这些控制之间仍有边界空隙，不能因测试通过作全局安全保证。

未完成真实 Stripe 支付/退款闭环、真实 S3 的 IAM/版本保留/网络故障验收、GPU 推理质量与并发负载、Android APK/真机、Docker/Caddy 实际部署、系统库/镜像层安全审计以及全部第三方模型源码审计。本轮本地模型 HTTP 测试使用假引擎，App 构建即使通过也仅表示资源编译，不能代替 APK 或真机验证。未开展生产渗透测试或压力攻击。

依赖查询结果是 2026-11-23 的数据库匹配快照；零命中不证明没有未知漏洞，版本命中也不直接证明可利用。查询脚本只向公共公告服务发送包名和版本，未发送业务源码、凭据或照片。

## 5. 建议实施顺序与复测入口

1. 先处理 N01、N02、N03：认证代次、本地并发提交、生成前存储预留。这三项分别影响账号恢复可信度、用户数据完整性和服务容量保护。
2. 处理 N05、N06、N08、N09、N11：补齐同步修复、降配清理、未知任务和跨账号恢复，避免用户进入无法自助恢复的状态。
3. 修复 N04、N07、N10，并独立规划 N12 模型依赖升级；在具备执行许可后补跑真实浏览器 E2E 和 App 资源构建。

后端复现（工作目录 `D:\ccfile\AI_try_on\services\api`）：

```powershell
& ./.venv/Scripts/python.exe -B -m pytest -c pyproject.toml ../../docs/reviews/2026-11-23/recheck/repro_backend.py -q -p no:cacheprovider --tb=short
```

前端复现（工作目录 `D:\ccfile\AI_try_on`，使用满足项目要求的 Node）：

```powershell
& 'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' node_modules/vitest/vitest.mjs run --config docs/reviews/2026-11-23/recheck/vitest.config.mts
```

模型依赖只读查询（同上工作目录；会联网到 OSV）：

```powershell
& services/api/.venv/Scripts/python.exe -B docs/reviews/2026-11-23/recheck/audit_model_dependencies.py
```

复现仅操作临时数据库、测试照片和内存/临时存储；密码 KDF 成本只在测试中降低。应保持其与真实服务配置隔离。修复后重点将本报告的触发顺序变成断言正确行为的回归，保留已有的防重复付费、引用安全与账号删除保障。
