//! Compiles the macOS Objective-C bridge against Apple Vision, CoreGraphics,
//! CoreImage, and ImageIO when targeting macOS. On other targets this script
//! is a no-op and `src/ffi.rs` compiles safe platform-unsupported stubs.
//!
//! The `oxi_apple_testsupport_*` fixture generators are compiled only when the
//! crate is built with debug assertions (dev/test profiles), so release and
//! `cli` builds carry no test-helper symbols. The Rust tests that call them are
//! gated on `debug_assertions` too.

fn main() {
    println!("cargo:rerun-if-changed=native/apple_bridge.h");
    println!("cargo:rerun-if-changed=native/apple_bridge.m");
    println!("cargo:rerun-if-changed=build.rs");

    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "macos" {
        let mut build = cc::Build::new();
        build
            .file("native/apple_bridge.m")
            .include("native")
            .flag("-fobjc-arc")
            .flag("-Wall")
            .flag("-Wextra");
        if std::env::var_os("CARGO_CFG_DEBUG_ASSERTIONS").is_some() {
            build.define("OXI_APPLE_TESTSUPPORT", "1");
        }
        build.compile("oxi_apple_bridge");

        for framework in [
            "Foundation",
            "CoreFoundation",
            "CoreGraphics",
            "CoreImage",
            "CoreText",
            "CoreVideo",
            "ImageIO",
            "UniformTypeIdentifiers",
            "Vision",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
}
