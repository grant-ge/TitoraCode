fn main() {
    println!("cargo:rerun-if-changed=src/bridge.m");
    if std::env::var_os("CARGO_FEATURE_SERVICE").is_some() {
        cc::Build::new()
            .file("src/bridge.m")
            .define("TT_DAEMON", None)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .flag("-mmacosx-version-min=13.0")
            .compile("titora_network");
        for framework in ["Foundation", "Security"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
}
