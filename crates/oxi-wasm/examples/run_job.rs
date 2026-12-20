//! Run a job natively with this feature set's registry, the way the module does:
//! `cargo run -p oxi-wasm --example run_job --no-default-features --features slides -- '{"format":"png"}' in.pptx out-dir`.
//! Writes each output into `out-dir` and prints the route taken. Used to compare
//! what two modules make of the same conversion without building `.wasm` files.

use std::sync::Arc;

struct Quiet;
impl oxi::Reporter for Quiet {
    fn emit(&self, _event: oxi::Event) {}
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [job, input, out] = args.as_slice() else {
        return Err("usage: run_job <job-json> <input> <out-dir>".into());
    };
    let engine = oxi_wasm::shell::engine(oxi::Config::default())?;
    let name = std::path::Path::new(input)
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::to_string);
    let files = vec![oxi_wasm::shell::InputFile {
        data: std::fs::read(input)?,
        name,
    }];
    for line in oxi_wasm::shell::explain(&engine, job, files.clone())? {
        println!("{line}");
    }
    let job = oxi_wasm::shell::build_job(job, files)?;
    let summary = oxi_wasm::shell::run(&engine, &job, Arc::new(Quiet), oxi::CancelToken::new())?;
    std::fs::create_dir_all(out)?;
    for o in &summary.outputs {
        let path = std::path::Path::new(out).join(&o.path);
        std::fs::write(&path, o.data.as_deref().unwrap_or_default())?;
        println!("wrote {} ({} bytes)", path.display(), o.size);
    }
    Ok(())
}
