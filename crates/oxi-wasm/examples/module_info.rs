//! Print this feature set's module info (tools, reads, writes, routes) as JSON:
//! `cargo run -p oxi-wasm --example module_info --no-default-features --features image`.
//! The same JSON `Engine.info()` gives in the browser; used to check the route
//! table without building a `.wasm`. With `--tools`, print `Engine.tools()`
//! (every tool with its option schema) instead.

fn main() {
    let reg = oxi_wasm::shell::registry();
    if std::env::args().any(|a| a == "--tools") {
        println!("{}", oxi_wasm::shell::tools_json(&reg));
    } else {
        println!("{}", oxi_wasm::shell::module_info(&reg));
    }
}
