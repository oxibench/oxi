//! Stable-Rust exercise harness for Oxibench parsers.
//!
//! `fuzz_targets/*.rs` call these functions under libFuzzer. Panics propagate
//! so the fuzzer records a crash. `bench/tests/smoke_fuzz.rs` includes this
//! module on stable Rust and asserts that the same calls do not panic.

pub mod exercise;
