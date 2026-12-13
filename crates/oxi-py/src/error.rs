//! Python exception classes, one per Oxibench error class.

use oxi::ErrorKind;
use pyo3::exceptions::PyException;
use pyo3::prelude::*;
use pyo3::types::PyDict;

pyo3::create_exception!(
    _oxi,
    OxiError,
    PyException,
    "An Oxibench error. `.code`, `.message`, `.hint`, `.exit_code` and `.location` are set."
);
pyo3::create_exception!(
    _oxi,
    UsageError,
    OxiError,
    "Bad options, paths, recipes or an output that already exists. Exit code 2."
);
pyo3::create_exception!(
    _oxi,
    UnsupportedError,
    OxiError,
    "Unknown format or no conversion route. Exit code 3."
);
pyo3::create_exception!(
    _oxi,
    CorruptError,
    OxiError,
    "The input is corrupt or invalid. Exit code 4."
);
pyo3::create_exception!(
    _oxi,
    LimitError,
    OxiError,
    "A resource limit was exceeded. Exit code 5."
);
pyo3::create_exception!(
    _oxi,
    PasswordError,
    OxiError,
    "A password is required or wrong. Exit code 6."
);
pyo3::create_exception!(
    _oxi,
    CancelledError,
    OxiError,
    "The run was cancelled. Exit code 130."
);

/// Map an engine error onto the matching Python exception.
pub fn to_py(py: Python<'_>, err: &oxi::OxiError) -> PyErr {
    let ty = match err.kind {
        ErrorKind::Usage => py.get_type::<UsageError>(),
        ErrorKind::Unsupported => py.get_type::<UnsupportedError>(),
        ErrorKind::Corrupt => py.get_type::<CorruptError>(),
        ErrorKind::Limit => py.get_type::<LimitError>(),
        ErrorKind::Password => py.get_type::<PasswordError>(),
        ErrorKind::Cancelled => py.get_type::<CancelledError>(),
        ErrorKind::Internal | ErrorKind::Partial => py.get_type::<OxiError>(),
    };
    let obj = match ty.call1((err.message.as_str(),)) {
        Ok(obj) => obj,
        Err(build) => return build,
    };
    if let Err(build) = attach(py, &obj, err) {
        return build;
    }
    PyErr::from_value(obj)
}

fn attach(py: Python<'_>, obj: &Bound<'_, PyAny>, err: &oxi::OxiError) -> PyResult<()> {
    obj.setattr("code", err.code.as_str())?;
    obj.setattr("message", err.message.as_str())?;
    match &err.hint {
        Some(hint) => obj.setattr("hint", hint.as_str())?,
        None => obj.setattr("hint", py.None())?,
    }
    obj.setattr("exit_code", err.exit_code())?;
    match &err.location {
        Some(loc) => {
            let dict = PyDict::new(py);
            if let Some(file) = &loc.file {
                dict.set_item("file", file.as_str())?;
            }
            if let Some(page) = loc.page {
                dict.set_item("page", page)?;
            }
            if let Some(offset) = loc.offset {
                dict.set_item("offset", offset)?;
            }
            obj.setattr("location", dict)?;
        }
        None => obj.setattr("location", py.None())?,
    }
    Ok(())
}

/// An internal binding failure, not an engine error.
pub fn internal(py: Python<'_>, message: impl Into<String>) -> PyErr {
    to_py(py, &oxi::OxiError::internal(message.into()))
}
