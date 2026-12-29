"""Run under Xvfb + Openbox in a disposable D-Bus session after DEB install."""
import http.server
import os
import subprocess
import tempfile
import threading
import time

APP = '/usr/bin/titora-desktop'


def run(*args):
    return subprocess.check_output(args, text=True, timeout=12).strip()


def windows(pattern):
    result = subprocess.run(['xdotool', 'search', '--onlyvisible', '--name', pattern],
                            stdout=subprocess.PIPE, text=True, timeout=3)
    return result.stdout.splitlines()


def wait_for(pattern, expected=None):
    for _ in range(160):
        found = windows(pattern)
        if found and (expected is None or found == [expected]):
            assert len(found) == 1, found
            return found[0]
        time.sleep(.1)
    raise AssertionError((pattern, windows('Titora')))


class Pages(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        page = self.path.strip('/')
        if page not in ('first', 'second', 'third'):
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(f'<title>Local-{page}</title>'.encode())


def test(base):
    for bad in ['file:///etc/hosts', 'javascript:void(0)', 'about:srcdoc', 'https://user:pass@example.org', '--help']:
        assert subprocess.run([APP, '--browser', bad], timeout=5).returncode != 0
    # All preferences and the profile live under the disposable test home.
    for scheme in ('http', 'https'):
        run('gio', 'mime', 'x-scheme-handler/' + scheme, 'titora-browser.desktop')
    child = subprocess.Popen([APP, '--browser', base + 'first'])
    try:
        win = wait_for('^Local-first')
        assert not windows('^TitoraCode$')
        run('xdotool', 'windowminimize', '--sync', win)
        for _ in range(7):
            run(APP, '--browser')
        wait_for('^Local-first', win)
        assert run('xdotool', 'getactivewindow') == win
        # Confirm each handoff, including tabs seven and eight. Closing them
        # must reveal the previous pages in order, all in the same window.
        pages = ['first', 'second', 'third', 'second', 'third', 'second', 'third', 'second']
        for page in pages[1:]:
            run('gio', 'open', base + page)
            wait_for('^Local-' + page, win)
        assert windows('Titora Browser') == [win]
        # The active tab must remain reachable when the tab strip overflows.
        run('xdotool', 'windowsize', '--sync', win, '650', '480')
        run('xdotool', 'key', 'ctrl+Tab')
        wait_for('^Local-first', win)
        run('xdotool', 'key', 'ctrl+shift+Tab')
        wait_for('^Local-second', win)
        for page in reversed(pages[:-1]):
            run('xdotool', 'key', 'ctrl+w')
            wait_for('^Local-' + page, win)
        run(APP)
        wait_for('^TitoraCode$')
        run(APP, '--browser', base + 'third')
        wait_for('^Local-third', win)
        assert child.poll() is None
        run('xdotool', 'key', 'ctrl+w')
        wait_for('^Local-first', win)
        run('xdotool', 'key', 'ctrl+w')
        for _ in range(60):
            if not windows('Titora Browser'):
                break
            time.sleep(.1)
        assert not windows('Titora Browser') and child.poll() is None
    finally:
        child.terminate()
        child.wait(timeout=8)
    # The stale socket from the terminated owner must be recoverable.
    child = subprocess.Popen([APP, '--browser', base + 'first'])
    try:
        wait_for('^Local-first')
        run('xdotool', 'key', 'ctrl+w')
        assert child.wait(timeout=10) == 0
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=8)


with tempfile.TemporaryDirectory() as home, http.server.ThreadingHTTPServer(('127.0.0.1', 0), Pages) as server:
    os.environ.update(HOME=home, XDG_CONFIG_HOME=home+'/config', XDG_CACHE_HOME=home+'/cache',
                      XDG_DATA_HOME=home+'/data', XDG_RUNTIME_DIR=home, XDG_STATE_HOME=home+'/state',
                      GSETTINGS_BACKEND='memory')
    threading.Thread(target=server.serve_forever, daemon=True).start()
    wm = subprocess.Popen(['openbox'])
    try:
        time.sleep(1)
        test(f'http://127.0.0.1:{server.server_port}/')
        print('Browser startup, focus, handoff, workspace and shutdown passed')
    finally:
        wm.terminate()
        wm.wait(timeout=5)
        server.shutdown()
