# macOS 网络服务设计与验收

网络服务随正式版 DMG 一起安装，支持 macOS 13 或更高版本。普通浏览器使用 Titora Browser，CLI 授权使用 WebKit，代理要求见[网络策略与代理范围](network-scope.zh-CN.md)。默认只使用工作区范围，授权和接管各自需要用户操作。已通过独立身份验证启动链路，正式身份下的整机接管和恢复待验。

## 方案选择

| 方案 | 优点 | 本项目的取舍 |
| --- | --- | --- |
| 单独签名 PKG、系统目录安装 | 可用 root 文件所有权保护服务 | 服务和应用可能分别升级，需要安装与卸载脚本。已删除这条路径 |
| SMAppService 加固定 Unix socket | 能复用原有数据协议 | 还需维护公开 socket 的权限与生命周期，检查 UID 无法单独确认服务的签名身份 |
| SMAppService 加双向 XPC 校验和私有连接 | 同包更新，按需启动，不需要全局 socket 文件 | 采用。仅在建立连接时使用 XPC，随后复用现有 Rust 帧、心跳和断开清理 |
| 改为传递 TUN 设备描述符 | 有机会进一步减少特权代码 | 尚未证明当前内核能完成设备交接、双栈路由和 DNS 回收，本次不采用 |

Apple 说明了 [SMAppService 的可用范围](https://developer.apple.com/documentation/servicemanagement/smappservice)和 [LaunchDaemon 的包内目录与后台授权](https://developer.apple.com/documentation/servicemanagement/updating-helper-executables-from-earlier-versions-of-macos)。服务声明使用 BundleProgram 和 MachServices，不设 RunAtLoad 或 KeepAlive。应用的开机登录项单独管理。

## S1 到 S8

| 阶段 | 实现 | 验证边界 |
| --- | --- | --- |
| S1 注册原型 | 独立应用 Titora Network Check，独立服务标签，无网络操作 | macOS 26.2 / Apple Silicon 实测首次注册、管理员批准、按需启动、注销、再注册和空闲退出 |
| S2 信任边界 | [XPC 桥](../../code/helper/tunnel/src/bridge.m)限制 Developer ID、团队和双方标识。服务确认应用位置及控制台用户，双方匹配版本 | 同团队错误标识拒绝，旧版本拒绝，竞争请求立即返回忙 |
| S3 生命周期 | [注册与修复](../../code/src-tauri/src/network/service.rs)通过工作线程调用 ServiceManagement。注册、修复、注销与网络操作串行。服务注销回调最多等待 5 秒 | 注销完成前禁止重新注册。正在接管或上次清理无法确认时不允许直接注销。升级后应重新检查，故障时显式修复 |
| S4 网络 | [服务](../../code/helper/tunnel/src/main.rs)复用系统代理、TUN、临时 DNS、心跳和释放确认。宿主再次检查服务并验证出口 | 隔离服务通过系统模式互斥、恢复和异常测试。尚未在真实系统切换路由 |
| S5 界面 | [整台 Mac](../../code/src/renderer/views/settings/MacNetworkService.tsx)提供启用、批准指引、刷新、修复和注销。返回窗口重新检查，快捷入口只查询注册状态 | WebKit 和 Chrome 验证中英文布局与模拟注册、审批、注销流程 |
| S6 分发 | [签名脚本](../../scripts/build-tauri-release.sh)按内核、服务、App、DMG 的顺序签名。预览标识不包含特权服务 | 正式标识的 DMG 单独公证、装订与验证。开发预览不能验证正式服务 |
| S7 故障与资源 | [启动代码](../../code/helper/tunnel/src/activation.rs)只保留一个所有者，10 秒无连接退出。握手 2 秒，租约心跳过期 25 秒 | 用真实 launchd 验证空闲退出，未测量开启 TUN 后的峰值资源。隔离测试机验收清单见下文 |
| S8 清理与发布 | 删除旧 plist、安装脚本、卸载脚本和公开 socket 代码。检测旧 plist 时阻止接管，不迁移或自动删除系统文件 | 旧路径已清理。1.4.20 将整机能力标为实验功能，默认关闭，正式支持仍需隔离验收 |

## 关键故障处理

- 在本机首次查询返回 NotFound。先确认签名和包内文件完整，再允许注册。注册调用曾同时返回错误和 RequiresApproval，以系统实际状态显示待批准。Enabled 只表示已获授权，还需握手和健康检查。
- 双向签名要求使用 [XPC 的对端代码签名约束](https://developer.apple.com/documentation/xpc/xpc_connection_set_peer_code_signing_requirement%28_%3A_%3A%29)。仅交接私有描述符。服务不接收任意命令、路径、订阅或 DNS 文档。
- 拖入 Applications 的文件可能归普通用户所有。打包时将已签名内核的 SHA-256 固定进服务。启动 TUN 时先复制到 root 私有目录，拒绝符号链接、非普通文件、空文件和超过 128 MiB 的文件，流式校验摘要并检查副本签名。只执行验证后的副本，启动后移除副本。系统代理和健康检查无需复制内核。
- 用户切换、客户端断开、租约超时或内核故障都应走释放逻辑。强杀、断电时不能依赖 Rust 析构，仍须检查临时 DNS、进程组和运行目录残留。手工恢复前先退出应用并检查当前系统网络的归属，不覆盖后来设置的代理或 DNS。
- 服务状态和网络状态互相独立。升级前停止整机接管、退出并整体替换应用。升级后检测新版本，必要时使用重新注册。卸载前先停止接管、注销服务，再删除应用。[异步注销](https://developer.apple.com/documentation/servicemanagement/smappservice/unregister%28completionhandler%3A%29)完成后才继续注册。

## 1.4.20 发布前审查

- 系统代理和 TUN 都先查有效代理、各服务的临时代理及四条代表性路由。HTTP、HTTPS、SOCKS、PAC、自动发现或已知隧道接口冲突时拒绝接管。只读检查发现的冲突不触发停用其他应用。两条 IPv6 查询只接受明确的无路由结果或可识别接口，超时、损坏输出和未知错误一律拒绝。
- 路由抽样不能发现所有企业 VPN、分流隧道或仅监听本地端口的程序。外部软件也可能在检查后改变设置。必须保持现有连接时，请保留应用内代理模式。
- 启动前取消不发送请求，启动中取消发送停止指令并等待最终回执。服务在复制内核后、启动中和临时 DNS 设置前后复查所有者及连接。已确认释放的异常终止允许重试，清理未确认时禁止再次接管、注销和修复。系统代理释放时同时回读全局和服务两层状态。
- 一次本地 UDP 回环测试在 5 秒内未完成，未能精确定位当时的丢包点。混合监听现在预留同一端口的 TCP 和 UDP，交给 Mihomo 前释放。两者之间仍有端口竞用窗口。测试在总时限内允许 UDP 就绪延迟，仍需收到双向数据并验证旧连接回收。
- 验证范围覆盖模拟节点、回环 UDP、网络操作取消、并发租约、错误帧、无响应、内核崩溃、拒绝错误签名身份、版本不一致、系统代理冲突及清理不确定。实际 Clash Verge 保持运行，未在本机启用整机代理。

## 发布包记录

2026-12-21 在 macOS 26.2 验证 `TitoraCode-stable-1.4.20-arm64.dmg`，装订后大小为 31,106,752 字节，SHA-256 为 `9eb3c6ba93c0d4fd9e90cbda034e653d228d5ad0cc70cd5cd66154b950e004f9`。Apple 公证已接受，装订验证、磁盘映像验证、Gatekeeper 对 DMG 和挂载后应用的评估均通过。服务与 plist 和构建输出逐字节一致，映像中不含 PKG。[GitHub Release 与校验文件](https://github.com/grant-ge/TitoraCode/releases/tag/macos-v1.4.20)。

前端 142 项、宿主单元测试 88 项、独立启动测试 1 项、服务 13 项通过。宿主按默认配置跳过 3 项依赖外部发布渠道的在线测试。已验证打包后的 Mihomo 在应用断开和内核崩溃时清理。以上结果不代表真实整机接管已通过。

## 复现与整机功能验收

在 code 目录执行 `npm run tauri:check:tunnel` 测试协议与服务，`npm run tauri:smoke:network` 使用隔离服务。配置 Developer ID Application 后，`bash tests/bench/service-xpc.sh` 使用临时签名包验证 XPC，无需注册服务。正式构建也执行该测试。

`bash tests/bench/service-probe.sh` 只构建独立测试 App。经 Apple 公证、装订和验签后，在测试机上将其放入 /Applications。执行包内 Contents/MacOS/check，参数依次使用 register、status 和 ping。待批准时由管理员确认对应的测试项。检查 `launchctl print system/com.titora.code.smcheck.network`，等待 12 秒后检查退出码并再次 ping。最后执行 unregister，确认 status 为 0 且 launchctl 已找不到服务，移走测试 App。测试程序不会调用系统代理或 TUN。

本轮独立测试中，第一次请求启动 root 进程，空闲后退出码为 0，第二次请求启动不同 PID，runs 增至 2。复测使用生产服务共用的 Rust 启动代码和 XPC 桥。只验证了独立测试标识，未替换本机已安装的 TitoraCode。

整机代理结束实验阶段前，需在可恢复的隔离 Mac 上使用已发布的 DMG，按[网络范围验收清单](network-scope.zh-CN.md#验收记录和发布边界)记录安装前、接管中、释放后的系统代理、DNS、路由和进程快照。至少覆盖正式标识注册与撤销、跨版本替换、系统代理与 TUN、睡眠、切网、不同用户、强杀应用或服务及重启。任一项出现残留、未授权接管或不能确认恢复，不得将整机功能标为稳定。


在同一网络环境下可用只读脚本辅助比较。首次在 code 目录执行 `python3 tests/bench/service-state.py --record /tmp/titora-before.json`，释放后执行 `python3 tests/bench/service-state.py /tmp/titora-before.json`。它只保存摘要和路由不可达标记，不修改网络、不发起外部连接。已验证无改动时一致，注入模拟差异后返回非零状态。本机的 IPv6 查询还出现了命令成功但标准错误报告无路由的情况，脚本单独记录这种状态。切网或 DNS 自然变化也会造成差异，需要人工确认。脚本不能判断实际流量出口、清理归属或代替进程检查。
