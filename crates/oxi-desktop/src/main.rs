//! Oxibench desktop entry point.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::process::ExitCode;

use oxi_desktop::shell::{self, Site};

/// Command line. `--serve`, `--files` and `--self-test` exist in debug builds only.
#[derive(Default)]
#[cfg_attr(not(all(debug_assertions, feature = "window")), allow(dead_code))]
struct Args {
    root: Option<PathBuf>,
    data: Option<PathBuf>,
    serve: Option<u16>,
    files: Option<PathBuf>,
    self_test: Option<PathBuf>,
    open: Vec<PathBuf>,
}

fn parse() -> Result<Args, String> {
    let mut out = Args::default();
    let mut args = std::env::args_os().skip(1);
    while let Some(arg) = args.next() {
        let name = arg.to_string_lossy().into_owned();
        let known = matches!(name.as_str(), "--root" | "--data")
            || cfg!(debug_assertions)
                && matches!(name.as_str(), "--serve" | "--files" | "--self-test");
        if !known {
            if name.starts_with("--") {
                return Err(format!("unknown option {name}"));
            }
            out.open.push(arg.into());
            continue;
        }
        let value = args.next().ok_or(format!("{name} needs a value"))?;
        match name.as_str() {
            "--root" => out.root = Some(value.into()),
            "--data" => out.data = Some(value.into()),
            "--files" => out.files = Some(value.into()),
            "--self-test" => out.self_test = Some(value.into()),
            _ => {
                out.serve = Some(
                    value
                        .to_string_lossy()
                        .parse()
                        .map_err(|_| "--serve needs a port")?,
                );
            }
        }
    }
    Ok(out)
}

fn run() -> Result<(), String> {
    let args = parse()?;
    let site = match &args.root {
        Some(root) => Site::open(root),
        None => Site::find(),
    }
    .ok_or("The app's files are missing. Install Oxibench again.")?;

    #[cfg(debug_assertions)]
    if let Some(port) = args.serve {
        return serve(port, site, args);
    }
    window(site, args)
}

#[cfg(debug_assertions)]
fn serve(port: u16, site: Site, args: Args) -> Result<(), String> {
    use shell::serve::{Scripted, Server};
    // Removed again when the server ends normally; a killed one leaves it to the system.
    let temp = oxi::io::TempDir::new(None).map_err(|e| e.to_string())?;
    let data = args.data.unwrap_or_else(|| temp.path().to_path_buf());
    let server =
        Server::bind(port, site, data, Scripted { files: args.files }).map_err(|e| e.message)?;
    println!("{}", server.url());
    server.app().start();
    server.app().open(args.open);
    server.run();
    Ok(())
}

#[cfg(feature = "window")]
fn window(site: Site, args: Args) -> Result<(), String> {
    let own = args.data.is_some();
    let data = args
        .data
        .or_else(shell::data_dir)
        .ok_or("The home folder is unknown.")?;
    shell::window::run(shell::window::Start {
        site,
        data,
        own_data: own,
        open: args.open,
        #[cfg(debug_assertions)]
        files: args.files,
        #[cfg(debug_assertions)]
        self_test: args.self_test,
    })
}

#[cfg(not(feature = "window"))]
fn window(_: Site, _: Args) -> Result<(), String> {
    Err("This build has no window.".into())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::from(2)
        }
    }
}
