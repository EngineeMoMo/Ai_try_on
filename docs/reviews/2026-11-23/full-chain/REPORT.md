# 全链路补充审查

日期：2026-11-23（America/New_York）。工作目录：`D:\ccfile\AI_try_on`。

## 结论

在前轮修复之后，新确认 **6 项问题：3 项 P1、3 项 P2**。通过 **7 个隔离用例**复现：3 个后端故障用例、2 个同步状态用例、2 个真实浏览器用例。以下“用例通过”表示成功证明当前缺陷，不表示缺陷已经修好。

本轮仅新增审查报告、复现脚本与证据，没有修改业务实现，没有操作现有业务数据库、真实用户照片或真实付款。前轮 `follow-up/fixed-source-manifest.json` 的 25 项文件哈希全部匹配，F01—F04 等前轮修复没有作为未修复项重新列出。

| 编号 | 优先级 | 问题 | 确认结果 |
| --- | --- | --- | --- |
| C01 | P1 | 退出登录期间的本机编辑没有记录同步脏标记 | 重新登录后不上传；如果云端同时更新，本机编辑被静默覆盖，仍显示已同步 |
| C06 | P1 | 旧账号的在途结果下载可保存并同步到新账号 | 真实浏览器切换账号后，旧账号结果进入新账号云存储 |
| C05 | P1 | 删除云端前未检查本机照片是否完整 | 新设备显示已同步，但照片未下载；清空云端后本机只剩记录，照片无法读取 |
| C02 | P2 | 生成结果落盘与任务完成分属两个事务 | 在事务间终止进程，重启后任务变为未知；已有结果无关联，随后被保留期清理删除 |
| C03 | P2 | 本地云存储未遵守共用磁盘的生成预留约束 | 同一模拟剩余空间下，普通素材返回 507，云存储仍写入超过剩余可用余量的数据 |
| C04 | P2 | 会话续写在事件循环中等待数据库锁 | 一个等待写锁的已登录请求，同时阻塞本不需要该锁的健康检查 |

P1 表示优先处理的数据完整性或账号间隐私边界；P2 表示条件触发的恢复和可用性缺陷。这些复现没有证明存在无需认证的跨账号服务器读取漏洞。

## C01：未登录期间的编辑会漏同步，或被云端更新覆盖

位置：[vaultSync.ts:382](D:/ccfile/AI_try_on/apps/mobile/src/platform/vaultSync.ts:382)、[vaultSync.ts:203](D:/ccfile/AI_try_on/apps/mobile/src/platform/vaultSync.ts:203)。

同步完成后，元数据保存 `dirty=false`。退出账号会清除当前 `userId`，但保留原同步元数据。随后 `onWardrobeChange` 遇到空 `userId` 就返回，本机衣物编辑虽已持久化，却没有更新待同步标记。重新绑定同一账号时，旧的 `syncedVersion/dirty` 被继续采用。

复现分成两种情况：

- 云端版本不变：衣物名称保留本机修改，但新增上传为 0，同步状态为 `idle`，云端仍是旧版本。
- 云端版本增加：本机名称从 `My offline edit` 变为 `Other device edit`，没有冲突提示，状态仍为 `idle`。

这确认当前工作副本会被覆盖；没有据此声称所有历史备份均无法恢复。复现调用真实账号退出、衣橱保存与同步模块，网络和媒体存储采用内存替身。

建议：把本地修订号或同步基准摘要独立于登录状态持久化；登录、退出、服务切换都不能让未同步编辑失去标记。重新绑定账号时比较本机内容与上次成功同步的基准，有两端修改时要求处理冲突。

证据：[repro_frontend.test.ts:52](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/repro_frontend.test.ts:52)、[frontend-observations.json](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/frontend-observations.json)、[frontend-final.log](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/frontend-final.log)。

## C06：结果下载完成后没有复核账号归属

位置：[FittingPage.vue:167](D:/ccfile/AI_try_on/apps/mobile/src/pages/fitting/FittingPage.vue:167)、[api.ts:74](D:/ccfile/AI_try_on/apps/mobile/src/platform/api.ts:74)。

生成提交已经检查账号与服务地址，但保存结果只在下载开始时读取服务地址，下载完成后直接调用 `wardrobe.saveResult`。离开试衣间页面不会终止这个异步操作；登录新账号也没有让该操作失效。

真实浏览器复现：在账号 A 点击“保存 / 查看”，暂缓已取得的图片响应；转到“我的”，退出 A、登录 B，并开启 B 的云存储；释放 A 的下载响应。观察到旧图片被保存为本机结果，并由 B 的同步会话上传。B 的真实 `/api/vault/blobs` 返回了该结果的媒体 ID。

这是客户端在途操作与账号切换的交叉问题。服务器仍按原账号鉴权下载，没有证明 B 能直接越权读取 A 的 API 数据。本机衣橱允许跨登录保留，也不能替代对这次迟到结果写入的身份复核。

建议：下载、读取响应、落地文件和提交衣橱之前都绑定并复核来源地址、账号与会话代次；账号变化后停止操作并清理本次未挂接的临时文件。若产品允许转移旧结果，应在原身份下恢复后显式操作，避免直接进入新账号同步。

证据：[repro_browser.e2e.ts:87](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/repro_browser.e2e.ts:87)、[browser-observations.json](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/browser-observations.json)。测试使用独立 API、临时用户和假生成器产出的普通 PNG，没有调用真实付费模型。

## C05：清空云端会移除尚未缓存到本机的照片

位置：[vaultSync.ts:308](D:/ccfile/AI_try_on/apps/mobile/src/platform/vaultSync.ts:308)、[VaultPanel.vue:33](D:/ccfile/AI_try_on/apps/mobile/src/components/VaultPanel.vue:33)、[media.ts:52](D:/ccfile/AI_try_on/apps/mobile/src/platform/media.ts:52)。

从另一设备恢复衣橱时，程序先拉取文档，照片在显示或读取时才缓存到 IndexedDB。因此“已同步”可以表示本机持有记录、云端持有文件，并不表示本机有完整照片副本。删除提示却承诺“这台设备上的数据不受影响”；`stopSync(true)` 在检查或补齐照片之前先清掉解密密钥，随后清空云端。

真实浏览器复现：准备一张有效加密照片及其文档，在全新浏览器登录并解锁，等待显示“已同步”。此时本机照片数为 0。确认清空云端后，云端照片数也为 0，本机仍保留 1 条媒体记录，试衣间显示“素材无法读取”。如果没有其他设备或备份保留原图，这张照片无法靠本机记录恢复。

用户确实确认了删除云端；缺陷是删除前的本机副本保障与提示不匹配。建议先核对所有被引用照片的本地可读性，提供下载完整副本或导出备份的步骤；缺图、空间不足或下载失败时不得继续按“本机不受影响”的语义执行。账号注销及停止同步入口也应复用相同的本地完整性提示。

证据：[repro_browser.e2e.ts:124](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/repro_browser.e2e.ts:124)、[browser-final.log](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/browser-final.log)。

## C02：已写好的结果没有可靠的崩溃恢复归属

位置：[worker.py:110](D:/ccfile/AI_try_on/services/api/app/worker.py:110)、[media.py:137](D:/ccfile/AI_try_on/services/api/app/media.py:137)。

`MediaStore._save` 在自己的事务中写文件和媒体记录，同时删除结果容量预留；`Worker.finish` 返回后才开启另一个事务，添加 `job_media`、更新成功状态与费用。两次提交之间若进程退出，图片虽已保存，任务没有它的引用。

复现使用实际子进程，在 `save_image` 提交后调用 `os._exit(73)`，没有使用 Python 异常模拟正常清理。随后让租约过期并启动新 worker：任务为 `submission_unknown`、输出列表为空、预留为 0，但结果文件确实存在。把这条结果记录的创建时间推进到清理窗口之外，再运行真实保留期逻辑，记录和文件被当成未关联素材删除。

建议：在同一数据库事务内完成媒体元数据、任务输出关联、任务状态与额度结算；文件可以先安全暂存，再按明确的提交/恢复协议挂接。若保留分阶段设计，需要持久化能关联任务的待提交结果，并让启动恢复优先完成它，不能只依赖无引用素材清理。

证据：[repro_backend.py:90](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/repro_backend.py:90)、[backend-final.log](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/backend-final.log)。未实际等待 24 小时，测试仅调整临时数据库中该结果的时间戳。

## C03：两个存储入口对同一磁盘使用不同的准入规则

位置：[media.py:52](D:/ccfile/AI_try_on/services/api/app/media.py:52)、[vault.py:187](D:/ccfile/AI_try_on/services/api/app/vault.py:187)、[blobstore.py:45](D:/ccfile/AI_try_on/services/api/app/blobstore.py:45)。

普通素材和生成任务会检查实际磁盘余量、未完成结果的预留，以及安全余量。本地后端的云存储只检查该用户的云配额，之后直接写入 `data_dir/vault`；默认部署与媒体、SQLite 共用数据卷。这些写入可以消耗已经承诺给其他生成任务的磁盘空间。

复现先建立 3072 字节的真实任务容量预留，再把磁盘探测返回值设置为“安全余量 + 已预留结果 + 64 字节”。同一条件下普通素材上传被 507 拒绝，而云存储上传返回 201，真实写入并读回 512 字节。确认的是准入绕过，不是已经在宿主机制造磁盘耗尽；没有填满真实磁盘。

建议：对使用本地数据卷的云照片、状态写入与生成结果建立统一空间预算/预留，计算真实文件、在途写入和待删除对象的占用。云配额仍可独立作为业务额度，但不能替代同一物理磁盘上的安全余量。S3 对象不必计入本地文件占用，仍需考虑本地数据库和临时文件。

证据：[repro_backend.py:112](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/repro_backend.py:112)。

## C04：会话活跃时间更新阻塞整个 API 事件循环

位置：[main.py:147](D:/ccfile/AI_try_on/services/api/app/main.py:147)、[accounts.py:267](D:/ccfile/AI_try_on/services/api/app/accounts.py:267)、[database.py:179](D:/ccfile/AI_try_on/services/api/app/database.py:179)。

异步中间件直接调用同步 `resolve`。已登录会话超过 10 分钟未更新 `last_seen_at` 时，`user_for_token` 会执行 `BEGIN IMMEDIATE`。另一个 API/worker 写事务持锁时，SQLite 等待发生在事件循环线程；配置的 busy timeout 为 10 秒。

复现持有真实 SQLite 写锁，先证明无认证健康检查仍返回 200；再发送需要续写会话的 `/api/me`，同时发起无认证健康检查。持锁的 0.4 秒内，后一个健康检查没有完成；释放写锁后两个请求均成功，健康检查延迟约 0.53 秒。只给认证函数加了进入时序信号，没有用假数据库等待替代真实锁。

建议：把可能阻塞的身份解析放到线程池或同步依赖中，并把低价值的 `last_seen_at` 续写与核心鉴权解耦。继续检查其他异步端点中直接进行的同步数据库操作。不要通过取消会话校验来降低等待。

证据：[repro_backend.py:129](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/full-chain/repro_backend.py:129)。这与前轮 F04 的 S3 检查占写锁不同：F04 已修复；此处是已有写锁等待传导到事件循环。

## 检查覆盖和仍需改进的部分

| 链路 | 本轮方式与结果 |
| --- | --- |
| 注册、登录、改密、重置、管理员状态变更 | 核对前轮原子复核实现；新增 C04 会话更新阻塞复现 |
| 上传、幂等任务、预算、容量、worker 租约、完成/删除 | 阅读调用链并进行真实数据库、子进程故障注入；确认 C02、C03 |
| 下载结果、本机保存、切换账号、自动同步 | 真实浏览器与独立 API；确认 C06 |
| 云密钥、文档同步、冲突、图片补传、GC、清空 | 模块时序用例及真实浏览器；确认 C01、C05；未把前轮缺图状态修复重复列入 |
| 支付、退款、订单快照、事件对账 | 阅读持久化事件、乱序对账、权益快照和退款路径；未新增已复现的支付缺陷，未进行真实 Stripe 收付款 |
| 注销、删除队列、保留期、备份恢复 | 阅读禁用屏障、outbox、暂存恢复和清理路径；C02 验证了恢复与保留期交叉处 |
| 部署、CI、模型服务、交付 | 核对配置与最新验证记录；没有重新部署现有服务或重复启动 GPU 全量测试 |

以下是另外可安排的改进，不计入上述 6 项已复现缺陷：

1. **CI 纳入浏览器回归。** 当前 [.github/workflows/ci.yml:30](D:/ccfile/AI_try_on/.github/workflows/ci.yml:30) 运行单元测试、类型检查与构建，但没有浏览器用例。优先接入不依赖 GPU 的账号切换、云同步、删除与恢复测试；真实 GPU 验证保留单独环境。修复时把本轮复现改为断言安全结果，并移入常规测试入口。
2. **增加可操作的异常队列。** 对未知生成任务、删除重试、长期未匹配支付事件、`paid_account_inactive` 与存储部分同步提供数量、最老时间和处理入口。后端已有事件/队列数据，可在现有后台扩展，避免仅靠日志人工发现。
3. **继续优化大衣橱同步。** 四路对象存在性检查已经完成；当前列表仍对所有对象发出检查。增加分页/增量清单及受控一致性检查，避免每次同步重新探测整个衣橱。没有在本轮做大规模 S3 压测，因此不将其列为已验证的性能故障。
4. **修正交付说明模板。** [package-delivery.py:74](D:/ccfile/AI_try_on/tools/package-delivery.py:74) 仍会生成“真实AI试穿与Android APK尚未完成”。实际照片试穿已有真实 API/worker/GPU 与浏览器证据；应区分已验证的照片流程、未完成的其他模式与尚未验证的 APK，防止交付说明与验证记录冲突。

## 验证边界与复跑

前轮最新记录是 [FIXED_VALIDATION.json](D:/ccfile/AI_try_on/docs/reviews/2026-11-23/follow-up/FIXED_VALIDATION.json)：843 项测试通过，包含 7 项真实 API/worker/GPU 浏览器链路；类型检查、H5/App 资源构建及 schema 8 容器升级/冷备恢复也已通过。本轮复核了其 25 项源码清单哈希，没有重复执行整套测试，也不把那 843 项计为本轮新增测试。

本轮最终复现：后端 3 项、同步模块 2 项、真实浏览器 2 项，全部观察到报告中的缺陷。最初后端/前端运行分别被沙箱临时目录权限和 esbuild 启动限制阻止，随后在获准的隔离测试中成功；浏览器前两轮修正了按钮定位和等待时间，保留原日志。没有通过改动业务实现来使复现成立。

仍缺真实 Stripe 测试模式收款/退款及可达 webhook、真实 S3/MinIO、Android APK/真机、公网 TLS/反向代理、长期 GPU 负载与全类别效果，以及 GitHub 托管 CI 的实际运行。它们是验收空白，不等于已确认实现缺陷。前轮依赖审计记录保留，本轮没有重新查询公告数据库。

在项目根目录执行：

```powershell
& 'D:\ccfile\AI_try_on\services\api\.venv\Scripts\python.exe' -m pytest docs/reviews/2026-11-23/full-chain/repro_backend.py -q -s -p no:cacheprovider --basetemp artifacts/full-chain-api-new-run
& 'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' node_modules/vitest/vitest.mjs run --config docs/reviews/2026-11-23/full-chain/vitest.config.mts --reporter=verbose
& 'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' node_modules/vitest/vitest.mjs run --config docs/reviews/2026-11-23/full-chain/vitest.browser.config.mts --reporter=verbose
```

浏览器复现要求已有 H5 构建、Edge 或 Chrome，并使用独立端口 8063 和自动创建的临时目录；设置 `YIXU_E2E_BASE` 时会拒绝运行，防止误用现有服务。后端复跑请使用尚不存在的 `--basetemp` 路径。

建议先处理 C01、C06、C05，保护编辑、账号归属和照片副本，再处理 C02 的提交原子性、C03 的共用磁盘预算和 C04 的阻塞传播。修复后验证对应失败路径，再运行常规回归。
