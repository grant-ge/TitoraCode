# TitoraCode Windows x64

目标环境为 Windows 10 22H2 或 Windows 11，Intel 或 AMD 64 位处理器。安装程序名为 TitoraCode。Windows 构建在[单独的工作流](../.github/workflows/windows.yml)验证，当前测试包没有 Windows 代码签名。

## 下载和安装

1. 登录 GitHub，打开 [Windows x64 installer](https://github.com/grant-ge/TitoraCode/actions/workflows/windows.yml)，选择对应分支与提交的成功记录。下载 `TitoraCode-Windows-x64` 并解压。工作流保留 14 天。
2. 在解压目录打开 PowerShell，执行以下命令。校验值不匹配时停止安装。

```powershell
$expected, $name = ((Get-Content .\SHA256SUMS.txt -Raw).Trim() -split '\s+', 2)
if ((Get-FileHash -LiteralPath $name -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
```

3. 保存工作，关闭旧版工作台和浏览器，再运行 `TitoraCode-版本号-windows-x64-setup.exe`。按提示授权安装到 Program Files。缺少 WebView2 运行时时安装程序需要联网。安装后用普通用户身份启动工作台。
4. 从开始菜单打开 TitoraCode。要单独打开浏览器，选择 Titora Browser。卸载前先断开整机代理并退出工作台，再从 Windows「已安装的应用」卸载。若已选为默认浏览器，先在系统设置中选择另一个浏览器。

项目在 D 盘等用户主目录以外的位置时，请通过「打开文件夹」选择项目。文件预览只允许访问用户主目录和本次运行期间通过系统对话框选择的最近 64 个项目目录。重新启动后，主目录以外的项目需要重新选择才能预览。

## 使用本机 CLI

终端默认打开 Windows PowerShell。安装包不带 Codex 或 Claude Code。请先在本机安装需要的 CLI 并按其提示登录，再重新启动工作台。可以在 PowerShell 中运行 `Get-Command codex, claude -All` 检查安装位置。

在「设置 → CLI 工具」查看来源、路径和检测结果。工作台检查 PATH、用户目录下的 .local/bin、.cargo/bin、AppData/Roaming/npm 和相应的 npm 安装目录。支持 codex.exe、claude.exe 和两个 npm 包的标准 JavaScript 入口。使用 JavaScript 入口时需要 node.exe。手动选择时请选受信任的程序文件，跳过 .cmd 和 .ps1 包装脚本。打开新会话后核对实际启动的本机程序。已有会话保留原来的启动环境。

## 网络与浏览器

从右上角网络面板导入订阅或填写代理，选择节点并检测出口。分流策略和作用范围可分别选择。希望国内直连、境外通过代理时选择「按规则」，检查自定义规则，然后选择作用范围并应用。

| 范围 | 行为 |
| --- | --- |
| 仅应用 | 工作台管理的会话和跟随该线路的浏览器使用应用代理。 |
| 系统代理 | 临时设置当前用户的 Windows 代理。只影响遵循该设置的程序。本机其他进程也能使用这个回环端口。已有手动代理或 PAC 时会提示冲突。 |
| 全机 TUN | 需要管理员授权，使用 Wintun 接管路由和 DNS。局域网保留直连。请先断开冲突的 VPN。取消授权、验证失败或断开后检查当前范围。 |

正常退出时释放代理。异常退出后重新启动工作台可恢复仍指向本应用旧端口的设置。其他应用改写的代理地址会保留。线路无法启用时，先用「仅应用」检测节点，再检查 Windows 的代理设置、VPN、网卡和系统授权。切换 Wi-Fi 或从睡眠恢复后重新检查出口。

右上角「浏览器」会唤起当前窗口。Shift 加单击可新开窗口。在「设置 → 浏览器」创建独立实例，按需选择线路和时区。相同实例的窗口共享网站数据，不同实例分开保存。切换线路后重新打开页面检查首页显示的时区。时区设置不会修改 Windows 系统时钟，外部 CLI 是否采用 TZ 取决于其运行时。

浏览器使用 WebView2，禁用网页下载和网站权限请求。要接收其他程序打开的链接，在「设置 → 浏览器」进入 Windows 默认应用，手动将 HTTP、HTTPS 关联到 Titora Browser。安装程序不会强制更改默认应用。

当前与 Linux 一样，通过系统或 CLI 完成升级、CLI 安装和登录。未提供 macOS 专用的常驻与开机启动设置、代理端口导出或局域网共享。

## 构建与验收

使用原生 x64 Windows 构建机，准备 Node.js 22、Rust stable MSVC、Visual Studio 2022 C++ 构建工具、Roslyn、Windows SDK、.NET Framework 4.8、PowerShell 7 和 WebView2。安装测试还需要 Python 3。仓库根目录下执行以下命令。

```powershell
cd code
npm ci
npm run pack
```

构建会联网下载并校验指定版本的 Mihomo、分流规则、WebView2 SDK 和 Wintun。安装包输出到 `src-tauri/target/release/bundle/nsis/`。仅在临时 Windows CI 用户下执行安装测试，测试会临时修改该用户的代理设置。

工作流检查安装内容、工作台启动与唤起、凭据管理器、代理恢复、浏览器时区与 Cookie、模拟 CLI 和本地出口切换。TUN 配置交给安装目录的 Mihomo 校验。另编译一份关闭自动路由和 DNS 接管的测试程序，用 Wintun 将两个保留测试地址的 IPv4、IPv6 连接转发给本机模拟网关。发布前还需在普通用户的 Windows 设备执行以下检查。

- 拒绝一次 UAC，确认没有遗留虚拟网卡。再同意授权，检查 IPv4、IPv6、DNS、局域网直连和按规则分流。
- 在 TUN 中切换 TCP 与 Hysteria2 节点，断网并恢复，检查失败回滚。退出及重启后检查默认路由、DNS、系统代理和进程清理。
- 验证中文输入、中文路径、真实 CLI 登录和恢复会话。确认选择默认浏览器后能从其他程序打开链接，核对多窗口和独立实例的登录隔离。
