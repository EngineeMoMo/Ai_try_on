# 安卓构建与后续跨平台

## 已验证和未验证
`npm run build:app` 已能编译uni-app App资源，输出 `apps/mobile/dist/build/app`。**它不是APK，不能直接安装到手机。** 当前没有Android安装包、签名或真机验收。

已确认Java17、Node22与Python3.12可用；常用路径没有检测到Android SDK、HBuilderX或adb。用户尚无DCloud开发者账号。App资源中的应用AppID保持空白，没有编造一个可发布AppID。

本次HBuilderX官方安装文档可以读取，说明Windows使用64位ZIP解压运行；其指向的官方下载入口 `https://www.dcloud.io/hbuilderx.html` 在当前网络返回HTTP403，因此未拿到可核实的安装包URL，未使用第三方重打包工具。

## 完成APK所需步骤
1. 从官方入口取得HBuilderX及所需App插件/工具链（或官方离线Android SDK）。不用来源不明的下载链接，不关闭安全软件或更改系统信任设置。
2. 用户在官方平台注册/登录DCloud账号并创建应用，填写真实AppID。账号密码不要发到聊天或源码中。
3. 使用实际签名与package name配置本地Android工程。若选择云打包，会上传源码，必须另行明确同意；本次未做云打包。
4. 构建可安装APK，记录build工具版本、SHA256。调试签名与正式签名分开，私钥不入源码。
5. 真机验证相机/相册授权与拒绝、视频选择/播放、私有媒体跨重启持久、离线衣橱、任务前后台恢复、文件备份、安装升级和TLS连接。

## 在项目根目录编译资源

```bash
npm run typecheck
```

```bash
npm run build:app
```

不要将 `dist/build/app` 压缩包改名为APK。应用ID、证书和原生工具链缺失时，交付应标为资源编译通过、APK受阻。

## 后续鸿蒙和iOS
uni-app Vue3支持鸿蒙NEXT，但并不代表本项目已通过鸿蒙编译/权限/文件API适配。当前 `platform/media.ts` 的原生持久化适配面向App-Plus，鸿蒙需要单独平台实现；iOS需要相应构建环境与签名，当前同样未验证。

## 来源
- https://hx.dcloud.net.cn/zh-cn/Tutorial/install/windows.md
- https://www.dcloud.io/hbuilderx.html
- https://uniapp.dcloud.net.cn/tutorial/app-base.html
- https://uniapp.dcloud.net.cn/tutorial/harmony/intro.html
