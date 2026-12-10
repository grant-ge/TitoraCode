# TitoraCode

[English](README.md) · **简体中文**

[![Build TitoraCode](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml/badge.svg)](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

TitoraCode 是一个可直接打开本地项目的桌面终端工作台，支持 Claude Code 和 Codex。打开工作台无需注册，使用模型服务时由相应的 CLI 完成认证。

## 下载安装包

**v1.4.13 预发布版** · [macOS · Apple Silicon (.dmg)](https://github.com/grant-ge/TitoraCode/releases/download/v1.4.13/TitoraCode-1.4.13-macOS-arm64.dmg) · [Windows · x64 (.exe)](https://github.com/grant-ge/TitoraCode/releases/download/v1.4.13/TitoraCode-1.4.13-Windows-x64.exe)

macOS 版使用临时签名，未经 Apple 公证。Windows 版未签名。[发布说明和校验文件](https://github.com/grant-ge/TitoraCode/releases/tag/v1.4.13)

## 使用

- 打开项目目录后，可以创建多个终端，切换会话和查看历史。
- 默认使用系统网络。在设置中填写自有线路和地区后，可以保存到本机并启用。已有终端会显示旧环境提示，新终端会应用新的网络、语言和时区。
- macOS 公开构建内置 Codex。Claude Code 可通过应用的 CLI 安装入口获取。Windows 版按需下载 CLI。CLI 版本和开发工具下载使用应用已有的镜像服务。
- 本项目使用独立的应用标识和用户数据目录。可在 TitoraCode 中重新打开已有项目并设置线路。

## 本地开发

使用 Node.js 22.21.1 或兼容的 Node.js 22 版本。在 macOS 上安装 Xcode 命令行工具，在 Windows 上安装包含 C++ 工具的 Visual Studio Build Tools。

```sh
cd code
npm ci
npm run dev
```

运行 `npm test` 执行单元测试，运行 `npx tsc --noEmit` 检查类型，运行 `npm run build` 编译 Electron 主进程、预加载脚本和界面。在 macOS 上可用 `npx playwright test tests/e2e/accountless.test.ts` 验证终端切换网络的流程。

## 构建安装包

推送到 main、提交拉取请求或手动运行工作流时，GitHub Actions 会构建 Apple Silicon 的 DMG 和 Windows x64 的 NSIS 安装包。登录 GitHub 后可在成功运行的 Artifacts 下载，保留 14 天。CI 使用临时签名构建 macOS 测试包，Windows 测试包未签名。[查看构建记录](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

在本机制作签名 DMG 时，先安装 Rust 的 `aarch64-apple-darwin` 和 `x86_64-apple-darwin` 目标，在仓库根目录运行 `bash scripts/build-helper.sh`，再进入 `code/` 运行 `npm run dist:mac:local`。本地构建使用钥匙串中的 Developer ID，可通过 `CSC_NAME` 指定身份。公开打包时设置 `TITORACODE_PUBLIC_BUILD=1`；个人本地构建默认同时下载 Codex 和 Claude Code 并校验归档。

## 许可证

TitoraCode 自有源码使用 [MIT 许可证](LICENSE)。Codex 使用 [Apache-2.0](code/resources/licenses/codex/LICENSE)，其[版权声明](code/resources/licenses/codex/NOTICE)随 macOS 安装包提供。Claude Code、Electron、网络规则集和其他第三方组件遵循各自的许可。[Claude Code 官方条款](https://code.claude.com/docs/en/legal-and-compliance)
