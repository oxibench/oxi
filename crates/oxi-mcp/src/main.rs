//! `oxi-mcp`: Model Context Protocol server for Oxibench.

mod cli;

fn main() -> std::process::ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match cli::parse(&args) {
        Ok(cli::Cli::Help) => {
            println!("{}", cli::help_text());
            std::process::ExitCode::SUCCESS
        }
        Ok(cli::Cli::Version) => {
            println!("oxi-mcp {}", env!("CARGO_PKG_VERSION"));
            std::process::ExitCode::SUCCESS
        }
        Ok(cli::Cli::Serve(config)) => match oxi_mcp::serve_stdio(*config) {
            Ok(()) => std::process::ExitCode::SUCCESS,
            Err(err) => fail(&err),
        },
        Err(err) => fail(&err),
    }
}

fn fail(err: &oxi::OxiError) -> std::process::ExitCode {
    eprintln!("oxi-mcp: {err}");
    std::process::ExitCode::from(u8::try_from(err.exit_code()).unwrap_or(1))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod cli_tests {
    use super::cli::{Cli, parse};

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    #[test]
    fn flags_fill_the_config() {
        let Cli::Serve(config) = parse(&args(&[
            "--allow-dir",
            "/tmp/a",
            "--allow-dir=/tmp/b",
            "--jobs",
            "2",
            "--mem-limit",
            "64M",
            "--timeout=30s",
            "--deterministic",
            "-X",
        ]))
        .unwrap() else {
            panic!("expected serve");
        };
        assert_eq!(config.allow_dirs.len(), 2);
        assert_eq!(config.engine_config.jobs, 2);
        assert_eq!(config.engine_config.mem_limit, 64 << 20);
        assert_eq!(config.engine_config.limits.timeout_ms, 30_000);
        assert!(config.engine_config.deterministic);
        assert!(config.allow_experimental);
        assert!(config.model_dir.is_some() || std::env::var_os("HOME").is_none());
        let Cli::Serve(config) = parse(&args(&["--model-dir", "/tmp/m"])).unwrap() else {
            panic!("expected serve");
        };
        assert_eq!(config.model_dir, Some(std::path::PathBuf::from("/tmp/m")));
        assert!(super::cli::help_text().contains("--model-dir"));
    }

    #[test]
    fn help_version_and_bad_flags() {
        assert!(matches!(parse(&args(&["--help"])).unwrap(), Cli::Help));
        assert!(matches!(parse(&args(&["-V"])).unwrap(), Cli::Version));
        assert_eq!(
            parse(&args(&["--jobs", "nope"])).unwrap_err().code,
            "E-CLI-VALUE"
        );
        assert_eq!(parse(&args(&["--nope"])).unwrap_err().code, "E-USAGE");
        assert_eq!(
            parse(&args(&["--allow-dir"])).unwrap_err().code,
            "E-CLI-VALUE"
        );
        assert!(super::cli::help_text().contains("--allow-dir"));
        assert!(super::cli::help_text().contains("--experimental"));
    }
}
