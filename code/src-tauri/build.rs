fn main() {
    #[cfg(target_os = "macos")]
    {
        let source = "src/browser/macos.m";
        println!("cargo:rerun-if-changed={source}");
        println!("cargo:rerun-if-changed=src/desktop/macos.m");
        println!("cargo:rerun-if-changed=../helper/tunnel/src/bridge.m");
        let mut native = cc::Build::new();
        if std::env::var_os("CARGO_CFG_DEBUG_ASSERTIONS").is_some() {
            native.define("TT_BROWSER_TEST", None);
            native.define("TT_DESKTOP_TEST", None);
        }
        native
            .file(source)
            .file("../helper/tunnel/src/bridge.m")
            .file("src/desktop/macos.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("titora_browser");
        for framework in ["AppKit", "WebKit", "Network", "ServiceManagement"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
