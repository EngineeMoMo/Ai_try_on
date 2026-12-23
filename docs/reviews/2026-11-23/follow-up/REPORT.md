# 修复后的补充检查

日期：2026-11-23（America/New_York）。项目：`D:\ccfile\AI_try_on`。

这次回答“还有什么需要修复和改进”，针对前轮修复后的认证、管理员操作、云同步失败和存储并发边界继续核查。确认 **4 项实现问题：1 项 P1、3 项 P2**，用 **5 个隔离用例**重现。另有部署文档不一致和需要补齐的验收、运维改进。

本次只新增本目录中的审查证据，没有修改业务实现。前轮 `recheck/fixed-source-manifest.json` 中的 32 个文件哈希全部匹配。此前的 N01—N12 修复记录与 810 项回归结果仍保留；本次没有重跑全套测试，也没有把前轮通过当成不存在其他缺陷的证明。

**注意：本目录复现用例断言的是缺陷现象。“5 项通过”表示问题成功重现，不表示问题已经修复。**

| 编号 | 优先级 | 确认的问题 | 实验结果 |
| --- | --- | --- | --- |
| F01 | P1 | 在途改密请求可覆盖已经完成的密码重置 | 旧请求返回 204；旧请求指定的密码可登录；刚重置的密码及新会话失效 |
| F02 | P2 | 两名管理员可并发停用对方，绕过最后管理员保护 | 两次 PATCH 都返回 200；启用管理员数量变为 0 |
| F03 | P2 | 图片缺失或补传尚未完成时仍显示“已同步” | 两个场景均得到 idle、新同步时间、零警告，但云端没有可用图片 |
| F04 | P2 | 对象存储存在性检查占用全库写锁 | 延迟存储替身未返回期间，无关 SQLite 写事务被锁阻塞 |

## F01：密码变更缺少原子认证复核

位置：`D:\ccfile\AI_try_on\services\api\app\accounts_api.py:165`、`D:\ccfile\AI_try_on\services\api\app\accounts.py:129`。

`/api/me/password` 在事务外读取用户并验证当前密码，随后调用 `set_password`。后者在写事务中只按用户 ID 更新密码，不检查之前验证的 `auth_version`、密码哈希或会话是否仍然有效。

确定性时序：请求 A 用旧会话和旧密码完成验证；请求 B 使用合法重置码重置密码并撤销旧会话；用户用新密码建立会话；A 继续执行。A 仍返回 204，覆盖 B 的新密码并撤销 B 的新会话。复现使用真实应用路由、临时 SQLite 和重置码业务方法，在方法边界插入上述顺序，没有伪造认证成功结果。

影响：恢复账号后，已经通过旧凭据检查的在途改密仍能重新控制密码。前提是请求持有有效旧会话并知道旧密码；不是无需认证的任意改密。N01 保护的是会话签发时的认证代次，本问题发生在敏感写操作提交时。

建议：把已验证的认证代次传入密码变更服务，在同一写事务内复核代次、账号状态及调用会话，再条件更新密码；新密码的慢哈希计算可留在事务外。普通改密、后台重置和 CLI 重置应明确各自授权规则。修复回归要求旧请求失败，重置后的密码和会话继续有效。

证据：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\follow-up\repro_backend.py:37`、同目录 `backend-final.log`。

## F02：最后管理员保护存在并发窗口

位置：`D:\ccfile\AI_try_on\services\api\app\admin_api.py:179`、`D:\ccfile\AI_try_on\services\api\app\accounts.py:148`。

“还有其他启用的管理员”的判断与 `set_status` 分处不同数据库操作。只剩 A、B 两名启用管理员时，两人并发停用对方，两个请求都能在修改前看见另一名管理员仍启用。之后两次写入各自提交，得到零启用管理员。

隔离测试在两次 `set_status` 调用前设置屏障，发起两个真实 PATCH；结果均为 200，最后启用管理员数量为 0。该问题需要已有管理员权限，不构成普通用户提权，但会锁住后台，需要服务器运维恢复。

建议：把目标角色/状态读取、最后管理员判断与状态更新合并为一个写事务，保证每次提交后至少保留一名启用管理员；必要时在同一事务复核操作者权限。修复回归要求至多一个停用成功，另一个明确拒绝。

证据：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\follow-up\repro_backend.py:62`、同目录 `backend-final.log`。

## F03：同步完成状态不代表照片已备份

位置：`D:\ccfile\AI_try_on\apps\mobile\src\platform\vaultSync.ts:143`、`:154`、`:186`；界面映射：`D:\ccfile\AI_try_on\apps\mobile\src\components\VaultPanel.vue:12`。后端 pending 的语义见 `D:\ccfile\AI_try_on\services\api\app\vault.py:162`。

复现先完成一次正常同步，再分别模拟：

1. 云端图片缺失、本机 IndexedDB 图片也缺失，但衣橱媒体记录仍在。上传候选仅包含本机有文件的素材，因此没有产生待上传项，也没有缺失警告。
2. 本机仍有图片，云端同 ID 处于另一条补传的 pending 状态。后端此时返回 `blob_exists`；客户端把该响应视为成功并把 ID 加入已存在集合，未确认对象已经 ready。

两种场景在没有新文档修改时都会直接设置 `idle` 并更新同步时间，界面显示“已同步”；`message` 为空、`skipped` 为 0，云端实际没有可读取的图片。前端用例使用真实同步模块与内存 Transport；pending 响应与当前后端实现一致，不是实际 S3 或浏览器端到端实验。

本问题没有证明同步过程主动删除了图片。确认的是备份完整性被误报，用户无法据此判断哪些照片需要从其他设备恢复。

建议：分别记录缺失、超限和上传未完成的素材，显示部分完成/需恢复状态；不要把 pending 的重复上传响应当成 ready。同步完成前应确认所需对象可用，无法恢复时保留记录并给出具体数量与恢复路径。修复回归要求两个场景均不能无警告地显示完整成功。

证据：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\follow-up\repro_frontend.test.ts:54`、同目录 `frontend-final.log`。

## F04：慢存储检查可阻塞其他用户写入

位置：`D:\ccfile\AI_try_on\services\api\app\vault.py:156`、`:162`；`D:\ccfile\AI_try_on\services\api\app\database.py:183`、`:190`；`D:\ccfile\AI_try_on\services\api\app\s3.py:106`、`:157`。

已有同 ID 对象的 PUT 在 `BEGIN IMMEDIATE` 写事务内调用 `store.exists`。S3 的实现执行 HTTP HEAD，默认 HTTP 超时配置为 60 秒；SQLite 写等待为 10 秒。存储网络停顿时，这个请求会持续占用数据库写锁，其他用户的登录会话写入、任务提交等也要等待，超出等待后会收到数据库繁忙响应。

隔离实验让 exists 等待一个事件，在它尚未返回时开启无关写事务，得到 `database is locked`，同时读取仍成功。实验把第二连接的等待缩短到 25 毫秒以避免长时间等待；它证明了网络检查期间写锁不释放，没有测量真实 S3 性能或声称已经复现真实 60 秒故障。

建议：在写事务之外检查物理对象，重新进入短事务后比较对象键、状态、epoch、版本，防止检查期间发生变化时覆盖新数据。`list_blobs` 还逐个串行检查全部对象，建议另行增加分页、受控并发或后台一致性检查，避免照片数量增加后每次同步都产生长链路。

证据：`D:\ccfile\AI_try_on\docs\reviews\2026-11-23\follow-up\repro_backend.py:85`、同目录 `backend-final.log`。

## 其他需要改进或补齐的内容

- **统一部署说明。** `D:\ccfile\AI_try_on\docs\docker-deployment.md:137` 仍说明升级至 schema 7，而 `D:\ccfile\AI_try_on\services\api\app\database.py:173` 已写入 schema 8。应同步升级步骤、API/worker 配套要求、新增磁盘预留配置与回退限制。
- **按当前版本重新验收真实服务。** 本轮没有验证真实 Stripe 测试模式支付/退款、真实 S3/MinIO、Android 安装包与真机。已有 Docker 和冷备恢复的历史记录，应针对 schema 8 再做升级、恢复、对象一致性演练，不能把历史记录当作这轮修复后的验收。
- **为模型服务增加并发准入与负载验证。** 当前图片解码发生在生成锁之前，建议限制等待任务和解码并发，并验证内存、GPU 占用、长时间运行与中断恢复。本轮没有做压力测试，因此不把它列为已证实的崩溃漏洞。
- **把故障边界纳入持续回归。** 修复后将这些复现改成断言正确行为的回归测试；持续检查依赖、数据库等待、未知任务、删除重试、磁盘预留和图片缺失。已有日志与维护机制可作为基础，无须重新搭建一套相同功能。

处理顺序建议：先 F01，再 F02/F03；启用 S3 或扩大多用户使用前处理 F04。生产验收按实际启用的支付、存储和客户端功能安排。

## 执行记录

后端最终运行：3 项复现通过，1.23 秒。前端最终运行：2 项复现通过，548 毫秒。初次沙箱运行分别遇到临时目录 ACL 与 esbuild `spawn EPERM`；获准在沙箱外运行后成功。原失败日志保留为 `backend.log`、`frontend.log`，最终结果见 `backend-final.log`、`frontend-final.log`。

从项目根目录可分别执行：

```powershell
& 'D:\ccfile\AI_try_on\services\api\.venv\Scripts\python.exe' -m pytest docs/reviews/2026-11-23/follow-up/repro_backend.py -q -s -p no:cacheprovider
& 'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' node_modules/vitest/vitest.mjs run --config docs/reviews/2026-11-23/follow-up/vitest.config.mts --reporter=verbose
```

全部用户、口令、图片和数据库为隔离测试数据。没有访问真实用户数据、收费服务或生产对象存储，没有部署或提交。本目录的 `VALIDATION.json` 和 `source-manifest.json` 记录结果及检查快照。
