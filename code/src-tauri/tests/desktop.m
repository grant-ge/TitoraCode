// Isolated AppKit lifecycle test. Post notifications only to this process.
#import "../src/desktop/macos.m"
#include <assert.h>
static int events[16];
static int handle(int code) {
    assert(NSThread.isMainThread);
    events[code]++;
    if (code == TTTerminals) return 3;
    if (code == TTNetwork) return 2;
    if (code == TTRetry) return 1;
    return 0;
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 260, 120)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        [window orderBack:nil];
        NSString *key = [@"com.titora.test." stringByAppendingString:NSUUID.UUID.UUIDString];
        NSNotificationCenter *power = NSWorkspace.sharedWorkspace.notificationCenter;
        assert(tt_login_item(0) == -2 || tt_login_item(0) == -1);
        for (int i = 1; i <= 12; ++i) {
            __weak TTDesktop *previous;
            @autoreleasepool {
                tt_desktop_start((__bridge void *)window, key.UTF8String, handle);
                previous = desktop;
                assert(desktop.registered);
                tt_desktop_retry();
                assert(desktop.retry.superview == window.contentView);
                tt_desktop_retry();
                [desktop.retry performClick:nil];
                assert(!desktop.retry && events[TTRetry] == i);
                assert(tt_desktop_menu(true, true));
                NSStatusItem *original = desktop.item;
                [desktop menuNeedsUpdate:original.menu];
                assert([original.menu.itemArray[0].title containsString:@"3"]);
                assert([original.menu.itemArray[1].title isEqual:@"全机 TUN"]);
                assert(tt_desktop_menu(true, false) && original == desktop.item);
                [desktop menuNeedsUpdate:original.menu];
                assert([original.menu.itemArray[1].title isEqual:@"Device TUN"]);
                assert(tt_desktop_menu(false, false) && !desktop.item);
                assert(tt_desktop_menu(true, false));
                [power postNotificationName:NSWorkspaceWillSleepNotification object:nil];
                [power postNotificationName:NSWorkspaceDidWakeNotification object:nil];
                assert(events[TTSleep] == i && events[TTWake] == i);
                [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidMiniaturizeNotification object:window];
                assert(events[TTBackground] == i);
                [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidBecomeKeyNotification object:window];
                assert(events[TTForeground] == i);
                tt_desktop_stop();
                [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidBecomeKeyNotification object:window];
                assert(events[TTForeground] == i);
                [power postNotificationName:NSWorkspaceDidWakeNotification object:nil];
                assert(events[TTWake] == i);
            }
            assert(!previous);
        }
        puts("PASS 12 desktop cycles, menu reuse, language, notifications and cleanup");
    }
}
