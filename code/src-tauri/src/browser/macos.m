// All AppKit state belongs to the main thread. Remote content never shares
// the workspace's userContentController, scheme handlers or website data.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <Network/Network.h>
#import <stdatomic.h>

extern const char *titora_browser_home(void);

// Ask Launch Services where a link would go. No page is loaded. Compare
// paths too, since a mounted installer may contain another copy of the app.
bool tt_handles_web_scheme(bool secure) {
    @autoreleasepool {
        NSURL *probe = [NSURL URLWithString:secure ? @"https://example.invalid/" : @"http://example.invalid/"];
        NSURL *target = [NSWorkspace.sharedWorkspace URLForApplicationToOpenURL:probe];
        return [target.URLByResolvingSymlinksInPath.path
            isEqualToString:NSBundle.mainBundle.bundleURL.URLByResolvingSymlinksInPath.path];
    }
}

void tt_request_web_scheme(bool secure, void *context, void (*done)(void *, bool)) {
    [NSWorkspace.sharedWorkspace setDefaultApplicationAtURL:NSBundle.mainBundle.bundleURL
        toOpenURLsWithScheme:secure ? @"https" : @"http"
        completionHandler:^(NSError *error) { done(context, error == nil); }];
}

void titora_browser_preferred_language(char *out, size_t size) {
    @autoreleasepool {
        NSString *language = NSLocale.preferredLanguages.firstObject;
        if (![language getCString:out maxLength:size encoding:NSUTF8StringEncoding]) out[0] = 0;
    }
}

static const NSUInteger MaxPages = 6;
@class TTBrowserPage;
static NSMutableArray<TTBrowserPage *> *pages;
static WKWebsiteDataStore *session;
static TTBrowserPage *loginPage;
typedef void (*TTLoginClosed)(uint64_t);
static uint16_t sessionPort;
// Only this bit crosses threads. A route transition can skip the UI queue
// entirely when no browser is open.
static atomic_bool hasPages;

@interface TTBrowserWindow : NSWindow
@property(nonatomic, weak) NSTextField *location;
@end
@implementation TTBrowserWindow
- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if ((event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask) == NSEventModifierFlagCommand &&
        [event.charactersIgnoringModifiers.lowercaseString isEqual:@"l"]) {
        [self makeFirstResponder:self.location];
        [self.location selectText:nil];
        return YES;
    }
    return [super performKeyEquivalent:event];
}
@end

static BOOL validURL(NSURL *url) {
    NSString *scheme = url.scheme.lowercaseString;
    return ([scheme isEqual:@"http"] || [scheme isEqual:@"https"]) &&
        url.host.length && !url.user && !url.password && url.absoluteString.length <= 16384;
}

static WKWebsiteDataStore *makeSession(uint16_t port, const char *password) {
    WKWebsiteDataStore *store = [WKWebsiteDataStore nonPersistentDataStore];
    if (!port) return store;
    if (@available(macOS 14.0, *)) {
        if (!password || !*password) return nil;
        NSString *service = [NSString stringWithFormat:@"%u", port];
        nw_endpoint_t endpoint = nw_endpoint_create_host("127.0.0.1", service.UTF8String);
        if (!endpoint) return nil;
        nw_proxy_config_t proxy = nw_proxy_config_create_http_connect(endpoint, NULL);
        if (!proxy) return nil;
        nw_proxy_config_set_username_and_password(proxy, "titora", password);
        nw_proxy_config_set_failover_allowed(proxy, false);
        // Local dev servers and OAuth callbacks belong to this Mac.
        for (NSString *host in @[@"localhost", @"127.0.0.1", @"::1"]) {
            nw_proxy_config_add_excluded_domain(proxy, host.UTF8String);
        }
        store.proxyConfigurations = @[proxy];
        return store.proxyConfigurations.count == 1 ? store : nil;
    }
    return nil;
}

@interface TTBrowserPage : NSWindowController <NSWindowDelegate, WKNavigationDelegate, WKUIDelegate>
@property(nonatomic) BOOL chinese;
@property(nonatomic) uint64_t loginID;
@property(nonatomic) TTLoginClosed onLoginClosed;
@property(nonatomic, strong) WKWebsiteDataStore *loginStore;
@property(nonatomic) BOOL loginProxy;
@property(nonatomic, strong) WKWebView *web;
@property(nonatomic, strong) NSTextField *address;
@property(nonatomic, strong) NSTextField *notice;
@property(nonatomic) BOOL home;
@property(nonatomic, strong) NSButton *back;
@property(nonatomic, strong) NSButton *forward;
@property(nonatomic, strong) NSButton *reload;
@property(nonatomic, strong) NSURL *requested;
- (void)present:(NSURL *)url;
@end

static TTBrowserPage *currentPage(void) {
    for (TTBrowserPage *page in pages) {
        if (page.window.isKeyWindow || page.window.isVisible) return page;
    }
    return pages.lastObject;
}

@implementation TTBrowserPage

- (NSButton *)button:(NSString *)text hint:(NSString *)hint action:(SEL)action {
    NSButton *button = [NSButton buttonWithTitle:text target:self action:action];
    button.toolTip = hint;
    button.accessibilityLabel = hint;
    button.bezelStyle = NSBezelStyleTexturedRounded;
    return button;
}

- (void)present:(NSURL *)url {
    BOOL login = self.loginID != 0;
    BOOL proxied = login ? self.loginProxy : sessionPort != 0;
    NSWindow *previous = login ? nil : currentPage().window;
    TTBrowserWindow *window = [[TTBrowserWindow alloc] initWithContentRect:NSMakeRect(0, 0, 980, 680)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
            NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable
        backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO;
    window.minSize = NSMakeSize(510, 340);
    window.tabbingIdentifier = login ? @"com.titora.signin" : @"com.titora.browser";
    window.tabbingMode = NSWindowTabbingModeDisallowed;
    window.title = self.chinese ? @"TitoraCode 浏览器" : @"TitoraCode Browser";
    window.delegate = self;
    self.window = window;

    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    config.websiteDataStore = self.loginStore ?: session;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    config.allowsAirPlayForMediaPlayback = NO;
    self.web = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    self.web.navigationDelegate = self;
    self.web.UIDelegate = self;
    self.web.allowsBackForwardNavigationGestures = YES;

    BOOL zh = self.chinese;
    self.back = [self button:@"‹" hint:zh ? @"后退" : @"Back" action:@selector(goBack:)];
    self.forward = [self button:@"›" hint:zh ? @"前进" : @"Forward" action:@selector(goForward:)];
    self.reload = [self button:@"↻" hint:zh ? @"刷新或停止" : @"Reload or stop" action:@selector(refresh:)];
    self.reload.keyEquivalent = @"r";
    NSButton *add = [self button:@"+" hint:zh ? @"新建标签页" : @"New tab" action:@selector(newPage:)];
    add.keyEquivalent = @"t";
    self.address = [NSTextField textFieldWithString:@""];
    self.address.editable = !login;
    if (!login) window.location = self.address;
    self.address.placeholderString = zh ? @"输入网址，按回车打开" : @"Enter a web address and press Return";
    self.address.bezelStyle = NSTextFieldRoundedBezel;
    self.address.target = self;
    self.address.action = @selector(submit:);
    self.address.cell.sendsActionOnEndEditing = NO;
    self.address.cell.scrollable = YES;
    self.address.cell.wraps = NO;
    [self.address setContentHuggingPriority:1 forOrientation:NSLayoutConstraintOrientationHorizontal];
    [self.address setContentCompressionResistancePriority:1 forOrientation:NSLayoutConstraintOrientationHorizontal];
    NSTextField *scope = [NSTextField labelWithString:proxied ? @"Mihomo" : (zh ? @"系统网络" : @"System")];
    scope.font = [NSFont systemFontOfSize:12 weight:NSFontWeightMedium];
    scope.textColor = proxied ? NSColor.systemBlueColor : NSColor.secondaryLabelColor;
    NSMutableArray *items = [@[self.back, self.forward, self.reload, scope, self.address] mutableCopy];
    if (!login) {
        NSButton *home = [self button:@"⌂" hint:zh ? @"浏览器首页" : @"Home" action:@selector(showHome:)];
        if (@available(macOS 11, *)) {
            home.image = [NSImage imageWithSystemSymbolName:@"house" accessibilityDescription:home.toolTip];
            home.imagePosition = NSImageOnly;
        }
        [items insertObject:home atIndex:3];
        [items addObject:add];
    }
    NSStackView *bar = [NSStackView stackViewWithViews:items];
    bar.edgeInsets = NSEdgeInsetsMake(10, 14, 10, 14);
    bar.wantsLayer = YES;
    bar.layer.backgroundColor = NSColor.windowBackgroundColor.CGColor;
    bar.detachesHiddenViews = NO;
    self.notice = [NSTextField labelWithString:@""];
    self.notice.textColor = NSColor.systemRedColor;
    self.notice.hidden = YES;
    NSStackView *stack = [NSStackView stackViewWithViews:@[bar, self.notice, self.web]];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.alignment = NSLayoutAttributeCenterX;
    stack.spacing = 0;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    NSView *root = window.contentView;
    [root addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.leadingAnchor constraintEqualToAnchor:root.leadingAnchor],
        [stack.trailingAnchor constraintEqualToAnchor:root.trailingAnchor],
        [stack.topAnchor constraintEqualToAnchor:root.topAnchor],
        [stack.bottomAnchor constraintEqualToAnchor:root.bottomAnchor],
        [bar.widthAnchor constraintEqualToAnchor:stack.widthAnchor],
        [self.web.widthAnchor constraintEqualToAnchor:stack.widthAnchor],
        [self.notice.heightAnchor constraintEqualToConstant:28],
    ]];
    [self.web setContentHuggingPriority:1 forOrientation:NSLayoutConstraintOrientationVertical];
    for (NSString *key in @[@"URL", @"loading", @"canGoBack", @"canGoForward"]) {
        [self.web addObserver:self forKeyPath:key options:0 context:NULL];
    }
    [self syncControls];
    if (!login) [pages addObject:self];
    atomic_store(&hasPages, true);
    if (previous) {
        [previous deminiaturize:nil];
        [previous addTabbedWindow:window ordered:NSWindowAbove];
    } else {
        [window center];
    }
    [window makeKeyAndOrderFront:nil];
    if (url) [self navigate:url];
    else {
        [self showHome:nil];
    }
}

- (void)showHome:(id)sender {
    if (self.loginID || !self.web) return;
    self.home = YES;
    self.requested = nil;
    self.notice.hidden = YES;
    self.address.stringValue = @"";
    self.window.title = self.chinese ? @"TitoraCode · 浏览器环境" : @"TitoraCode · Browser environment";
    NSString *html = [NSString stringWithUTF8String:titora_browser_home()];
    html = [html stringByReplacingOccurrencesOfString:@"__LANG__" withString:self.chinese ? @"zh-CN" : @"en"];
    html = [html stringByReplacingOccurrencesOfString:@"__ROUTE__" withString:sessionPort ? @"proxy" : @"system"];
#ifdef TT_BROWSER_TEST
    if (getenv("TITORA_TAURI_SMOKE")) {
        html = [html stringByReplacingOccurrencesOfString:@"connect-src https://get.geojs.io" withString:@"connect-src data:"];
        html = [html stringByReplacingOccurrencesOfString:@"https://get.geojs.io/v1/ip/geo.json"
            withString:@"data:application/json,%7B%22ip%22:%22198.51.100.42%22,%22timezone%22:%22Asia/Tokyo%22%7D"];
    }
#endif
    [self.web loadHTMLString:html baseURL:nil];
    [self.window makeFirstResponder:self.address];
}

- (BOOL)isHomeNavigation:(NSURL *)url {
    return self.home && !self.loginID && [url.absoluteString isEqual:@"about:blank"];
}

- (void)syncControls {
    self.back.enabled = self.web.canGoBack;
    self.forward.enabled = self.web.canGoForward;
    self.reload.title = self.web.loading ? @"×" : @"↻";
    self.reload.enabled = self.home || self.web.loading || self.web.URL || self.requested;
}

- (void)observeValueForKeyPath:(NSString *)key ofObject:(id)object
                        change:(NSDictionary *)change context:(void *)context {
    if (object != self.web) {
        [super observeValueForKeyPath:key ofObject:object change:change context:context];
        return;
    }
    if ([key isEqual:@"URL"] && validURL(self.web.URL)) {
        self.address.stringValue = [self displayAddress:self.web.URL];
        self.window.title = [@"TitoraCode · " stringByAppendingString:self.web.URL.host];
    }
    [self syncControls];
}

- (void)error:(NSString *)message {
    self.notice.stringValue = message;
    self.notice.hidden = NO;
    [self syncControls];
}

// Keep sign-in query strings, fragments and callback codes out of the UI.
- (NSString *)displayAddress:(NSURL *)url {
    if (!self.loginID) return url.absoluteString;
    NSURLComponents *origin = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    origin.path = @"";
    origin.query = nil;
    origin.fragment = nil;
    return origin.string ?: @"";
}

- (void)navigate:(NSURL *)url {
    if (!validURL(url)) {
        [self error:self.chinese ? @"请输入不含账号密码的 HTTP 或 HTTPS 网址" : @"Use an HTTP or HTTPS address without credentials."];
        return;
    }
    self.home = NO;
    self.requested = url;
    self.address.stringValue = [self displayAddress:url];
    self.notice.hidden = YES;
    [self.web loadRequest:[NSURLRequest requestWithURL:url cachePolicy:NSURLRequestUseProtocolCachePolicy timeoutInterval:30]];
}

- (void)submit:(id)sender {
    if (self.loginID) return;
    NSString *text = [self.address.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (![text containsString:@"://"]) {
        NSString *host = [NSURL URLWithString:[@"http://" stringByAppendingString:text]].host.lowercaseString;
        BOOL local = [@[@"localhost", @"127.0.0.1", @"::1", @"[::1]"] containsObject:host];
        text = [(local ? @"http://" : @"https://") stringByAppendingString:text];
    }
    [self navigate:[NSURL URLWithString:text]];
}

- (void)newPage:(id)sender {
    if (self.loginID) return;
    if (pages.count >= MaxPages) {
        [self error:self.chinese ? @"请先关闭一个标签页" : @"Close a tab before opening another."];
        return;
    }
    TTBrowserPage *page = [[TTBrowserPage alloc] init];
    page.chinese = self.chinese;
    [page present:nil];
}

- (void)goBack:(id)sender { [self.web goBack]; }
- (void)goForward:(id)sender { [self.web goForward]; }
- (void)refresh:(id)sender {
    if (self.web.loading) [self.web stopLoading];
    else if (self.home) [self showHome:nil];
    else if (!self.notice.hidden && self.requested) [self navigate:self.requested];
    else [self.web reload];
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    if (self.web && action.targetFrame.mainFrame && [self isHomeNavigation:url]) {
        decide(WKNavigationActionPolicyAllow);
        return;
    }
    if (!validURL(url) || !self.web) {
        decide(WKNavigationActionPolicyCancel);
        return;
    }
    if (!action.targetFrame) {
        decide(WKNavigationActionPolicyCancel);
        if (action.navigationType == WKNavigationTypeLinkActivated) [self navigate:url];
        return;
    }
    if (action.targetFrame.mainFrame) {
        self.home = NO;
        self.requested = url;
        self.notice.hidden = YES;
    }
    decide(WKNavigationActionPolicyAllow);
}

- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
    decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    BOOL allowed = response.canShowMIMEType && (validURL(response.response.URL) ||
        (response.forMainFrame && [self isHomeNavigation:response.response.URL]));
    if (!allowed && response.forMainFrame) {
        [self error:self.chinese ? @"无法显示此内容" : @"This content cannot be displayed."];
    }
    decide(allowed ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}

- (void)failed:(NSError *)err {
    if ([err.domain isEqual:NSURLErrorDomain] && err.code == NSURLErrorCancelled) return;
    [self error:self.chinese ? @"页面加载失败，请检查网络后刷新" : @"Page failed to load. Check the connection and reload."];
}

- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)nav withError:(NSError *)err {
    [self failed:err];
}
- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)nav withError:(NSError *)err {
    [self failed:err];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    [self error:self.chinese ? @"网页进程已退出，刷新后重试" : @"Page process stopped. Reload to retry."];
}

- (void)webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))complete {
    complete(nil);
}

- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
    initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
    decisionHandler:(void (^)(WKPermissionDecision))decide API_AVAILABLE(macos(12.0)) {
    decide(WKPermissionDecisionDeny);
}

- (void)windowWillClose:(NSNotification *)notification {
    self.window.delegate = nil;
    self.web.navigationDelegate = nil;
    self.web.UIDelegate = nil;
    for (NSString *key in @[@"URL", @"loading", @"canGoBack", @"canGoForward"]) {
        [self.web removeObserver:self forKeyPath:key];
    }
    [self.web stopLoading];
    [self.web removeFromSuperview];
    self.web = nil;
    if (self == loginPage) {
        TTLoginClosed notify = self.onLoginClosed;
        uint64_t identifier = self.loginID;
        loginPage = nil;
        if (notify) notify(identifier);
    } else {
        [pages removeObjectIdenticalTo:self];
    }
    if (!pages.count) {
        session = nil;
        sessionPort = 0;
        atomic_store(&hasPages, loginPage != nil);
    }
}
@end

bool titora_browser_has_windows(void) {
    return atomic_load(&hasPages);
}

int titora_login_open(uint64_t identifier, const char *address, bool chinese,
                      uint16_t port, const char *password, TTLoginClosed notify) {
    NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:address]];
    if (!identifier || !validURL(url)) return 1;
    if (loginPage) return 2;
    WKWebsiteDataStore *store = makeSession(port, password);
    if (!store) return 3;
    loginPage = [[TTBrowserPage alloc] init];
    loginPage.loginID = identifier;
    loginPage.chinese = chinese;
    loginPage.loginStore = store;
    loginPage.loginProxy = port != 0;
    loginPage.onLoginClosed = notify;
    [loginPage present:url];
    return 0;
}

void titora_login_close(uint64_t identifier) {
    if (loginPage.loginID != identifier) return;
    loginPage.onLoginClosed = NULL;
    [loginPage.window close];
}

void titora_browser_close(void) {
    [loginPage.window close];
    for (TTBrowserPage *page in pages.copy) [page.window close];
}

int titora_browser_open(const char *address, bool chinese, uint16_t port, const char *password) {
    NSURL *url = address ? [NSURL URLWithString:[NSString stringWithUTF8String:address]] : nil;
    if (address && !validURL(url)) return 1;
    if (session && sessionPort != port) titora_browser_close();
    if (!url && pages.count) {
        TTBrowserPage *page = currentPage();
        [page.window makeKeyAndOrderFront:nil];
        [page.window makeFirstResponder:page.address];
        [page.address selectText:nil];
        return 0;
    }
    if (pages.count >= MaxPages) return 2;
    if (!session) {
        session = makeSession(port, password);
        if (!session) return 3;
        sessionPort = port;
    }
    if (!pages) pages = [NSMutableArray array];
    TTBrowserPage *page = [[TTBrowserPage alloc] init];
    page.chinese = chinese;
    [page present:url];
    return 0;
}

#ifdef TT_BROWSER_TEST
// Only expose a fixed status code to the isolated smoke workspace.
int titora_browser_probe(void) {
    TTBrowserPage *page = pages.lastObject;
    if (!page) return -1;
    if (!page.notice.hidden) return -2;
    if (page.web.loading) return 0;
    if (page.web.bounds.size.width < 200 || page.web.bounds.size.height < 100) return -3;
    if ([page.web.title isEqual:@"TT-ISOLATED"]) return 1;
    if ([page.web.title isEqual:@"TT-TOKYO"]) return 2;
    if ([page.web.title isEqual:@"TT-SINGAPORE"]) return 3;
    if ([page.web.title isEqual:@"TT-SHARED"]) return 4;
    if ([page.web.title isEqual:@"TT-FAIL"]) return -4;
    return 0;
}
#endif
