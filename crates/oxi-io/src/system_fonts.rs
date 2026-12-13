//! The platform's font directories, for shells that let layout fall back to
//! system fonts for characters the bundled fonts cannot draw.
//!
//! `Ctx` has one list of font directories, whose fonts win over the bundled
//! ones. System fonts must not: a Latin document has to look the same on every
//! machine. So the shells append [`SYSTEM_FONTS_MARKER`] and then the system
//! directories to `Ctx::font_dirs`; `oxi-render` treats every directory after
//! the marker as fallback only, used for characters no other font covers.
//!
//! Nothing here touches the file system: the directories are computed from the
//! platform and environment variables only. `oxi-render` lists them the first
//! time a document needs a character the bundled fonts lack.

use std::path::PathBuf;

/// The entry in `Ctx::font_dirs` after which every directory is a
/// fallback-only system font directory. It holds a NUL byte, so it is never a
/// real path, and code that tries to read it as a directory gets an error.
/// `oxi-render` spells the same marker; a test there checks they agree.
pub const SYSTEM_FONTS_MARKER: &str = "\u{0}oxi:system-fonts";

/// Environment variable that turns the system font fallback off when set to
/// anything other than empty, `0`, `false` or `no`.
pub const NO_SYSTEM_FONTS_ENV: &str = "OXI_NO_SYSTEM_FONTS";

/// Whether `OXI_NO_SYSTEM_FONTS` asks to leave system fonts out.
pub fn system_fonts_disabled_by_env() -> bool {
    std::env::var(NO_SYSTEM_FONTS_ENV).is_ok_and(|v| env_is_true(&v))
}

fn env_is_true(v: &str) -> bool {
    let v = v.trim().to_ascii_lowercase();
    !matches!(v.as_str(), "" | "0" | "false" | "no" | "off")
}

/// Font directories of this platform, most specific first. They need not
/// exist. Empty on WebAssembly.
pub fn system_font_dirs() -> Vec<PathBuf> {
    let var = |k: &str| {
        std::env::var_os(k)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    platform_dirs(&var)
}

#[cfg(target_os = "macos")]
fn platform_dirs(var: &dyn Fn(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/System/Library/Fonts"),
        PathBuf::from("/Library/Fonts"),
    ];
    if let Some(home) = var("HOME") {
        dirs.push(home.join("Library/Fonts"));
    }
    dirs
}

#[cfg(windows)]
fn platform_dirs(var: &dyn Fn(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    match var("WINDIR").or_else(|| var("SystemRoot")) {
        Some(w) => dirs.push(w.join("Fonts")),
        None => dirs.push(PathBuf::from(r"C:\Windows\Fonts")),
    }
    if let Some(local) = var("LOCALAPPDATA") {
        dirs.push(local.join(r"Microsoft\Windows\Fonts"));
    }
    dirs
}

#[cfg(all(unix, not(target_os = "macos")))]
fn platform_dirs(var: &dyn Fn(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/usr/share/fonts"),
        PathBuf::from("/usr/local/share/fonts"),
    ];
    if let Some(home) = var("HOME") {
        dirs.push(home.join(".local/share/fonts"));
        dirs.push(home.join(".fonts"));
    }
    if let Some(xdg) = var("XDG_DATA_HOME") {
        let d = xdg.join("fonts");
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    dirs
}

#[cfg(not(any(unix, windows)))]
fn platform_dirs(_var: &dyn Fn(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    Vec::new()
}

/// The font directory list for `Ctx::font_dirs`: `user` directories (whose
/// fonts win over the bundled ones), then, when `system` is true and the
/// platform has any, [`SYSTEM_FONTS_MARKER`] and the system directories
/// (fallback only).
pub fn font_dirs_with_system(user: Vec<PathBuf>, system: bool) -> Vec<PathBuf> {
    let mut dirs = user;
    if system {
        let sys = system_font_dirs();
        if !sys.is_empty() {
            dirs.push(PathBuf::from(SYSTEM_FONTS_MARKER));
            dirs.extend(sys);
        }
    }
    dirs
}

/// [`font_dirs_with_system`] with the system fallback on unless
/// `OXI_NO_SYSTEM_FONTS` turns it off. What a shell calls by default.
pub fn default_font_dirs(user: Vec<PathBuf>) -> Vec<PathBuf> {
    font_dirs_with_system(user, !system_fonts_disabled_by_env())
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn env_values() {
        assert!(env_is_true("1"));
        assert!(env_is_true("yes"));
        assert!(env_is_true("TRUE"));
        assert!(!env_is_true(""));
        assert!(!env_is_true("0"));
        assert!(!env_is_true(" false "));
        assert!(!env_is_true("no"));
    }

    #[test]
    fn marker_follows_user_dirs() {
        let user = vec![PathBuf::from("/my/fonts")];
        let dirs = font_dirs_with_system(user.clone(), true);
        assert_eq!(dirs.first(), Some(&PathBuf::from("/my/fonts")));
        if !system_font_dirs().is_empty() {
            assert_eq!(dirs.get(1), Some(&PathBuf::from(SYSTEM_FONTS_MARKER)));
            assert!(dirs.len() > 2);
        }
        assert_eq!(font_dirs_with_system(user.clone(), false), user);
    }

    #[test]
    fn marker_is_not_a_directory() {
        assert!(SYSTEM_FONTS_MARKER.contains('\0'));
        assert!(std::fs::read_dir(SYSTEM_FONTS_MARKER).is_err());
    }

    #[test]
    fn dirs_from_environment() {
        let home = |k: &str| (k == "HOME").then(|| PathBuf::from("/home/u"));
        let dirs = platform_dirs(&home);
        #[cfg(target_os = "macos")]
        {
            assert!(dirs.contains(&PathBuf::from("/System/Library/Fonts")));
            assert!(dirs.contains(&PathBuf::from("/home/u/Library/Fonts")));
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            assert!(dirs.contains(&PathBuf::from("/usr/share/fonts")));
            assert!(dirs.contains(&PathBuf::from("/home/u/.local/share/fonts")));
        }
        #[cfg(windows)]
        assert!(!dirs.is_empty());
        let _ = dirs;
    }
}
