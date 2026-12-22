//! The native engine for the page: jobs, batch, watch folders, models, Apple Vision.

use crate::bridge::{Reply, Request, Result, SharedHost};

/// Answers the commands this side owns; `None` means the command is not one of them.
pub fn handle(_host: &SharedHost, _req: &Request) -> Option<Result<Reply>> {
    None
}

/// Ids of the engine tools this build has, for `app.info`.
pub fn tool_ids() -> Vec<String> {
    Vec::new()
}
