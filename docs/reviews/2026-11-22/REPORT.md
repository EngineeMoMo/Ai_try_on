# 衣序项目综合代码、安全与业务逻辑审查

审查日期：2026-11-22。项目目录：`D:\ccfile\AI_try_on`。

> **2026-11-23 修复说明**：本文保留原始审查结论。后续修复、回归结果和升级注意事项见 [修复记录](../2026-11-23/FIXES.md)。旧复现入口已转发到正常测试套件，现在断言预期安全行为，不再断言旧漏洞仍存在。

本次交付是审查结论、隔离复现代码和只读依赖核查脚本，**没有修改业务实现，也没有自动修复或升级依赖**。未访问真实用户数据库、支付账号或云存储。该目录没有 `.git`，因此没有提交差异或历史归因基线；结论针对审查时工作目录中的代码。

## 一、结论与优先级

共记录 **12 项问题/风险：8 项 P1、4 项 P2**。主要风险集中在图像解码、加密同步的并发/会话边界、支付权益一致性和删除语义。没有据此确认一个无需前提即可利用的 P0，也不能把本次审查解释为“没有其他漏洞”。

- **P1**：建议上线或扩大使用前修复；可能导致用户数据丢失、账号/密钥混用、服务拒绝响应、退款后权益错误或删除承诺失效。
- **P2**：需要尽快修复；主要涉及条件性支付恢复、管理员存储变更、对象删除重试和交付可复现性。
- “动态复现”指本地隔离环境中的确定性测试，不代表已经在真实手机、Stripe 或 S3 上复现。R11 特别区分了事件处理缺陷与正常支付 UI 下尚未验证的时序可达性。

| 编号 | 等级 | 问题 | 证据 |
| --- | --- | --- | --- |
| R01 | P1 | Pillow 受影响版本；APNG 在安全检查前分配画布 | 公开公告、版本匹配、64×64 安全复现 |
| R02 | P1 | 拉取云端状态覆盖下载期间的新编辑 | 动态复现 |
| R03 | P1 | 同步垃圾回收删除其他设备的新照片 | 动态复现 |
| R04 | P1 | 切换账号/服务器残留旧数据密钥 | 动态复现 |
| R05 | P1 | 清空云端后，在途同步重新写回无密钥状态 | 动态复现、后端写入检查 |
| R06 | P1 | 先处理退款、后处理付款时退款丢失 | 动态复现、Webhook ACK 检查 |
| R07 | P1 | 订单未冻结权益，套餐修改影响开通和退款 | 两个动态复现 |
| R08 | P1 | 注销清理期间仍可上传个人照片 | 动态复现 |
| R09 | P2 | 修改 S3 配置使历史对象失联，迁移无法识别 | API + 模拟 S3 复现 |
| R10 | P2 | 物理删除失败被吞掉，缺少自动重试 | 故障注入复现 |
| R11 | P2 | Checkout 尚未绑定时到达的事件被永久确认 | 条件性动态复现，真实时序待验证 |
| R12 | P2 | 源码交付包遗漏测试、PWA 和部署文件 | 只读清单核对 |

**现有测试通过不等于以上问题不存在。** 既有 609 个测试均通过，另加的 12 个隔离用例也通过；后者断言的是当前错误行为，其中一个仅验证安全检查/内存分配顺序，不能解读为问题已修复。

## 二、覆盖范围与方法

| 范围 | 检查内容 | 方法与边界 |
| --- | --- | --- |
| 前端业务 | 衣物、搭配、穿着记录、计划、统计、推荐、CSV/备份与媒体关系 | 核心源码检查、既有单元测试；未逐一验收所有真实 UI 流程 |
| 账号与管理 | 登录会话、密码重置、权限、账号删除、后台设置 | 源码、既有 API 测试、隔离删除竞态复现 |
| 加密与同步 | AES-GCM、密钥封装、恢复、冲突、账号切换、对象回收 | 密码学调用检查、实际同步引擎 + 内存传输复现 |
| 支付与权益 | Checkout、Webhook 验签/幂等、退款、套餐期限与订单 | 源码、确定性事件重排；未调用真实 Stripe |
| 媒体与试穿 | 图片净化、大小限制、任务归属、提交幂等、预算、Worker 租约 | 源码和既有 API 测试；不验证真实模型质量 |
| 存储与运维 | SQLite 事务、本地/S3 对象、清理/迁移、Docker/Caddy、安全头、打包 | 源码、模拟 S3、故障注入、打包清单核对；未启动真实部署 |
| 依赖 | npm 依赖公告；API 锁定包的已安装 PyPI 版本 | npm audit、OSV 公共数据库；不涵盖全部模型环境、系统库和镜像层 |

复现使用临时数据库、测试凭据、模拟对象存储和内存传输。测试进程适当降低 KDF 成本；R01 只使用 64×64 图片并降低测试像素阈值，未发送大图、执行代码利用或制造实际多 GB 内存压力。这些设置没有进入业务配置。

## 三、详细发现

### R01 [P1] Pillow 版本命中安全公告，现有检查晚于危险解码操作

**位置**：`D:\ccfile\AI_try_on\services\api\app\media.py:53`、`D:\ccfile\AI_try_on\services\api\app\media.py:61`、`D:\ccfile\AI_try_on\services\api\pyproject.toml:10`、`D:\ccfile\AI_try_on\services\api\requirements.lock:18`。

**问题**：API 环境安装 `pillow==12.3.0`，项目约束是 `pillow>=11,<13`。2026-11-22 的 OSV 查询返回 62 条受影响记录，其中 43 条 GHSA 公告、按 CVE 去重为 42 个 CVE；部分记录是同一漏洞的别名，**不是 62 个独立漏洞，也不是 42 个均在本项目可利用**。相关公告的修复版本是 13.0.0，目前项目的 `<13` 上限会阻止直接解析到该修复版本。

`save_image()` 先调用不带 `formats=` 限制的 `Image.open()`，随后才检查 JPEG/PNG/WebP、多帧和应用像素上限；EXIF 清理也要在解析之后才能执行。输入字节数、格式检查和异常捕获不能阻止解析器在这些检查之前消耗大量 CPU/内存。

| 公告 | 与本项目的关系 |
| --- | --- |
| [CVE-2026-112399 / APNG](https://osv.dev/vulnerability/GHSA-5xm2-6676-qcp9) | `Image.open()` 的背景处置先分配完整画布，再进行 Pillow 解压炸弹检查。已用小图确认顺序；PNG/多帧拒绝发生得太晚。 |
| [CVE-2026-128066 / TIFF 与 EXIF](https://osv.dev/vulnerability/GHSA-wqgw-9xfh-qf2g) | JPEG 打开、PNG/WebP 的 `getexif()` / `ImageOps.exif_transpose()` 可到达相关解析器；本项目调用了后者。未运行大内存 PoC。 |
| [CVE-2026-112901 / XBM ReDoS](https://osv.dev/vulnerability/GHSA-xgh8-jp6q-p5x8) | 默认 `Image.open()` 会尝试非允许格式插件，后置格式白名单不能阻止识别阶段正则开销。未运行分钟级阻塞 PoC。 |
| [CVE-2026-112403 / JPEG 解码](https://osv.dev/vulnerability/GHSA-8g5g-8vmr-9782) | 版本匹配，但公告要求缩放 JPEG 解码；当前上传路径先 `load()`、转换后再缩略，不能仅凭版本断言该路径存在 RCE。 |

**复现证据**：`D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_backend.py:132`。构造 64×64 APNG，将测试像素阈值降为 1024，记录 `Image.core.fill`。接口最终返回 415，但完整 64×64 画布已在解压炸弹检查报错前分配。用例证明顺序缺陷，未对进程进行大内存攻击。上传仍受原有身份鉴别约束，这不是已经验证的匿名 RCE。

**建议**：优先评估并升级到公告修复版本，同步调整依赖范围和锁文件，重新验证图片/EXIF/模型兼容性。增加 `Image.open(..., formats=['JPEG', 'PNG', 'WEBP'])` 缩小插件面，但不能以此替代 APNG/EXIF 修复。对不可信解码采用有 CPU/内存限制的进程隔离；线程池不是资源隔离。

### R02 [P1] 拉取云端状态会覆盖下载期间提交的本地编辑

**位置**：`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:97`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:136`。

**触发**：本地最初没有待同步改动，云端版本更高。`runOnce()` 检查完 `dirty` 后等待下载；用户在等待期间新增衣物。`pullState()` 不检查编辑代次便调用 `wardrobe.applyRemote()`，随后同步元数据被保存为 `dirty:false`。

**影响/证据**：刚保存的一件衣物被远端空快照覆盖，本地衣物数量从 1 变为 0，界面仍显示同步完成。复现位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_frontend.test.ts:94`。

**建议**：下载前捕获编辑代次及账号/服务端上下文；应用远端状态和清除 dirty 前再次校验。中途有编辑时进入冲突或重试，不能直接覆盖。选择“保留云端”的异步流程也应明确防止新编辑悄悄丢失。

### R03 [P1] 用旧快照回收云端照片，会删除另一个设备的新对象

**位置**：`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:153`。

**触发**：设备 A 写入版本 N 后进入照片回收；设备 B 上传新照片并提交 N+1。A 随后列出全部云端对象，并删除不在自己的 N 快照中的对象，包含 B 刚上传且 N+1 已引用的照片。

**影响/证据**：最新远端文档仍引用 `other-device-photo`，但对应对象已经不存在；A 仍显示 `idle`。复现位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_frontend.test.ts:114`。

**建议**：回收协议需要文档版本、对象引用/上传生命周期的协调。可结合服务端事务内的版本条件、删除候选/墓碑、宽限期和上传租约，禁止用旧快照删除刚观察到的任意对象。只在删除前再 GET 一次版本仍有检查到删除的竞态；仅加版本条件也必须处理另一设备已上传但尚未提交文档的对象。

### R04 [P1] 服务器/账号重绑定时残留上一账号的 DEK

**位置**：`D:\ccfile\AI_try_on\apps\mobile\src\platform\account.ts:139`、`D:\ccfile\AI_try_on\apps\mobile\src\pages\profile\ProfilePage.vue:28`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:242`、`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:253`。

**触发**：A 的存储已解锁，修改服务器地址触发 `resetAccount()`。该函数清空账号状态却没有发布会话结束事件。之后 B 绑定云存储时，`bindUser()` 只替换 userId；找不到匹配 B 的记忆密钥时，只把状态设成 locked，未清空旧 DEK 和 `vault.unlocked`。`syncNow()` 也不以 locked 作为阻断条件。

**影响/证据**：状态显示 locked，但 unlocked 仍为 true；B 的云端被写入用 A 密钥加密的 A 本地数据，B 自己的密钥无法解密。复现位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_frontend.test.ts:139`。**正常 `endSession()` 会通知监听者，本项不声称所有正常退出路径都缺少通知。**

**建议**：统一注销、服务器切换和账号切换的 teardown：先取消调度、清除密钥、发布会话变化并失效旧异步操作，再绑定新账号。DEK、传输、同步元数据应绑定不可变的 origin+user 上下文；不能让在途任务继续使用可变全局变量访问新账号。

### R05 [P1] 清空云端不能阻止在途同步重新创建数据

**位置**：`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:213`、`D:\ccfile\AI_try_on\services\api\app\vault.py:182`。

**触发**：首次状态 PUT（expected_version=0）正在等待；用户执行“删除云端数据”。`stopSync(true)` 先 purge，再忘记密钥，但没有终止或等待 `running`。此前的 PUT 随后继续成功。后端删除后把状态版本视为 0，`put_state()` 不要求存在密钥信封或匹配删除代次，因此旧请求仍可合法写入。

**影响/证据**：purge 曾清空密钥、照片和状态，之后状态密文又出现，密钥信封与照片却仍为空；界面最终回到 idle。复现位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_frontend.test.ts:157`。

**建议**：先关闭调度并使所有旧任务失效，处理在途工作后再 purge。Abort 不能保证已经送达服务端的写入不提交；后端还应引入单调递增的 vault epoch/删除代次，拒绝旧代次写入，并约束状态与密钥生命周期。

### R06 [P1] 全额退款先于付款完成被处理时，退款信息永久丢失

**位置**：`D:\ccfile\AI_try_on\services\api\app\payments.py:140`、`D:\ccfile\AI_try_on\services\api\app\payments.py:153`、`D:\ccfile\AI_try_on\services\api\app\payments_api.py:40`。

**触发**：退款事件先被本服务处理。`payment_ref` 尚未由完成事件写入订单，`_refund()` 返回 unknown_order；Webhook 路由仍返回 200，只有审计摘要，没有可重新处理的完整事件。后来完成事件正常开通套餐。

**影响/证据**：按“全额退款 → 付款完成”顺序处理后，订单没有 refunded_at，账号仍获得套餐。复现位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_backend.py:51`。本次直接测试已验签事件的处理函数并核对路由，不是一次真实 Stripe 联调；结论是该处理顺序下状态错误。

**建议**：持久化已验证事件收件箱，以 event id 幂等；对尚不能匹配的 intent/session 事件保留待处理状态，后续绑定和定期对账时重放/查询支付状态。只有事件已可靠接管后才 ACK；不能依赖提供方必然按业务顺序投递。

### R07 [P1] 套餐天数没有冻结到订单，开通和退款使用可变配置

**位置**：`D:\ccfile\AI_try_on\services\api\app\database.py:54`、`D:\ccfile\AI_try_on\services\api\app\payments.py:134`、`D:\ccfile\AI_try_on\services\api\app\billing.py:164`、`D:\ccfile\AI_try_on\services\api\app\billing.py:178`。

**问题**：订单保留价格、名称等，却不保留已购买的有效天数或实际发放记录。完成事件查当前 plan 开通；退款也查当前 plan，再减去其当前 duration_days。

**影响/证据**：购买 30 天后将套餐修改为 1 天再处理付款，只获得 1 天。先开通 30 天、随后把套餐改成 1 天再全额退款，只扣 1 天，**全额退款后仍剩 29 天付费权益**。两个用例位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_backend.py:69` 和 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_backend.py:77`。

**建议**：购买时保存不可变权益快照，发放时记录该订单实际贡献的权益；退款按该份发放记录冲销，不查可变套餐期限。续费、换套餐、永久套餐要有来源账本。容量是否随套餐编辑调整属于需明确的产品政策，不能把复现之外的所有配置变更一概判错。

### R08 [P1] 账号删除先清理、后禁用，期间新增的个人媒体会遗留

**位置**：`D:\ccfile\AI_try_on\services\api\app\accounts_api.py:191`、`D:\ccfile\AI_try_on\services\api\app\accounts_api.py:197`、`D:\ccfile\AI_try_on\services\api\app\media.py:110`。

**触发**：删除流程遍历已有任务和媒体并 purge 时，会话仍有效；账号禁用/撤销会话在最后进行。在媒体遍历后上传新照片即可通过现有身份校验，且 `_save()` 在落库事务中没有重查账号是否仍允许写入。

**影响/证据**：删除接口返回 204、账号已 disabled，但在清理间隙上传的个人照片记录和文件仍在。复现通过真实上传/删除 API，在 vault purge 间隙插入一次受控上传，位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_backend.py:87`。后续普通保留期清理可能处理未挂接媒体，但不能兑现“删除成功时已清空”的承诺。

**建议**：验证密码和最后管理员条件后，先事务性建立 deleting/写入屏障并撤销会话，再清理。所有写入事务都应验证账号/删除代次，覆盖已经通过路由鉴权的请求；配合可恢复、幂等的删除任务处理失败和在途工作。

### R09 [P2] S3 配置变更没有保存历史存储身份

**位置**：`D:\ccfile\AI_try_on\services\api\app\admin_api.py:99`、`D:\ccfile\AI_try_on\services\api\app\stores.py:42`、`D:\ccfile\AI_try_on\services\api\app\vault.py:157`、`D:\ccfile\AI_try_on\services\api\app\vault.py:216`。

**触发**：已经有 backend=s3 对象时，管理员修改 bucket/endpoint/prefix。数据库只记录 s3 和 object_key，读取改用当前配置；迁移函数只区分 local/s3，把原有 s3 行统计为 already。

**影响/证据**：把 original-bucket 改为 replacement-bucket 后，历史对象 GET 从 200 变为 404；迁移到 s3 返回 already=1、moved=0，旧桶中仍有对象。模拟 S3 与真实管理 API 用例位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_backend.py:154`。这是访问失联，不是已证实物理数据永久丢失；恢复旧配置可恢复访问。

**建议**：仍有引用时阻止直接修改存储身份，或为不可变存储配置建立 storage_config_id，使每行绑定原配置。迁移必须明确 source→target，校验复制完成后切换引用，旧配置保留至无引用，而不是只用字符串 s3 判断已迁移。

### R10 [P2] 对象物理删除失败后元数据已丢失，正常清理不会重试

**位置**：`D:\ccfile\AI_try_on\services\api\app\vault.py:163`、`D:\ccfile\AI_try_on\services\api\app\vault.py:172`、`D:\ccfile\AI_try_on\services\api\app\vault.py:199`、`D:\ccfile\AI_try_on\services\api\app\retention.py:38`。

**触发**：先提交元数据删除，再删除本地/S3 对象；对象删除异常被吞掉。正常 retention sweep 只释放未完成 vault 上传，不执行已完成 vault 孤儿删除，也没有持久重试队列。

**影响/证据**：注入一次删除故障后，purge 返回 200 和已删除数量，元数据为空；恢复存储并执行 retention 后文件仍存在。复现位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_backend.py:111`。这些 vault 字节是密文，不据此声称明文泄露。手工 `vault.check(delete_orphans=True)` / maintenance 可另行清理，问题是没有自动保证或重试。

**建议**：使用持久删除 outbox/墓碑保存存储身份和对象键，按退避规则重试；直到物理删除确认后才移除任务。API 明确区分“逻辑删除完成/物理清理待处理”，运维指标暴露积压和失败。

### R11 [P2] Checkout 会话绑定前到达的事件没有恢复处理机制

**位置**：`D:\ccfile\AI_try_on\services\api\app\accounts_api.py:208`、`D:\ccfile\AI_try_on\services\api\app\accounts_api.py:216`、`D:\ccfile\AI_try_on\services\api\app\payments.py:121`、`D:\ccfile\AI_try_on\services\api\app\payments_api.py:42`。

**条件与证据**：本地建订单、远程创建 Checkout、绑定 session 是分离步骤。对 provider_ref 尚未绑定的订单处理完成事件，会返回 unknown_order 并被路由 ACK；之后绑定不会重新处理事件，订单仍 pending。复现位于 `D:\ccfile\AI_try_on\docs\reviews\2026-11-22\repro_backend.py:60`。

**重要边界**：正常 UI 在绑定成功后才获得支付 URL，**本次未证明普通用户能在这一正常路径中更早付款**。这里已确认的是未匹配事件被丢弃和缺少中断恢复；远程会话创建后本地进程中断、后续事件或人工恢复的真实可达性，应通过 Stripe 测试环境验证，不升级为已复现的常规支付竞态。

**建议**：与 R06 共用可靠事件收件箱、未完成 Checkout 的恢复/对账任务。会话绑定后重新处理相关事件；不要直接放宽 session/金额校验来“修复”匹配失败。

### R12 [P2] 开发源码交付包缺少重建、测试和部署所需文件

**位置**：`D:\ccfile\AI_try_on\tools\package-delivery.py:48`、`D:\ccfile\AI_try_on\tools\package-delivery.py:53`。

**证据**：按打包函数的真实目录/单文件选择规则进行只读核对，以下文件均存在于工作目录却不在源码归档选择范围：

- `D:\ccfile\AI_try_on\apps\mobile\vitest.config.mts:1`；脚本写成并不存在的 vitest.config.ts。
- `D:\ccfile\AI_try_on\apps\mobile\vitest.e2e.config.mts:1` 和 `D:\ccfile\AI_try_on\apps\mobile\e2e\server.ts:1`。
- `D:\ccfile\AI_try_on\apps\mobile\public\sw.js:1`、`D:\ccfile\AI_try_on\apps\mobile\public\manifest.webmanifest:1` 以及 public/icons 中的图标。
- `D:\ccfile\AI_try_on\deploy\docker\Dockerfile:1`、`D:\ccfile\AI_try_on\deploy\docker\compose.yml:1`。

**影响**：交付源码没有显式 E2E 配置/用例，重建会缺少 PWA 资源和文档引用的部署配置；不能等同于当前开发目录的完整可复现交付。预构建 web ZIP 是否包含资源是另一回事，不能据此断言已打包网页必然损坏。本次没有生成、覆盖或解压业务交付包。

**建议**：修正配置扩展名，纳入 public、e2e 和非秘密部署配置；继续排除真实 .env、密钥、媒体、数据库、模型权重和环境目录。在空目录中解包、安装、测试、构建并核对产物与部署清单，防止仅在原工作目录可运行。

## 四、验证记录与复现命令

| 检查 | 本次结果 | 解释 |
| --- | --- | --- |
| `npm run typecheck` | 通过 | 前端静态类型检查 |
| `npm test` | 275 通过，20 个文件 | 原有前端测试 |
| API 原有 pytest | 334 通过 | 原有后端测试 |
| 审查前端复现 | 4 通过 | 确认当前错误同步行为 |
| 审查后端复现 | 8 通过 | 7 个业务/故障场景 + 1 个小图安全检查顺序场景 |
| `npm audit --json` | 0 条公告，574 个依赖 | 当时 registry.npmjs.org 的查询结果；不涵盖 Python，也不是供应链安全证明 |
| API 已安装锁定包 OSV 查询 | 检查 28 个 PyPI 包；Pillow 命中 | 62 条记录、43 条 GHSA、42 个去重 CVE；逐漏洞可达性仍需判断 |
| 源码打包选择清单 | 确认遗漏关键文件 | 没有实际创建交付包 |
| 浏览器 E2E | 未完成 | 两次授权审查等待超时，不是测试失败或已证明不安全 |

前端复现，从项目根目录执行：

```powershell
Set-Location 'D:\ccfile\AI_try_on'
node .\node_modules\vitest\vitest.mjs run --config .\docs\reviews\2026-11-22\vitest.config.mts
```

后端复现，从 API 目录执行：

```powershell
Set-Location 'D:\ccfile\AI_try_on\services\api'
& .\.venv\Scripts\python.exe -B -m pytest -c pyproject.toml ../../docs/reviews/2026-11-22/repro_backend.py -q -p no:cacheprovider --tb=short
```

只读 Python 依赖查询，从根目录执行（联网调用 OSV，打印 JSON，不安装或升级包）：

```powershell
Set-Location 'D:\ccfile\AI_try_on'
& .\services\api\.venv\Scripts\python.exe -B .\docs\reviews\2026-11-22\audit_dependencies.py
```

原有 API 测试复核命令：

```powershell
Set-Location 'D:\ccfile\AI_try_on\services\api'
& .\.venv\Scripts\python.exe -B -m pytest tests -q -p no:cacheprovider --tb=short
```

在当前 Windows 沙箱中，Vitest 的 esbuild 子进程曾遇到 EPERM，pytest 临时目录曾遇到权限问题；获得授权的执行通过了上述单元/复现测试。不能把先前沙箱错误当成项目失败。审查配置只收集 review 目录的前端用例；后端使用显式路径，不把这些错误行为断言混入正常测试套件。

**修复后的测试处理**：应把这些用例改为断言预期安全行为，并放入合适的正常回归套件；修复后当前“错误行为通过”的用例理应需要调整，不能用保住它们全绿作为修复目标。OSV 公告库会变动，重跑数量可能变化，以上数字仅记录审查日结果。

## 五、已有有效控制与待验证边界

检查到的有效控制包括：账号/管理员依赖鉴权、按 owner 查询任务和媒体、scrypt 密码与哈希会话令牌、一次性/限次重置码、主要 SQL 参数化、图片重编码与 EXIF 清理、请求幂等与提交回执、提供方预算预留、Worker 租约/心跳、AES-GCM 与 AAD、密码 KDF 参数约束、备份认证、API no-store 与 Service Worker 排除 API、CSP、容器非 root/只读根/drop capabilities/回环端口。它们是已有防线，不抵消本报告的并发和生命周期缺陷。

没有在已检查的应用源码中确认直接 SQL 注入、任意命令执行、明显模板 HTML 注入或普遍 owner 越权；这不是完整渗透测试的否定结论。Pillow 公告中的 CRITICAL 项也没有自动等同为本项目已确认 RCE。

尚未完成或不能据此保证的部分：

- 真实 Edge/Chrome E2E、PWA 离线/升级、备份恢复和账号切换的完整 UI 验收；本轮没有单独确认构建成功。
- Stripe 测试环境的签名投递、事件重排、恢复与退款全链路；真实 S3 的 IAM、超时、删除重试和跨配置迁移。
- Android APK、真机、GPU 模型效果/资源占用、本地模型环境的完整依赖和第三方源码审计。
- 实际 Docker/Caddy/Tailscale、TLS 与代理信任拓扑；操作系统、容器层和 Pillow 内嵌原生库的全面扫描。
- 面向公网开放注册后的总存储/成本上限和恶意多账号压力。文档明确的拒付/争议未自动处理、同源部署约束等，应作为上线政策确认，不在此伪装成新发现漏洞。
- S3 端点的 DNS 检查与连接阶段重解析属于进一步 SSRF 加固/测试方向；没有本地可利用复现，不把 DNS rebinding 推测计入已确认漏洞。

## 六、修复顺序与验收标准

1. **先处理解码与同步 P1**：升级/隔离解码；补编辑代次、会话代次、删除代次和可靠对象回收协议。先确保不会再悄悄丢数据或用错账号密钥。
2. **再处理支付和删除 P1**：可靠事件收件箱与对账；不可变权益/发放账本；账号 deleting 屏障和可恢复删除任务。
3. **处理 P2 运维与交付**：存储配置身份与显式迁移、删除 outbox、Checkout 中断恢复、完整源码打包。

关键回归验收应覆盖：下载中编辑不被覆盖；两设备交错上传/提交不丢照片；换服务器/账号后 locked 与 unlocked 一致且旧任务不能触及新账号；purge 后旧代次 PUT 被拒绝；付款/退款的排列和重复处理最终一致；30 天订单不受后续改为 1 天影响，退款按原授予额冲销；并发注销后无新增媒体遗留；物理删除故障恢复后能够自动清理；S3 配置变更被保护或可完整迁移；空目录解包后能够复核类型、测试、构建与资源清单。

**发布建议**：在 P1 关闭并补齐关键回归前，不建议扩大多设备同步使用、启用正式收款，或对外承诺强删除保证。本报告不代替真实环境验收，也没有未经授权替用户执行任何业务修复。
