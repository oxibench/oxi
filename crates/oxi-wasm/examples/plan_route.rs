//! Print the planner's route for `from>to` pairs in this feature set's registry:
//! `cargo run -p oxi-wasm --example plan_route --no-default-features --features all -- png>pdf docx>png`.
//! Used to find which tools a conversion needs, so a small module can carry them.

use oxi::{FormatId, Kind};

fn main() {
    let reg = oxi_wasm::shell::registry();
    for pair in std::env::args().skip(1) {
        let Some((a, b)) = pair.split_once('>') else {
            println!("{pair}: expected from>to");
            continue;
        };
        let (Some(from), Some(to)) = (FormatId::parse(a), FormatId::parse(b)) else {
            println!("{pair}: unknown format");
            continue;
        };
        match oxi::planner::plan(&reg, Kind::Format(from), Kind::Format(to)) {
            Ok(r) => println!(
                "{pair}: {}{}",
                r.steps.join(" | "),
                if r.lossy { "  (lossy)" } else { "" }
            ),
            Err(e) => println!("{pair}: {}", e.message),
        }
    }
}
