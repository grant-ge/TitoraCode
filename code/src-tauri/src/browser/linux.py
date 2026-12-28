"""Separate WebKitGTK browser. No workspace WebView, IPC or custom schemes."""
import json
import os
import sys
from urllib.parse import urlsplit

# Only fixed startup statuses are allowed on the private protocol. A Python
# exception may contain a profile path, visited address or proxy credential.
stage = b"engin\n"


def startup_error(*_):
    os.write(1, stage)


sys.excepthook = startup_error
os.umask(0o077)
first = json.loads(sys.stdin.buffer.readline(32768))
stage = b"gierr\n"
import gi
# Ubuntu desktops often have both GDK 4 and 3 installed. Importing Gdk
# before Gtk without a version can lock the process to the GTK 4 ABI.
gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib
GLib.set_prgname("titora-browser")
GLib.set_application_name("Titora Browser")
from gi.repository import Gdk, Gtk, WebKit2 as WebKit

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
            return True
        if url != "about:blank" and not web_url(url):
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
        title = view.get_title() or "Titora Browser"
        view.caption.set_text(title[:30])
        if view is active():
            window.set_title(prefix + title[:100] + " — Titora Browser")
            back.set_sensitive(view.can_go_back())
            forward.set_sensitive(view.can_go_forward())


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
        view.connect("permission-request", lambda _, req: (req.deny(), True)[1])
        view.get_settings().set_property("enable-webrtc", False)
        label = Gtk.Box(spacing=4)
        view.caption = Gtk.Label(label="Titora Browser")
        view.caption.set_max_width_chars(18)
        view.caption.set_ellipsize(3)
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
    tabs = Gtk.Notebook(scrollable=True)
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
            print("ready", flush=True)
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
GLib.io_add_watch(0, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, incoming)
sys.excepthook = sys.__excepthook__
print("ready", flush=True)
Gtk.main()
