// Standalone main-thread checks for AppKit ownership and user-initiated close.
// No navigation, Tauri session or persistent browser profile is needed.
#import "../src/browser/macos.m"
#include <assert.h>

static uint64_t closedID;
static void didClose(uint64_t identifier) { closedID = identifier; }

static void settle(void) {
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
}

static void capture(TTBrowserPage *page, const char *path) {
    NSView *view = page.window.contentView;
    NSBitmapImageRep *rep = [view bitmapImageRepForCachingDisplayInRect:view.bounds];
    [view cacheDisplayInRect:view.bounds toBitmapImageRep:rep];
    NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    assert([png writeToFile:[NSString stringWithUTF8String:path] atomically:YES]);
}

int main(int argc, const char **argv) {
    @autoreleasepool {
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
                if (i == 0 && argc == 2) capture(first, argv[1]);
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
