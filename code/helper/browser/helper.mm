#import <Foundation/Foundation.h>
#include "include/cef_app.h"
#include "include/cef_sandbox_mac.h"
#include "include/wrapper/cef_library_loader.h"
#include <string>
#include <vector>

int main(int argc, char** argv) {
  CefScopedSandboxContext sandbox;
  if (!sandbox.Initialize(argc, argv)) return 1;
  CefScopedLibraryLoader loader;
  if (!loader.LoadInHelper()) return 1;

  // Chromium starts its post-exit cleanup helper outside the regular child
  // launch path. It does not inherit either nested bundle switch. Without
  // these CEF searches the outer Tauri app and aborts before cleanup.
  if (argc > 1 && std::string_view(argv[1]) == "--type=code-sign-clone-cleanup") {
    @autoreleasepool {
      NSURL* bundle = NSBundle.mainBundle.bundleURL;
      for (int i = 0; i < 3; ++i) bundle = bundle.URLByDeletingLastPathComponent;
      if (![bundle.lastPathComponent isEqual:@"Titora Browser.app"]) return 1;
      std::string path = bundle.path.UTF8String;
      std::string main = "--main-bundle-path=" + path;
      std::string framework = "--framework-dir-path=" + path +
          "/Contents/Frameworks/Chromium Embedded Framework.framework";
      std::vector<char*> args(argv, argv + argc);
      args.insert(args.end(), {main.data(), framework.data(), nullptr});
      return CefExecuteProcess(CefMainArgs(argc + 2, args.data()), nullptr, nullptr);
    }
  }
  return CefExecuteProcess(CefMainArgs(argc, argv), nullptr, nullptr);
}
