//! Private extension module `oxi._oxi`.
//!
//! The importable package is `oxi` (distribution name `oxibench`). Python
//! builds jobs and turns results into dicts; this module only runs a job,
//! probes bytes, lists the registry and explains a job.

mod engine;
mod error;

use engine::{CancelHandle, Engine};
use error::{
    CancelledError, CorruptError, LimitError, OxiError, PasswordError, UnsupportedError, UsageError,
};
use pyo3::prelude::*;

/// Panic on purpose. Python's PyO3 boundary turns this into an exception.
#[pyfunction]
#[allow(clippy::panic)]
fn _trigger_panic() {
    panic!("oxi-py panic test");
}

/// The native module. Import it as `oxi._oxi`; call `oxi` from Python.
#[pymodule]
fn _oxi(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<Engine>()?;
    m.add_class::<CancelHandle>()?;
    m.add("OxiError", m.py().get_type::<OxiError>())?;
    m.add("UsageError", m.py().get_type::<UsageError>())?;
    m.add("UnsupportedError", m.py().get_type::<UnsupportedError>())?;
    m.add("CorruptError", m.py().get_type::<CorruptError>())?;
    m.add("LimitError", m.py().get_type::<LimitError>())?;
    m.add("PasswordError", m.py().get_type::<PasswordError>())?;
    m.add("CancelledError", m.py().get_type::<CancelledError>())?;
    m.add_function(wrap_pyfunction!(_trigger_panic, m)?)?;
    Ok(())
}
