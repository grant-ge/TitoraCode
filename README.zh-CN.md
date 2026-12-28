# TitoraCode

[English](README.md) · **简体中文**

[![Build TitoraCode](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml/badge.svg)](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

TitoraCode 是用 Tauri 2、Rust 和 React 开发的本地终端工作台。打开项目即可使用 Shell、浏览文件、切换终端并查看历史。Claude Code 与 Codex 各自处理登录，无需注册工作台账号。

## 快速开始

在装有 macOS 13 或更高版本的 Apple Silicon Mac 上，从 [GitHub Releases](https://github.com/grant-ge/TitoraCode/releases/latest) 下载正式版 DMG，打开后将 TitoraCode 拖入「应用程序」。升级前请保存工作并退出旧版。从 Electron 版或 Tauri 预览版升级时，需要重新导入网络配置。可使用本机已有 CLI，或在设置中安装。

**Ubuntu / Debian（amd64）**　1.4.32 支持查找本机 CLI、检测登录与会话环境，并可选择历史会话。1.4.31 在右上角显示出口延时，提供网络面板和浏览器入口。1.4.30 取消六个标签页的上限。1.4.29 支持独立启动 Titora Browser，可在「设置 → 浏览器」中设为默认浏览器。1.4.27 支持在意外关机后恢复 GNOME 代理设置。1.4.26 修复了 Ubuntu 26.04 上 GTK 3 和 GTK 4 共存时的浏览器启动问题。请从 [Linux 构建记录](https://github.com/grant-ge/TitoraCode/actions?query=branch%3Apreview%2Flinux-amd64) 选择通过验证的 `TitoraCode-Linux-amd64`。安装、升级和各平台功能差异见 [Linux 桌面版指南](docs/linux.zh-CN.md)。

在 macOS 上从源码运行时，准备 Node.js 22、Rust stable 和 Xcode 命令行工具，在仓库根目录执行以下命令。

```sh
cd code
npm ci
npm run dev
```

- 打开「设置 → AI 工具」可检查本机 Codex 和 Claude Code 的路径、版本和登录状态，或手动选择程序。点击状态栏的工具名启动会话。macOS 还可管理应用内版本。Linux 需自行安装和登录，详见[本机 CLI 指南](docs/linux.zh-CN.md#使用本机的-codex-和-claude-code)。
- 在 macOS 上关闭工作台窗口会保留任务，重新打开可继续操作。关闭标签会结束对应 Shell，退出应用会清理受管终端。
- 默认使用系统网络。在网络设置中可保存多条固定代理和订阅，选节点、测速并核对出口。右上角网络面板可切换已保存的配置。更新订阅后，点击保存或应用才会替换原配置。连接后，默认代理内置浏览器、独立 Chat 的新请求和新终端中读取代理变量的程序。已有任务可继续运行，需要新环境时请新建终端。
- **内置浏览器**　macOS 正式版构建按需启动基于 Molio 的 Titora Browser。连接应用代理时优先使用该线路。断开后按网址遵循 macOS 手动代理与例外规则。使用 PAC 或 WPAD 时请在应用内指定代理。首页显示语言、时区和通过 GeoJS 检测的出口 IP 与估算时区。普通窗口会保留网站数据，CLI 登录窗口单独隔离。在订阅与代理中可让浏览器和新终端跟随出口地区，或手动选择。详见[浏览器与终端](docs/tauri-preview.zh-CN.md)。
- **macOS 升级提醒**　如需代理 CLI 登录、工具安装和应用更新的代理，请在「设置 → 网络 → 分流规则」打开「其他工作台功能」。

## 代理策略

- **分流与范围**　按规则模式默认直连中国大陆域名和已知国内 IP。全局模式让公网流量默认走节点。两种模式都保留自定义规则，支持域名、后缀、IP 和网段。
- **Linux 整机分流**　在右上角网络面板选「按规则」和「全机 TUN」，点击「应用并授权」。只需接管遵循 GNOME 代理设置的应用时可选「系统代理」。两种方式共用分流规则，退出工作台后结束接管。
- **端口与共享（macOS）**　固定端口默认关闭，开启后默认为 17897，可改为 7897 等空闲端口。外部工具通过 HTTP 或 SOCKS5 使用代理。局域网共享需要单独确认，只应在可信网络中使用。
- **整台 Mac**　应用内置网络服务。整机代理处于实验阶段，默认关闭。已使用 Clash Verge 或 VPN 时请保持应用内代理模式。可在「网络 → 整台 Mac」启用服务、批准后台运行，再单独确认系统代理或 TUN。详见[网络策略与验收范围](docs/reviews/network-scope.zh-CN.md)。

![代理策略设置](docs/reviews/network-policy.png)

## 工作台与网络设置

- **选择线路**。在「设置 → 网络」中测速和优选节点，核对底部的当前线路与待应用节点，再点「应用更改」。也可在右上角网络面板展开线路节点，选择或优选后应用。
- **继续编辑**。切换设置分类会保留网络草稿。关闭设置前会提示处理未保存的更改。Chat 草稿按对话保存在内存中，关闭面板再打开可继续输入，退出应用后清空。
- **键盘与布局**。按 Esc 逐层关闭面板。在弹窗中按 Shift+Tab 可反向移动焦点。在较窄的窗口中打开 Chat 会暂时收起项目栏，关闭 Chat 后恢复原有布局。删除历史记录前可核对项目和时间。

![网络设置中的当前线路和待应用节点](docs/reviews/network-layout.png)

## 开发与验证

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
| `npm run pack` | 生成平台应用包，macOS arm64 和 Linux amd64 包含 Mihomo |
| `npm run dist` | 执行检查并在 `code/release/` 生成 macOS arm64 本地预览 DMG |

首次开发或打包会获取固定版本的 Mihomo 及规则文件并核对 SHA-256。可设置 `TITORA_MIHOMO_ARCHIVES` 指向离线归档目录。具体文件和校验值见[资源脚本](code/build/bundle-mihomo.js)。

[构建工作流](.github/workflows/build.yml)检查 Windows 编译并生成 macOS 测试包，不自动发布。该工作流和本地 `npm run dist` 生成的测试包采用临时签名，未经公证。详见[架构、验收结果与已知限制](docs/tauri-preview.zh-CN.md)。

## 许可证

TitoraCode 自有源码采用 [MIT 许可证](LICENSE)。Mihomo、规则和各 CLI 遵循各自的许可。应用包内附 Mihomo 的许可证和来源清单。
