# TitoraCode Linux 桌面版

适用于 Ubuntu 和 Debian 的 Intel、AMD 64 位电脑。运行 `dpkg --print-architecture`，输出应为 `amd64`。启动菜单中的名称是 **TitoraCode**。

## 版本变化

| 版本 | Linux 版变化 |
| --- | --- |
| 1.4.30 | 取消 Linux 浏览器的六标签页上限。新建标签和外部链接都可继续打开。 |
| 1.4.29 | 新增 Titora Browser 启动入口、默认网页浏览器设置和外部网址接收。工作台和浏览器共用一个网络服务。 |
| 1.4.28 | 恢复已最小化的浏览器，传递桌面激活凭证。重复点击工作台浏览器图标保留当前标签。 |
| 1.4.27 | Ubuntu 应用名改为 TitoraCode。新增重启后的 GNOME 代理恢复，出口时区识别支持 Linux 时区库。 |
| 1.4.26 预览版 | 修复 Ubuntu 26.04 同时安装 GTK 3 和 GTK 4 时浏览器无法启动的问题。网络菜单显示当前分流策略，浏览器启动失败时区分组件、显示会话和目录权限问题。 |
| 1.4.25 预览版 | 增加独立 WebKitGTK 浏览器、GNOME 系统代理、全机 TUN 和打包前的跨平台功能检查。 |
| 1.4.24 预览版 | 随包提供 Mihomo 和分流规则，支持固定代理、订阅、节点切换和加密保存配置。 |
| [1.4.23 正式发布包](https://github.com/grant-ge/TitoraCode/releases/tag/linux-v1.4.23) | 首个 Linux amd64 DEB。需要上述网络和浏览器功能时请使用较新的预览包。 |

## 安装或升级

先保存任务并退出旧版。升级不必先卸载。如果 Ubuntu App Center 打开本地 DEB 时报错，可直接使用终端安装。

**从 GitHub Actions 下载**　打开 [Linux 构建记录](https://github.com/grant-ge/TitoraCode/actions?query=branch%3Apreview%2Flinux-amd64)，从成功的构建中下载 `TitoraCode-Linux-amd64`，解压到空目录并进入该目录。保留原始文件名，校验成功后安装。以 1.4.30 为例，其他版本请替换文件名中的版本号。

```sh
sha256sum -c SHA256SUMS.txt && sudo apt install "./TitoraCode_1.4.30_amd64.deb"
```

**从共享目录安装**　如果收到的是已改名的单个 DEB，请按实际路径安装。例如文件放在 `~/MacShare` 时可执行以下命令。

```sh
sudo apt install ~/MacShare/TitoraCode-1.4.30-linux-amd64.deb
```

从 1.4.26 或更早版本升级时，APT 会提示用 `titora-code` 替换 `titora-code-preview`。应用沿用原来的用户数据目录和密钥环条目。安装后运行 `dpkg-query -W titora-code` 核对版本，再以普通用户运行 `titora-desktop`。如需从源码构建，请参照 [Linux 工作流](../.github/workflows/linux.yml) 的构建依赖，在 `code/` 目录运行 `npm ci` 和 `npm run pack`。

## 连接与切换

在「设置 → 网络」填写固定代理地址，或导入 Clash 订阅。选择节点，点「保存并连接」，等状态栏显示已验证出口。保存配置需要可用的桌面密钥环。Claude Code 和 Codex 需单独安装和登录。

| 模式 | 覆盖范围 | 权限与限制 |
| --- | --- | --- |
| 应用代理 | 内置浏览器、读取代理变量的新终端，可选独立 Chat | 无需管理员授权。切换后建议新建终端以应用地区设置。 |
| 系统代理 | 遵循 GNOME HTTP 和 HTTPS 代理设置的应用 | 修改当前用户的桌面设置。本机其他程序也可访问临时回环代理端口。已有手动代理或 PAC 时会拒绝接管。 |
| 全机 TUN | 通过虚拟网卡转发公网 IPv4、IPv6 流量，包括忽略系统代理的应用 | 每次通过系统授权窗口启动。保留常用私有网段直连，UDP 能力取决于节点。不要与其他 VPN 同时使用。 |

点击左下角网络状态，或打开「设置 → 代理策略 → 系统代理与 TUN」。选择模式，点击开启并确认。先关闭当前模式再切换到另一种。关闭系统代理或 TUN 后仍保留应用代理。断开节点或退出应用会结束本次接管。TUN 可能中断现有连接，首次使用应在本机桌面操作，避免仅依靠远程连接管理电脑。

TUN 使用随包安装的 `/usr/lib/titora-code/route`，通过 pkexec 按需运行。它只接收本机网关端口和临时令牌。订阅文件和节点配置由普通用户的 Mihomo 进程解析。隧道内的 DNS 请求使用 223.5.5.5 和 1.1.1.1 的 DNS over HTTPS 服务。此模式不保证覆盖局域网解析器或应用自带的 DNS。若系统提示清理未确认，请检查桌面代理设置和路由，勿重复开启。切勿用 sudo 运行整个工作台。

### 重启后开启系统代理时提示冲突

1.4.27 在修改 GNOME 设置前保存原始代理模式、HTTP 和 HTTPS 主机及端口。重启工作台或再次开启系统代理时，如果没有其他实例占用，配置仍与记录匹配且旧端口已停止监听，工作台会恢复原来的设置。恢复操作不会自动开启代理。

旧版没有保存恢复记录。如果 HTTP 和 HTTPS 都指向同一个已停止监听的回环端口，请核对提示中的端口。仅在确认该设置由旧版 TitoraCode 留下时，点击「停用旧端口并开启系统代理」并确认。也可以退出旧版，在 Ubuntu「设置 → 网络 → 网络代理」中关闭遗留的手动代理。其他代理、自动配置脚本或正在运行的端口需要先查明用途。

## 国内直连，其他公网请求走节点

1. 打开「设置 → 代理策略 → 分流与范围」，选择「按规则」，检查自定义规则中是否有强制代理的匹配项。修改后点「保存并应用」并确认。
2. 连接并验证节点后，在「系统代理与 TUN」里关闭已开启的系统代理，选择「全机 TUN」并授权。只需让遵循 GNOME 设置的程序分流时可保留系统代理。
3. 左下角网络菜单显示已生效的分流模式。出口 IP 显示节点验证结果，不能用来判断某个国内站点是否直连。规则会保存，退出后重新接管整机网络仍需授权。

两种方式都将请求交给本机规则引擎。按规则时，命中国内域名列表或已知国内 IP 的请求默认直连，未命中的公网请求走节点。域名列表无法覆盖所有网站，只有域名时不会为匹配 IP 规则额外发起 DNS 查询。可每行添加一条规则，例如 `direct *.example.cn` 或 `proxy *.example.org`。仅能看到 IP 的连接需要匹配 IP 或网段。

如果国内网站也走了节点，先看左下角网络菜单是否显示「全局」。再检查「自定义规则」，其中的 `reject` 优先，其余按行匹配。没有自定义规则时，两种模式的默认去向如下。

| 目的地 | 按规则 | 全局 |
| --- | --- | --- |
| 命中国内域名或国内 IP 列表的公网请求 | 直连 | 节点 |
| 其他公网请求 | 节点 | 节点 |
| 常用局域网私有地址 | 直连 | 直连 |

## 浏览器

安装一个 DEB 后，应用菜单中会有 **TitoraCode** 和 **Titora Browser** 两个入口。可单独打开浏览器，或在工作台点底栏的浏览器图标。重复点击会请求桌面恢复窗口并保留当前标签页。窗口管理器仍决定是否切换工作区或授予焦点。

- **设置默认浏览器**　在「设置 → 浏览器」点击「设为默认浏览器」。它只关联当前用户的 HTTP 和 HTTPS 网址。也可在 Ubuntu「设置 → 默认应用」中选择或更换浏览器。安装和升级程序不会主动修改默认应用。
- **打开链接**　外部应用遵循系统默认浏览器时，网址会在已有窗口的新标签中打开。支持 Ctrl+L 输入网址、Ctrl+T 新建、Ctrl+W 关闭。标签页不设固定数量上限。打开的网页越多，可能占用的内存也越多。拒绝本地文件、脚本协议和含账号密码的网址。
- **选择网络**　已连接时共享当前应用代理、分流和生效的时区。独立启动时，若有保存的代理配置但尚未连接，会询问是否连接或使用系统网络。连接失败会提示重试，不会自动改用直连。独立启动不会开启系统代理或 TUN。
- **退出和数据**　单独使用时，关闭最后一个标签会退出浏览器和后台宿主。工作台已打开时，关闭浏览器不影响终端。退出工作台会关闭浏览器。切换节点可能需要关闭旧窗口，请先保存网页中的工作。WebKitGTK 进程保存网站数据，禁用文件下载，不接入工作台原生接口。首页使用 GeoJS 检测出口 IP 与估计时区。

遇到网页无法接管时，可运行以下只读命令。两个协议的默认程序均应为 `titora-browser.desktop`。

```sh
gio mime x-scheme-handler/http
gio mime x-scheme-handler/https
```

### 浏览器时区跟随节点

打开「设置 → 网络 → 高级设置 → 浏览器与终端语言和时区」，选择「根据出口识别」，应用更改后重新打开所有内置浏览器窗口和需要新时区的终端。默认的「跟随系统」会保留电脑时区。此设置不会更改 Ubuntu 的系统时区。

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
| 终端、Chat、历史、文件预览 | 共用接口 | 共用接口 | 共用接口，工作流只验证编译和单元测试 |
| 订阅、节点切换、应用代理 | 支持 | 支持 | 未接入 |
| 系统代理和全机 TUN | 需安装网络服务 | GNOME 和按需授权 | 未接入 |
| 内置浏览器 | 正式版 Molio，预览版 WebKit | WebKitGTK，禁用下载 | 未接入 |
| 固定代理端口、凭据导出、局域网共享 | 支持 | 未开放 | 未开放 |
| 应用内更新、CLI 安装与版本管理、一键登录 | 支持 | 通过系统或 CLI 操作 | 通过系统或 CLI 操作 |
| 桌面常驻与登录时启动 | 支持 | 未接入 | 未接入 |

GitHub Actions 中的 `Linux-amd64-under-test` 是中间包。仅在网络测试、安装启动与 TUN 验证通过后才会生成 `TitoraCode-Linux-amd64`。

## 验证

[1.4.26 构建记录](https://github.com/grant-ge/TitoraCode/actions/runs/52224595598) 对应提交 `73ad3b0`。测试范围如下。

| 环境 | 已验证的内容 |
| --- | --- |
| Debian 12 容器 | 构建和安装 DEB，检查架构、动态库、Mihomo、规则和 TUN 辅助程序。 |
| Ubuntu 24.04 | 安装并启动工作台，检查浏览器入口、分流状态、节点切换与回滚、GNOME 代理恢复和密钥环。独立网络命名空间内验证 TUN 的 IPv4、IPv6 转发、局域网直连、取消授权和退出清理。 |
| Ubuntu 26.04 容器 | 安装 DEB 并检查动态库。在 GTK 3 和 GTK 4 共存的虚拟显示环境下测试浏览器空白首页、代理认证、网页隔离、标签页上限和关闭。 |

浏览器和节点测试使用本机模拟服务。实际桌面的授权弹窗、真实上游节点、VPN 共存及休眠恢复仍需在目标电脑上确认。

## Linux 浏览器实现与验证（1.4.30）

| 场景 | 对比和选择 |
| --- | --- |
| 已有窗口切到前台 | 只调用 `present()` 时，GNOME 可能只显示就绪通知。[GNOME 焦点机制](https://blogs.gnome.org/shell-dev/2024/09/20/understanding-gnome-shells-focus-stealing-prevention/)和 [Firefox 的 Wayland 实现讨论](https://bugzilla.mozilla.org/show_bug.cgi?id=1920385)说明了如何传递激活凭证。工作台通过 [GDK 的启动上下文](https://github.com/GNOME/gtk/blob/gtk-3-24/gdk/wayland/gdkapplaunchcontext-wayland.c)请求凭证。已映射的 Wayland 窗口在 GTK 3.24.38 及以上通过 [set_startup_id](https://github.com/GNOME/gtk/blob/gtk-3-24/gdk/wayland/gdkwindow-wayland.c)提交一次激活。X11 继续使用启动时间戳和窗口恢复接口。 |
| 第二次启动 | [Tauri 单实例插件](https://v2.tauri.app/plugin/single-instance/)通过 D-Bus 转发参数。[Chromium 的 POSIX 单实例机制](https://chromium.googlesource.com/chromium/src/+/HEAD/chrome/browser/process_singleton_posix.cc)使用本地套接字，并会[传递启动凭证](https://chromium.googlesource.com/chromium/src/+/HEAD/base/nix/xdg_util.h)。本项目需要在创建工作台前识别浏览器入口，用用户私有目录、文件锁和 Unix 套接字转发请求。接收端校验网址和凭证长度，队列最多保留八条请求。 |
| 系统默认浏览器 | [xdg-settings](https://portland.freedesktop.org/doc/xdg-settings.html) 可设置整个桌面的默认浏览器，涉及多项关联。这里按 [FreeDesktop 启动规范](https://specifications.freedesktop.org/desktop-entry/latest/exec-variables.html) 传入单个网址，通过 [GIO](https://docs.gtk.org/gio/method.AppInfo.set_as_default_for_type.html) 分别设置和复查两个网页协议，保留本地 HTML 文件关联。 |

`code/tests/bench/linux-browser-launch.py` 在临时用户目录和独立桌面会话中运行。它用本机 HTTP 服务检查冷启动、最小化后连续唤起七次、默认应用转交链接、连续打开八个标签并逐一关闭、重新打开工作台和退出清理。CI 使用 Xvfb 与 Openbox。Wayland 焦点仍需要在目标桌面复核，尤其是多工作区和锁屏场景。
