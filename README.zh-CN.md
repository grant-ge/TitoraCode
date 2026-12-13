# TitoraCode

[English](README.md) · **简体中文**

[![Build TitoraCode](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml/badge.svg)](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

TitoraCode 是一个可直接打开本地项目的桌面终端工作台，支持 Claude Code 和 Codex。打开工作台无需注册，使用模型服务时由相应的 CLI 完成认证。

## 下载安装包

- **macOS 1.4.15 正式版（Apple Silicon）**。安装包已使用 Developer ID 签名并通过 Apple 公证。[下载 DMG](https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.15/TitoraCode-1.4.15-arm64.dmg) · [发布说明和校验文件](https://github.com/grant-ge/TitoraCode/releases/tag/macos-v1.4.15)
- **Windows 1.4.13 预发布版（x64）**。安装程序未签名。[下载 EXE](https://github.com/grant-ge/TitoraCode/releases/download/v1.4.13/TitoraCode-1.4.13-Windows-x64.exe) · [发布说明和校验文件](https://github.com/grant-ge/TitoraCode/releases/tag/v1.4.13)

## 使用

- 打开项目目录后，可以创建多个终端，切换会话和查看历史。
- 默认使用系统网络。在设置中填写自有线路和地区后，可以保存到本机并启用。已有终端保留启动时的时区和语言，实际流量仍受系统路由变化影响。
- 从 v1.4.14 起，Apple Silicon 安装包内置 Claude Code 和 Codex，首次打开终端即可运行 `claude` 或 `codex`。Windows 版会在初始化时下载缺少的 CLI 和开发工具。
- 本项目使用独立的应用标识和用户数据目录。可在 TitoraCode 中重新打开已有项目并设置线路。

## 1.4.16 更新

- **终端稳定性**。修复 macOS 反复新建和关闭终端后可能耗尽系统描述符、无法启动 Shell 的问题。空闲 4 秒后光标暂停闪烁。
- **关闭与恢复**。macOS 关闭工作台窗口后，正在运行的任务可继续执行。重新打开工作台可查看最近的终端输出。关闭标签会结束对应的 Shell，退出应用会清理全部受管任务。
- **网络切换**。主进程统一管理重连。网络助手只清理自己创建的资源，DNS 恢复失败时会报告错误并重试。助手升级到 0.2.2，首次使用时 macOS 可能要求管理员授权。
- **Chat**。Codex 支持续接线程和读取历史消息。默认执行权限收紧，部分需额外授权的操作可能被拒绝。任务退出未得到确认时会保留工作目录。

[查看资源上限、压测记录与复测方法](docs/resource-lifecycle.zh-CN.md)

## 1.4.15 更新

- **网络切换**。连接时显示准备、切换和验证进度，可取消操作。订阅解析失败时保留当前线路，也可恢复上次成功配置。
- **多终端切换**。回到项目时优先选中最近使用且仍在运行的 Shell，也可在侧栏直接选择会话。时区或语言变化后，可继续使用原终端，或在同一目录新建独立的 CLI 会话。
- **本机 VPN**。无需开启 TitoraCode 网络增强，即可按 Shell 出口匹配新终端的时区和语言。[查看操作示例、界面截图与性能复测](docs/workspace-continuity.zh-CN.md)

### 使用本机 VPN

在 **设置 → 网络** 中选择 **同意并开启检测**。保持 TitoraCode 网络增强关闭，直接使用本机已有的网络。点击底部网络状态可查看 [系统和 Shell 出口示例](docs/network-detection.png)。自动匹配以 Shell 的出口时区为准，可手动指定 IANA 时区，也可单独开启语言匹配。只有新启动的进程会应用这些设置。网络增强开启期间暂停检测，优先使用线路的地区配置。

默认在启动、网络接口变化、唤醒和每隔 5 分钟向 [GeoJS](https://www.geojs.io/docs/v1/endpoints/geo/) 检测，检测失败后 30 秒重试。手动对比 IPv4、IPv6 和 Cloudflare 出口还会请求 Cloudflare。服务会看到相应的公网 IP。界面仅显示脱敏地址，检测结果仅保留在内存中。关闭检测即可恢复系统设置。

Shell 检测使用终端的基础环境，未执行个人启动脚本。VPN 按域名或应用分流时，实际访问 Claude、Codex 等服务的出口可能不同。自动模式下若无法确认时区，新终端沿用系统时区。

### 终端和文件

- 可以在标签页关闭终端。查看历史时，终端继续运行。应用运行期间重新加载工作台，会重新连接仍在运行的终端并恢复最近的输出。保存不完整的录像会在历史中标明。
- 大目录每次最多展示 500 项，可按需加载更多。文本文件分页预览，过长的行以纯文本显示。聊天记录默认从最近的消息打开，可向前加载。
- Apple Silicon 版改用 LZMA 压缩 DMG。安装后两个内置 CLI 都可直接运行。[体积实测与发布验收说明（英文）](docs/performance-and-validation.md)

## 本地开发

使用 Node.js 22.21.1 或兼容的 Node.js 22 版本。在 macOS 上安装 Xcode 命令行工具，在 Windows 上安装包含 C++ 工具的 Visual Studio Build Tools。

```sh
cd code
npm ci
npm run dev
```

运行 `npm test` 执行单元测试，运行 `npx tsc --noEmit` 检查类型，运行 `npm run build` 编译 Electron 主进程、预加载脚本和界面。在有桌面会话的 macOS 上，构建后运行以下命令，可检查网络切换、持续输出、打开历史及重新加载工作台时的终端状态。

```sh
npx playwright test tests/e2e/accountless.test.ts tests/e2e/output-recovery.test.ts
```

## 构建安装包

推送到 main、提交拉取请求或手动运行工作流时，GitHub Actions 会构建 Apple Silicon 的 DMG 和 Windows x64 的 NSIS 安装包。登录 GitHub 后可在成功运行的 Artifacts 下载，保留 14 天。CI 使用临时签名构建 macOS 测试包，Windows 测试包未签名。[查看构建记录](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

在本机制作签名 DMG 时，先安装 Rust 的 `aarch64-apple-darwin` 和 `x86_64-apple-darwin` 目标，在仓库根目录运行 `bash scripts/build-helper.sh`，再进入 `code/` 运行 `npm run dist:mac:local`。本地构建使用钥匙串中的 Developer ID，可通过 `CSC_NAME` 指定身份。Apple Silicon 构建会校验两套 CLI 的上游归档，并保留原始二进制和许可文件。

本地脚本跳过公证。分发前需将已签名的 DMG 提交 Apple 公证，通过后将票据附加到镜像，验证票据、签名和 Gatekeeper 评估结果，最后计算 DMG 的 SHA-256。

## 许可证

TitoraCode 自有源码使用 [MIT 许可证](LICENSE)。Codex 使用 [Apache-2.0](code/resources/licenses/codex/LICENSE)，其[版权声明](code/resources/licenses/codex/NOTICE)随 macOS 安装包提供。Claude Code、Electron、网络规则集和其他第三方组件遵循各自的许可。[Claude Code 官方条款](https://code.claude.com/docs/en/legal-and-compliance)
