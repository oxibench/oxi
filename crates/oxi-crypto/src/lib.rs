//! Oxibench: Hashing, encryption and metadata stripping.
//!
//! Tools work on any file (`Kind::Any`):
//!
//! - `crypto.hash`: BLAKE3, SHA-256/384/512, and SHA-1/MD5 for checksum compatibility.
//! - `crypto.verify`: compare against an expected digest or a checksum file.
//! - `crypto.encrypt` / `crypto.decrypt`: the age format, passphrase or X25519.
//! - `crypto.keygen`: a new age X25519 identity.
//! - `crypto.strip`: metadata removal through the file family's own `strip` tool.

mod age_tools;
mod hash;
mod probe;
mod strip;
mod verify;

pub use age_tools::{Decrypt, Encrypt, Keygen};
pub use hash::Hash;
pub use probe::AgeProber;
pub use strip::Strip;
pub use verify::Verify;

use oxi_core::Registry;

/// Register this crate's tools and prober.
pub fn register(reg: &mut Registry) {
    reg.add(Hash);
    reg.add(Verify);
    reg.add(Encrypt);
    reg.add(Decrypt);
    reg.add(Keygen);
    reg.add(Strip);
    reg.add_prober(AgeProber);
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::format::AGE;
    use oxi_core::{Role, Tool};

    #[test]
    fn registers_everything() {
        let mut reg = Registry::new();
        register(&mut reg);
        let ids: Vec<&str> = reg.tools().map(|t| t.id()).collect();
        assert_eq!(
            ids,
            [
                "crypto.decrypt",
                "crypto.encrypt",
                "crypto.hash",
                "crypto.keygen",
                "crypto.strip",
                "crypto.verify"
            ]
        );
        assert!(reg.prober_for(AGE).is_some());
        for t in reg.tools() {
            assert!(
                !t.signature().is_edge(),
                "{} must not be a planner edge",
                t.id()
            );
            assert!(matches!(
                t.signature().role,
                Role::Transform | Role::Inspect
            ));
        }
        assert_eq!(Hash.signature().role, Role::Inspect);
    }
}
