//! Compiles the macOS Objective-C bridge against Apple Vision, CoreGraphics,
//! CoreImage, and ImageIO when targeting macOS. On other platforms this script
//! is a no-op and `src/ffi.rs` compiles safe platform-unsupported stubs.

fn main() {
    println!("cargo:rerun-if-changed=native/apple_bridge.h");
    println!("cargo:rerun-if-changed=native/apple_bridge.m");

    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "macos" {
        #[cfg(target_os = "macos")]
        {
            cc::Build::new()
                .file("native/apple_bridge.m")
                .include("native")
                .flag("-fobjc-arc")
                .flag("-Wall")
                .flag("-Wextra")
                .compile("oxi_apple_bridge");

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
}
