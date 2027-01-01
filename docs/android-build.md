# 安卓构建与后续跨平台

安卓上有两条路，做到的程度不一样：

| 路 | 现在的状态 |
|---|---|
| 网页外壳的安装包：把网页版装进一个安卓的壳里 | **能打包，能安装。** 2026-12-30 在电脑上的模拟器里试过 Android 10 到 16。**没有在真机上装过** |
| uni-app 原生安装包：用 HBuilderX 把应用编译成原生的 | **没有做。** 还缺 DCloud 账号、AppID 和 HBuilderX，见[第二部分](#二uni-app-原生安装包没有做) |

怎么装到手机上、怎么连接试穿服务，写在 [本机部署](deploy-local.md#四安卓安装包) 里。这一份讲怎么打包、它是怎么做的、试过什么。

## 一、网页外壳的安装包

### 它是什么

安装包里是 `apps/mobile` 构建出来的网页版，和浏览器里打开的是同一份；外面是一层很薄的安卓代码（`apps/android-shell`，四个 Java 文件）。打开应用，就是在手机的系统网页组件（Android System WebView）里打开这份网页。页面从安装包里读，不从网络上读。

这层壳只做浏览器会替网页做、单独的网页组件不做的事：

- 选照片和拍照：交给手机自带的选图窗口和相机应用。所以应用自己不要相机权限，也不要存储权限。
- 保存：搭配图存进相册里的“衣序”相簿，备份和表格存进“下载”文件夹。
- 分享：用手机自带的分享面板。
- 复制：账号与云存储里的恢复码，放到手机的剪贴板上。应用只往剪贴板里写，不读。
- 返回键、跟着手机变深色、跟着手机的字体大小变、视频全屏。
- 通向应用外面的链接（比如商品页）用手机的浏览器打开，应用自己的窗口里不显示别的网站。
- 页面的进程被系统收走以后，重新把页面打开。

应用要的权限只有两项：访问网络，查看有没有网络。它只连“试穿服务”里填的那个地址，只接受 HTTPS，只信任手机系统自带的证书机构。衣橱不进手机系统的云备份，系统换机时也不会带走，换手机用应用里的“备份与导出”。

### 能装在哪些手机上

- Android 10 或更新的。
- 手机里的系统网页组件要是 Chrome 92 或更新的内核。更旧的打不开页面，这时应用会显示一句话，说明版本太旧、去哪里更新。
- 纯血鸿蒙（HarmonyOS NEXT）和 iPhone 装不了安卓的安装包。

### 打包

电脑上要有 Python 3.12、JDK（11 以上，这台电脑上是 17）和构建网页版用的 Node.js 24。

1. 取得 Google 的安卓构建工具。只做一次，约 120 MB：

   ```powershell
   python tools\android\get-sdk.py
   ```

   文件直接从 Google 的服务器（`dl.google.com`）下载。每个文件的大小和校验值写在脚本里，对不上的会删掉，不会解开。东西全部放在项目的 `.cache\android\` 里，不往 Windows 里安装任何东西。

   这些工具是 Google 的，按 Google 的《Android Software Development Kit License Agreement》提供：<https://developer.android.com/studio/terms>。脚本在下载前会给出这个地址，等你输入 `yes`。

2. 构建网页版，做法见 [本机部署 1.1](deploy-local.md#11-构建网页应用)。

3. 打包：

   ```powershell
   python tools\android\build-apk.py
   ```

   结果是 `artifacts\android\yixu-0.1.0.apk`，约 3.5 MB。脚本最后写出它的 SHA-256 和签名证书的 SHA-256。

没有用 Gradle 和 Android Studio。脚本按顺序调用 Google 的几个工具：aapt2 编译资源，javac 编译 Java，d8 转成安卓的代码格式，zipalign 对齐，apksigner 签名，最后把签名、包名和版本核对一遍。

### 签名钥匙

安卓的安装包必须签名。新版本只有和手机上装着的那一版用同一把钥匙签名，才能直接盖上去安装。

- 第一次打包时，脚本在 `.data\android\` 里生成一把钥匙（`signing.keystore`）和它的密码（`signing-password.txt`）。这个文件夹不进 git，也不进 Docker 镜像。
- **把 `.data\android\` 备份好。** 钥匙丢了，就只能先卸载旧的再装新的，而卸载会把应用里的衣橱一起删掉。
- **钥匙和密码不要发给任何人，不要发到聊天里，不要放网盘。** 拿到它的人能做出一个可以盖掉衣序的安装包。
- 想用自己已有的钥匙：`--keystore 钥匙文件 --keystore-pass-file 只写着密码的文件 --key-alias 钥匙的名字`。
- 调试签名与正式签名分开，私钥不入源码。测试用的包（`--debuggable`）用另一把钥匙（`testing.keystore`），所以它装不到正式的应用上面，正式的包也装不到它上面。测试用的包能让电脑读到应用里的内容，不要装到日常用的手机上。

### 包名和版本

- 包名是安卓认应用的名字，现在是 `io.github.engineemomo.yixu`。想换成自己的，打包时加 `--app-id com.yourname.yixu`。**换了包名就是另一个应用**，原来那个里面的衣橱不会跟过去。所以要换的话，在家人装上之前换。
- 版本取自 `apps/mobile/src/manifest.json`（现在是 0.1.0，版本号 100）。手机不接受版本号比已装的小的包。

### 服务端要认识这个应用

应用里的页面有自己的来源 `https://appassets.androidplatform.net`（这是安卓给“应用自带的页面”留的名字，不是一个真的网站，请求不会发到网络上）。试穿服务默认只回答自己发出去的页面，所以服务端要把这个来源加进允许的名单：

- 这一版以后的衣序默认已经加了（`services/api/app/config.py` 的 `DEFAULT_ORIGINS`）。
- 旧版本的服务没有。应用连它时会写：“这个服务的版本还不支持安卓应用。请先把电脑上的衣序更新到新版本，再来连接。”
- 自己设了 `YIXU_ALLOWED_ORIGINS` 的话，它会整个替换默认名单，要把上面那个来源一起写进去。

页面的安全规则（CSP）和服务端发给浏览器的那一份相同，只有一处不同：允许连接任何 HTTPS 地址，因为试穿服务的地址是使用的人自己填的。有测试保证两份规则不会各改各的。

### 在电脑上试装

不需要手机。用的是 Google 的安卓模拟器，同样只放在 `.cache\android\` 里。

1. 取得模拟器和系统镜像。Android 14 一个版本约 1.2 GB；要别的版本用 `--android` 加上接口版本（29 是 Android 10，32 是 12L，33 是 13，34 是 14，36 是 16），每个约 0.7 GB，解开以后每个约 3 GB：

   ```powershell
   python tools\android\get-sdk.py --for-testing --android 34
   ```

2. 打一个测试用的包：

   ```powershell
   python tools\android\build-apk.py --debuggable
   ```

3. 在一个窗口里启动模拟器。它不显示窗口，一直开着，按 Ctrl+C 关掉：

   ```powershell
   python tools\android\emulator.py run --android 34
   ```

4. 在另一个窗口里等它起来、装上包。它会写出下一步要用的几行设置：

   ```powershell
   python tools\android\emulator.py ready --android 34 --apk artifacts\android\yixu-0.1.0-debug.apk
   ```

5. 照它写的设置好以后，在 `apps\mobile` 里跑安卓的测试：

   ```powershell
   npx vitest run --config vitest.e2e.config.mts e2e/android-shell.e2e.ts e2e/android-server.e2e.ts
   ```

6. 用完关掉：

   ```powershell
   python tools\android\emulator.py stop --android 34
   ```

几点说明：

- 模拟器要电脑打开“Windows 虚拟机监控程序平台”才跑得动。没打开时它会说明并停下，脚本不替你打开任何系统功能。
- 第二个测试文件要 openssl 来做一份只用两天的测试证书。Git for Windows 里带着一个，不在 PATH 上时用 `$env:YIXU_OPENSSL` 指给它。
- 测试会清空模拟器里衣序的数据，以及它存到相册和下载里的文件；还会把手机切回浅色，并把安卓自己那条“全屏怎么退出”的说明记成看过。所以只在测试用的手机上跑。
- 模拟器的系统是给开发用的版本，任何应用的页面都能从电脑上看到，正式的包也一样。在买来的手机上，正式的包是看不到的；这一点在模拟器上验证不了。
- Android 10 的系统镜像自带的网页组件是 Chrome 74，比应用要求的旧，装上以后显示的是“版本太旧”的那句话。要在 Android 10 上试功能，先把新一点的镜像里的网页组件装进去。两个镜像里的组件是同一把开发用的钥匙签的，所以能直接盖上去。取的时候开着 Android 16 的模拟器，装的时候开着 Android 10 的：

  ```powershell
  $env:ANDROID_ADB_SERVER_PORT = "5038"
  ```

  ```powershell
  .cache\android\sdk\platform-tools\adb.exe -s emulator-5588 pull /product/app/webview/webview.apk webview.apk
  ```

  ```powershell
  .cache\android\sdk\platform-tools\adb.exe -s emulator-5574 install -r webview.apk
  ```

- 这些文件很占地方：五个版本的镜像加上模拟器的手机，一共约 39 GB。不再试的时候，`.cache\android\` 里除了 `sdk\build-tools` 和 `sdk\platforms`（打包要用，约 260 MB）以外都可以删，以后要用再运行第 1 步。

### 试过什么，没有试过什么

2027-01-01，在这台电脑的模拟器里（Android 13 是 2026-12-30 跑的，那时还没有字体大小那一项）。测试是自动的：真的装上安装包，从电脑上操作应用里的页面，再到手机的相册、下载、剪贴板里去核对。

| 模拟器的系统 | 系统网页组件 | 测试用的包（14 项） | 正式的包（11 项） |
|---|---|---|---|
| Android 10 | Chrome 133（装进去的，见上面的说明） | 全部通过 | 全部通过 |
| Android 12L | Chrome 95 | 全部通过 | 全部通过 |
| Android 13 | Chrome 101 | 全部通过（当时 13 项） | 全部通过（当时 10 项） |
| Android 14 | Chrome 113 | 全部通过 | 全部通过 |
| Android 16 | Chrome 133 | 全部通过 | 全部通过 |

两种包里的页面和代码是同一份。测试用的包多一个“可以调试”的标记，用另一把钥匙签名；要往手机里装测试证书、要看应用自己的文件的 4 项只有它能跑。正式的包有 1 项只有它能跑：手动装到手机上的证书机构，它不认。

自动测试一共 15 项，查的是：

- 页面是安装包里带的那一份，守着和网页版一样的安全规则，不留 cookie，不向别处发请求。
- “我的”里没有“添加到主屏幕”，服务地址不预填，备份那一页说的是手机。
- 搭配图存进相册的“衣序”相簿，和页面里的那一张逐字节相同；分享打开手机的分享面板。
- 返回键先关页面里打开的窗口，再退到桌面；回来时页面还是原来的。
- 手机切到深色，页面跟着变；把手机横过来；页面都没有重新打开。
- 应用开着时在手机里把字体调到最大：页面马上跟着变大，没有重新打开；搭配、AI 试穿、衣橱、一件衣服和计划这几页没有放不下的字，衣服详情的按钮在屏幕最底下。
- 5 MB 的文件经过壳存下来，逐字节相同；名字里带的路径被去掉。
- 页面要全屏时给它，返回键收回来；复制的字到了手机的剪贴板。
- 表格和备份存进“下载”文件夹；通向外面的链接在手机的浏览器里打开。
- 杀掉页面的进程，应用自己把页面重新打开。
- 连旧版本的服务，说的是服务要更新；连没人应答的地址，说的是连不上。
- 连上试穿服务（HTTPS），AI 试穿走完整一遍，结果图取回来、显示、存在手机上。

另外用手试过（Android 14 和 Android 10）：从相册选照片、拍照，照片都回到应用里，添加成了衣服；弹出键盘时正在填的那一格没有被挡住；一个 200 MB 的文件存进“下载”，大小一个字节不差；同一个版本再装一遍、新版本盖在旧版本上，衣橱都还在；版本号更小的包、别的钥匙签的包，手机都拒绝。

有两次没有通过，都不是应用的毛病，原样记在这里：

- 正式的包第一次在 Android 12L 上跑时，“全屏以后按返回键”那一项没过。原因找到了：一部手机上第一次有应用占满全屏时，安卓自己会盖上一条说明（模拟器上是英文的“Viewing full screen”），要点一下它的按钮；说明还在的时候，返回键到不了应用。点掉以后返回键照常退出全屏，这条说明以后不再出现。测试原来是抢在说明出现之前按的返回键，那一次没抢到；现在测试先把这条说明记成看过，再等两秒才按。你第一次在手机上把视频放到全屏时，多半也会看到这条说明。
- 正式的包在 Android 14 上跑的 5 遍里，有一遍“把手机横过来”那一项等了 10 秒屏幕没有转过来，另外 4 遍都通过。没有找到原因，测试里把等待放宽到了 30 秒。

**没有试过的：**

- **真机。** 上面全部是模拟器。各家厂商的系统（小米、华为、OPPO、vivo、荣耀）改过安装流程和网页组件，没有试。
- 买来的手机上那种正式的系统。模拟器的系统是开发用的，见上面的说明。
- 网页组件在 Chrome 92 到 94 之间的手机。92 这个下限是对着构建结果逐项查出来的，没有在这几个版本上运行过。
- Android 11 和 Android 15：没有取它们的镜像。
- 通过 Tailscale 连接真实的试穿服务。测试里的服务跑在同一台电脑上，前面加了一层 HTTPS，模型是替身。
- 手机存储快满、内存很小时的表现。内存很小的手机上，去拍照的时候应用的页面可能被系统收走，回来以后页面会重新打开，这张照片要重拍。

## 二、uni-app 原生安装包（没有做）

`npm run build:app` 已能编译 uni-app App 资源，输出 `apps/mobile/dist/build/app`。**它不是 APK，不能直接安装到手机。** 这条路没有安装包、签名或真机验收。

已确认 Java 17、Node 22 与 Python 3.12 可用；没有 HBuilderX。用户尚无 DCloud 开发者账号。App资源中的应用AppID保持空白，没有编造一个可发布AppID。

HBuilderX 官方安装文档可以读取，说明 Windows 使用 64 位 ZIP 解压运行；其指向的官方下载入口 `https://www.dcloud.io/hbuilderx.html` 在当前网络返回 HTTP 403，因此未拿到可核实的安装包 URL，未使用第三方重打包工具。

日常使用先用上面那个网页外壳的包。这条路留到要上架应用商店、或者要用到网页做不到的系统功能的时候再走。

### 完成它所需的步骤

1. 从官方入口取得 HBuilderX 及所需 App 插件/工具链（或官方离线 Android SDK）。不用来源不明的下载链接，不关闭安全软件或更改系统信任设置。
2. 用户在官方平台注册/登录 DCloud 账号并创建应用，填写真实 AppID。账号密码不要发到聊天或源码中。
3. 使用实际签名与 package name 配置本地 Android 工程。若选择云打包，会上传源码，必须另行明确同意；没有做过云打包。
4. 构建可安装 APK，记录 build 工具版本、SHA256。调试签名与正式签名分开，私钥不入源码。
5. 真机验证相机/相册授权与拒绝、视频选择/播放、私有媒体跨重启持久、离线衣橱、任务前后台恢复、文件备份、安装升级和 TLS 连接。

### 在项目根目录编译资源

```bash
npm run typecheck
```

```bash
npm run build:app
```

不要将 `dist/build/app` 压缩包改名为APK。应用ID、证书和原生工具链缺失时，交付应标为资源编译通过、APK受阻。

## 后续鸿蒙和 iOS

uni-app Vue3 支持鸿蒙 NEXT，但并不代表本项目已通过鸿蒙编译/权限/文件 API 适配。当前 `platform/media.ts` 的原生持久化适配面向 App-Plus，鸿蒙需要单独平台实现；iOS 需要相应构建环境与签名，当前同样未验证。网页外壳的做法在 iOS 和鸿蒙上要各写一层壳，没有做。

## 来源

- https://developer.android.com/studio/terms
- https://dl.google.com/android/repository/repository2-3.xml 和 https://dl.google.com/android/repository/sys-img/android/sys-img2-3.xml （Google 自己的文件清单，脚本里的大小和校验值取自这里）
- https://hx.dcloud.net.cn/zh-cn/Tutorial/install/windows.md
- https://www.dcloud.io/hbuilderx.html
- https://uniapp.dcloud.net.cn/tutorial/app-base.html
- https://uniapp.dcloud.net.cn/tutorial/harmony/intro.html
