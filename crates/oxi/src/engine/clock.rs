//! Wall clock and stopwatch for the engine.
//!
//! Native builds use `std::time`. On `wasm32-unknown-unknown`, `Instant::now()`
//! and `SystemTime::now()` panic, so the clock is JavaScript's `Date.now()`.

#[cfg(not(target_arch = "wasm32"))]
mod imp {
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    /// Measures elapsed wall time.
    #[derive(Clone, Copy)]
    pub(crate) struct Stopwatch(Instant);

    impl Stopwatch {
        pub(crate) fn start() -> Self {
            Self(Instant::now())
        }
        pub(crate) fn elapsed_ms(&self) -> u64 {
            u64::try_from(self.0.elapsed().as_millis()).unwrap_or(u64::MAX)
        }
        /// A closure returning true once `ms` milliseconds have passed.
        pub(crate) fn deadline(ms: u64) -> Option<impl Fn() -> bool + Send + Sync + 'static> {
            let end = Instant::now().checked_add(Duration::from_millis(ms))?;
            Some(move || Instant::now() >= end)
        }
    }

    /// Seconds since the Unix epoch.
    pub(crate) fn epoch_secs() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
    }
}

#[cfg(target_arch = "wasm32")]
mod imp {
    /// Milliseconds since the Unix epoch, from JavaScript `Date.now()`.
    fn now_ms() -> f64 {
        js_sys::Date::now()
    }

    /// Measures elapsed wall time with `Date.now()`.
    #[derive(Clone, Copy)]
    pub(crate) struct Stopwatch(f64);

    impl Stopwatch {
        pub(crate) fn start() -> Self {
            Self(now_ms())
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        pub(crate) fn elapsed_ms(&self) -> u64 {
            // `as` saturates for floats: negative (clock moved back) becomes 0.
            (now_ms() - self.0).max(0.0) as u64
        }
        /// A closure returning true once `ms` milliseconds have passed.
        #[allow(clippy::cast_precision_loss)]
        pub(crate) fn deadline(ms: u64) -> Option<impl Fn() -> bool + Send + Sync + 'static> {
            let end = now_ms() + ms as f64;
            Some(move || now_ms() >= end)
        }
    }

    /// Seconds since the Unix epoch.
    #[allow(clippy::cast_possible_truncation)]
    pub(crate) fn epoch_secs() -> i64 {
        // `as` saturates; NaN becomes 0.
        (now_ms() / 1000.0).floor() as i64
    }
}

pub(crate) use imp::{Stopwatch, epoch_secs};
