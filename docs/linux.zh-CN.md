# TitoraCode Linux 桌面版

[1.4.34 更新说明](releases/1.4.34.zh-CN.md) · [查看 CLI 来源、新建浏览器窗口与独立实例](reviews/browser-and-cli.zh-CN.md)

适用于 Ubuntu 和 Debian 的 Intel、AMD 64 位电脑。运行 `dpkg --print-architecture`，输出应为 `amd64`。启动菜单中的名称是 **TitoraCode**。

## 安装或升级

**1.4.34 正式版**　[下载 DEB](https://github.com/grant-ge/TitoraCode/releases/download/linux-v1.4.34/TitoraCode-1.4.34-linux-amd64.deb) · [下载 SHA256SUMS.txt](https://github.com/grant-ge/TitoraCode/releases/download/linux-v1.4.34/SHA256SUMS.txt) · [发布说明](https://github.com/grant-ge/TitoraCode/releases/tag/linux-v1.4.34)

保存任务，关闭系统代理或全机 TUN，退出工作台和浏览器。无需先卸载旧版。将这两个文件放在同一个空目录，在该目录打开终端执行以下命令。Ubuntu App Center 无法打开本地安装包时，也可以使用此方法。

```sh
sha256sum -c SHA256SUMS.txt &&
  sudo apt update &&
  sudo apt install ./TitoraCode-1.4.34-linux-amd64.deb
```

如果校验失败，检查是否下载了同一版本的 Linux 校验文件，文件名是否被浏览器自动改动。macOS 版的校验文件也叫 `SHA256SUMS.txt`，请分开存放。

从 1.4.26 或更早版本升级时，APT 会提示用 `titora-code` 替换 `titora-code-preview`。请核对移除清单。安装后运行 `dpkg-query -W titora-code` 核对版本，再以普通用户从应用菜单启动 **TitoraCode** 或 **Titora Browser**。原来的用户数据目录和密钥环条目会保留。

<details>
<summary>从共享目录或 GitHub Actions 安装</summary>

- 在共享目录中收到正式版的两个文件后，先进入该目录，再执行上方命令。
- 测试包来自 [Linux 构建记录](https://github.com/grant-ge/TitoraCode/actions?query=branch%3Apreview%2Flinux-amd64) 中的 `TitoraCode-Linux-amd64`。解压到空目录，使用压缩包内的校验文件和原始文件名。以 1.4.34 为例，执行 `sha256sum -c SHA256SUMS.txt && sudo apt install ./TitoraCode_1.4.34_amd64.deb`。
- 如需从源码构建，请参照 [Linux 工作流](../.github/workflows/linux.yml) 的构建依赖，在 `code/` 目录运行 `npm ci` 和 `npm run pack`。

</details>

## 使用本机的 Codex 和 Claude Code

DEB 不含 Codex 或 Claude Code。已有安装可直接使用，首次使用请先安装所需的 CLI。1.4.32 起，独立 Chat 的新请求自动跟随应用代理，原来的单独开关已移除。

1. 以安装 CLI 的同一桌面用户启动 TitoraCode，打开「设置 → CLI 工具」。工作台从系统 PATH、常用用户目录和 nvm、fnm 等 Node.js 安装位置查找工具。不会执行 shell 启动脚本来查找命令。
2. 找不到程序时，在平时使用的终端运行 `command -v codex` 或 `command -v claude`。点「选择本机程序」选择对应的可执行文件。在 GNOME 文件选择器可按 Ctrl+L 输入绝对路径。选择时会执行 `--version`，请只选可信的安装。保存后如果该文件被删除，重新选择或点击「恢复自动查找」。
3. 点击「检测登录与环境」。工作台调用 `codex login status` 或 `claude auth status --json`，显示 CLI 报告的登录状态和当前配置的代理、时区。检测不会发送模型请求，也不验证账号额度或网络可用性。旧版本不支持状态命令时，可能显示「无法确认登录状态」。
4. 在项目中点击底部的 Codex 或 Claude Code 启动新会话。工作台沿用当前用户配置，包括启动工作台时可见的 `CODEX_HOME` 和 `CLAUDE_CONFIG_DIR`。只在某个 shell 中导出的变量可能无法从桌面菜单继承。手动指定的程序用于工作台启动的 CLI 和独立 Chat，普通 shell 中手动输入的命令仍由 shell 解析。

底栏显示新会话使用的 CLI 来源，悬停可查看路径。已打开的 CLI 标签记录启动时使用的来源。普通 Shell 中手动启动的命令不显示来源。

![CLI 工具中的本机路径、登录状态和出口时区示例，数据来自本地测试](reviews/linux-cli-tools.zh-CN.png)

新 CLI 会话和独立 Chat 的每次新请求都跟随应用网络。若需跟随出口时区，先在「CLI 工具 → 语言与时区」选择「根据出口识别」并应用。工作台通过子进程的 `TZ` 传递时区，系统时钟不变。出口时区无法验证时沿用系统设置。

连接或断开应用代理、切换地区后，运行中的进程可能仍保留旧的环境变量。出现提示时，可以保留原任务、新建会话，或在新标签中打开 CLI 自带的历史选择器（`codex resume` 或 `claude --resume`）。请核对历史记录后选择要继续的会话。记录是否可用取决于 CLI 版本、项目和账号。避免在两个标签同时编辑同一项目。

## 项目与中文输入

单击子目录展开或收起，双击在目录中新建会话。点击项目行的 × 并确认会停止列出的终端任务。文件和历史记录会保留。

如遇到中文选词后重复输入，升级至 1.4.34，再参照[中文输入测试步骤](reviews/ubuntu-workspace.zh-CN.md)验证。反馈时请说明输入法名称、桌面环境和复现步骤，无需提供终端中的真实命令。

## 连接与切换

在「设置 → 网络 → 订阅与节点」填写固定代理地址，或导入 Clash 订阅。选择节点，点「保存并连接」，等右上角显示出口延时。保存配置需要可用的桌面密钥环。Claude Code 和 Codex 需单独安装和登录。

右上角的毫秒数来自最近一次成功的出口检测。点击延时旁的「检测」可直接验证当前连接，窄窗口显示波形图标。点网络状态可查看出口 IP、时区和节点。未验证出口时不显示旧数值。窗口变窄会先收起浏览器文字和分流标签，保留延时与浏览器图标。

![右上角的出口延时、浏览器入口及 Linux 网络面板，使用模拟线路](reviews/linux-network-1.4.32.zh-CN.png)

点击「线路节点」展开搜索、测速和优选。可以同时更改节点与分流模式，点击「应用更改」后一起验证。验证失败时检查当前生效的线路和错误提示。点「管理网络」进入订阅编辑，其他选项都放在「设置 → 网络」中。Ctrl+K 可以搜索「打开浏览器」「切换节点」「管理网络」。

| 模式 | 覆盖范围 | 权限与限制 |
| --- | --- | --- |
| 应用代理 | 内置浏览器、读取代理变量的新终端、独立 Chat 的新请求 | 无需管理员授权。切换后建议新建终端以应用地区设置。 |
| 系统代理 | 遵循 GNOME HTTP 和 HTTPS 代理设置的应用 | 修改当前用户的桌面设置。本机其他程序也可访问临时回环代理端口。已有手动代理或 PAC 时会拒绝接管。 |
| 全机 TUN | 通过虚拟网卡转发公网 IPv4、IPv6 流量，包括忽略系统代理的应用 | 每次通过系统授权窗口启动。保留常用私有网段直连，UDP 能力取决于节点。不要与其他 VPN 同时使用。 |

点击右上角网络状态，或打开「设置 → 网络 → 连接概览」。选择代理范围并应用。选择「仅应用」可关闭系统代理或 TUN，保留应用代理。在两种系统范围之间切换会先结束原模式。若新模式授权或启动失败，请核对顶栏中的实际范围，重新应用所需模式。断开节点或退出应用会结束本次接管。TUN 可能中断现有连接，首次使用应在本机桌面操作，避免仅依靠远程连接管理电脑。

TUN 使用随包安装的 `/usr/lib/titora-code/route`，通过 pkexec 按需运行。它只接收本机网关端口和临时令牌。订阅文件和节点配置由普通用户的 Mihomo 进程解析。隧道内的 DNS 请求使用 223.5.5.5 和 1.1.1.1 的 DNS over HTTPS 服务。此模式不保证覆盖局域网解析器或应用自带的 DNS。若系统提示清理未确认，请检查桌面代理设置和路由，勿重复开启。切勿用 sudo 运行整个工作台。

### 重启后开启系统代理时提示冲突

1.4.27 在修改 GNOME 设置前保存原始代理模式、HTTP 和 HTTPS 主机及端口。重启工作台或再次开启系统代理时，如果没有其他实例占用，配置仍与记录匹配且旧端口已停止监听，工作台会恢复原来的设置。恢复操作不会自动开启代理。

旧版没有保存恢复记录。如果 HTTP 和 HTTPS 都指向同一个已停止监听的回环端口，请核对提示中的端口。仅在确认该设置由旧版 TitoraCode 留下时，点击「停用旧端口并开启系统代理」并确认。也可以退出旧版，在 Ubuntu「设置 → 网络 → 网络代理」中关闭遗留的手动代理。其他代理、自动配置脚本或正在运行的端口需要先查明用途。

## 国内直连，其他公网请求走节点

1. 连接节点，点右上角网络状态。在「分流模式」选「按规则」。
2. 在同一面板选择「全机 TUN」，点击「应用并授权」。只让遵循 GNOME 设置的程序分流时选择「系统代理」并应用。
3. 验证成功后，在右上角核对当前范围和分流模式。出口 IP 显示节点验证结果，不能用来判断某个国内站点是否直连。规则会保存，退出后重新接管整机网络仍需授权。

两种方式都将请求交给本机规则引擎。按规则时，命中国内域名列表或已知国内 IP 的请求默认直连，未命中的公网请求走节点。域名列表无法覆盖所有网站，只有域名时不会为匹配 IP 规则额外发起 DNS 查询。可每行添加一条规则，例如 `direct *.example.cn` 或 `proxy *.example.org`。仅能看到 IP 的连接需要匹配 IP 或网段。

如果国内网站也走了节点，先看右上角网络面板是否选择「全局代理」。再检查「设置 → 网络 → 分流规则」中的自定义规则，其中的 `reject` 优先，其余按行匹配。没有自定义规则时，两种模式的默认去向如下。

| 目的地 | 按规则 | 全局 |
| --- | --- | --- |
| 命中国内域名或国内 IP 列表的公网请求 | 直连 | 节点 |
| 其他公网请求 | 节点 | 节点 |
| 常用局域网私有地址 | 直连 | 直连 |

## 浏览器

安装一个 DEB 后，应用菜单中会有 **TitoraCode** 和 **Titora Browser** 两个入口。可单独打开浏览器，或在工作台点右上角的浏览器图标。重复点击会请求桌面恢复窗口并保留当前标签页。窗口管理器仍决定是否切换工作区或授予焦点。

- **标签与网页工具**　悬停可看完整标题，右侧下拉按钮列出所有标签页。Ctrl+Tab 和 Ctrl+Shift+Tab 前后切换。在地址栏右侧的「网页工具」查看诊断或用其他浏览器打开完整网址。详见[图解及使用范围](reviews/ubuntu-workspace.zh-CN.md)。
- **多窗口**　Shift 点击右上角的浏览器按钮，或在浏览器中按 Ctrl+N。同一实例共用一个网站数据目录。桌面传来的链接在默认实例中打开。
- **独立实例**　点「设置 → 浏览器 → 新建独立实例」，分别选择节点和地区。命名实例单独保存登录信息，默认实例的节点切换不会关闭它们。
- **设置默认浏览器**　在「设置 → 浏览器」点击「设为默认浏览器」。它只关联当前用户的 HTTP 和 HTTPS 网址。也可在 Ubuntu「设置 → 默认应用」中选择或更换浏览器。安装和升级程序不会主动修改默认应用。
- **打开链接**　外部应用遵循系统默认浏览器时，网址会在已有窗口的新标签中打开。支持 Ctrl+L 输入网址、Ctrl+T 新建、Ctrl+W 关闭。标签页不设固定数量上限。打开的网页越多，可能占用的内存也越多。拒绝本地文件、脚本协议和含账号密码的网址。
- **选择网络**　已连接时共享当前应用代理、分流和生效的时区。独立启动时，若有保存的代理配置但尚未连接，会询问是否连接或使用系统网络。连接失败会提示重试，不会自动改用直连。独立启动不会开启系统代理或 TUN。
- **退出和数据**　单独使用时，关闭默认实例最后一个窗口会退出浏览器和后台宿主。工作台已打开时，关闭浏览器不影响终端。退出工作台会关闭浏览器。切换节点可能需要关闭旧窗口，请先保存网页中的工作。WebKitGTK 进程保存网站数据，禁用文件下载，不接入工作台原生接口。首页使用 GeoJS 检测出口 IP 与估计时区。

遇到网页无法接管时，可运行以下只读命令。两个协议的默认程序均应为 `titora-browser.desktop`。

```sh
gio mime x-scheme-handler/http
gio mime x-scheme-handler/https
```

### 浏览器时区跟随节点

打开「设置 → 网络 → 语言与时区」，选择「根据出口识别」，应用更改后重新打开所有内置浏览器窗口和需要新时区的终端。默认的「跟随系统」会保留电脑时区。此设置不会更改 Ubuntu 的系统时区。

根据出口识别时，连接和复测会通过代理查询 GeoJS。只有查询 IP 与已验证的出口一致才会应用识别结果。1.4.27 支持系统 tzdata 的 zone.tab 中列出的时区。遇到预设地区以外的时区时，保留系统语言。查询失败或出口不匹配时，可手动选择地区。首页的「当前时区」来自网页环境，「出口 IP 时区」是本次 GeoJS 查询的估计值。

### Ubuntu 26.04 提示「无法打开内置浏览器」

1.4.25 可能先加载 GDK 4，随后 GTK 3 因版本冲突而无法启动。1.4.26 会在导入图形组件前指定 GDK 3。升级后完全退出并重启工作台即可使用新版本，无需卸载 GTK 4。

如果升级后仍然失败，请根据提示检查以下项目。

- **组件加载失败**　运行 `dpkg-query -W python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1` 检查依赖。缺失时可运行 `sudo apt install python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1`。
- **无法连接显示器**　从已登录的图形桌面启动工作台。
- **数据目录不可写**　检查当前用户对应用数据目录下 `browser-webkit-v1` 的写入权限。请保留该目录中的登录状态和网站数据。

## 跨平台打包与功能差异

为同一个版本制作多个安装包时，使用同一个 Git 提交，记录各平台的构建与验证结果。旧的 Linux 分支不会自动获得其他分支后续增加的功能。

在 `code/` 目录运行 `npm run test:features` 可检查三种宿主的前端接口和打包配置。Tauri 构建前会自动执行这项检查。新增或移除接口时，同步维护 [功能测试](../code/tests/unit/desktop-features.test.ts)、[平台差异](../code/build/desktop-targets.json) 和对应平台的实际操作测试。单独通过接口检查不能证明原生实现可用。

| 功能 | macOS arm64 | Linux amd64 | Windows x64 |
| --- | --- | --- | --- |
| 终端、Chat、历史、文件预览 | 共用接口 | 共用接口 | 共用接口，PowerShell 终端 |
| 本机 CLI 查找、手动选路径和状态检测 | 支持 | 支持 | 本机程序和标准 npm 入口 |
| 订阅、节点切换、应用代理 | 支持 | 支持 | Mihomo |
| 系统代理和全机 TUN | 需安装网络服务 | GNOME 和按需授权 | Windows 代理与 UAC，TUN 待实机验收 |
| 内置浏览器 | 正式版 Molio，预览版 WebKit | WebKitGTK，禁用下载 | WebView2，禁用下载 |
| 多窗口、独立浏览器实例 | 正式版支持 | 支持 | 支持 |
| 固定代理端口、凭据导出、局域网共享 | 支持 | 未开放 | 未开放 |
| 应用内更新、CLI 安装与版本管理、一键登录 | 支持 | 通过系统或 CLI 操作 | 通过系统或 CLI 操作 |
| 桌面常驻与登录时启动 | 支持 | 未接入 | 未接入 |

[Windows 安装与验收](windows.zh-CN.md)单独记录了测试范围和待实机验证的项目。

GitHub Actions 中的 `Linux-amd64-under-test` 是中间包。仅在网络测试、安装启动与 TUN 验证通过后才会生成 `TitoraCode-Linux-amd64`。

## 版本变化

| 版本 | Linux 版变化 |
| --- | --- |
| [1.4.34 正式发布包](https://github.com/grant-ge/TitoraCode/releases/tag/linux-v1.4.34) | 修复中文选词重复、部分 QUIC 节点全机 TUN 启动失败和内嵌页面加载问题。新增项目关闭、双击目录新建会话、顶部检测和浏览器网页工具。 |
| [1.4.33 正式发布包](https://github.com/grant-ge/TitoraCode/releases/tag/linux-v1.4.33) | 浏览器支持多窗口、独立网站数据和实例专用线路。底栏、终端标签和 Chat 显示 CLI 来源。 |
| [1.4.32 正式发布包](https://github.com/grant-ge/TitoraCode/releases/tag/linux-v1.4.32) | 「AI 工具」可查找或手动选择本机 CLI，检查登录状态和会话环境。独立 Chat 跟随应用代理。切换地区后可在新标签中选择历史会话。 |
| [1.4.31 正式发布包](https://github.com/grant-ge/TitoraCode/releases/tag/linux-v1.4.31) | 右上角常显出口延时，旁边可一键打开浏览器。网络面板可同时选择节点、范围和分流模式。「代理策略」并入「网络」。 |
| 1.4.30 | 取消 Linux 浏览器的六标签页上限。新建标签和外部链接都可继续打开。 |
| 1.4.29 | 新增 Titora Browser 启动入口、默认网页浏览器设置和外部网址接收。工作台和浏览器共用一个网络服务。 |
| 1.4.28 | 恢复已最小化的浏览器，传递桌面激活凭证。重复点击工作台浏览器图标保留当前标签。 |
| 1.4.27 | Ubuntu 应用名改为 TitoraCode。新增重启后的 GNOME 代理恢复，出口时区识别支持 Linux 时区库。 |
| 1.4.26 预览版 | 修复 Ubuntu 26.04 同时安装 GTK 3 和 GTK 4 时浏览器无法启动的问题。网络菜单显示当前分流策略，浏览器启动失败时区分组件、显示会话和目录权限问题。 |
| 1.4.25 预览版 | 增加独立 WebKitGTK 浏览器、GNOME 系统代理、全机 TUN 和打包前的跨平台功能检查。 |
| 1.4.24 预览版 | 随包提供 Mihomo 和分流规则，支持固定代理、订阅、节点切换和加密保存配置。 |
| [1.4.23 正式发布包](https://github.com/grant-ge/TitoraCode/releases/tag/linux-v1.4.23) | 首个 Linux amd64 DEB。如需网络和浏览器功能，请升级到 1.4.34。 |

## 验证

最新版本见 [1.4.34 发布记录](releases/1.4.34.zh-CN.md)。

### 1.4.32 验证记录

1.4.32 正式版使用[通过验证的构建](https://github.com/grant-ge/TitoraCode/actions/runs/52313360545)，对应提交 `d86f75f`。发布时仅调整了 DEB 文件名，并更新校验文件中的名称。[主分支复测](https://github.com/grant-ge/TitoraCode/actions/runs/52315940908)也已通过。详见[跨平台发布记录](releases/1.4.32.zh-CN.md)。

| 环境 | 已验证的内容 |
| --- | --- |
| Debian 12 容器 | 构建和安装 DEB，检查架构、动态库、Mihomo、规则和 TUN 辅助程序。 |
| Ubuntu 24.04 | 安装并启动工作台，检查浏览器入口、分流状态、节点切换与回滚、GNOME 代理恢复和密钥环。用模拟 Codex 检查东京与新加坡之间切换时的代理变量、时区和登录状态解析。在独立网络命名空间内验证 TUN 的 IPv4、IPv6 转发、局域网直连、取消授权和退出清理。 |
| Ubuntu 26.04 容器 | 用旧包模拟升级安装，检查动态库。在 GTK 3 和 GTK 4 共存的虚拟显示环境下验证浏览器启动、代理认证、网页隔离、时区、超过六个标签页和关闭。 |

浏览器和节点测试使用本机模拟服务。未用真实账号验证 Ubuntu 上的 CLI 登录复用或在线对话。实际桌面的授权弹窗、真实上游节点、VPN 共存及休眠恢复仍需在目标电脑上确认。

## Linux 浏览器实现与验证（1.4.30）

| 场景 | 对比和选择 |
| --- | --- |
| 已有窗口切到前台 | 只调用 `present()` 时，GNOME 可能只显示就绪通知。[GNOME 焦点机制](https://blogs.gnome.org/shell-dev/2024/09/20/understanding-gnome-shells-focus-stealing-prevention/)和 [Firefox 的 Wayland 实现讨论](https://bugzilla.mozilla.org/show_bug.cgi?id=1920385)说明了如何传递激活凭证。工作台通过 [GDK 的启动上下文](https://github.com/GNOME/gtk/blob/gtk-3-24/gdk/wayland/gdkapplaunchcontext-wayland.c)请求凭证。已映射的 Wayland 窗口在 GTK 3.24.38 及以上通过 [set_startup_id](https://github.com/GNOME/gtk/blob/gtk-3-24/gdk/wayland/gdkwindow-wayland.c)提交一次激活。X11 继续使用启动时间戳和窗口恢复接口。 |
| 第二次启动 | [Tauri 单实例插件](https://v2.tauri.app/plugin/single-instance/)通过 D-Bus 转发参数。[Chromium 的 POSIX 单实例机制](https://chromium.googlesource.com/chromium/src/+/HEAD/chrome/browser/process_singleton_posix.cc)使用本地套接字，并会[传递启动凭证](https://chromium.googlesource.com/chromium/src/+/HEAD/base/nix/xdg_util.h)。本项目需要在创建工作台前识别浏览器入口，用用户私有目录、文件锁和 Unix 套接字转发请求。接收端校验网址和凭证长度，队列最多保留八条请求。 |
| 系统默认浏览器 | [xdg-settings](https://portland.freedesktop.org/doc/xdg-settings.html) 可设置整个桌面的默认浏览器，涉及多项关联。这里按 [FreeDesktop 启动规范](https://specifications.freedesktop.org/desktop-entry/latest/exec-variables.html) 传入单个网址，通过 [GIO](https://docs.gtk.org/gio/method.AppInfo.set_as_default_for_type.html) 分别设置和复查两个网页协议，保留本地 HTML 文件关联。 |

`code/tests/bench/linux-browser-launch.py` 在临时用户目录和独立桌面会话中运行。它用本机 HTTP 服务检查冷启动、最小化后连续唤起七次、默认应用转交链接、连续打开八个标签并逐一关闭、重新打开工作台和退出清理。CI 使用 Xvfb 与 Openbox。Wayland 焦点仍需要在目标桌面复核，尤其是多工作区和锁屏场景。
