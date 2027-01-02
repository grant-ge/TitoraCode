# TitoraCode

[English](README.md) · **简体中文**

[![Build TitoraCode](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml/badge.svg)](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

TitoraCode 是用 Tauri 2、Rust 和 React 开发的本地终端工作台。打开项目即可使用 Shell、浏览文件、切换终端并查看历史。Claude Code 与 Codex 各自处理登录，无需注册工作台账号。

## 下载与安装

| 平台 | 正式安装包 | 安装说明 |
| --- | --- | --- |
| macOS 13 及以上 · Apple Silicon · 1.4.35 | [下载 DMG](https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.35/TitoraCode-stable-1.4.35-arm64.dmg) · [SHA-256](https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.35/SHA256SUMS.txt) | [签名、公证与升级](docs/tauri-preview.zh-CN.md) |
| Ubuntu / Debian · Intel 或 AMD 64 位 · 1.4.34 | [下载 DEB](https://github.com/grant-ge/TitoraCode/releases/download/linux-v1.4.34/TitoraCode-1.4.34-linux-amd64.deb) · [SHA-256](https://github.com/grant-ge/TitoraCode/releases/download/linux-v1.4.34/SHA256SUMS.txt) | [终端安装与升级](docs/linux.zh-CN.md#安装或升级) |
| Windows 10 22H2 / 11 · Intel 或 AMD 64 位 · 1.4.34 | [下载 EXE](https://github.com/grant-ge/TitoraCode/releases/download/windows-v1.4.34/TitoraCode-1.4.34-windows-x64-setup.exe) · [SHA-256](https://github.com/grant-ge/TitoraCode/releases/download/windows-v1.4.34/SHA256SUMS.txt) | [未签名，安装与网络设置](docs/windows.zh-CN.md) |

**Windows 版未进行代码签名。** 请先[核对校验值](docs/windows.zh-CN.md#下载和安装)，再运行安装程序。Windows 可能提示未知发布者，部分受管设备可能限制安装。

升级前请保存任务并退出旧版。三个平台的校验文件都叫 `SHA256SUMS.txt`，请和对应的安装包放在同一空目录。校验通过后，在 Mac 上打开 DMG，把 TitoraCode 拖入「应用程序」。在 Ubuntu 或 Debian 上运行 `sudo apt install ./TitoraCode-1.4.34-linux-amd64.deb`。

[macOS 1.4.35 全机 TUN 修复与安装复测](docs/releases/1.4.35.zh-CN.md) · [1.4.34 各平台更新记录](docs/releases/1.4.34.zh-CN.md)

[1.4.36 开发记录](docs/releases/1.4.36.zh-CN.md)介绍主窗口实时上下行速率、macOS 默认浏览器设置和全机 TUN 启动故障排查。

## 启动第一个 AI 会话

1. 打开「设置 → CLI 工具」。工作台会查找已安装的 Codex 和 Claude Code。找不到时，点「选择本机程序」指定可信的可执行文件。macOS 也可在此安装和管理版本。Windows 需[使用本机 CLI](docs/windows.zh-CN.md#使用本机-cli)，Linux 需[自行安装并登录](docs/linux.zh-CN.md#使用本机的-codex-和-claude-code)。
2. 点击「检测登录与环境」查看登录状态、代理和时区。若希望新会话跟随代理出口时区，在「语言与时区」选择「根据出口识别」并应用。
3. 打开项目，点击底部的 Codex 或 Claude Code。切换地区后，点「选择历史会话」可在新标签中继续已保存的会话，原任务会保留。

底栏的「本机」或「应用内」表示**新会话**将使用的 CLI，悬停可看路径。已打开的终端标签保留启动时的来源。独立 Chat 显示下一次发送使用的来源。已有可用的本机版本时无需重复安装。

![切换到本机 CLI 后，原来的应用内会话仍可用，图中使用模拟数据](docs/reviews/cli-session-source.zh-CN.png)

## 浏览器窗口与独立实例

- 单击右上角「浏览器」返回默认窗口。按住 Shift 点击可新建窗口，浏览器内也可按 ⌘N 或 Ctrl+N。同一实例的窗口共享登录状态。
- 从浏览器旁的箭头进入「设置 → 浏览器」，新建独立实例以分开保存 Cookie、缓存和登录状态。可分别指定网络配置、节点和地区。默认实例之外最多同时运行四个独立实例。[图解与操作说明](docs/reviews/browser-and-cli.zh-CN.md)

## 工作台与网络

- 双击侧栏子目录即可在该目录新建会话。在项目行点 × 并确认，会停止列出的终端任务，保留文件和会话历史。
- 连接后点右上角的「检测」可验证当前连接。Ubuntu 用户可查看[中文选词、浏览器标签和网页工具图解](docs/reviews/ubuntu-workspace.zh-CN.md)。
- 在 macOS 上关闭工作台窗口会保留任务，重新打开可继续操作。关闭标签会结束对应 Shell，退出应用会清理受管终端。
- 默认使用系统网络。在网络设置中可保存多条固定代理和订阅，选节点、测速并核对出口。右上角网络面板可切换已保存的配置。更新订阅后，点击保存或应用才会替换原配置。连接后，应用代理覆盖默认浏览器实例、独立 Chat 的新请求和新终端中读取代理变量的程序。已有任务可继续运行，需要新环境时请新建终端。
- **默认浏览器实例**　macOS 正式版构建按需启动基于 Molio 的 Titora Browser。连接应用代理时优先使用该线路。断开后按网址遵循 macOS 手动代理与例外规则。使用 PAC 或 WPAD 时请在应用内指定代理。首页显示语言、时区和通过 GeoJS 检测的出口 IP 与估算时区。普通窗口会保留网站数据，CLI 登录窗口单独隔离。在「设置 → 网络 → 语言与时区」中可选择跟随出口地区或手动指定。详见[浏览器与终端](docs/tauri-preview.zh-CN.md)。
- **macOS 升级提醒**　如需让 CLI 登录、工具安装和应用更新也使用代理，请在「设置 → 网络 → 分流规则」打开「其他工作台功能」。

## 代理策略

- **分流与范围**　按规则模式默认直连中国大陆域名和已知国内 IP。全局模式让公网流量默认走节点。两种模式都保留自定义规则，支持域名、后缀、IP 和网段。
- **Linux 整机分流**　在右上角网络面板选「按规则」和「全机 TUN」，点击「应用并授权」。只需接管遵循 GNOME 代理设置的应用时可选「系统代理」。两种方式共用分流规则，退出工作台后结束接管。
- **端口与共享（macOS）**　固定端口默认关闭，开启后默认为 17897，可改为 7897 等空闲端口。外部工具通过 HTTP 或 SOCKS5 使用代理。局域网共享需要单独确认，只应在可信网络中使用。
- **整台 Mac**　应用内置网络服务。整机代理处于实验阶段，默认关闭。已使用 Clash Verge 或 VPN 时请保持应用内代理模式。可在「网络 → 整台 Mac」启用服务、批准后台运行，再单独确认系统代理或 TUN。详见[网络策略与验收范围](docs/reviews/network-scope.zh-CN.md)。

## 工作台操作

- **选择线路**。右上角显示最近一次检测的出口延时，旁边可打开浏览器。点击网络状态，在同一面板中选择节点、代理范围和分流模式，再应用更改。
- **继续编辑**。切换设置分类会保留网络草稿。关闭设置前会提示处理未保存的更改。Chat 草稿按对话保存在内存中，关闭面板再打开可继续输入，退出应用后清空。
- **键盘与布局**。按 Esc 逐层关闭面板。在弹窗中按 Shift+Tab 可反向移动焦点。在较窄的窗口中打开 Chat 会暂时收起项目栏，关闭 Chat 后恢复原有布局。删除历史记录前可核对项目和时间。

## 开发与验证

在 macOS 上从源码运行时，准备 Node.js 22、Rust stable 和 Xcode 命令行工具，在仓库根目录执行以下命令。

```sh
cd code
npm ci
npm run dev
```

开发和 CI 预览默认使用 WebKit。macOS Apple Silicon 可测试自建的 [Titora Browser](code/helper/titora-browser/README.md)。在 `code/` 下执行 `npm run browser:build`，然后执行 `npm run browser:preview`。

| 命令 | 用途 |
| --- | --- |
| `npm test`、`npx tsc --noEmit` | 前端测试和严格类型检查 |
| `npm run test:features` | 检查三平台的前端接口和打包依赖，列出已知差异 |
| `npm run tauri:test`、`npm run tauri:check:tunnel` | Rust 主程序和隧道服务测试 |
| `npm run tauri:test:ui` | 在 WebKit 和 Chrome 中验证控件尺寸、快捷键、草稿和删除确认 |
| `npm run test:e2e` | 在可见的 macOS 桌面验证窗口恢复和终端连续性 |
| `npm run tauri:smoke:network` | 真实工作台、离线登录和本地模拟出口回归 |
| `npm run build` | 编译 React 与 Rust 可执行文件 |
| `npm run pack` | 生成平台应用包，macOS arm64、Linux amd64 和 Windows x64 包含 Mihomo |
| `npm run dist` | 执行检查并在 `code/release/` 生成 macOS arm64 本地预览 DMG |

首次开发或打包会获取固定版本的 Mihomo 及规则文件并核对 SHA-256。可设置 `TITORA_MIHOMO_ARCHIVES` 指向离线归档目录。具体文件和校验值见[资源脚本](code/build/bundle-mihomo.js)。

[构建工作流](.github/workflows/build.yml)检查 Windows 编译并生成 macOS 测试包，不自动发布。该工作流和本地 `npm run dist` 生成的测试包采用临时签名，未经公证。详见[架构、验收结果与已知限制](docs/tauri-preview.zh-CN.md)。

## 许可证

TitoraCode 自有源码采用 [MIT 许可证](LICENSE)。Mihomo、规则和各 CLI 遵循各自的许可。应用包内附 Mihomo 的许可证和来源清单。
