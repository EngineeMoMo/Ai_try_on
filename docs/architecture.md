# 架构与接口

## 应用层
`apps/mobile` 使用uni-app Vue3/TypeScript。`domain`描述衣服、搭配、计划、穿着记录和照片；`repositories/state.ts`验证完整状态并保留上次提交；`platform/media.ts` 是照片存取的入口：每次调用按运行的地方交给 `platform/media/browser.ts`（浏览器的 IndexedDB）或 `platform/media/app.ts`（App-Plus 的文件），两边实现同一个接口（`platform/media/platform.ts` 的 `MediaPlatform`）。页面和别的模块只引用入口。

几处和速度有关的做法：
- 保存一次改动，整个衣橱只完整校验一遍：`stores/wardrobe.ts` 校验后交给 `repositories/state.ts` 的 `write`，后者不再重验，只确认存储里的还是自己上次写的那一份（别的页面写过就拒绝）。
- 列表用照片的小图（`platform/media.ts` 的 `smallUrl`，最长边 480，存在单独的 IndexedDB 库里，是可以随时重做的缓存）；看一件衣服、编辑、试穿时用原图。
- 衣橱、搭配、试穿结果这些长列表分批显示（`components/ShowMore.vue`）。
- 页面每次切换标签都会重建，要留住的东西（搜索词、筛选、列表显示到哪、滚动位置、搭配台上的这一套和它的撤销记录、AI 试穿里选好的人和衣服）放在 `stores/views.ts`；底部和侧边的标签带人回到原处，应用里的链接则从头打开那一页。
- 后端直接提供网页应用时，`app/webfiles.py` 把文字类文件用 gzip 压缩后发送（每个文件压一次，存在内存里）；接口的回答不压缩。

前端不直接调用AI供应商。`platform/api.ts`绑定口令来源并访问私有API；`platform/submission.ts`先持久保存精确生成请求再发送，超时恢复沿用相同编号。

网页版的离线打开：`npm run build` 结束时，`offlineFiles.ts` 把这一版的全部文件和内容指纹写进 `sw.js`。Service Worker 要么存齐整版，要么不算安装成功；打开时先向电脑要新页面，电脑没开、报错或几秒没回应就用存好的那版。“离线打开已经准备好”只在它确认每个文件都在时显示。照片和 `/api/` 的内容从不进这份缓存。

网页版的输入框：uni-app 把输入框的内容交给页面，100 毫秒内最多一次，后一次改动要等够时间才交。这段时间里提交，发出去的是改动前的内容，输入框里显示的却是新的：很快打完字马上按回车、会自动打字再回车的密码管理器、扫码枪都会碰到。浏览器里用不着这个等待，所以 `npm run build` 时 `fieldDelay.ts` 把框架里这一处改成马上交出去（开发服务器同样处理）。改的是框架自己的文件，只改一处；以后框架这一段写法变了，构建和单元测试会停下来报错，不会悄悄不改。`e2e/fields.e2e.ts` 在构建好的应用里测“很快打完马上回车”和“连改两次马上点按钮”。只对网页版有效，打成安卓应用时这个等待在框架另一份文件里，要另外处理。

内置款式和商店：
- `domain/catalog.ts` 是 28 件内置款式的清单，一件是一个 `CatalogItem`（类别、颜色、季节、场合、图片、去商店要搜的词，和可选的 `offers`）。它们不在衣橱状态里：`withCatalog()` 只在挑选和试穿时把它们和衣橱放在一起，`stores/catalog.ts` 的 `keepPieces()` 才把留下的那几件连同图片副本写进“想买”（`catalogId` 记住来源，不会重复）。编号一旦发布就不能改或重用。
- 留下的是当天那两张图的副本，以后的版本换了图，副本还是旧的，由 `stores/catalog.ts` 的 `renewPieces()` 换成现在的。凭抠图认：`domain/pictureHistory.ts` 记着每一件发过的每一版抠图（多少字节，SHA-256 的前 12 位），存着的那张和从前的某一版对得上，就还是应用给的。手动调过的抠图是另一个文件，换过照片的没有抠图，都对不上，所以不会动。这张表只能在末尾加，不能删；换了图忘了加，单元测试会说出是哪一件、要加什么。
- 什么时候换：打开时，和云端对过以后，新版的后台程序接手以后，各看一遍，有旧的才动手。要先确认拿到的文件真的是这一版的，因为刚更新时，上一版的后台程序还会拿出旧文件。在云端存过的衣橱，要等这台设备这次打开后和云端对过（`inStepWithCloud()`），不然两台设备各换一次，就要人选保留哪一份。编辑衣服的窗口和“调整抠图”开着时，那一件先不换（`holdPictures()`）。
- `domain/shops.ts` 拼出和识别商店网址，全是纯函数；`platform/openLink.ts` 是唯一打开外部网站的地方，网页版用新窗口且不带来源，App 版交给系统浏览器。页面的安全策略仍然只允许连接自己的服务。
- 在线商品以后由服务端提供同样形状的 `CatalogItem`，见 [挑衣服与去商店购买](shopping.md)。

抠图和试穿用的图片：
- `domain/graphcut.ts` 把照片分成衣服和背景：先假定照片最外一圈是背景，再给两边各学几种颜色，反复找代价最小的分界线（GrabCut 的思路，最小割是自己写的，不用模型、第三方库和网络）。衣服可能伸出画面，所以最外一圈里像衣服的部分会放开再算；从几种起点各算一遍，取代价最小的。如果另一种差别很大的分法代价也差不多，就算没有把握，评为“差”，默认不使用。
- `domain/gaps.ts` 找窄缝里的背景：袖子和衣身之间，两条裤腿之间。衣服是在缩小的图上找到的，窄缝在那里只有两三个像素宽，会被当成布，之后又只沿着轮廓细修，不会回头看它。所以分好以后，在原来大小的工作图上把衣服里面每一块像背景的地方再看一遍。光看颜色不够，标签、拉链、帽绳和白条纹也常常和床单一个颜色，所以还要看：像旁边的背景、不像旁边的布，比背景暗一点可以，更亮就不对；夹在衣服两块宽的地方之间；一般要通到外面；不能像条纹、滚边那样两头一样宽。都对了，才在那附近重新分一次，把整条缝去掉。拿不准就留着，因为留一点背景比在衣服上挖个洞好。里面的数是照着真实照片定的，改之前先看文件开头的说明，改完要拿很多照片前后对比，光过测试不够。
- 点“点到的是背景”“点到的是衣服”，是在算好的结果上按先后逐次修正。点背景时先看手指底下或者旁边有没有窄缝（`gapAt()`），有就只去掉那条缝。横条纹的衣服上，两道条纹交界处混出来的颜色和缝里的影子差不多，从缝的侧面伸进布里，只有一两个像素宽，这种不去（`trim()`）；缝自己收尖的那一头也这么细，但是顺着缝的方向，照样去掉。没有窄缝，或者在同一个地方又点了一次而那里不怎么像缝，才把点到的颜色归到背景那一边，这时只有和点到的地方连在一起的部分会变。点衣服，会把那里去掉的缝还回来。
- `domain/cutout.ts` 负责前后的事：去杂点、补洞、柔化边缘，并给结果评分。最近一张照片的计算会记住，所以连续点几下或拖动力度时不用从头再算。
- `platform/cutout.ts` 在 640 像素的小图上找轮廓，再按原照片的清晰度出图（最长 1200 像素）。计算放在后台线程 `cutoutWorker.ts` 里，浏览器不支持时才在页面里算。方法明显变好时提高 `CUTOUT_METHOD`，没有手动调过的旧抠图会在下次用到时重做。
- `stores/cutouts.ts` 的 `tryOnPictureId()` 决定试穿发送哪一张：抠图能用就发抠图，否则发原照片。透明的图片在 `photoForUpload()` 里先铺到白底上。

界面颜色只有 `styles/tokens.css` 一处定义，图标和 uni-app 控件用的常量在 `styles/palette.ts`，由测试保证一致。手机把字体调大时，`platform/textSize.ts` 量出字大了多少，写成样式里用的两个数。界面图标是 `components/icons.ts` 里的路径，`AppIcon.vue` 按需要的颜色画出来。图片由 `tools/assets/` 里的脚本生成：`generate-pictures.py` 和 `prepare-pictures.mjs`（内置款式和示例模特，见 [内置图片的来源和重做方法](pictures.md)）、`create-icons.mjs`（应用图标）。设计规则见 [产品说明](product.md) 的“交互和视觉”。

手势、返回和撤销各有一处实现：
- `platform/touch.ts` 的 `useSwipe()` 是所有左右滑的地方用的同一段代码：先分清手指是横着走还是竖着走，竖着走就让页面照常滚动；快速一划或拉过一段距离才算数，到头了会弹回来。
- `platform/back.ts`：有窗口打开时，浏览器历史里多放一条记录，所以手机的返回键先关窗口，再离开页面；App 端由返回键直接调用。
- `platform/undo.ts` 加上衣橱的 `undoable()`：先记下会变的那几条记录，做完后给出放回去的函数，放回原来的位置，期间别处的改动不受影响。鼠标或键盘停在提示上时不计时，Ctrl+Z 也可以。`offer()` 是更一般的写法：一句话加一个按钮；`offerUndo()` 是按钮为“撤销”的那一种，Ctrl+Z 只管这一种。两个都返回一个收回它的函数：提示过时了，由给出它的地方收回，收不走后来的一条。
- `platform/motion.ts`：换页、换类别时滚动到哪里；系统设置了减少动态效果时不做动画。

搭配台分三层：
- `domain/studio.ts` 是规则。一套搭配是“部位对应一件衣服”，`INSTEAD_OF` 写明哪些部位不能一起穿；`wear()` 换一件，`cameOff()` 说出换下了哪几件。一次放上去几件（保存过的、从衣橱多选的、今天的推荐）走 `lookFromIds()`，外套不动，放不下的由 `leftOut()` 数出来。
- `domain/placing.ts` 是位置：每件衣服挂多高、多长，外套下面露出哪一块，`hiddenBy()` 判断一件衣服会不会被外套盖住。人台和提示用同一份。
- `stores/studio.ts` 的 `putOn()` 和 `swapOn()` 把两者合起来：换好以后，写明换下了什么，或者新选的被外套盖住了。

搭配图（保存、分享）在浏览器里画，不经过服务端：`domain/lookPicture.ts` 算每一类衣服在图上的位置（和试衣间的平铺用同一份 `layFlat`）和文件名；`platform/lookPicture.ts` 把衣服画到 1440×1286 的画布上，出一张 JPEG，抠图直接画，带背景的照片用正片叠底，读不到照片的写衣服的名字。保存是下载，分享交给系统的分享面板（`navigator.share`）；`components/ShareLookSheet.vue` 是那个窗口，试衣间和“保存过的搭配”都用它。

季节和气温统一由 `domain/conditions.ts` 判断：季节默认跟日历，手动选的用到下次换季；气温只算填写当天，没填就按季节判断，不编数字。

试穿服务商是一张注册表（`providers.py`）：每家一个适配器类加一份 `ProviderSpec`（同步/异步、单位、每次预留的费用、隐私和价格说明、已知不计费的错误码），任务、预算、worker 和前端都只按服务商编号访问，新增一家厂商不需要改它们。付费服务商各有自己的额度和账本。接入步骤和规则见 [接入商业试穿API](commercial-api-integration.md)。

三种试穿模式独立：`photo_tryon`、`video_tryon`、`image_to_video`。当前只有照片模型的本地HTTP及可选FASHN适配代码；没有模型服务/云密钥时全为不可用。本地模型服务的参考实现在 `services/local-models/fashn-vton/`（FASHN VTON v1.5，已在开发机上评估并通过真实 API + worker 的端到端任务，见 [调研文档](tryon-options.md)）。

## 安卓安装包（网页外壳）

`apps/android-shell` 把构建好的网页版装进一个安卓应用，`tools/android/build-apk.py` 打包。应用只有一个窗口，里面是手机的系统网页组件，页面从安装包里读。五个 Java 文件：

- `MainActivity`：窗口和网页组件的设置；选照片和拍照交给系统的应用；返回键、深色、全屏、通向外面的链接；页面的进程被系统收走以后重新打开。
- `Assets`：把安装包里的文件当成 `https://appassets.androidplatform.net` 下的网页交给页面，并带上安全规则（CSP）。别的来源的页面不在这个窗口里显示。
- `Bridge`：页面里的 `YixuShell` 对象。页面把要保存或分享的文件一段一段交过来，由它存进相册或下载，或者打开分享面板；复制文字也走这里。文件和文字有六个方法：`begin`、`write`、`save`、`share`、`drop`、`copy`；更新有五个：`appVersion`、`lookForUpdate`、`loadUpdate`、`installUpdate`、`updateState`。
- `Update`：应用的新版本。到 GitHub 的 `android-package` 分支上看 `latest.json`，把安装包下载到缓存里（先从 `api.github.com` 分段下，那边的次数用完或者连不上时，从 `codeload.github.com` 的压缩包里取），核对大小、SHA-256、包名、版本和签名，再交给手机的安装窗口。查到的 `latest.json` 和下到的每一段存在缓存的 `update` 文件夹里，应用关掉再打开还认得；每次都重新核对，装上新版本以后清空。下载时窗口让屏幕一直亮着；Android 15 起应用不在屏幕上就没有网络，所以窗口告诉它离开和回来，断了就等回来再接着下。页面只能叫它开始一步、问它到哪了，从哪里下载、装什么页面说了不算。
- `Files`：只在交给相机、分享和安装窗口的那一次，把应用缓存里的一个文件借给别的应用读写。

网页这一头，`platform/shell.ts` 判断是不是在这层壳里（有没有 `YixuShell`），并包住上面那几个方法。在壳里的差别都从这一个文件走：`platform/files.ts` 的保存、`platform/lookPicture.ts` 的分享、`platform/clipboard.ts` 的复制；`platform/pwa.ts` 在壳里什么都不做（不用离线缓存，不用添加到主屏幕）；“我的”里不预填服务地址；`platform/appUpdate.ts` 管新版本的每一步（一天查一次、提示、下载、安装），`components/AppUpdate.vue` 是“关于衣序”里的那一块。其余代码不知道自己在哪里运行。

安装包由 `tools/android/publish-apk.py` 放到 GitHub 上：在这台电脑上打包、签名，推到 `android-package` 分支，并给源代码的提交打上 `android-v版本` 的标签；`.github/workflows/android.yml` 从这个提交再构建一遍，逐个文件核对以后放到发布页。做法见 [安卓构建](android-build.md#放到-github-上手机在应用里更新)。

页面和服务不是同一个来源，所以服务的 `DEFAULT_ORIGINS`（`services/api/app/config.py`）里有这层壳的来源。页面的安全规则和服务发给浏览器的一样，只是可以连任何 HTTPS 地址；`services/api/tests/test_android_shell.py` 核对这两份规则、应用的权限清单和两头的方法名。发布那一头由 `test_android_publish.py` 核对。装在模拟器里的测试是 `apps/mobile/e2e/android-shell.e2e.ts`、`android-server.e2e.ts` 和 `android-update.e2e.ts`，不在日常的测试里，做法见 [安卓构建](android-build.md#在电脑上试装)。

## 后端
`services/api/app` 使用FastAPI/Pydantic2和Python标准库sqlite3，WAL、外键与事务。家庭规模采用显式SQLite schema version，而非引入额外ORM/迁移框架；当前schema v10，拒绝修改较新数据库。

`worker.py` 独立进程：事务领取、心跳租约、单任务串行；远端ID已知时只查状态；无法确定是否提交时暂停为`submission_unknown`。本机的免费模型例外：中断后没有账单要核对，直接标为`failed`，可以删除或重新生成，同样不会自动重提。预算台账与任务内容分离，删除任务不重置付费额度。幂等请求摘要保留，防止重放已删除的请求。

在自己电脑上直接运行时：`tools/start-server.py` 把接口和 worker 一起启动，其中一个退出就把另一个也停掉。`tools/keep-running.py` 看着一个程序，它停了就再启动，间隔从 2 秒加倍到最长一分钟，稳定运行满一分钟以后重新从 2 秒算；Ctrl+C 或关掉窗口才是停止。`start-local.bat` 用它分别启动模型和 `start-server.py`；`autostart-local.bat` 只在 Windows 的“启动”文件夹里放或删一个运行 `start-local.bat /logon` 的快捷方式。Docker 部署不用这些，由容器的重启策略负责。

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
- 衣服的类别仍要手动选；抠图在浏览器里自动完成，不用模型；视频AI未接。
- 服务端已结束任务及素材按保留期自动过期（默认30天），并有存储额度、限速、错误口令锁定和访问审计，见 [部署指南](deployment.md)；本机照片需手动在“我的 → 存储空间”里清理。
- 不依赖Redis/Kubernetes；SQLite足够首版，但长远公开多用户应重新设计部署与配额。
- 原生文件/安全存储/备份、安卓签名安装、鸿蒙与iOS需要分别验收，不能由H5通过推断。安卓的网页外壳安装包（见上面“安卓安装包”一节）只在模拟器里验收过。
