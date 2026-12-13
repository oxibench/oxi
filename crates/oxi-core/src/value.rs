//! What flows between tools: [`Value`], [`Blob`] and [`Kind`].

use crate::format::FormatId;
use crate::ir;
use bytes::Bytes;
use std::fmt;
use std::sync::Arc;

/// The IR a value is in.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "snake_case")]
#[allow(missing_docs)]
pub enum IrKind {
    Raster,
    Vector,
    Pages,
    Doc,
    Table,
    Audio,
    Archive,
    Data,
}

/// A node in the planner graph: a file format, an IR, or "anything".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Kind {
    /// Encoded bytes in a specific format.
    Format(FormatId),
    /// A decoded intermediate representation.
    Ir(IrKind),
    /// Any value, passed through untouched. Only valid as a tool input or output,
    /// never as a planner node. Tools declaring it get encoded bytes.
    Any,
}

impl fmt::Display for Kind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Kind::Format(id) => write!(f, "{id}"),
            Kind::Ir(k) => write!(f, "<{}>", format!("{k:?}").to_ascii_lowercase()),
            Kind::Any => f.write_str("*"),
        }
    }
}

impl serde::Serialize for Kind {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

/// Encoded bytes with what is known about them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blob {
    /// The bytes. Cheap to clone; may be backed by a memory map.
    pub data: Bytes,
    /// Format, when known. `None` means "detect before use".
    pub format: Option<FormatId>,
    /// File name hint without directories, such as `report.pdf` or `page-003.png`.
    /// Tools producing several outputs set distinct names.
    pub name: Option<String>,
}

impl Blob {
    /// A blob of known format.
    pub fn new(data: impl Into<Bytes>, format: FormatId) -> Self {
        Self {
            data: data.into(),
            format: Some(format),
            name: None,
        }
    }
    /// A blob whose format must be detected.
    pub fn unknown(data: impl Into<Bytes>) -> Self {
        Self {
            data: data.into(),
            format: None,
            name: None,
        }
    }
    /// Set the file name hint.
    #[must_use]
    pub fn named(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }
    /// File name without its extension, if a name is set.
    pub fn stem(&self) -> Option<&str> {
        let name = self.name.as_deref()?;
        Some(name.rsplit_once('.').map_or(name, |(stem, _)| stem))
    }
}

/// A value passed between tools. IR payloads are reference-counted, so clones are cheap.
#[derive(Debug, Clone)]
#[allow(missing_docs)]
pub enum Value {
    Bytes(Blob),
    Raster(Arc<ir::Raster>),
    Vector(Arc<ir::Vector>),
    Pages(Arc<ir::Pages>),
    Doc(Arc<ir::Doc>),
    Table(Arc<ir::Table>),
    Audio(Arc<ir::Audio>),
    Archive(Arc<ir::Archive>),
    Data(Arc<ir::Data>),
}

impl Value {
    /// The kind of this value. A blob of unknown format has no kind yet.
    pub fn kind(&self) -> Option<Kind> {
        Some(match self {
            Value::Bytes(b) => Kind::Format(b.format?),
            Value::Raster(_) => Kind::Ir(IrKind::Raster),
            Value::Vector(_) => Kind::Ir(IrKind::Vector),
            Value::Pages(_) => Kind::Ir(IrKind::Pages),
            Value::Doc(_) => Kind::Ir(IrKind::Doc),
            Value::Table(_) => Kind::Ir(IrKind::Table),
            Value::Audio(_) => Kind::Ir(IrKind::Audio),
            Value::Archive(_) => Kind::Ir(IrKind::Archive),
            Value::Data(_) => Kind::Ir(IrKind::Data),
        })
    }
}

macro_rules! value_conv {
    ($($variant:ident => $ty:ty, $as_fn:ident, $into_fn:ident;)*) => {
        $(
            impl From<$ty> for Value {
                fn from(v: $ty) -> Self { Value::$variant(Arc::new(v)) }
            }
        )*
        impl Value {
            $(
                #[doc = concat!("Borrow as `", stringify!($ty), "`, or fail with `E-INTERNAL`.")]
                pub fn $as_fn(&self) -> crate::Result<&$ty> {
                    match self {
                        Value::$variant(v) => Ok(v),
                        other => Err(wrong_kind(stringify!($variant), other)),
                    }
                }
                #[doc = concat!("Take as an owned `", stringify!($ty), "`, cloning only if shared.")]
                pub fn $into_fn(self) -> crate::Result<$ty> {
                    match self {
                        Value::$variant(v) => Ok(Arc::unwrap_or_clone(v)),
                        other => Err(wrong_kind(stringify!($variant), &other)),
                    }
                }
            )*
        }
    };
}

value_conv! {
    Raster => ir::Raster, as_raster, into_raster;
    Vector => ir::Vector, as_vector, into_vector;
    Pages => ir::Pages, as_pages, into_pages;
    Doc => ir::Doc, as_doc, into_doc;
    Table => ir::Table, as_table, into_table;
    Audio => ir::Audio, as_audio, into_audio;
    Archive => ir::Archive, as_archive, into_archive;
    Data => ir::Data, as_data, into_data;
}

impl From<Blob> for Value {
    fn from(b: Blob) -> Self {
        Value::Bytes(b)
    }
}

impl Value {
    /// Borrow as encoded bytes, or fail with `E-INTERNAL`.
    pub fn as_blob(&self) -> crate::Result<&Blob> {
        match self {
            Value::Bytes(b) => Ok(b),
            other => Err(wrong_kind("Bytes", other)),
        }
    }
    /// Take as encoded bytes, or fail with `E-INTERNAL`.
    pub fn into_blob(self) -> crate::Result<Blob> {
        match self {
            Value::Bytes(b) => Ok(b),
            other => Err(wrong_kind("Bytes", &other)),
        }
    }
}

fn wrong_kind(wanted: &str, got: &Value) -> crate::OxiError {
    let got = got
        .kind()
        .map_or_else(|| "undetected bytes".to_string(), |k| k.to_string());
    crate::OxiError::internal(format!("tool received {got} where {wanted} was declared"))
}
