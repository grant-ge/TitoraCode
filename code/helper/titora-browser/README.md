# Titora Browser 源码与构建

Titora Browser 是 TitoraCode 在 Apple Silicon Mac 上的内置浏览器。浏览器窗口、菜单和独立应用包使用 Titora Browser 名称。Cargo 包继续使用上游的 molio 名称，便于同步修复。开发版默认 WebKit，正式版构建将 Titora Browser 嵌入主应用。

## 构建与调试

在仓库根目录执行以下命令。首次构建需要 rustup、Xcode 命令行工具、Node 22、CMake、Ninja 和联网下载依赖。缺少 CMake 或 Ninja 时，脚本用 uv 创建独立环境。默认同时运行 4 个编译任务，可用 TITORA_BROWSER_JOBS 调整。

```sh
cd code
npm run browser:build
npm run browser:test
npm run browser:preview
```

构建命令以锁定的 Cargo.lock 和 rust-toolchain 编译 Release。工具链、依赖和增量构建产物都在 code/release/titora-browser 下。产物 Titora Browser.app 使用本地临时签名，仅供开发。首次构建后只改浏览器源码，再运行 browser:build 即可复用缓存。

browser:test 使用两个本地测试会话检查首页、语言、时区、跨窗口 Cookie 共享、超过六个标签的打开请求和主程序管道关闭行为。测试代理仅服务 browser.test。测试禁用真实 GeoJS 请求，截图保存在构建目录的 home.png。

browser:preview 启动带 TITORA_MOLIO_PREVIEW=1 的 TitoraCode。通过主程序打开浏览器才能获得当前网络和地区配置。直接运行独立应用使用浏览器的默认环境，不会自动读取 TitoraCode 的代理凭据。

## 实现与维护

- 源码来自 [Moli v1.1.34](https://github.com/lexmount/moli/tree/066fc389dc28a3d0f89471be234b196b3271ddef)，完整基线提交为 `066fc389dc28a3d0f89471be234b196b3271ddef`。moli 目录是普通源码快照，不依赖上游 Git 工作区。外部 Cargo 和 Git 依赖仍由锁文件管理。
- [桌面入口](moli/client/molio/src/main.rs)、[Titora 适配](moli/client/molio/src/titora.rs)、[标签页](moli/client/molio/src/browser.rs)、[浏览器环境](moli/client/molio/src/host.rs) 是主要修改点。主页在构建时嵌入[共享模板](../../src-tauri/src/browser/home.html)，由当前页面实际读取语言与时区并通过 GeoJS 检测出口。手动新建标签页也显示该模板。
- [宿主](../../src-tauri/src/browser/companion.rs) 复用已有的路由生命周期和受限管道。区域在首个文档加载前配置，对进程内的新标签生效。同一实例中的多个窗口共享一个 BrowserHost 和一条路由。默认实例跟随工作台，命名实例各自持有进程、数据目录和可选的独立网关。窗口之间共享网站数据，关闭首个窗口不影响余下窗口和宿主管道。Molio 的持久化目录为 browser-molio-v1，与旧版 browser-v1 分开，不迁移原登录状态。应用托管时禁止自动化读取本地文件。退出宿主会关闭控制管道，浏览器收到 EOF 后退出。
- 升级上游时用相同提交导出的干净目录与 moli 做差异比较，保留上述适配和桌面品牌修改，重新检查锁文件及第三方声明，重跑构建和测试。仓库中保留 [MIT](moli/LICENSE-MIT)、[Apache-2.0](moli/LICENSE-APACHE)、[第三方声明](moli/licenses) 和上游归属。正式版通过 build.sh --embed 使用 Developer ID 及 JIT 权限签名。分发前还需核对依赖许可、签名、公证和更新策略。

## macOS 系统代理回归

1.4.23 在 [Titora 启动适配](moli/client/molio/src/titora.rs) 中仅为没有应用代理的托管浏览器注册 [CFNetwork 选路函数](moli/client/molio/src/titora/system_proxy.rs)。[moli-curl](moli/moli-curl/src/proxy.rs) 在 HTTP 和 WebSocket 的共享入口调用它，保留其他 Moli 客户端的默认行为。更新上游时要同时检查这两条调用路径，确保域名交给代理解析。

- 在 `code/` 运行 `npm run browser:test`。默认只用本机模拟代理验证显式路由和两个地区，另用无应用代理的会话检查首页选路标识，禁用公网首页查询。
- 在本机 macOS HTTPS 系统代理为 127.0.0.1 时，可运行 `npm run browser:test -- --system-check`。该检查会连接 GeoJS 并比较浏览器和指定系统代理的 curl 出口。请使用固定出口，轮换 IP 的代理可能出现两次请求结果不同。
- 在 `moli/` 使用构建脚本的隔离工具链运行 `cargo nextest run --locked -p molio -p moli-core -p moli-curl --bins --test viewport --test system_route --no-fail-fast`。桌面测试需要允许本地回环监听。系统代理测试使用内存中的配置字典，无需改动 macOS 设置。
