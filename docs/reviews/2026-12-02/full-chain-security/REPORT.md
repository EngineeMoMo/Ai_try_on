# 全链路与安全审查

审查日期：2026-12-02（America/New_York）。对象：`D:/ccfile/AI_try_on` 当前文件。此目录没有 Git 元数据，因此本报告针对文件快照，不能把问题归因于某次提交。`source-manifest.json` 是修复前审查基线（135 个源码、配置与锁文件的 SHA-256），不是当前源码校验清单。

修复前确认 4 类问题：3 项 P1、1 项 P2。修复已落到业务源码，并新增正式回归断言；截至 2026-12-03，完整 API 与前端回归套件均已通过。隔离复现脚本和日志保留为修复前证据；其通过只代表成功重现当时缺陷，不代表当前版本仍有这些问题。

| 编号 | 优先级 | 问题 | 实际观察 |
|---|---|---|---|
| R01 | P1 | 关闭在线支付同时拒绝已有订单的回调 | 已修复：支付开关仅限制新 Checkout；仍对历史事件验签并入账/退款 |
| R02 | P1 | 停用账号后任务仍调用服务商，成功结果无法保存 | 已修复：取消未开始任务；保全已开始任务结果及费用，不自动重提 |
| R03 | P1 | 清理使用过期状态，删除刚被引用的照片 | 已修复：枚举后使用最新状态；删除期间阻止重新引用，保护暂存文件 |
| R04 | P2 | S3 地址校验与实际连接目标脱节 | 已修复：检查虚拟主机最终地址，并将 TCP 连接固定到通过策略检查的 IP |

## R01：保留已有订单的支付回调处理

定位：`services/api/app/payments_api.py:23`，关联 `services/api/app/accounts_api.py:203` 的新建结账入口。

Webhook 在验签、事件持久化之前检查 `payments_enabled`。管理员关闭在线支付后，已经创建的支付会话仍可能完成；已经付款的订单也可能收到退款事件。但这两种正确签名的回调都会得到 404，`fulfil()` 不会运行，事件收件箱没有记录，后台对账任务也没有可重放的数据。

隔离复现分别构造一笔待付款订单和一笔已付款订单，再关闭支付开关：到账事件之后订单仍为 `pending`、用户没有套餐；全额退款事件之后订单仍为 `paid`、`refunded_at` 为空、套餐保留。没有连接真实支付平台或发生资金操作。问题是否最终造成持久不一致取决于后续是否收到平台重发或人工补偿；不能把返回 404 说成已成功接收后静默吞掉。

建议把“允许创建新结账”的开关与“处理历史事件”分开。已有签名密钥时继续验签并持久化历史事件；关闭开关仅限制新建结账，不阻止到账、退款、过期事件对账。

证据：`repro_backend.py:82` 的两个参数化用例，以及 `backend-repro.log` 前两条观察。

修复：Webhook 不再读取 `payments_enabled`。该设置仍由 Checkout 入口检查；Webhook 只在 Stripe 密钥配置可用时运行，并继续校验签名、解析及持久化事件。新增到账和退款回归断言。

## R02：在任务发起前执行停用策略，并妥善处理在途结果

定位：`services/api/app/worker.py:49`、`services/api/app/worker.py:95`；关联 `services/api/app/accounts.py:190`、`services/api/app/media.py:161`、`services/api/app/worker.py:169`。

`set_status(..., 'disabled')` 会撤销会话，但不处理账号的排队任务。Worker 领取任务和 `begin_attempt()` 都不检查账号是否仍启用，随后照常读取素材并调用服务商。保存结果时，`MediaStore._save()` 才执行 `require_active_owner()`，因此已经成功得到的结果被拒绝保存；外层异常处理将任务标成 `submission_unknown` 并保留预算预留。

验证了两条路径：在领取之前停用账号，以及服务商执行期间停用账号。两者均执行一次模拟付费服务商，最终没有保存结果，任务停留在 `submission_unknown`。第一条路径还确认了同一个已停用账号的 API 会话已返回 401，但后台任务仍继续执行。同步服务商没有远端任务 ID 时，无法用当前查询状态接口恢复该结果。

这是后台执行与权限状态不同步导致的资源消费和结果丢失，不是证明停用账号还能登录。账号删除流程另有活跃任务阻止条件，本问题针对后台“停用账号”。

建议停用时事务性取消尚未开始的任务并释放预留；在真正发起外部调用前再次检查状态。已经开始或远端 ID 已知的任务应采用明确策略保留结果和费用结算记录，限制用户读取，而不是在完成时统一丢弃。注意保留 household 模式和删除中账号的特殊约束。

证据：`repro_backend.py:118` 的两个参数化用例，`backend-repro.log` 的 `disabled_queued_job`、`disabled_inflight_job`。

修复：停用账号时在同一数据库事务中取消尚未开始的排队/已领取任务，并释放预算及结果存储预留。Worker 领取时筛除停用账号的未开始任务，且在 `begin_attempt()` 的事务里再次校验账号状态。已开始或远端编号已知的任务继续按既有状态机收尾；受有效 Worker 租约保护的结果可写入已停用账号的隔离素材记录，并在成功时结算实际费用。停用会话仍无法读取这些数据；删除账号的活跃任务保护保持不变。

## R03：清理本地照片时重新核对引用并保护在途文件

定位：`apps/mobile/src/stores/wardrobe.ts:283`、`apps/mobile/src/stores/wardrobe.ts:291`。

表达式 `auditMedia(ui.data, await listStoredIds())` 先取得 `ui.data` 对象，再等待 IndexedDB。衣物导入、保存和云端拉取会替换 `ui.data`，因此等待结束后的审计仍可能使用旧状态。清理随后直接删除 `untrackedIds`，没有重新检查最新衣橱引用，也没有把尚未挂接到衣橱的导入或恢复照片标为“处理中”。

复现一：一张新照片已落地，清理开始等待文件枚举；衣物导入提交该照片引用；枚举完成，旧状态把照片判断成孤立文件并删除。最终衣物和媒体记录还在，实际图片已不存在。

复现二：同样的等待窗口内，自动云端拉取将一张本地已有缓存的图片纳入衣橱；清理仍删除它。第二种情形可能还能从云端恢复，但本地离线副本已经丢失。第一种情形若没有其他副本，会丢失本次导入文件。

复现使用真实 wardrobe、repository、schema 逻辑和可控制的内存媒体存储，以确定异步顺序；未删除用户的真实照片。页面局部 `busy` 不保护全局后台同步或其他仍在进行的导入、恢复操作。

建议在异步枚举之后基于最新状态计算候选，并在实际删除前复核。删除期间与衣橱写入协调；对尚未提交引用的暂存文件建立预留或宽限机制，避免把正在导入、抠图、恢复的文件当作孤立文件。

证据：`repro_frontend.test.ts` 的两个用例；`frontend-observations.json` 均为 `reference_present=true`、`photo_present=false`。

修复：媒体列表异步返回后才基于最新衣橱状态计算候选；为正在删除的媒体 ID 加锁，并让本地提交、恢复和云端替换拒绝重新引用这些 ID。人物、结果和抠图替换也在状态变更前取得锁，覆盖状态提交到物理删除的完整窗口。IndexedDB 新写入和云端补取的文件有 10 分钟清理保护期，覆盖文件已落地但尚未挂接到衣橱的导入/恢复窗口。新增并发导入、云端同步、暂存保护及删除中重引用用例。

## R04：S3 校验必须覆盖实际主机及连接使用的 IP

定位：`services/api/app/stores.py:47`、`services/api/app/s3.py:123`、`services/api/app/s3.py:130`。

`validate_endpoint()` 解析并检查 endpoint 的 IP，但返回值仍是域名，HTTPX 连接时会再次解析；校验结果没有绑定到实际连接的地址。即使每次操作前都复查，校验和连接之间仍存在窗口，目前还有 60 秒的校验缓存。

另一路径是 `s3_path_style=false`：校验的是 `review-storage.example`，实际请求的是 `review-bucket.review-storage.example`，后者没有单独验证。即使不使用重绑定，也可以让两个不同主机解析到不同网络。

在 `s3_allow_private=False` 下，用受控解析器令校验得到 `1.1.1.1`，令实际连接解析得到 `127.0.0.1`。两种配置均尝试连接 `127.0.0.1:443`。测试在 socket connect 边界拦截并抛错，没有发出网络包。

威胁前提：管理员配置了攻击者可影响 DNS 的存储地址，或该域名/DNS 被接管。普通用户不能直接设置 S3 endpoint。本次确认的是内部地址连接限制可绕过；HTTPS 证书校验仍存在，没有声称已读到云元数据、已窃取 S3 密钥或可无认证利用。按此前提列为 P2。

建议校验最终生成的主机，包括 bucket 子域；通过受控解析/连接层确保连接仅使用已通过验证的 IP，同时正确保留 Host、SNI 和证书验证。基础设施可另设出站网络限制。只缩短 DNS 检查缓存不能解决两次解析的不一致。

证据：`repro_backend.py:153` 的两个参数化用例；`backend-repro.log` 中的解析序列和连接目标。

修复：存储配置校验会检查路径式 endpoint 和虚拟主机式 bucket 子域。生产 HTTP 传输在每次新建 TCP 连接时重新解析最终请求主机、拒绝任何未获允许的地址，并只向其中一个已检查的数值 IP 建连；请求 URL/Host 不改写，因此 HTTP 签名、TLS SNI 和证书主机名校验仍针对原始存储域名。新增虚拟主机拒绝和 socket 目标固定测试。

## 覆盖与验证

源码审查覆盖：登录、会话、用户协议、管理权限、账号停用/删除；素材上传、引用与删除；任务估价、幂等、全局预算、Worker 租约、取消与恢复；订单、到账、退款与权益；加密同步、冲突、备份恢复、本地清理；S3、模型 HTTP、部署与打包边界。

修复后的静态检查：Python 修改文件编译通过；API 相关模块导入通过；`vue-tsc --noEmit` 通过。2026-12-03 在沙箱外完成完整 API 与前端回归：API `434 passed`，前端 `25` 个文件、`344 passed`。专项新增回归也包含在上述全量结果中。未连接真实 Stripe、S3、公网服务或真机。

修复后自动化验证：

| 检查 | 本轮结果 | 证据与边界 |
|---|---|---|
| API 全量测试 | 434 通过 | `services/api/tests`；真实隔离 SQLite、临时目录和替身外部服务 |
| 前端全量单元测试 | 344 通过，25 个文件 | `apps/mobile` Vitest；不等同于真机验证 |
| TypeScript/Vue 类型检查 | 通过 | `apps/mobile` 的 `npm run typecheck` |
| Python 编译检查 | 通过 | `services/api/app` 与 `services/api/tests` 的 `compileall` |
| H5 生产构建 | 当前 Node `22.9.0` 下被工具链 ESM/CJS 兼容错误阻止 | 不是业务源码错误；历史验证已用项目要求的 Node `24.22.3` 通过 |

以下自动化结果是修复前的审查基线，不是本次修复后的验证结果：

| 检查 | 本轮结果 | 证据与边界 |
|---|---|---|
| API 自动化 | 427 通过 | `api-baseline.xml`，真实隔离 SQLite 和临时目录 |
| 前端单元测试 | 339 通过，25 个文件 | 本轮终端输出 |
| TypeScript/Vue 类型检查 | 通过 | 本轮 `npm run typecheck` 输出 |
| 模型 HTTP | 18 通过 | 替身 Engine，不运行 GPU 推理 |
| 浏览器端到端 | 102 通过，7 跳过 | `browser-and-build.log`；跳过可选真实 GPU 场景 |
| H5 构建 | 通过 | `browser-and-build.log` |
| App 资源构建 | 通过 | `app-build.log`；不等同于安装 APK 和真机验证 |
| 修复前隔离复现 | 后端 7、前端 2 通过 | 其中后端 1 项为全局预算的反证控制；其余用于证明修复前缺陷 |
| npm 公告审计 | 0 项命中 | `npm-audit.json`，本轮 registry 返回结果 |
| Python 公告审计 | 74 个包，0 项命中 | `python-audit.json`，API、模型与 GPU 锁定依赖 |
| Python 依赖一致性 | 两个虚拟环境均通过 pip check | 不等同于漏洞审查或真实模型验收 |

没有把历史报告直接作为本轮缺陷依据。全局预算经核对是跨账号累计，且复现验证第二个账号不能拿到新额度，不列为漏洞。已存在的鉴权、跨账号资源隔离、幂等、签名、限额等测试本轮通过；这不是“没有其他漏洞”的证明。公开依赖公告没有命中也不能抵消以上源码缺陷。

本机默认 Node 为 22.9.0，低于项目声明的 >=22.12.0，首次 H5 构建因 CommonJS 加载 ESM 失败。改用已安装的 Codex 配套 Node 24.22.3 后 H5、App 和浏览器测试通过；只修改测试进程 PATH，没有更换系统 Node。此项记为环境问题，不计入 4 项代码缺陷。

API 测试最初受沙箱临时目录访问限制、前端测试受子进程限制而不能运行；随后在允许的沙箱外环境中重跑成功。模型虚拟环境未装 pytest，按项目测试说明改用 API 虚拟环境运行模型 HTTP 测试。

本轮没有连接真实 Stripe、真实 S3、生产服务，也没有进行真实 GPU、Android 真机、Docker 运行或公网 HTTPS 验收。第三方模型源码、权重、操作系统及驱动不在源码逐行审计范围内。尝试检索外部官方参考页未获得可引用内容；具体漏洞结论来自本地代码和隔离复现。

## 文件与复现

修复前复现脚本、日志和基线清单保留在本审查目录；业务源码、前端回归测试和支付/S3/任务回归测试已修改。`services/api/requirements.lock` 与 `requirements.docker.txt` 已包含声明的 `httpcore==1.0.9`，无需重新生成。测试可能生成临时数据与 H5/App 构建产物；现有 `e2e/full-chain.e2e.ts` 的固定输出逻辑也更新了 `docs/reviews/2026-11-23/full-chain/fixed-browser-observations.json`，这是测试副作用。没有下载参考项目。

从项目根目录运行专项复现，使用满足项目要求的 Node 和已安装依赖：

```powershell
$env:PYTHONDONTWRITEBYTECODE='1'
.\services\api\.venv\Scripts\python.exe -m pytest docs/reviews/2026-12-02/full-chain-security/repro_backend.py -q -s -p no:cacheprovider
node node_modules/vitest/vitest.mjs run --config docs/reviews/2026-12-02/full-chain-security/vitest.config.mts
```

上述复现命令仍用于保留修复前缺陷证据，断言的是缺陷现象，不能作为修复验收。修复验收使用正式回归套件：

```powershell
$env:PYTHONDONTWRITEBYTECODE='1'
.\services\api\.venv\Scripts\python.exe -m pytest services/api/tests -q -p no:cacheprovider
node node_modules/vitest/vitest.mjs run --config apps/mobile/vitest.config.mts
npm --prefix apps/mobile run typecheck
```
