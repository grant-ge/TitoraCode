# TitoraCode 桌面版

[1.4.33 更新说明](releases/1.4.33.zh-CN.md) · [查看 CLI 来源、新建浏览器窗口与独立实例](reviews/browser-and-cli.zh-CN.md)

## macOS 正式版 1.4.33

[下载 Apple Silicon DMG](https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.33/TitoraCode-stable-1.4.33-arm64.dmg) · [下载 SHA256SUMS.txt](https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.33/SHA256SUMS.txt) · [GitHub Release](https://github.com/grant-ge/TitoraCode/releases/tag/macos-v1.4.33) · [发布源码](https://github.com/grant-ge/TitoraCode/tree/macos-v1.4.33)

适用于 macOS 13 及以上的 Apple Silicon Mac。正式版已使用 Developer ID 签名并通过 Apple 公证。将上方两个文件放入同一个空目录，在该目录打开终端，运行 `shasum -a 256 -c SHA256SUMS.txt` 校验下载文件。

保存任务，停止系统代理或 TUN，退出旧版。打开 DMG，把 **TitoraCode** 拖入「应用程序」。如已启用[网络服务](reviews/smappservice.zh-CN.md)，升级后在「设置 → 网络 → 整台 Mac」检查服务状态。安装本身不会注册服务或修改系统网络。

正式版使用 `com.titora.code`，内置 Titora Browser 和 Mihomo。Electron 版和 Tauri 预览版的工作区和订阅不会自动迁移。

| 使用场景 | 内核和数据 | 代理要求 |
| --- | --- | --- |
| 正式版普通浏览 | 打开时启动 Titora Browser，关闭最后一个窗口后退出。网站数据保存在应用数据目录的 `browser-molio-v1/` | macOS 13 起可使用应用内代理 |
| CLI 登录授权 | 独立的临时 WebKit 会话，不使用日常浏览资料 | 启用「其他工作台功能」后，登录页单独配置代理需要 macOS 14 或更高版本 |
| 默认开发版和 CI 预览包 | WebKit 临时会话，与正式版隔离 | 单独配置代理需要 macOS 14 或更高版本 |

从 1.4.21 或更早版本升级时，新浏览器不读取或删除旧版 `browser-v1/` 资料，首次使用需要重新登录。

## 多窗口与独立实例

按住 Shift 点击工作台右上角的浏览器按钮，或在浏览器中按 ⌘N 新建窗口。同一实例的窗口共享网站数据。不同账号需要分开登录时，点「设置 → 浏览器 → 新建独立实例」。可为每个实例选择不同的已保存线路、节点和地区。

## 使用本机 CLI

1. 在「设置 → CLI 工具」查看本机安装路径和版本。若未找到，用 `command -v codex` 或 `command -v claude` 确认位置，再点「选择本机程序」。只选择可信文件，工作台会执行版本检查。
2. 底栏显示「本机」时无需重复安装。已启用应用内版本时，确认路径并点「切换到本机版本」。也可展开应用内版本管理，点击「下载并启用应用内版本」。工作台会下载官方程序、校验签名并为新会话启用，不替换系统安装。
3. 点「检测登录与环境」查看 CLI 报告的登录状态和新会话环境。检测不发送对话，也不验证账号额度。需要授权时，从底栏「登录」选择工具。打开项目后点击底栏工具名即可启动会话。
4. 切换地区后，旧进程保留启动时的环境。点「选择历史会话」在新标签中打开 `codex resume` 或 `claude --resume`，再手动选择记录。原任务不会被关闭。

## 浏览器和终端

点击工作台右上角延时旁的浏览器入口，首次启动显示「浏览器环境」。用 ⌘L 输入网址。打开指定链接会直达目标地址。普通窗口共用一份资料，切换节点后仍保留持久 Cookie 和网站存储。使用共享电脑时，请在网站退出账号。

### 设置语言与时区

进入「设置 → 网络 → 语言与时区」，也可从「设置 → CLI 工具」进入。可选择以下任一方式。

- **跟随系统**（默认）沿用系统语言和时区。
- **根据出口识别**在代理连接和复测时通过代理访问 GeoJS。只有返回的 IP 与独立出口验证一致，且时区匹配[内置地区](../code/src/shared/regions.json)，才应用对应的语言与时区。查询失败、IP 不一致或时区未收录时沿用系统设置。
- **手动指定**适用于希望固定使用某种语言或时区的场景。一个国家有多个时区时，请按城市选择。

Titora Browser 和新 Shell 启动时读取已验证线路的地区设置。已运行的进程保留启动时的环境。复测后地区有变化时，请关闭全部浏览窗口再打开，并按需新建终端。Shell 通过 `TZ`、`LANG`、`LC_ALL` 和 `LC_CTYPE` 传递环境，程序可能自行指定语言和时区。设置不改变系统时钟。

### 和 Clash Verge 或 VPN 一起使用

1. 想让浏览器跟随 Clash Verge 时，保持 Clash 系统代理开启，在 TitoraCode 网络菜单断开应用代理。无需手填 Clash 的端口，也无需开启「整台 Mac」。
2. 想单独选节点时，在 TitoraCode 连接应用代理。普通浏览器请求交给内置 Mihomo 按策略分流，电脑的系统代理仍留给其他应用。VPN 的 TUN 仍可能路由节点连接。
3. 在首页点「重新检测」。标题标注浏览器启动时访问 GeoJS 的选路，IP 来自本次请求。若要核对 Clash 出口，请在另一浏览器打开[同一检测地址](https://get.geojs.io/v1/ip/geo.json)并比较 `ip`。不同网站可能命中不同分流规则。

未连接应用代理时，HTTP、HTTPS 和 WebSocket 新请求跟随 macOS 的手动代理与例外规则。无适用代理时走系统默认路由，包括系统 VPN。切换系统代理不会断开已有的长连接，切换后需要立即统一出口时，请保存网页内容，关闭所有浏览器窗口后再打开。

代理已选中但无法连接时，请求失败，不自动尝试直连。系统代理配置损坏、查询失败、使用自动代理脚本（PAC）或自动发现（WPAD）时，请检查系统设置或使用 TitoraCode 固定代理。

### 核对首页结果

首页读取网页实际可见的语言和时区。打开首页或点「重新检测」时，浏览器请求 [GeoJS](https://www.geojs.io/docs/v1/endpoints/geo/)，对方会看到这次请求的出口 IP。两个时钟按同一时刻分别显示当地日期和时间。出口时区是估算值。规则分流时，其他网站可能使用不同出口。

![1.4.22 浏览器首页示例，已隐藏出口 IP，1.4.23 更新了网络标题](reviews/titora-browser-1.4.22.png)

首页查询失败时清除上次的出口结果。仅时区无效时仍保留有效 IP。首页「重新检测」只更新页面，右上角网络面板的「检测连接」才会复测当前线路。

## 代理与切换

1. 在「设置 → 网络 → 订阅与节点」新增并命名配置。固定代理可直接保存，订阅先导入再选择节点。刷新订阅只更新草稿。节点消失时需要重新选择。
2. 在设置中测速、优选并核对待应用节点，点击「应用更改」。右上角网络面板也可同时调整节点、代理范围和分流模式。当前正在使用的配置不能直接删除。
3. 切换前保存网页工作。宿主验证候选线路后关闭旧浏览器。切换失败时会保留或尝试恢复原线路。恢复验证也失败时阻断应用代理。

默认代理内置浏览器、独立 Chat 的新请求和新终端中遵循代理变量的程序。如需让 CLI 登录、工具安装和应用更新也走应用代理，在「设置 → 网络 → 分流规则」打开「其他工作台功能」。固定端口、局域网共享和整机接管默认关闭。需要保留 Clash Verge 或 VPN 时请保持应用内代理模式。详见[网络策略与代理范围](reviews/network-scope.zh-CN.md)。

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

## 构建与测试 Titora Browser

在 `code/` 执行下方命令。[源码与依赖](../code/helper/titora-browser/README.md) 独立于 Tauri 的 Rust 工作区。首次编译会下载固定版本工具链和依赖。

| 命令 | 作用 |
|---|---|
| `npm run browser:build` | 从仓库内的 Molio 源码构建 `release/titora-browser/Titora Browser.app` |
| `npm run browser:preview` | 在开发工作台启用已构建的浏览器 |
| `npm run browser:test` | 用本地代理和全新资料检查首页、语言、时区与标签页首个请求 |
| `npm run browser:test -- --system-check` | 本机 HTTPS 系统代理为 127.0.0.1 时，用浏览器与指定该代理的 curl 分别访问 GeoJS，只比较 IP 是否相同 |
| `npm run browser:test -- --measure` | 额外采集首页、双标签下浏览器进程组的内存和 CPU。可在末尾追加带引号的浏览器可执行文件路径，复测签名版本 |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml titora_browser_window_lifecycle -- --ignored` | 在可见桌面验证宿主打开、聚焦、关闭和重启 |
| `npm run tauri:test:browser` | 检查 WebKit 窗口、首页和授权隔离 |

主程序通过本地网关预检代理认证，Mihomo 在本机拒绝保留的检测域名。预检失败时不启动浏览器。主程序通过私有管道发送网关配置，管道关闭时浏览器退出。一个浏览器进程使用一个地区。切换工作台线路时会关闭默认实例的旧进程，独立实例保留启动时的网络设置。

## 签名与发布

在 `code/` 配置 `APPLE_SIGNING_IDENTITY`，执行 `npm run tauri:release -- --prepare-stable`。脚本检查版本、测试和资源，以 Developer ID Application 签署 Mihomo、浏览器组件、网络服务、应用和 DMG。仅浏览器子应用申请 JIT 权限。脚本会复测包内签名组件，不自动提交公证或上传 GitHub。

向 Apple 提交 DMG，获批后装订票据，执行 `npm run tauri:release -- --verify-stable "$image"`。发布以装订后的摘要为准。应用内更新从最近 20 条 GitHub Release 中筛选正式标签 `macos-v<版本号>`，校验文件名、大小、摘要、签名和系统策略。预览版使用独立的 `tauri-preview` 通道。

### 1.4.33 正式版验证

见[签名、公证、更新检测和浏览器测试记录](releases/1.4.33.zh-CN.md#macos-验证记录)。

### 1.4.32 正式版验证

在 macOS 26.2 的 Apple Silicon Mac 上，正式 DMG 通过签名、镜像完整性和公证票据校验。Gatekeeper 接受镜像和从只读挂载点复制出的应用。用稳定通道的更新代码读取 GitHub 公开发布目录，确认 1.4.23 可以发现 1.4.32。详见[发布记录、文件摘要和验证范围](releases/1.4.32.zh-CN.md)。

### 1.4.23 代码审查与本机验证

- **问题定位**　1.4.22 启动浏览器时清空继承的环境变量。没有应用代理时，Molio 只查代理环境变量，可能绕过 Clash Verge 设置的 macOS 系统代理。此次保留进程环境隔离，在浏览器内调用 CFNetwork。
- **优先级与异常处理**　显式应用代理优先。未连接应用代理时，仅托管的 Titora Browser 注册系统选路函数。HTTP、HTTPS、WS 和 WSS 共用该入口，在 DNS 解析前按目标选择代理。测试发现 macOS 在启用代理却缺少主机地址时可能给出直连结果，已增加校验。无法读取设置、代理参数无效或自动代理不受支持时阻止请求。
- **资源与稳定性**　每次选路读取系统配置，会增加一次本地查询。使用系统 API 处理例外规则，按所有权释放查询结果，不增加常驻服务、监听端口或轮询任务。已建立的连接不强制迁移。未做长时间能耗测试、真实 TUN 切换或所有企业网络配置验证。
- **回归范围**　格式和全工作区 Clippy 检查通过。Nextest 的 148 项桌面、视口和代理测试全部通过，覆盖显式代理优先、系统配置变更、禁用、例外、IPv6 SOCKS 地址和失效处理。通过 142 项前端测试、93 项默认宿主测试、服务探测和 13 项网络服务测试。工作区 UI、网络模拟、窗口生命周期、两次 WebContent 退出后的终端恢复、更新通道与 CLI 回滚均通过。
- **实际出口**　在本机 Clash Verge 系统代理开启的条件下，未配置应用代理的浏览器与显式指定该代理的 curl 访问同一 GeoJS 地址，返回的 IP 一致。应用代理测试使用本地认证代理，验证东京和洛杉矶两个地区的语言、时区及新标签首个请求。未改动电脑网络设置。

- **发布包**　Developer ID 签名、Apple 公证、票据装订、镜像完整性和挂载后 Gatekeeper 检查通过。直接从镜像运行浏览器，两组应用代理和真实系统出口对照均通过。DMG 为 102,269,916 字节，SHA-256 为 `1d5a0b26a464c4d4bc620b32f73f96f51502185d685e29a4a8faccbc5c93fb86`。
- **独立联网测试的限制**　默认连接下 CLI 安装测试多次遇到 npm 下载失败，最后一次完成 Claude 安装后获取 Codex 元数据失败。临时用例显式指定本机 Clash 后，两套 CLI 的下载、校验、安装和切换均通过。此版本没有调整 CLI 下载策略。构建依赖 `block 0.1.6` 仍有未来 Rust 版本兼容性警告。

### 1.4.22 本机验证

- 在 Apple Silicon、macOS 26.2 上从仓库内的 Moli v1.1.34 源码构建 Titora Browser。桌面包保留独立的浏览资料，首次打开及手动新建标签页显示浏览器环境。点击工作区中的网址直接打开目标页。
- 分别使用东京和洛杉矶配置，核对中英文首页、新标签页首次脚本读取的语言、时区和 Intl 地区，以及 HTTP 首选语言。用本地 Mihomo 验证代理认证失败会阻止启动。用宿主测试验证打开、聚焦、退出和重启。另用开发版的独立窗口实测 GeoJS 查询，截图中已隐藏 IP。
- 同一个进程共用时区。切换地区前先保存网页中的工作并关闭浏览器。已打开页面的表单内容不会自动迁移。持久化网站数据与登录状态由各网站决定。
- 142 项前端单元测试、93 项默认宿主测试、1 项服务探测测试和 13 项网络服务测试均通过。另单独运行了默认跳过的 4 项测试，覆盖浏览器窗口生命周期、预览版渠道查询、CLI 联网安装与版本回滚，全部通过。
- 浏览器源码通过全工作区格式和 Clippy 检查。按上游桌面 CI 的范围，Nextest 运行 Molio 桌面端和 moli-core 视口测试，144 项全部通过。未运行上游其他平台和无头工具的完整测试集。
- WebKit 与 Chrome 的工作区界面及视口测试通过。Chrome 仅用于开发测试。模拟网络验证覆盖终端、聊天、代理切换和恢复。独立恢复测试覆盖两次 WebContent 进程退出后的终端连续性。
- 用签名后的组件验证了 XPC 身份与版本检查、并发占用、宿主断开和核心崩溃后的 Mihomo 清理。Apple 公证和装订完成后，只读挂载 DMG，Gatekeeper 接受镜像及主应用，浏览器签名与版本匹配。直接从镜像运行浏览器，东京和洛杉矶两组测试均通过。
- 正式 DMG 为 102,268,032 字节，比 1.4.21 缩小约 49%。SHA-256 为 `4132ba16028eb221fe69bd69caf386b837322e80ea4b353993d06569f2611569`。安装包大小不能代表运行时内存或 CPU 占用。
- 未覆盖所有网站、真实账号登录、长期能耗和整机接管。内核验证时的公开网页短测中，多标签页遇到动画或定时器时 CPU 可能较高。不要把单页内存数据当作多标签资源上限。

#### 1.4.22 浏览器资源短测

在本机对签名后的 Titora Browser 运行 `--measure`。两个地区分别启动新进程，首页禁用真实 GeoJS 请求。第二个标签通过本地认证代理打开静态测试页，首页留在后台。每次等待 2 秒，再以约 600 毫秒间隔采集 10 个点。内存取 macOS 进程组物理占用之和的中位数，CPU 按累计 CPU 时间增量除以实际间隔计算，100% 为一个逻辑核心。只统计浏览器及关联进程，排除工作台、代理和测试驱动。

| 场景 | 东京（日语） | 洛杉矶（英语） |
| --- | --- | --- |
| 首页 | 202.1 MiB，CPU 2.66% | 211.2 MiB，CPU 7.17% |
| 首页和静态测试页 | 231.2 MiB，CPU 7.23% | 214.7 MiB，CPU 1.37% |

每个场景仅采样一次，同时运行了编译任务。不能据此推断地区差异、启动峰值或续航。另一次集成前的原版 Molio Release 测试中，打开 GitHub 仓库及首页、Google、ChatGPT 和 Claude 五个未登录页面，以 GitHub 首页为前台，测得 1,006 MiB 和 115.07% CPU。该数据用于提示动态页面的开销，不能和上表直接比较。

### 1.4.21 正式包回归记录

以下是 1.4.21 的历史记录，不代表当前内核已通过签名或公证。

最终 Developer ID 签名组件在隔离测试中通过首页和链接加载、错误代理凭据拒绝、东京到新加坡重启、持久 Cookie 与本地存储保留。另测六个窗口、第七个请求被拒绝、已有窗口重新聚焦和测试宿主被强制结束后的进程组退出。检查期间没有新增浏览器崩溃报告。回环测试只允许测试站点，不验证公网 TLS。测试前后本机代理、DNS 和四项路由指纹一致。

1.4.21 已通过 Apple 公证、票据装订及挂载后的 Gatekeeper 检查。正式 DMG 为 201,505,857 字节，SHA-256 为 `3997cd252641120365a145cf9465802a3ce377815958096fa5c35aecc4cedbdc`。此次验证未覆盖真实账号登录、长期能耗、所有网站兼容性及掉电恢复。整机网络服务的验收边界见[服务记录](reviews/smappservice.zh-CN.md)。

早期性能数据与迁移记录见[历史实验](tauri-history.zh-CN.md)。
