// Standalone main-thread checks for AppKit ownership and user-initiated close.
// Home uses an offline fixture. No persistent data or public IP lookup.
#define TT_BROWSER_TEST 1
#import "../src/browser/macos.m"
#include <assert.h>

const char *titora_browser_home(void) {
    static NSString *html;
    if (!html) html = [NSString stringWithContentsOfFile:@"src-tauri/src/browser/home.html"
        encoding:NSUTF8StringEncoding error:NULL];
    assert(html.length);
    return html.UTF8String;
}

static uint64_t closedID;
static void didClose(uint64_t identifier) { closedID = identifier; }

static void settle(void) {
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
}

static id evaluate(TTBrowserPage *page, NSString *script) {
    __block BOOL done = NO;
    __block id result = nil;
    [page.web evaluateJavaScript:script completionHandler:^(id value, NSError *error) {
        if (error) NSLog(@"Script error %@", error);
        result = value;
        done = YES;
    }];
    for (int n = 0; !done && n < 80; n++) settle();
    assert(done);
    return result;
}

static void verifyHome(TTBrowserPage *page) {
    for (int n = 0; n < 100 && (page.web.loading || !page.web.title.length); n++) settle();
    assert(page.home && !page.address.stringValue.length && page.notice.hidden);
    assert([page.web.title isEqual:@"TitoraCode"]);
    NSString *check = @"document.getElementById('ip').textContent";
    for (int n = 0; n < 30 && ![evaluate(page, check) isEqual:@"198.51.100.42"]; n++) settle();
    assert([evaluate(page, @"!!document.getElementById('localTime').textContent && "
        "!!document.getElementById('exitTime').textContent") boolValue]);
    assert([evaluate(page, check) isEqual:@"198.51.100.42"]);
    assert([evaluate(page, @"document.getElementById('exitZone').textContent") isEqual:@"Asia/Tokyo"]);
    assert([evaluate(page, @"document.getElementById('language').textContent.includes(navigator.language) && "
        "document.getElementById('zone').textContent === Intl.DateTimeFormat().resolvedOptions().timeZone && "
        "!window.api && !window.__TAURI_INTERNALS__ && !window.__TAURI__") boolValue]);
}

static void checkRetry(TTBrowserPage *page, NSString *payload, NSString *ip, NSString *zone) {
    // Exercise only the bundled page. External pages never receive test scripts.
    assert(page.home && [page.web.URL.absoluteString isEqual:@"about:blank"]);
    NSString *script = [NSString stringWithFormat:
        @"window.fetch = async () => new Response(%@); document.getElementById('refresh').click(); true", payload];
    assert([evaluate(page, script) boolValue]);
    for (int n = 0; n < 30 && [evaluate(page, @"document.getElementById('refresh').disabled") boolValue]; n++) settle();
    assert(![evaluate(page, @"document.getElementById('refresh').disabled") boolValue]);
    assert([evaluate(page, @"document.getElementById('ip').textContent") isEqual:ip]);
    assert([evaluate(page, @"document.getElementById('exitZone').textContent") isEqual:zone]);
}

static void capture(TTBrowserPage *page, const char *path) {
    __block BOOL captured = NO;
    WKSnapshotConfiguration *config = [WKSnapshotConfiguration new];
    config.snapshotWidth = @980;
    [page.web takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
        assert(image && !error);
        NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation];
        NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        assert([png writeToFile:[NSString stringWithUTF8String:path] atomically:YES]);
        captured = YES;
    }];
    for (int n = 0; n < 80 && !captured; n++) settle();
    assert(captured);
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        setenv("TITORA_TAURI_SMOKE", "1", 1);
        [NSApplication sharedApplication];
        [NSApp finishLaunching];
        assert(!titora_browser_has_windows());
        for (NSString *bad in @[@"file:///etc/hosts", @"tauri://localhost", @"https://u:p@example.org",
                              @"javascript:void(0)", @"data:text/plain,a"]) {
            assert(!validURL([NSURL URLWithString:bad]));
            assert(titora_browser_open(bad.UTF8String, true, 0, "") == 1);
        }
        assert(titora_browser_open(NULL, true, 12345, "") == 3);
        assert(!titora_browser_has_windows());
        NSHashTable *alive = [NSHashTable weakObjectsHashTable];
        for (int i = 0; i < 12; i++) {
            @autoreleasepool {
                assert(titora_browser_open(NULL, true, 0, "") == 0);
                TTBrowserPage *first = currentPage();
                assert(first && !session.persistent);
                [alive addObject:first];
                [alive addObject:first.web];
                [alive addObject:session];
                assert(titora_browser_open(NULL, true, 0, "") == 0);
                assert(pages.count == 1);
                settle();
                if (i == 0) {
                    verifyHome(first);
                    if (argc == 2) capture(first, argv[1]);
                    checkRetry(first, @"'malformed'", @"—", @"—");
                    checkRetry(first, @"'x'.repeat(8193)", @"—", @"—");
                    checkRetry(first, @"JSON.stringify({ip:'2001:db8::1',timezone:'Unknown/Bad'})", @"2001:db8::1", @"—");
                    checkRetry(first, @"JSON.stringify({ip:'192.0.2.3',timezone:'Europe/Berlin'})", @"192.0.2.3", @"Europe/Berlin");
                    first.chinese = NO;
                    [first refresh:nil];
                    settle();
                    verifyHome(first);
                    assert([evaluate(first, @"document.documentElement.lang") isEqual:@"en"]);
                    // The dedicated home button must also work when WebKit omits about:blank from history.
                    [first.web loadHTMLString:@"<title>Example</title>" baseURL:[NSURL URLWithString:@"https://example.test/"]];
                    settle();
                    for (int n = 0; n < 80 && first.web.loading; n++) settle();
                    assert(!first.home && [first.web.title isEqual:@"Example"]);
                    assert([first.address.stringValue isEqual:@"https://example.test/"]);
                    [first showHome:nil];
                    settle();
                    verifyHome(first);
                    assert(!first.requested);
                }
                if (i < 2) {
                    const char *url = "http://127.0.0.1:1/start?state=private#value";
                    assert(titora_login_open(i+1, url, true, 0, "", didClose) == 0);
                    assert(loginPage && !loginPage.address.editable);
                    assert([loginPage.address.stringValue isEqual:@"http://127.0.0.1:1"]);
                    assert(loginPage.loginStore != session && !loginPage.loginStore.persistent);
                    [alive addObject:loginPage];
                    [alive addObject:loginPage.web];
                    [alive addObject:loginPage.loginStore];
                    titora_login_close(123);
                    assert(loginPage && first != loginPage);
                    if (!i) [loginPage.window performClose:nil];
                    else titora_login_close(i+1);
                    assert(!loginPage && closedID == 1 && pages.count == 1);
                }
                [first newPage:nil];
                TTBrowserPage *next = pages.lastObject;
                [alive addObject:next];
                [alive addObject:next.web];
                assert(first != next && pages.count == 2);
                assert(first.window.tabbedWindows.count == 2);
                [next.window performClose:nil];
                assert(pages.count == 1 && session);
                if (i % 2 == 0) [first.window performClose:nil];
                else titora_browser_close();
                titora_browser_close();
                assert(!titora_browser_has_windows() && !session);
            }
            @autoreleasepool { settle(); }
        }
        for (int n = 0; n < 40 && alive.count; n++) {
            @autoreleasepool { settle(); }
        }
        if (alive.allObjects.count) {
            for (id object in alive.allObjects) NSLog(@"Retained %@", [object class]);
            return 1;
        }
        puts("PASS 12 sessions, 24 tabs, all controllers, WebViews and stores released");
        return 0;
    }
}
