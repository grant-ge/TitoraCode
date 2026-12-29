"""Drive WebKitGTK's IM signals against the built renderer with isolated IPC."""

import http.server
import os
from pathlib import Path
import sys
import threading
import time

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2


class InputMethod(WebKit2.InputMethodContext):
    preedit = ""

    def do_get_preedit(self):
        return self.preedit, [], len(self.preedit)

    def do_filter_key_event(self, event):
        return False

    def update(self, text):
        self.preedit = text
        self.emit("preedit-changed")
        pump(0.08)


def pump(seconds):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        while Gtk.events_pending():
            Gtk.main_iteration_do(False)
        time.sleep(0.005)


def evaluate(script):
    result = []
    view.evaluate_javascript(script, -1, None, None, None, lambda _, task: result.append(task))
    for _ in range(250):
        pump(0.02)
        if result:
            return view.evaluate_javascript_finish(result[0]).to_string()
    raise TimeoutError(script)


def check():
    window.set_default_size(1180, 760)
    window.add(view)
    window.show_all()
    view.grab_focus()
    view.load_uri(f"http://127.0.0.1:{server.server_port}/")
    pump(0.5)
    for _ in range(80):
        if evaluate("!!document.querySelector('.xterm-helper-textarea')") == "true":
            break
        pump(0.15)
    assert evaluate("document.querySelector('.xterm-helper-textarea').focus(); document.activeElement.className") == "xterm-helper-textarea"
    pump(0.3)

    # Cancel once, then intentionally confirm the same word twice.
    for word in ["", "你好", "你好"]:
        ime.emit("preedit-started")
        for text in ["n", "ni", "nihao", ""]:
            ime.update(text)
        ime.emit("preedit-finished")
        if word:
            ime.emit("committed", word)
        pump(0.25)
    assert evaluate("terminalWrites.join('')") == "你好你好"

    # Overlapping textarea reads used to replay all or part of earlier commits.
    ime.emit("preedit-started")
    ime.update("lianxu")
    ime.emit("committed", "连续")
    ime.emit("preedit-finished")
    for word in ["你", "好", "中国", "中国", "。", "一段中文，只有一遍。"]:
        ime.emit("committed", word)
    pump(0.8)
    actual = evaluate("terminalWrites.join('')")
    assert actual == "你好你好连续你好中国中国。一段中文，只有一遍。", actual
    print("PASS WebKitGTK Chinese IME commits")


os.chdir(Path(__file__).resolve().parents[2] / "dist/tauri")
window = Gtk.Window()
view = WebKit2.WebView()
ime = InputMethod()
view.set_input_method_context(ime)
view.get_user_content_manager().add_script(WebKit2.UserScript.new(
    sys.stdin.read(), WebKit2.UserContentInjectedFrames.TOP_FRAME,
    WebKit2.UserScriptInjectionTime.START, None, None,
))
with http.server.ThreadingHTTPServer(("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        check()
    finally:
        window.destroy()
        server.shutdown()
