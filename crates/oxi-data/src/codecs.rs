//! Codec tools: `data.decode.<format>` and `data.encode.<format>`.

use crate::model::{DecodeCfg, EncodeCfg, Fmt};
use oxi_core::ir::Data;
use oxi_core::{
    Blob, Cost, Ctx, IrKind, OptionSchema, Options, ProbeReport, Registry, Result, Signature, Tool,
    ToolOptions, Value,
};

/// Options shared by the JSON, NDJSON and YAML decoders.
#[derive(ToolOptions)]
pub(crate) struct NumberKeyOpts {
    /// Numbers a 64-bit int or float cannot hold exactly: keep their digits as a string, round to a float, or fail
    #[opt(default = "string", choices = ["string", "float", "error"])]
    big_numbers: String,
    /// A key repeated in one object: keep the last value, the first value, or fail
    #[opt(default = "last", choices = ["last", "first", "error"])]
    duplicate_keys: String,
}

/// JSON encoder options.
#[derive(ToolOptions)]
pub(crate) struct JsonEncOpts {
    /// Spaces per indentation level; 0 writes compact JSON
    #[opt(default = 2, range = 0..=16)]
    indent: u32,
    /// Sort object keys
    sort_keys: bool,
    /// Escape every non-ASCII character as \uXXXX
    ascii: bool,
}

/// NDJSON encoder options.
#[derive(ToolOptions)]
pub(crate) struct NdjsonEncOpts {
    /// Sort object keys
    sort_keys: bool,
    /// Escape every non-ASCII character as \uXXXX
    ascii: bool,
}

/// YAML encoder options.
#[derive(ToolOptions)]
pub(crate) struct SortOpts {
    /// Sort object keys
    sort_keys: bool,
}

/// TOML encoder options.
#[derive(ToolOptions)]
pub(crate) struct TomlEncOpts {
    /// Sort object keys
    sort_keys: bool,
    /// Write data whose root is not a table (rows from a spreadsheet) under this
    /// key, such as `rows`; without it such data is refused
    wrap_key: Option<String>,
}

/// XML encoder options.
#[derive(ToolOptions)]
pub(crate) struct XmlEncOpts {
    /// Spaces per indentation level; 0 writes everything on one line
    #[opt(default = 2, range = 0..=16)]
    indent: u32,
    /// Sort object keys
    sort_keys: bool,
    /// Root element name when the data has no single root key
    #[opt(default = "root")]
    root: String,
    /// Element name for items of nested or top-level arrays
    #[opt(default = "item")]
    item: String,
}

/// Decode bytes of a data format.
pub(crate) fn decode(ctx: &Ctx, fmt: Fmt, bytes: &[u8], cfg: &DecodeCfg) -> Result<Data> {
    match fmt {
        Fmt::Json => crate::json::decode(ctx, bytes, cfg),
        Fmt::Ndjson => crate::json::decode_ndjson(ctx, bytes, cfg),
        Fmt::Yaml => crate::yaml::decode(ctx, bytes, cfg),
        Fmt::Toml => crate::toml::decode(ctx, bytes),
        Fmt::Xml => crate::xml::decode(ctx, bytes),
    }
}

/// Encode data into a format.
pub(crate) fn encode(ctx: &Ctx, fmt: Fmt, d: &Data, cfg: &EncodeCfg) -> Result<Vec<u8>> {
    match fmt {
        Fmt::Json => crate::json::encode(ctx, d, cfg),
        Fmt::Ndjson => crate::json::encode_ndjson(ctx, d, cfg),
        Fmt::Yaml => crate::yaml::encode(ctx, d, cfg),
        Fmt::Toml => crate::toml::encode(ctx, d, cfg),
        Fmt::Xml => crate::xml::encode(ctx, d, cfg),
    }
}

/// Decoder tool for one format.
pub(crate) struct Decoder(pub Fmt);

impl Tool for Decoder {
    fn id(&self) -> &'static str {
        match self.0 {
            Fmt::Json => "data.decode.json",
            Fmt::Ndjson => "data.decode.ndjson",
            Fmt::Yaml => "data.decode.yaml",
            Fmt::Toml => "data.decode.toml",
            Fmt::Xml => "data.decode.xml",
        }
    }
    fn summary(&self) -> &'static str {
        match self.0 {
            Fmt::Json => "Read JSON into structured data, keeping key order and number types",
            Fmt::Ndjson => "Read newline-delimited JSON into an array of values",
            Fmt::Yaml => "Read YAML into structured data, expanding aliases and merge keys safely",
            Fmt::Toml => "Read TOML into structured data; datetimes become strings",
            Fmt::Xml => {
                "Read XML into structured data (@attributes, #text, repeated elements as arrays)"
            }
        }
    }
    fn signature(&self) -> Signature {
        Signature::decode(self.0.id(), IrKind::Data)
    }
    fn options(&self) -> &'static OptionSchema {
        match self.0 {
            Fmt::Json | Fmt::Ndjson | Fmt::Yaml => NumberKeyOpts::schema(),
            Fmt::Toml | Fmt::Xml => &oxi_core::options::NO_OPTIONS,
        }
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // XML loses comments, processing instructions and mixed-content order.
        if self.0 == Fmt::Xml {
            Cost::LOSSY
        } else {
            Cost::LOSSLESS
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let cfg = match self.0 {
            Fmt::Json | Fmt::Ndjson | Fmt::Yaml => {
                let o = NumberKeyOpts::from_options(opts)?;
                DecodeCfg::from_names(&o.big_numbers, &o.duplicate_keys)
            }
            Fmt::Toml | Fmt::Xml => DecodeCfg::default(),
        };
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let blob = input.into_blob()?;
            out.push(Value::from(decode(ctx, self.0, &blob.data, &cfg)?));
        }
        Ok(out)
    }
}

/// Encoder tool for one format.
pub(crate) struct Encoder(pub Fmt);

/// Read encoder options for a format from validated options.
pub(crate) fn encode_cfg(fmt: Fmt, opts: &Options) -> Result<EncodeCfg> {
    let mut cfg = EncodeCfg::default();
    match fmt {
        Fmt::Json => {
            let o = JsonEncOpts::from_options(opts)?;
            cfg.indent = o.indent as usize;
            cfg.sort_keys = o.sort_keys;
            cfg.ascii = o.ascii;
        }
        Fmt::Ndjson => {
            let o = NdjsonEncOpts::from_options(opts)?;
            cfg.indent = 0;
            cfg.sort_keys = o.sort_keys;
            cfg.ascii = o.ascii;
        }
        Fmt::Yaml => {
            cfg.sort_keys = SortOpts::from_options(opts)?.sort_keys;
        }
        Fmt::Toml => {
            let o = TomlEncOpts::from_options(opts)?;
            cfg.sort_keys = o.sort_keys;
            cfg.wrap_key = o.wrap_key.filter(|k| !k.is_empty());
        }
        Fmt::Xml => {
            let o = XmlEncOpts::from_options(opts)?;
            cfg.indent = o.indent as usize;
            cfg.sort_keys = o.sort_keys;
            cfg.root = o.root;
            cfg.item = o.item;
        }
    }
    Ok(cfg)
}

impl Tool for Encoder {
    fn id(&self) -> &'static str {
        match self.0 {
            Fmt::Json => "data.encode.json",
            Fmt::Ndjson => "data.encode.ndjson",
            Fmt::Yaml => "data.encode.yaml",
            Fmt::Toml => "data.encode.toml",
            Fmt::Xml => "data.encode.xml",
        }
    }
    fn summary(&self) -> &'static str {
        match self.0 {
            Fmt::Json => "Write structured data as JSON",
            Fmt::Ndjson => "Write an array as newline-delimited JSON, one item per line",
            Fmt::Yaml => "Write structured data as YAML",
            Fmt::Toml => "Write an object as TOML, keeping key order; null is an error",
            Fmt::Xml => "Write structured data as XML; values become text, so types are lost",
        }
    }
    fn signature(&self) -> Signature {
        Signature::encode(IrKind::Data, self.0.id())
    }
    fn options(&self) -> &'static OptionSchema {
        match self.0 {
            Fmt::Json => JsonEncOpts::schema(),
            Fmt::Ndjson => NdjsonEncOpts::schema(),
            Fmt::Yaml => SortOpts::schema(),
            Fmt::Toml => TomlEncOpts::schema(),
            Fmt::Xml => XmlEncOpts::schema(),
        }
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // XML text has no types. Every other format holds what `Data` holds or
        // fails with a clear error (TOML null, NDJSON non-array).
        if self.0 == Fmt::Xml {
            Cost::LOSSY
        } else {
            Cost::LOSSLESS
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let cfg = encode_cfg(self.0, opts)?;
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let d = input.as_data()?;
            let bytes = encode(ctx, self.0, d, &cfg)?;
            out.push(Value::Bytes(Blob::new(bytes, self.0.id())));
        }
        Ok(out)
    }
}

pub(crate) fn register(reg: &mut Registry) {
    for fmt in Fmt::ALL {
        reg.add(Decoder(fmt));
        reg.add(Encoder(fmt));
    }
}
