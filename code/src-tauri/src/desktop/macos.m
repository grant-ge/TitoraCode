// AppKit bridge. Only the login-item query/mutation may run off the main thread.
#import <AppKit/AppKit.h>
#import <ServiceManagement/ServiceManagement.h>
#import <notify.h>

typedef int (*TTEvent)(int);
enum { TTShow=1, TTHide, TTSleep, TTWake, TTTerminals, TTNetwork, TTQuit, TTBackground, TTForeground, TTChat, TTRetry };
@interface TTDesktop : NSObject <NSMenuDelegate>
@property(nonatomic, weak) NSWindow *window;
@property(nonatomic, strong) NSStatusItem *item;
@property(nonatomic, strong) NSButton *retry;
@property(nonatomic) TTEvent event;
@property(nonatomic) BOOL chinese;
@property(nonatomic) int token;
@property(nonatomic) BOOL registered;
@end
static TTDesktop *desktop;

@implementation TTDesktop
- (void)add:(NSString *)label action:(SEL)action {
    NSMenuItem *entry = [[NSMenuItem alloc] initWithTitle:label action:action keyEquivalent:@""];
    entry.target = self;
    entry.enabled = action != NULL;
    [self.item.menu addItem:entry];
}
- (void)menuNeedsUpdate:(NSMenu *)menu {
    [menu removeAllItems];
    BOOL zh = self.chinese;
    int count = self.event(TTTerminals);
    NSArray *routes = zh ? @[@"系统网络", @"应用代理", @"全机 TUN", @"正在验证网络", @"网络异常", @"系统代理"]
                         : @[@"System network", @"App proxy", @"Device TUN", @"Checking network", @"Network error", @"System proxy"];
    int route = self.event(TTNetwork);
    [self add:[NSString stringWithFormat:zh ? @"运行中的终端 %d" : @"Running terminals  %d", count] action:NULL];
    [self add:routes[route >= 0 && route <= 5 ? route : 4] action:NULL];
    [menu addItem:NSMenuItem.separatorItem];
    [self add:zh ? @"打开工作台" : @"Show workspace" action:@selector(show:)];
    if (self.window.visible && !self.window.miniaturized && !NSApp.hidden)
        [self add:zh ? @"隐藏工作台" : @"Hide workspace" action:@selector(hide:)];
    [menu addItem:NSMenuItem.separatorItem];
    [self add:zh ? @"退出 TitoraCode" : @"Quit TitoraCode" action:@selector(quit:)];
}
- (void)show:(id)sender {
#ifdef TT_DESKTOP_TEST
    if (self.window.ignoresMouseEvents) {
        self.event(TTShow);
        return;
    }
#endif
    [NSApp unhide:nil];
    if (@available(macOS 14, *)) [NSApp activate];
    else [NSApp activateIgnoringOtherApps:YES];
    self.event(TTShow);
}
- (void)hide:(id)sender { self.event(TTHide); }
- (void)quit:(id)sender {
    if (self.event(TTTerminals) || self.event(TTChat) || self.event(TTNetwork) == 2) {
        NSAlert *alert = [NSAlert new];
        alert.messageText = self.chinese ? @"退出 TitoraCode？" : @"Quit TitoraCode?";
        alert.informativeText = self.chinese ? @"退出会结束终端和聊天任务，并断开代理。隐藏工作台可保留任务。"
            : @"Quitting ends terminal and chat jobs and disconnects the proxy. Hide the workspace to keep them running.";
        [alert addButtonWithTitle:self.chinese ? @"取消" : @"Cancel"];
        [alert addButtonWithTitle:self.chinese ? @"退出" : @"Quit"];
        if (@available(macOS 14, *)) [NSApp activate];
        else [NSApp activateIgnoringOtherApps:YES];
        if ([alert runModal] != NSAlertSecondButtonReturn) return;
    }
    self.event(TTQuit);
}
- (void)willSleep:(NSNotification *)note { self.event(TTSleep); }
- (void)didWake:(NSNotification *)note { self.event(TTWake); }
- (void)background:(NSNotification *)note { self.event(TTBackground); }
- (void)foreground:(NSNotification *)note {
    if (!NSApp.hidden && self.window.visible && !self.window.miniaturized) self.event(TTForeground);
}
- (void)retryWorkspace:(NSButton *)button {
    if (self.event(TTRetry)) {
        [button removeFromSuperview];
        self.retry = nil;
    }
}
- (void)setMenuVisible:(BOOL)visible {
    if (visible && !self.item) {
        self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
        NSStatusBarButton *button = self.item.button;
        if (@available(macOS 11, *)) {
            button.image = [NSImage imageWithSystemSymbolName:@"terminal" accessibilityDescription:@"TitoraCode"];
        }
        if (!button.image) button.title = @">_";
        button.toolTip = NSBundle.mainBundle.infoDictionary[@"CFBundleDisplayName"] ?: @"TitoraCode";
        NSMenu *menu = [NSMenu new];
        menu.autoenablesItems = NO;
        menu.delegate = self;
        self.item.menu = menu;
    } else if (!visible && self.item) {
        self.item.menu.delegate = nil;
        [NSStatusBar.systemStatusBar removeStatusItem:self.item];
        self.item = nil;
    }
}
@end

// Cross-instance notifications can only bring an existing window forward.
// The exclusive workspace lock, not this best-effort message, selects the owner.
void tt_desktop_signal(const char *name) { notify_post(name); }
void tt_desktop_start(void *window, const char *name, TTEvent event) {
    desktop = [TTDesktop new];
    desktop.window = (__bridge NSWindow *)window;
    desktop.event = event;
    int token;
    if (notify_register_dispatch(name, &token, dispatch_get_main_queue(), ^(int t) {
        if (desktop.registered && desktop.token == t) [desktop show:nil];
    }) == NOTIFY_STATUS_OK) {
        desktop.token = token;
        desktop.registered = YES;
    }
    NSNotificationCenter *power = NSWorkspace.sharedWorkspace.notificationCenter;
    [power addObserver:desktop selector:@selector(willSleep:) name:NSWorkspaceWillSleepNotification object:nil];
    [power addObserver:desktop selector:@selector(didWake:) name:NSWorkspaceDidWakeNotification object:nil];
    NSNotificationCenter *ui = NSNotificationCenter.defaultCenter;
    [ui addObserver:desktop selector:@selector(background:) name:NSWindowDidMiniaturizeNotification object:desktop.window];
    [ui addObserver:desktop selector:@selector(foreground:) name:NSWindowDidDeminiaturizeNotification object:desktop.window];
    [ui addObserver:desktop selector:@selector(background:) name:NSApplicationDidHideNotification object:NSApp];
    [ui addObserver:desktop selector:@selector(foreground:) name:NSApplicationDidUnhideNotification object:NSApp];
    // Unhide can arrive before the window has been ordered back in.
    [ui addObserver:desktop selector:@selector(foreground:) name:NSWindowDidBecomeKeyNotification object:desktop.window];
}
// Remains usable even if the web content process cannot start.
void tt_desktop_retry(void) {
    NSView *root = desktop.window.contentView;
    if (!root || desktop.retry) return;
    NSString *title = desktop.chinese ? @"工作台显示异常，点击重新加载" : @"Workspace stopped. Click to reload";
    NSButton *button = [NSButton buttonWithTitle:title target:desktop action:@selector(retryWorkspace:)];
    button.translatesAutoresizingMaskIntoConstraints = NO;
    [root addSubview:button positioned:NSWindowAbove relativeTo:nil];
    [NSLayoutConstraint activateConstraints:@[
        [button.centerXAnchor constraintEqualToAnchor:root.centerXAnchor],
        [button.centerYAnchor constraintEqualToAnchor:root.centerYAnchor]
    ]];
    desktop.retry = button;
}
#ifdef TT_DESKTOP_TEST
// Preserve actual WebKit visibility and frame scheduling without taking input.
void tt_desktop_test_show(void) {
    NSWindow *window = desktop.window;
    window.ignoresMouseEvents = YES;
    window.alphaValue = 0.02;
    // Optional for unattended render runs on a shared desktop. Do not
    // activate the app, follow other Spaces or override WebKit visibility.
    if ([NSProcessInfo.processInfo.environment[@"TITORA_TEST_PANEL"] isEqualToString:@"1"]) {
        window.level = NSNormalWindowLevel + 1;
    }
    [window orderFront:nil];
}
void tt_desktop_test_click(void) {
    [desktop.retry performClick:nil];
}
#endif
void tt_desktop_stop(void) {
    if (!desktop) return;
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:desktop];
    [NSNotificationCenter.defaultCenter removeObserver:desktop];
    if (desktop.registered) notify_cancel(desktop.token);
    [desktop.retry removeFromSuperview];
    [desktop setMenuVisible:NO];
    desktop = nil;
}
bool tt_desktop_menu(bool visible, bool chinese) {
    desktop.chinese = chinese;
    [desktop setMenuVisible:visible];
    return desktop && (desktop.item != nil) == visible;
}
void tt_login_settings(void) {
    if (@available(macOS 13, *)) [SMAppService openSystemSettingsLoginItems];
}

int tt_login_item(int operation) {
    @autoreleasepool {
        if (@available(macOS 13, *)) {
            NSBundle *app = NSBundle.mainBundle;
            if (![app.bundlePath.pathExtension isEqual:@"app"]) return -2;
            NSNumber *readOnly = nil;
            if (![app.bundleURL getResourceValue:&readOnly forKey:NSURLVolumeIsReadOnlyKey error:nil] ||
                readOnly.boolValue || [app.bundlePath containsString:@"/AppTranslocation/"]) return -2;
            SMAppService *item = SMAppService.mainAppService;
            NSError *error = nil;
            if (operation == 1 && item.status == SMAppServiceStatusNotRegistered)
                [item registerAndReturnError:&error];
            if (operation == 2 && (item.status == SMAppServiceStatusEnabled || item.status == SMAppServiceStatusRequiresApproval))
                [item unregisterAndReturnError:&error];
            SMAppServiceStatus status = item.status;
            if (error && !(operation == 1 && status == SMAppServiceStatusRequiresApproval)) return -3;
            switch (status) {
                case SMAppServiceStatusNotRegistered: return 0;
                case SMAppServiceStatusEnabled: return 1;
                case SMAppServiceStatusRequiresApproval: return 2;
                default: return -2;
            }
        }
        return -1;
    }
}

// Secret proxy exports stay on this Mac. Never clear a newer clipboard item.
bool tt_copy_proxy(const char *text, bool sensitive) {
    if (![NSThread isMainThread] || !text) return false;
    NSPasteboard *board = NSPasteboard.generalPasteboard;
    NSString *value = [NSString stringWithUTF8String:text];
    if (!value) return false;
    [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
    if (sensitive) [board setData:NSData.data forType:@"org.nspasteboard.ConcealedType"];
    if (![board setString:value forType:NSPasteboardTypeString]) return false;
    if (sensitive) {
        NSInteger generation = board.changeCount;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            if (board.changeCount == generation) [board clearContents];
        });
    }
    return true;
}
