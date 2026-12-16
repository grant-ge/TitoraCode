# TitoraCode 1.4.16 资源生命周期与稳定性验收

> 历史记录。文中旧实现与命令已退役，现行流程见[开发说明](../../README.zh-CN.md)。

以下性能数据来自本地开发构建。1.4.16 的安装包验证结果单独记录在[版本验收文档](performance-and-validation.md)。

## 五阶段改造

| 阶段 | 实现与边界 | 重点回归 |
| --- | --- | --- |
| 1 网络归属与故障恢复 | 助手 0.2.2 使用系统提供的连接方 PID 和每次启动生成的随机标识。启动、停止、DNS 操作、子进程退出和看门狗共用串行锁。旧 PID 文件、重叠网段、路由和第三方虚拟接口只用于诊断。 | 真实本地 Unix socket 校验对端，过期请求被拒，DNS 未确认恢复时保留错误并可重试。 |
| 2 进程和窗口 | 终端按实际退出回调结束统计和录像。Chat 在 Unix 使用独立进程组，Windows 请求终止进程树。删除和发送互斥，取消超时保留工作区。工具栏与内容页面显式关闭。 | 忽略 HUP 和 TERM、后代持有管道、并发删除、关闭工作台后持续大输出、重新激活和两种浏览器关闭路径。 |
| 3 内存与磁盘 | 日志从末尾异步读取，录像索引合并写入，统计和 Chat 写入排队。图片使用独占创建和随机文件名。 | 稀疏日志从 1 到 256 MiB，三张图片并发写入，24 个录像并发结束后重新读盘校验。 |
| 4 模块边界 | 主进程 `NetworkHealth` 管理健康检查、重试和取消。`terminal-ipc.ts` 负责终端会话和 IPC 注销，`shared/terminal.ts` 定义共享类型，`launch-environment.ts` 为 PTY 和 Chat 提供统一的配置目录与 PATH。 | 路由换代时丢弃旧探测结果，自动重连未恢复前不循环重连，刷新界面不重置策略。 |
| 5 引擎与可观测性 | 引擎适配器处理参数、续接、事件、历史和会话字段。`window.api.diagnostics.resources()` 按需返回主进程与界面计数，无常驻采样和上传。 | Claude 旧会话、Codex JSON 事件和原生历史样本、旧线程字段、权限参数及多轮真实 PTY 回归。 |

## 使用行为

- macOS 关闭工作台后保留运行中的 Shell 和 Chat，无论内置浏览器是否打开。后台每个 Shell 保留最后 32,768 个 UTF-16 单元，超出时标注截断。重新激活恢复工作台。关闭终端标签会终止对应 Shell，退出应用会关闭全部受管任务。终端光标在停止交互 4 秒后暂停闪烁。
- 正常停止和内部重启都会释放助手安装的 DNS 项。若无法确认已移除，停止返回错误，保留恢复责任。助手退出监视、看门狗和重启恢复只处理专用动态存储键。手动授权路径使用独立启动标识和对应的系统键。助手升级可能触发一次 macOS 管理员授权。
- 网络进程每 30 秒检查一次，连通性按 60 秒检查、失败后 15 秒复查。macOS 保留既有自动探测限制，进程运行不代表实际出口已经测得。界面只展示已测得的 IP。
- Chat 移除了默认绕过审批的参数。Claude 使用 `dontAsk` 和已有工具许可列表，Codex 使用 `workspace-write`。模型需要交互授权的操作可能被拒。Codex 从应用自己的 `CODEX_HOME` 读取登录状态，使用 `codexThreadId` 续接，兼容老记录的 `claudeSessionId`。原生历史按线程时间附近的日期目录查找，恢复用户和助手文本。
- 单次日志尾读最多 256 KiB，统计按每个文件最近 2 MiB 和七天保留窗口处理，大流量下可能不足七天。录像按会话 10 MiB、待写 512 KiB、总量 500 MiB 管理。临时粘贴图片最多 50 MiB 每张、合计 256 MiB，启动和下次写入时清理七天前的图片。超过预算拒绝新写入。URL 去重每终端最多 128 项。非活跃聊天最多缓存 8 个，按序列化字符估算 8 MiB，保留当前和发送中的对话。

## macOS 原生 PTY

多轮验证曾在约 250 次终端创建后出现 `posix_spawnp failed`。独立 Node 进程顺序启动 16 个 `/usr/bin/true`，原始依赖的 `/dev/fd` 计数从 12 到 61，打补丁后从 12 到 13。应用层会话数归零仍需检查原生描述符。

`code/build/node-pty-darwin.patch` 修复了 node-pty 1.1.0 的 macOS 父进程临时描述符、从端与退出监视 kqueue 回收。`npm ci` 自动调用 `build/rebuild-pty.cjs`，使用本地编译工具链重建 Node-API 模块。若安装时用了 `--ignore-scripts`，macOS 需执行 `npm run postinstall`。已有依赖的开发目录也要执行一次。升级 node-pty 时先核对上游实现，更新或移除补丁和版本检查，再跑描述符回归。不要直接用未修补的预编译模块打包。

## 本地结果与复测

- TypeScript 类型检查、应用构建、232 项 Vitest、15 项 Rust 测试、8 项 Playwright 桌面用例通过。助手已编译为 arm64 和 x86_64 通用二进制。
- 70 秒连续负载完成 29 轮，共 1,450 次 PTY 创建与关闭、580 次本地内置浏览器开关、580 次模拟网络启停。每轮结束 PTY、输出通道、统计、录像、浏览器、Chat 计数均为零，工作台页面数为 1。主进程描述符 84–87。主进程 RSS 第一轮约 161 MiB，最后一轮约 186 MiB，有波动，不能据此判断长期内存趋势。该负载不包含真实模型调用。
- 最终双终端采样跳过两次预热后统计 30 次。点击到下一帧标签选中 P95 为 9.2 ms，PTY 写入算术命令到 xterm 显示结果 P95 为 17.2 ms。空闲 6 秒后按 3 秒间隔读取 Electron 进程 CPU 占比加总，约为 0.105%、0.066%、0.075%。资源回归用例关闭应用耗时 182 ms。不同设备、刷新率和 Shell 配置会改变这些数字。

从仓库根目录运行以下检查。

```sh
bash scripts/build-helper.sh
cd code
npm run postinstall
npx tsc --noEmit
npm test
cargo test --locked --manifest-path helper/Cargo.toml
npm run build
npm run test:e2e -- accountless.test.ts output-recovery.test.ts resource-lifecycle.test.ts --workers=1
```

需要持续负载时，在 `code/` 下运行 `TITORA_SOAK_SECONDS=70 npm run test:e2e -- resource-lifecycle.test.ts --workers=1`。设为 `86400` 可在专用测试机运行 24 小时，测试会反复创建真实窗口与本地 Shell。记录各轮描述符、RSS、堆大小、退出时间和任务归零情况。压力测试使用隔离的用户目录、回环 HTTP 页面及模拟网络。

## 安装包与跨平台验证

- macOS 26.2 上的 Apple Silicon 签名包已通过 Apple 公证。票据、镜像和应用签名校验均通过。Gatekeeper 接受镜像和从只读挂载点复制出的应用。[安装包大小与 SHA-256](performance-and-validation.md#1416-local-release-verification) 对应本地最终文件。
- 新配置可直接运行 Claude Code 2.1.337 和 Codex 0.175.0。复制出的应用连续开关 50 次真实终端后，主进程文件描述符从 74 回到 74，受管进程、输出通道、统计和录像计数归零。等待历史页搜索框获得焦点后，连续三轮 Bash 各输出 4 万行，重载均保留会话并正常执行下一条命令。
- 1.4.16 的应用代码对应 [98b55cb](https://github.com/grant-ge/TitoraCode/commit/98b55cbe586190ebb171a01fead4b25a50c4e963)。后续 [b483729](https://github.com/grant-ge/TitoraCode/commit/b483729e191ac896d3a2a3d881e5ab5880c4dd00) 仅调整测试，在 Windows 统一临时路径的长短文件名，在 macOS 等待历史页搜索框获取焦点。调整后的 [macOS arm64 和 Windows x64 构建](https://github.com/grant-ge/TitoraCode/actions/runs/49080809240) 均通过。CI 产物仅供测试。
- 快速切换仍有一个待复核的边界。首次 CI 在重载后观察到 Bash 收到 `cho`，预期输入为 `echo`。本地签名应用在历史页刚出现就自动发送 Esc 时，有一次页面未关闭，随后三轮均成功。已确认焦点的测试覆盖稳定进入历史页后的恢复流程，尚不能排除切换瞬间的按键竞争。

## 发布前仍需验证

本轮没有执行 24 小时持续测试、Windows 真机测试、真实模型账号端到端测试或真实系统 VPN 和 DNS 切换。需要在专用 macOS 设备覆盖旧助手升级、真实手动授权、助手与应用异常退出、双 VPN 共存及睡眠唤醒。强制杀死助手后遗留的进程缺少可验证的父子句柄时，不会凭 PID 文件自动结束。测试期间没有修改当前电脑的 VPN 或 DNS，也没有发布安装包。
