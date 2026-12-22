// A separate Cocoa loop owns CEF. The workspace has no bindings in these pages.
#import <Cocoa/Cocoa.h>
#include "include/cef_app.h"
#include "include/cef_application_mac.h"
#include "include/cef_scheme.h"
#include "include/cef_parser.h"
#include "include/cef_urlrequest.h"
#include "include/wrapper/cef_library_loader.h"
#include "include/wrapper/cef_stream_resource_handler.h"
#include <atomic>
#include <map>
#include <sys/stat.h>

@interface BrowserApplication : NSApplication <CefAppProtocol>
@property(nonatomic, getter=isHandlingSendEvent) BOOL handlingSendEvent;
@end

@implementation BrowserApplication
- (void)sendEvent:(NSEvent*)event {
  CefScopedSendingEvent sending;
  [super sendEvent:event];
}
@end

namespace {
constexpr char kHome[] = "https://home.titora.invalid/";
NSDictionary* ReadMessage() {
  char line[32768];
  if (!fgets(line, sizeof(line), stdin) || !strchr(line, '\n')) return nil;
  NSData* data = [NSData dataWithBytes:line length:strlen(line)];
  id msg = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![msg isKindOfClass:NSDictionary.class] || ![msg[@"url"] isKindOfClass:NSString.class])
    return nil;
  NSString* url = msg[@"url"];
  if (url.length) {
    NSURL* address = [NSURL URLWithString:url];
    if (!address.host.length || address.user || address.password ||
        ![@[@"https", @"http"] containsObject:address.scheme.lowercaseString]) return nil;
  }
  return msg;
}

class Home final : public CefSchemeHandlerFactory {
 public:
  explicit Home(NSDictionary* config) {
    NSString* path = [NSBundle.mainBundle pathForResource:@"home" ofType:@"html"];
    NSString* html = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
    html = [html stringByReplacingOccurrencesOfString:@"__LANG__"
                                         withString:[config[@"chinese"] boolValue] ? @"zh-CN" : @"en"];
    html = [html stringByReplacingOccurrencesOfString:@"__ROUTE__"
                                         withString:[config[@"port"] intValue] ? @"proxy" : @"system"];
    html = [html stringByReplacingOccurrencesOfString:@"__STORAGE__" withString:@"profile"];
    if ([config[@"fixture"] boolValue])
      html = [html stringByReplacingOccurrencesOfString:@"connect-src https://get.geojs.io"
                                            withString:@"connect-src 'none'"];
    content_ = [html dataUsingEncoding:NSUTF8StringEncoding];
  }

  CefRefPtr<CefResourceHandler> Create(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>,
      const CefString&, CefRefPtr<CefRequest>) override {
    auto stream = CefStreamReader::CreateForData(const_cast<void*>(content_.bytes), content_.length);
    CefResponse::HeaderMap headers = {{"Cache-Control", "no-store"}, {"X-Frame-Options", "DENY"}};
    return new CefStreamResourceHandler(200, "OK", "text/html", headers, stream);
  }
 private:
  NSData* content_;
  IMPLEMENT_REFCOUNTING(Home);
};

class Browser final : public CefApp, public CefBrowserProcessHandler, public CefClient,
                      public CefLifeSpanHandler, public CefURLRequestClient,
                      public CefRequestHandler, public CefLoadHandler {
 public:
  explicit Browser(NSDictionary* config)
      : config_(config), port_([config[@"port"] intValue]),
        password_([config[@"password"] UTF8String]) {}

  CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override { return this; }
  CefRefPtr<CefClient> GetDefaultClient() override { return this; }
  CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
  CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }
  CefRefPtr<CefRequestHandler> GetRequestHandler() override { return this; }
  bool OnBeforeBrowse(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame,
                      CefRefPtr<CefRequest> request, bool, bool) override {
    if (!frame->IsMain()) return false;
    const auto url = request->GetURL().ToString();
    if (url == "chrome://newtab/" || url == "chrome://new-tab-page/") {
      frame->LoadURL(kHome);
      return true;
    }
    if (url == "about:blank") return false;
    CefURLParts parts;
    return !CefParseURL(url, parts) || (CefString(&parts.scheme) != "https" &&
           CefString(&parts.scheme) != "http") || parts.username.length || parts.password.length;
  }
  bool OnAlreadyRunningAppRelaunch(CefRefPtr<CefCommandLine>, const CefString&) override {
    return true;
  }
  void OnBeforeCommandLineProcessing(const CefString& type, CefRefPtr<CefCommandLine> cmd) override {
    if (!type.empty()) return;
    for (const char* flag : {"no-first-run", "no-default-browser-check", "disable-background-networking",
                             "disable-component-update", "disable-sync", "disable-quic"})
      cmd->AppendSwitch(flag);
    if (port_) {
      cmd->AppendSwitchWithValue("proxy-server", "http://127.0.0.1:" + std::to_string(port_));
      cmd->AppendSwitchWithValue("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");
    }
    if ([config_[@"fixture"] boolValue]) {
      cmd->AppendSwitch("use-mock-keychain");
      cmd->AppendSwitchWithValue("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");
    }
  }
  using CefRequestHandler::GetAuthCredentials;
  bool GetAuthCredentials(bool proxy,
      const CefString& host, int port, const CefString&, const CefString& scheme,
      CefRefPtr<CefAuthCallback> callback) override {
    if (!proxy || !port_ || host != "127.0.0.1" || port != port_ || scheme != "basic" ||
        authenticated_.exchange(true)) return false;
    callback->Continue("titora", password_);
    return true;
  }
  void OnContextInitialized() override {
    if (!CefRegisterSchemeHandlerFactory("https", "home.titora.invalid", new Home(config_)))
      return Close();
    if (!port_) return Open(config_[@"url"]);
    // Prime Chromium's proxy auth cache before creating any windows. The
    // reserved name is rejected locally by Mihomo, after successful auth.
    auto request = CefRequest::Create();
    request->SetURL("http://proxy-check.titora.invalid/");
    request->SetFlags(UR_FLAG_DISABLE_CACHE | UR_FLAG_ALLOW_STORED_CREDENTIALS |
                      UR_FLAG_NO_DOWNLOAD_DATA | UR_FLAG_STOP_ON_REDIRECT);
    if (!CefURLRequest::Create(request, this, nullptr)) Close();
  }
  void OnUploadProgress(CefRefPtr<CefURLRequest>, int64_t, int64_t) override {}
  void OnDownloadProgress(CefRefPtr<CefURLRequest>, int64_t, int64_t) override {}
  void OnDownloadData(CefRefPtr<CefURLRequest>, const void*, size_t) override {}
  void OnRequestComplete(CefRefPtr<CefURLRequest> request) override {
    auto response = request->GetResponse();
    if (!authenticated_ || !response || response->GetStatus() != 502) return Close();
    Open(config_[@"url"]);
  }
  void OnLoadEnd(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame, int status) override {
    if (waiting_home_ && frame->IsMain() && frame->GetURL() == kHome && status == 200) {
      waiting_home_ = false;
      Ready();
    }
  }
  void Ready() {
    puts("ready");
    fflush(stdout);
  }
  void Open(NSString* url) {
    if (closing_) return;
    [NSApp activateIgnoringOtherApps:YES];
    if (!url.length && !pages_.empty()) {
      pages_.begin()->second->GetHost()->SetFocus(true);
      Ready();
      return;
    }
    if (pages_.size() >= kMaxPages) {
      puts("limit");
      fflush(stdout);
      return;
    }
    waiting_home_ = !url.length;
    opening_ = true;
    CefWindowInfo info;
    info.runtime_style = CEF_RUNTIME_STYLE_CHROME;
    if (!CefBrowserHost::CreateBrowser(info, this, url.length ? url.UTF8String : kHome,
                                      CefBrowserSettings(), nullptr, nullptr))
      Close();
  }
  void OnAfterCreated(CefRefPtr<CefBrowser> page) override {
    pages_[page->GetIdentifier()] = page;
    if (closing_ || pages_.size() > kMaxPages) return page->GetHost()->CloseBrowser(true);
    if (opening_ && !waiting_home_) Ready();
    opening_ = false;
    if (started_) return;
    started_ = true;
    controller_ = this;
    // EOF means the owner exited or revoked the route. No listening control port.
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      for (;;) {
        @autoreleasepool {
          NSDictionary* msg = ReadMessage();
          dispatch_sync(dispatch_get_main_queue(), ^{
            // The last tab may have closed while the reader was blocked.
            if (!controller_) return;
            if (!msg) controller_->Close();
            else controller_->Open(msg[@"url"]);
          });
          if (!msg) break;
        }
      }
    });
  }
  void OnBeforeClose(CefRefPtr<CefBrowser> page) override {
    pages_.erase(page->GetIdentifier());
    if (pages_.empty()) {
      controller_ = nullptr;
      CefQuitMessageLoop();
    }
  }
  void Close() {
    closing_ = true;
    if (pages_.empty()) CefQuitMessageLoop();
    auto pages = pages_;
    for (auto& entry : pages) entry.second->GetHost()->CloseBrowser(true);
  }
 private:
  NSDictionary* config_;
  const int port_;
  const std::string password_;
  std::atomic_bool authenticated_{false};
  std::map<int, CefRefPtr<CefBrowser>> pages_;
  inline static Browser* controller_ = nullptr;  // Main thread only.
  static constexpr size_t kMaxPages = 6;
  bool opening_ = false;
  bool waiting_home_ = false;
  bool started_ = false;
  bool closing_ = false;
  IMPLEMENT_REFCOUNTING(Browser);
};
}  // namespace

int main(int argc, char** argv) {
  @autoreleasepool {
    if (argc != 1 || isatty(STDIN_FILENO)) return 1;
    NSDictionary* config = ReadMessage();
    NSString* root = config[@"profile"];
    if (![root isKindOfClass:NSString.class] || !root.isAbsolutePath ||
        ![config[@"port"] isKindOfClass:NSNumber.class] ||
        ![config[@"locale"] isKindOfClass:NSString.class] ||
        ![config[@"password"] isKindOfClass:NSString.class]) return 1;
    const NSInteger port = [config[@"port"] integerValue];
    if (port < 0 || port > 65535 || ((port != 0) != ([config[@"password"] length] != 0))) return 1;
    umask(0077);
    // A detached owner must not leave an authenticated browser behind, even
    // during startup or when the UI loop is stalled. Never watch a reused PID.
    pid_t owner = getppid();
    if (owner <= 1) return 1;
    dispatch_source_t watch = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, owner,
        DISPATCH_PROC_EXIT, dispatch_get_global_queue(QOS_CLASS_UTILITY, 0));
    if (!watch) return 1;
    dispatch_source_set_event_handler(watch, ^{
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC),
                     dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{ _exit(1); });
    });
    dispatch_resume(watch);
    if (getppid() != owner) return 1;
    CefScopedLibraryLoader loader;
    if (!loader.LoadInMain()) return 1;
    [BrowserApplication sharedApplication];
    CefSettings settings;
    // CEF's default outermost bundle is TitoraCode.app in a release.
    // Resolve the embedded browser's resources and sandbox helpers instead.
    NSString* bundle = NSBundle.mainBundle.bundlePath;
    NSString* framework = [bundle stringByAppendingPathComponent:
        @"Contents/Frameworks/Chromium Embedded Framework.framework"];
    CefString(&settings.main_bundle_path) = bundle.UTF8String;
    CefString(&settings.framework_dir_path) = framework.UTF8String;
    CefString(&settings.root_cache_path) = root.UTF8String;
    CefString(&settings.cache_path) = [root stringByAppendingPathComponent:@"Default"].UTF8String;
    if ([config[@"locale"] length]) {
      CefString(&settings.locale) = [config[@"locale"] UTF8String];
      CefString(&settings.accept_language_list) = [config[@"locale"] UTF8String];
    }
    settings.log_severity = [config[@"fixture"] boolValue] ? LOGSEVERITY_ERROR : LOGSEVERITY_DISABLE;
    settings.command_line_args_disabled = true;
    if (!CefInitialize(CefMainArgs(argc, argv), settings, new Browser(config), nullptr)) return 1;
    CefRunMessageLoop();
    CefShutdown();
    dispatch_source_cancel(watch);
  }
  return 0;
}
