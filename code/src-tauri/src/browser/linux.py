"""Separate WebKitGTK browser. No workspace WebView, IPC or custom schemes."""
import json
import os
import sys
from urllib.parse import urlsplit

# Only fixed startup statuses are allowed on the private protocol. A Python
# exception may contain a profile path, visited address or proxy credential.
stage = b"engin\n"
# A browser launched from the menu must never inherit our command channel.
# Python duplicates are non-inheritable, including when GIO forks a handler.
commands, replies = os.dup(0), os.dup(1)
with open(os.devnull, "r+b") as null:
    os.dup2(null.fileno(), 0)
    os.dup2(null.fileno(), 1)


def startup_error(*_):
    os.write(replies, stage)


sys.excepthook = startup_error
os.umask(0o077)
with os.fdopen(os.dup(commands), 'rb') as initial_request:
    first = json.loads(initial_request.readline(32768))
stage = b"gierr\n"
import gi
# Ubuntu desktops often have both GDK 4 and 3 installed. Importing Gdk
# before Gtk without a version can lock the process to the GTK 4 ABI.
gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gio
GLib.set_prgname("titora-browser")
GLib.set_application_name("Titora Browser")
from gi.repository import Gdk, Gtk, Pango, WebKit2 as WebKit

stage = b"displ\n"
if Gdk.Display.get_default() is None:
    raise RuntimeError()


def web_url(value):
    if not value or len(value) > 16384 or "\\" in value or any(ord(c) < 32 for c in value):
        return False
    try:
        url = urlsplit(value)
        return url.scheme in ("http", "https") and bool(url.hostname) and url.username is None
    except ValueError:
        return False


def authenticate(view, request):
    if (port and request.is_for_proxy() and not request.is_retry()
            and request.get_host() == "127.0.0.1" and request.get_port() == port):
        request.authenticate(WebKit.Credential.new(
            "titora", first["password"], WebKit.CredentialPersistence.FOR_SESSION))
        return True
    if request.is_for_proxy():
        request.cancel()
        return True
    return False


# Per-navigation counts only. Never retain request URLs, response bodies,
# JavaScript messages, proxy credentials or cookie contents.
class PageHealth:
    def __init__(self):
        self.failed = 0
        self.http = 0
        self.denied = 0
        self.blocked = 0
        self.load_error = False

    def finished(self, resource):
        response = resource.get_response()
        if response and response.get_status_code() >= 400:
            self.http += 1

    def failure(self, resource, error):
        if not error.matches(WebKit.network_error_quark(), WebKit.NetworkError.CANCELLED):
            self.failed += 1

    @staticmethod
    def start(view, event):
        if event == WebKit.LoadEvent.STARTED:
            view.health = PageHealth()

    @staticmethod
    def resource(view, resource, request):
        # A late callback from the last page updates only the old counts.
        resource.connect("finished", view.health.finished)
        resource.connect("failed", view.health.failure)

    @staticmethod
    def failed_page(view, event, uri, error):
        if not error.matches(WebKit.network_error_quark(), WebKit.NetworkError.CANCELLED):
            view.health.load_error = True
        return False

    @staticmethod
    def permission(view, request):
        view.health.denied += 1
        request.deny()
        return True

    @staticmethod
    def attach(view):
        view.health = PageHealth()
        view.connect("load-changed", PageHealth.start)
        view.connect("resource-load-started", PageHealth.resource)
        view.connect("load-failed", PageHealth.failed_page)
        view.connect("permission-request", PageHealth.permission)


def text(cn, en):
    return cn if zh else en


# Explicit handlers prevent a loop when Titora is the default browser.
# The companion has a minimal environment without the desktop's Snap paths.
BROWSERS = (
    ("Firefox", ("firefox", "firefox_firefox", "org.mozilla.firefox", "firefox-esr")),
    ("Google Chrome", ("google-chrome", "com.google.Chrome")),
    ("Chromium", ("chromium", "chromium_chromium", "chromium-browser", "org.chromium.Chromium")),
)


def desktop_entry(lookup, filename):
    try:
        return lookup(filename)
    except (TypeError, GLib.Error):
        # PyGObject can raise TypeError when a missing entry returns NULL.
        return None


def installed_browsers():
    for name, ids in BROWSERS:
        for desktop_id in ids:
            filename = desktop_id + ".desktop"
            app = desktop_entry(Gio.DesktopAppInfo.new, filename)
            if app is None:
                for directory in ("/var/lib/snapd/desktop/applications",
                                  "/var/lib/flatpak/exports/share/applications",
                                  os.path.expanduser("~/.local/share/flatpak/exports/share/applications")):
                    app = desktop_entry(Gio.DesktopAppInfo.new_from_filename, os.path.join(directory, filename))
                    if app:
                        break
            if app and app.supports_uris():
                yield name, app
                break


def open_in_browser(window, app, uri):
    if not web_url(uri):
        return

    def done(source, result):
        try:
            if source.launch_uris_finish(result):
                return
        except GLib.Error:
            pass
        if window in windows:
            error = Gtk.MessageDialog(transient_for=window, modal=True, destroy_with_parent=True,
                                      message_type=Gtk.MessageType.ERROR, buttons=Gtk.ButtonsType.CLOSE,
                                      text=text("无法打开所选浏览器。", "Could not launch the selected browser."))
            error.connect("response", lambda dialog, _: dialog.destroy())
            error.show_all()

    launch = window.get_display().get_app_launch_context()
    launch.set_timestamp(Gtk.get_current_event_time())
    launch.unsetenv("TZ")
    app.launch_uris_async([uri], launch, None, done)


def inspect_page(view):
    # The native inspector is opt-in per view. No remote debugging port,
    # user scripts or page-to-host messaging bridge.
    settings = view.get_settings()
    inspector = view.get_inspector()
    if not settings.get_enable_developer_extras():
        settings.set_enable_developer_extras(True)

        def closed(obj):
            obj.disconnect(handler)
            settings.set_enable_developer_extras(False)

        handler = inspector.connect("closed", closed)
    inspector.show()


def page_tools(window, view):
    uri = view.get_uri()
    if not web_url(uri):
        return
    dialog = Gtk.Dialog(title=text("网页工具", "Page tools"), transient_for=window,
                        modal=True, destroy_with_parent=True)
    dialog.add_button(text("关闭", "Close"), Gtk.ResponseType.CLOSE)
    box = dialog.get_content_area()
    box.set_border_width(16)
    box.set_spacing(10)

    def line(value):
        label = Gtk.Label(label=value, xalign=0)
        label.set_max_width_chars(54)
        label.set_line_wrap(True)
        box.pack_start(label, False, False, 0)
        return label

    line(text("用其他浏览器打开当前网页", "Open this page in another browser"))
    line(urlsplit(uri).hostname[:100])
    line(text("仅发送完整网址，可能包含登录参数。外部浏览器使用自己的会话、网络和时区设置。",
              "The full URL may contain sign-in parameters. Other browsers use their own sessions, network and time zone settings."))
    apps = list(installed_browsers())
    choices = Gtk.Box(spacing=8)
    for index, (name, app) in enumerate(apps):
        button = Gtk.Button(label=name)
        button.connect("clicked", lambda _, i=index: dialog.response(i))
        choices.pack_start(button, False, False, 0)
    if not apps:
        line(text("未找到 Firefox、Chrome 或 Chromium。", "Firefox, Chrome and Chromium were not found."))
    box.pack_start(choices, False, False, 0)
    box.pack_start(Gtk.Separator(), False, False, 0)
    health = view.health
    settings = view.get_settings()
    state = text("主页面加载失败", "Page load failed") if health.load_error else text("网页诊断", "Page diagnostics")
    version = (WebKit.get_major_version(), WebKit.get_minor_version(), WebKit.get_micro_version())
    line(state + "  ·  WebKitGTK %d.%d.%d" % version)
    enabled = text("开", "On")
    disabled = text("关", "Off")
    line("JavaScript " + (enabled if settings.get_enable_javascript() else disabled)
         + "  ·  DOM Storage " + (enabled if settings.get_enable_html5_local_storage() else disabled))
    cookies = line(text("正在读取 Cookie 策略…", "Checking cookie policy…"))
    cancel = Gio.Cancellable()

    def policy(manager, result):
        try:
            mode = manager.get_accept_policy_finish(result)
        except GLib.Error:
            if not cancel.is_cancelled():
                cookies.set_text(text("Cookie 策略未知", "Cookie policy unavailable"))
            return
        if not cancel.is_cancelled():
            value = {WebKit.CookieAcceptPolicy.ALWAYS: text("允许", "Allow"),
                     WebKit.CookieAcceptPolicy.NEVER: text("拒绝", "Block"),
                     WebKit.CookieAcceptPolicy.NO_THIRD_PARTY: text("限制第三方", "Restrict third-party")}
            cookies.set_text(text("Cookie 策略", "Cookie policy") + "  ·  " + value.get(mode, "—"))

    dialog.connect("destroy", lambda _: cancel.cancel())
    context.get_cookie_manager().get_accept_policy(cancel, policy)
    line(text("资源加载失败 %d   ·   HTTP 错误 %d\n被拒权限 %d   ·   被拦截导航 %d",
              "Resource failures %d   ·   HTTP errors %d\nDenied permissions %d   ·   Blocked navigations %d")
         % (health.failed, health.http, health.denied, health.blocked))
    line(text("以上为打开面板时的统计。查看脚本错误可打开检查器，在控制台中查看。",
              "Counts are a snapshot. For script errors, open the inspector and check Console."))
    inspect = Gtk.Button(label=text("打开网页检查器", "Open Web Inspector"))
    inspect.connect("clicked", lambda _: dialog.response(10))
    box.pack_start(inspect, False, False, 0)

    def respond(_, action):
        dialog.destroy()
        if 0 <= action < len(apps):
            open_in_browser(window, apps[action][1], uri)
        elif action == 10 and view.get_uri() == uri:
            inspect_page(view)

    dialog.connect("response", respond)
    on_close = view.connect("destroy", lambda _: dialog.destroy())
    dialog.connect("destroy", lambda _: view.disconnect(on_close))
    dialog.show_all()


# A single WebContext owns cookies, cache and the proxy for every window
# in this process. Each closure owns only its own widgets and tabs.
windows = {}


def new_window(initial="", activation=None):
    def policy(view, decision, kind):
        if kind not in (WebKit.PolicyDecisionType.NAVIGATION_ACTION,
                        WebKit.PolicyDecisionType.NEW_WINDOW_ACTION):
            return False
        action = decision.get_navigation_action()
        url = action.get_request().get_uri()
        if kind == WebKit.PolicyDecisionType.NEW_WINDOW_ACTION:
            decision.ignore()
            if action.is_user_gesture() and web_url(url):
                add_tab(url)
            else:
                view.health.blocked += 1
            return True
        # WebKitGTK asks about iframe srcdoc navigations explicitly. These
        # documents remain subject to WebKit's origin and sandbox checks.
        # Do not accept about: URLs in the address bar or external launchers.
        if url not in ("about:blank", "about:srcdoc") and not web_url(url):
            view.health.blocked += 1
            decision.ignore()
            return True
        return False


    def button(icon, label, run):
        widget = Gtk.Button.new_from_icon_name(icon, Gtk.IconSize.BUTTON)
        widget.set_relief(Gtk.ReliefStyle.NONE)
        widget.set_tooltip_text(label)
        widget.connect("clicked", lambda *_: run())
        return widget


    def active():
        return tabs.get_nth_page(tabs.get_current_page())


    def refresh(view, *_):
        uri = view.get_uri() or ""
        if view is active() and not address.has_focus():
            address.set_text(uri if web_url(uri) else "")
        host = urlsplit(uri).hostname if web_url(uri) else ""
        title = " ".join((view.get_title() or "")[:4096].split()) or host or "Titora Browser"
        view.caption.set_text(title)
        hint = title + ("\n" + host if host and host != title else "")
        view.caption.set_tooltip_text(hint)
        if view is active():
            window.set_title(prefix + title[:100] + " — Titora Browser")
            tools.set_sensitive(web_url(uri))
            back.set_sensitive(view.can_go_back())
            forward.set_sensitive(view.can_go_forward())


    def show_tabs():
        menu = Gtk.Menu()
        current = active()
        for i in range(tabs.get_n_pages()):
            page = tabs.get_nth_page(i)
            item = Gtk.MenuItem()
            label = Gtk.Label(label=("✓  " if page is current else "    ") + page.caption.get_text(), xalign=0)
            label.set_ellipsize(Pango.EllipsizeMode.END)
            label.set_max_width_chars(60)
            label.set_tooltip_text(page.caption.get_tooltip_text())
            item.add(label)
            item.connect("activate", lambda _, target=page: select_page(target))
            menu.append(item)
        menu.connect("selection-done", lambda widget: widget.destroy())
        menu.show_all()
        menu.popup_at_widget(all_tabs, Gdk.Gravity.SOUTH_EAST, Gdk.Gravity.NORTH_EAST, None)


    def select_page(page):
        index = tabs.page_num(page)
        if index >= 0:
            tabs.set_current_page(index)
            page.grab_focus()


    def close_tab(view):
        if tabs.get_n_pages() == 1:
            window.destroy()
        else:
            view.destroy()


    def home(view):
        view.load_html(template, "about:blank")


    def present(activation=None):
        # On Wayland GTK maps set_startup_id to xdg_activation_v1.activate.
        # deiconify and present would add requests from the background client
        # without the original input serial. Keep the fallback for older GTK.
        if (activation and window.get_mapped() and Gtk.check_version(3, 24, 38) is None
                and window.get_display().__gtype__.name == "GdkWaylandDisplay"):
            window.set_startup_id(activation)
            return
        window.deiconify()
        if activation:
            # GTK passes the launcher's token to the already mapped Wayland surface.
            window.set_startup_id(activation)
        if activation and "_TIME" in activation:
            stamp = activation.rsplit("_TIME", 1)[-1]
            if stamp.isascii() and stamp.isdigit() and len(stamp) <= 10 and int(stamp) <= 0xffffffff:
                window.present_with_time(int(stamp))
                return
        window.present()


    def add_tab(url="", activation=None):
        view = WebKit.WebView.new_with_context(context)
        view.connect("authenticate", authenticate)
        view.connect("decide-policy", policy)
        view.connect("close", close_tab)
        PageHealth.attach(view)
        view.get_settings().set_property("enable-webrtc", False)
        label = Gtk.Box(spacing=4)
        view.caption = Gtk.Label(label="Titora Browser", xalign=0)
        # A scrollable GTK notebook allocates the minimum width to each tab.
        # Reserve title space separately from the close button, even on overflow.
        view.caption.set_width_chars(24)
        view.caption.set_max_width_chars(24)
        view.caption.set_single_line_mode(True)
        view.caption.set_ellipsize(Pango.EllipsizeMode.END)
        label.pack_start(view.caption, True, True, 0)
        label.pack_end(button("window-close-symbolic", "Ctrl+W", lambda: close_tab(view)), False, False, 0)
        label.show_all()
        view.show()
        page = tabs.append_page(view, label)
        tabs.set_current_page(page)
        for name in ("title", "uri", "is-loading"):
            view.connect("notify::" + name, refresh)
        if web_url(url):
            view.load_uri(url)
        else:
            home(view)
        present(activation)
        view.grab_focus()
        refresh(view)


    def navigate(entry):
        url = entry.get_text().strip()
        if url and ":" not in url.split("/")[0]:
            url = "https://" + url
        if web_url(url):
            active().grab_focus()
            active().load_uri(url)
        else:
            entry.select_region(0, -1)


    def keyboard(_, event):
        if not (event.state & Gdk.ModifierType.CONTROL_MASK):
            return False
        key = Gdk.keyval_name(event.keyval)
        if key == "l":
            address.grab_focus()
            address.select_region(0, -1)
        elif key == "n":
            new_window()
        elif key == "t":
            add_tab()
        elif key in ("Tab", "ISO_Left_Tab") and tabs.get_n_pages():
            step = -1 if event.state & Gdk.ModifierType.SHIFT_MASK else 1
            index = (tabs.get_current_page() + step) % tabs.get_n_pages()
            select_page(tabs.get_nth_page(index))
        elif key == "w":
            close_tab(active())
        elif key == "r":
            active().reload()
        else:
            return False
        return True

    window = Gtk.Window(title="Titora Browser")
    window.set_icon_name("web-browser")
    window.set_default_size(1100, 760)
    def focused(*_):
        if window in windows:
            windows[window] = windows.pop(window)
        return False


    def closed(*_):
        windows.pop(window, None)
        if not windows:
            Gtk.main_quit()


    window.connect("focus-in-event", focused)
    window.connect("destroy", closed)
    window.connect("key-press-event", keyboard)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
    window.add(box)
    toolbar = Gtk.Box(spacing=4, margin=6)
    box.pack_start(toolbar, False, False, 0)
    back = button("go-previous-symbolic", "后退" if zh else "Back", lambda: active().go_back())
    forward = button("go-next-symbolic", "前进" if zh else "Forward", lambda: active().go_forward())
    for item in (back, forward, button("view-refresh-symbolic", "Ctrl+R", lambda: active().reload()),
                 button("go-home-symbolic", "首页" if zh else "Home", lambda: home(active()))):
        toolbar.pack_start(item, False, False, 0)
    address = Gtk.Entry(placeholder_text="输入网址 (Ctrl+L)" if zh else "Enter URL (Ctrl+L)")
    address.connect("activate", navigate)
    toolbar.pack_start(address, True, True, 0)
    toolbar.pack_end(button("list-add-symbolic", "Ctrl+T", add_tab), False, False, 0)
    tools = button("open-menu-symbolic", text("网页工具 · 其他浏览器与诊断", "Page tools · Other browsers and diagnostics"),
                   lambda: page_tools(window, active()))
    toolbar.pack_end(tools, False, False, 0)
    tabs = Gtk.Notebook(scrollable=True)
    all_tabs = button("pan-down-symbolic", text("所有标签页", "All tabs"), show_tabs)
    tabs.set_action_widget(all_tabs, Gtk.PackType.END)
    all_tabs.show_all()
    tabs.connect_after("switch-page", lambda _, view, index: refresh(view))
    box.pack_start(tabs, True, True, 0)
    toolbar.pack_end(button("window-new-symbolic", "Ctrl+N", new_window), False, False, 0)
    windows[window] = (present, add_tab)
    window.show_all()
    add_tab(initial, activation)


def shutdown():
    for window in list(windows):
        window.destroy()


# The owner sends one bounded JSON line at a time and waits for our reply.
def incoming(fd, condition):
    try:
        chunk = os.read(fd, 32768)
        if not chunk:
            shutdown()
            return False
        pending.extend(chunk)
        if len(pending) >= 32768:
            raise ValueError()
        if pending.endswith(b"\n"):
            request = json.loads(pending)
            pending.clear()
            activation = request.get("activation")
            present, add_tab = next(reversed(windows.values()))
            if request.get("newWindow"):
                new_window(request["url"], activation)
            elif request["url"]:
                add_tab(request["url"], activation)
            else:
                present(activation)
            os.write(replies, b"ready\n")
        return True
    except Exception:
        shutdown()
        return False


root = first["profile"]
stage = b"store\n"
os.makedirs(root, mode=0o700, exist_ok=True)
if not os.access(root, os.W_OK | os.X_OK):
    raise PermissionError()
stage = b"engin\n"
port = first["port"]
zh = first["chinese"]
template = (sys.argv[1].replace("__LANG__", "zh-CN" if zh else "en")
            .replace("__STORAGE__", "profile").replace("__ROUTE__", "proxy" if port else "system")
            .replace("⌘L", "Ctrl+L").replace("this Mac", "this device"))
manager = WebKit.WebsiteDataManager(base_data_directory=root, base_cache_directory=root + "/cache")
if port:
    proxy = WebKit.NetworkProxySettings.new("http://127.0.0.1:" + str(port), None)
    manager.set_network_proxy_settings(WebKit.NetworkProxyMode.CUSTOM, proxy)
zone = os.getenv("TZ")
if zone and WebKit.WebContext.find_property("time-zone-override"):
    context = WebKit.WebContext(website_data_manager=manager, time_zone_override=zone)
else:
    context = WebKit.WebContext.new_with_website_data_manager(manager)
if first["locale"]:
    context.set_preferred_languages([first["locale"]])
context.get_cookie_manager().set_persistent_storage(root + "/cookies.sqlite", WebKit.CookiePersistentStorage.SQLITE)
context.connect("download-started", lambda _, download: download.cancel())
label = first.get("label", "")
prefix = "[" + label + "] " if label else ""
new_window(first["url"], first.get("activation"))
pending = bytearray()
GLib.io_add_watch(commands, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, incoming)
sys.excepthook = sys.__excepthook__
os.write(replies, b"ready\n")
Gtk.main()
