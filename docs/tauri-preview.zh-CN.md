# TitoraCode 桌面版

## macOS 正式版 1.4.21

[下载 Apple Silicon 安装包](https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.21/TitoraCode-stable-1.4.21-arm64.dmg) · [发布说明和校验文件](https://github.com/grant-ge/TitoraCode/releases/tag/macos-v1.4.21) · [发布源码](https://github.com/grant-ge/TitoraCode/tree/macos-v1.4.21)

支持 macOS 13 及以上的 Apple Silicon Mac。正式版使用 `com.titora.code`，拖入「应用程序」即可安装。应用内置 CEF、Mihomo 和按需启动的[网络服务](reviews/smappservice.zh-CN.md)。安装不会注册服务或修改系统网络。Electron 版和 Tauri 预览版的工作区和订阅不自动迁移。

| 使用场景 | 内核和数据 | 代理要求 |
| --- | --- | --- |
| 正式版普通浏览 | 打开时启动 CEF，关闭最后一个窗口后退出。网站数据保存在应用数据目录的 `browser-v1/` | macOS 13 起可使用应用内代理 |
| CLI 登录授权 | 独立的临时 WebKit 会话，不使用日常浏览资料 | 启用「其他工作台功能」后，登录页单独配置代理需要 macOS 14 或更高版本 |
| 默认开发版和 CI 预览包 | WebKit 临时会话，与正式版隔离 | 单独配置代理需要 macOS 14 或更高版本 |

## 浏览器和终端

从工作台打开浏览器，首次启动显示「浏览器环境」。用 ⌘L 输入网址。打开指定链接会直达目标地址。普通窗口共用一份资料，切换节点后仍保留持久 Cookie 和网站存储。使用共享电脑时，请在网站退出账号。

### 设置语言与时区

进入「设置 → 网络 → 订阅与代理」，展开高级设置。在「浏览器与终端语言和时区」里选择以下任一方式。

- **跟随系统**（默认）沿用系统语言和时区。
- **根据出口识别**在代理连接和复测时通过代理访问 GeoJS。只有返回的 IP 与独立出口验证一致，且时区匹配[内置地区](../code/src/shared/regions.json)，才应用对应的语言与时区。查询失败、IP 不一致或时区未收录时沿用系统设置。
- **手动指定**适用于希望固定使用某种语言或时区的场景。一个国家有多个时区时，请按城市选择。

正式版 CEF 和新 Shell 启动时读取已验证线路的地区设置。已运行的进程保留启动时的环境。复测后地区有变化时，请关闭全部浏览窗口再打开，并按需新建终端。Shell 通过 `TZ`、`LANG`、`LC_ALL` 和 `LC_CTYPE` 传递环境，程序可能自行指定语言和时区。设置不改变系统时钟。

### 核对首页结果

首页读取网页实际可见的语言和时区。打开首页或点「重新检测」时，浏览器请求 [GeoJS](https://www.geojs.io/docs/v1/endpoints/geo/)，对方会看到这次请求的出口 IP。两个时钟按同一时刻分别显示当地日期和时间。出口时区是估算值。规则分流时，其他网站可能使用不同出口。

首页查询失败时清除上次的出口结果。仅时区无效时仍保留有效 IP。首页「重新检测」只更新页面，网络菜单「立即测试」才会复测当前线路。

## 代理与切换

1. 在「订阅与代理」新增并命名配置。固定代理可直接保存，订阅先导入再选择节点。刷新订阅只更新草稿。节点消失时需要重新选择。
2. 在设置中测速、优选并核对待应用节点，点击「应用更改」。状态栏网络菜单可以直接切换。当前正在使用的配置不能直接删除。
3. 切换前保存网页工作。宿主验证候选线路后关闭旧浏览器。切换失败时会保留或尝试恢复原线路。恢复验证也失败时阻断应用代理。

默认只代理内置浏览器和新终端中遵循代理变量的程序。固定端口、局域网共享和整机接管默认关闭。需要保留 Clash Verge 或 VPN 时请保持应用内代理模式。详见[网络策略与代理范围](reviews/network-scope.zh-CN.md)。

## 当前架构与运行方式

桌面入口只有 Tauri 2。Rust 的 `code/src-tauri/src/main.rs` 管理应用生命周期和命令注册，终端由 `portable-pty` 管理。React 直接加载 `src/renderer/tauri/entry.ts`，窗口接口从适配层的实际实现推导。网络功能依据 Rust 返回的 `mihomo` 和 `tunnelCapable` 分别显示。订阅导入、节点测速和连接操作可独立取消，设备 TUN 的权限由单独的 Rust 服务管理。

在 Apple Silicon Mac 安装 Node.js 22、Rust stable 和 Xcode 命令行工具，进入 `code/`，执行 `npm ci`、`npm run dev`。开发命令构建静态页面后启动 Rust，修改前端后需重新启动。首次运行会获取固定版本的网络资源，后续会对缓存重新校验。可设置 `TITORA_MIHOMO_ARCHIVES` 指向包含 `mihomo.gz`（或通过固定 SHA-256 校验的未签名原始可执行文件 `mihomo`）、`LICENSE`、`geoip-cn.mrs` 和 `geosite-cn.mrs` 的离线目录。

| 命令 | 范围 |
| --- | --- |
| `npm run build` | React 和 Rust 发布二进制，不打包资源 |
| `APPLE_SIGNING_IDENTITY=- npm run pack` | 在 Apple Silicon Mac 上生成带 Mihomo 的本地 .app |
| `npm run dist` | 校验版本、类型、单元测试、签名及资源后生成本地 DMG |
| `npm run tauri:release -- --check` | 执行打包前检查 |
| `npm run tauri:setup:webkit` | 安装项目专用 WebKit，双引擎检查还需本机 Chrome |
| `npm run tauri:test:ui` | 使用本地模拟数据在 WebKit 和 Chrome 验证工作区界面和交互，不连接真实订阅 |
| `npm run test:e2e` | 关闭再打开窗口、WebContent 崩溃和原 Shell 恢复，需要可见桌面 |
| `npm run tauri:smoke:network` | 完整工作台回归，需要可见 macOS 桌面、两套 CLI，仓库位于用户主目录内 |
| `TITORA_NETWORK_ONLY=1 npm run tauri:smoke:network` | 只运行隔离网络回归，使用本地订阅、代理和登录模拟服务 |

## 构建与测试 CEF

在 `code/` 执行下方命令。首次构建需要 Xcode、CMake 3.31 和 Ninja，并下载固定版本的 CEF 158.0.7 macOS arm64 SDK。开发构建按归档摘要隔离缓存，正式构建每次重新解压并编译。

| 命令 | 作用 |
| --- | --- |
| `bash helper/browser/build.sh` | 构建本机测试组件，输出到 `release/cef/Titora Browser.app` |
| `TITORA_CEF_PREVIEW=1 npm run dev` | 在开发工作台启用已构建的 CEF |
| `/usr/bin/python3 tests/bench/cef-browser.py` | 通过本地 Mihomo、模拟钥匙串和临时目录检查首页、代理、地区与网站数据。需先执行 `npm run tauri:assets` |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml cef_window_lifecycle -- --ignored` | 在可见桌面验证 Rust 宿主打开、聚焦、关闭和重启 |
| `npm run tauri:test:browser` | 检查 WebKit 窗口、首页和授权隔离 |

CEF 通过私有管道获取网关信息。代理预检只响应指定回环端口的认证质询，Mihomo 在本机拒绝保留的检测域名。认证或响应不符合预期时停止打开目标网页。升级 CEF 或 Mihomo 后请复测整条路径，包括内嵌框架加载和退出清理。

## 签名与发布

在 `code/` 配置 `APPLE_SIGNING_IDENTITY`，执行 `npm run tauri:release -- --prepare-stable`。脚本检查版本、测试和资源，以 Developer ID Application 签署 Mihomo、浏览器组件、网络服务、应用和 DMG。只有 Renderer 申请 JIT 权限。脚本会复测包内签名组件，不自动提交公证或上传 GitHub。

向 Apple 提交 DMG，获批后装订票据，执行 `npm run tauri:release -- --verify-stable "$image"`。发布以装订后的摘要为准。应用内更新从最近 20 条 GitHub Release 中筛选正式标签 `macos-v<版本号>`，校验文件名、大小、摘要、签名和系统策略。预览版使用独立的 `tauri-preview` 通道。

### 1.4.21 正式包回归记录

在 macOS 26.2 arm64 上，独立组件能启动，但首个内嵌构建在初始化时错误地从最外层应用定位框架。显式设置内嵌主程序和框架路径后，浏览窗口通过测试。查看 macOS 诊断报告发现，退出后另行启动的 Chromium 清理进程没有继承这两个路径。已为该进程单独传递路径，并在打包回归中检查新增的崩溃报告。升级 CEF 时要复查该进程的启动参数及代理认证响应。

最终 Developer ID 签名组件在隔离测试中通过首页和链接加载、错误代理凭据拒绝、东京到新加坡重启、持久 Cookie 与本地存储保留。另测六个窗口、第七个请求被拒绝、已有窗口重新聚焦和测试宿主被强制结束后的进程组退出。检查期间没有新增浏览器崩溃报告。回环测试只允许测试站点，不验证公网 TLS。测试前后本机代理、DNS 和四项路由指纹一致。

1.4.21 已通过 Apple 公证、票据装订及挂载后的 Gatekeeper 检查。正式 DMG 为 201,505,857 字节，SHA-256 为 `3997cd252641120365a145cf9465802a3ce377815958096fa5c35aecc4cedbdc`。此次验证未覆盖真实账号登录、长期能耗、所有网站兼容性及掉电恢复。整机网络服务的验收边界见[服务记录](reviews/smappservice.zh-CN.md)。

早期性能数据与迁移记录见[历史实验](tauri-history.zh-CN.md)。
