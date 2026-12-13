//! Sets the liboxi SONAME / install name for ABI version 1.

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let target = std::env::var("TARGET").unwrap_or_default();
    // ABI 1. Cargo writes `liboxi_capi.so` / `.dylib`; the SONAME is the
    // installed name. Bump it only when `OXI_ABI_VERSION` changes.
    if target.contains("linux")
        || target.contains("freebsd")
        || target.contains("netbsd")
        || target.contains("openbsd")
    {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-soname,liboxi.so.1");
    } else if target.contains("apple") {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-install_name,@rpath/liboxi.1.dylib");
        println!("cargo:rustc-cdylib-link-arg=-Wl,-compatibility_version,1.0.0");
        println!("cargo:rustc-cdylib-link-arg=-Wl,-current_version,1.0.0");
    }
}
