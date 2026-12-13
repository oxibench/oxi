//! `crypto.strip`: secure metadata strip for any file, delegated to the
//! owning family's `<family>.strip` tool.

use oxi_core::{Blob, Ctx, Kind, Options, OxiError, Result, Role, Signature, Tool, Value};

/// `crypto.strip`.
pub struct Strip;

impl Tool for Strip {
    fn id(&self) -> &'static str {
        "crypto.strip"
    }
    fn summary(&self) -> &'static str {
        "Remove metadata from any file using its family's own strip tool"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            ctx.check_cancelled()?;
            let blob = input.into_blob()?;
            out.extend(strip_one(ctx, blob)?);
        }
        Ok(out)
    }
}

fn strip_one(ctx: &Ctx, mut blob: Blob) -> Result<Vec<Value>> {
    let format = ctx.format_of(&blob)?;
    blob.format = Some(format);
    let family = format.info().map(|i| i.family.as_str()).ok_or_else(|| {
        OxiError::unsupported(
            "E-CRYPTO-STRIP-UNSUPPORTED",
            format!("no family owns the format `{format}`"),
        )
    })?;
    let id = format!("{family}.strip");
    let tool = ctx
        .registry
        .get(&id)
        .filter(|t| t.id() != "crypto.strip")
        .ok_or_else(|| {
            OxiError::unsupported(
                "E-CRYPTO-STRIP-UNSUPPORTED",
                format!("metadata stripping is not available for {format} files"),
            )
            .with_hint(format!("no `{id}` tool is registered in this build"))
        })?;
    let sig = tool.signature();
    let name = blob.name.clone();
    let value: Value = blob.into();
    let value = if sig.input == Kind::Any {
        value
    } else {
        ctx.convert(value, sig.input)?
    };
    let opts = tool.options().resolve_lenient(&serde_json::Map::new())?;
    let results = tool.run(ctx, vec![value], &opts)?;
    let mut out = Vec::with_capacity(results.len());
    for result in results {
        // Bring IR results back to the input's own format.
        let mut stripped = match result {
            Value::Bytes(b) => b,
            ir => ctx.to_format(ir, format)?,
        };
        if stripped.name.is_none() {
            stripped.name.clone_from(&name);
        }
        out.push(Value::Bytes(stripped));
    }
    Ok(out)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::format::{JSON, PDF, PNG};
    use oxi_core::ir::Data;
    use oxi_core::{IrKind, Registry};
    use std::sync::Arc;

    /// A fake `pdf.strip` that works on bytes: removes the text "AUTHOR".
    struct FakePdfStrip;
    impl Tool for FakePdfStrip {
        fn id(&self) -> &'static str {
            "pdf.strip"
        }
        fn summary(&self) -> &'static str {
            "fake"
        }
        fn signature(&self) -> Signature {
            Signature::transform(Kind::Format(PDF))
        }
        fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
            let b = inputs.into_iter().next().unwrap().into_blob()?;
            if !b.data.starts_with(b"%PDF") {
                return Err(OxiError::corrupt("E-PDF-CORRUPT", "not a PDF"));
            }
            let text = String::from_utf8_lossy(&b.data).replace("AUTHOR", "");
            Ok(vec![Blob::new(text.into_bytes(), PDF).into()])
        }
    }

    /// A fake image family working on IR: decode, strip and encode.
    struct Dec;
    impl Tool for Dec {
        fn id(&self) -> &'static str {
            "image.decode.png"
        }
        fn summary(&self) -> &'static str {
            "fake"
        }
        fn signature(&self) -> Signature {
            Signature::decode(PNG, IrKind::Data)
        }
        fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
            let b = inputs[0].as_blob()?;
            Ok(vec![
                Data::String(String::from_utf8_lossy(&b.data).into_owned()).into(),
            ])
        }
    }
    struct Enc;
    impl Tool for Enc {
        fn id(&self) -> &'static str {
            "image.encode.png"
        }
        fn summary(&self) -> &'static str {
            "fake"
        }
        fn signature(&self) -> Signature {
            Signature::encode(IrKind::Data, PNG)
        }
        fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
            let Data::String(s) = inputs[0].as_data()? else {
                panic!("not a string")
            };
            Ok(vec![Blob::new(s.clone().into_bytes(), PNG).into()])
        }
    }
    struct FakeImageStrip;
    impl Tool for FakeImageStrip {
        fn id(&self) -> &'static str {
            "image.strip"
        }
        fn summary(&self) -> &'static str {
            "fake"
        }
        fn signature(&self) -> Signature {
            Signature::transform(Kind::Ir(IrKind::Data))
        }
        fn run(&self, _: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
            let Data::String(s) = inputs[0].as_data()? else {
                panic!("not a string")
            };
            Ok(vec![Data::String(s.replace("EXIF", "")).into()])
        }
    }

    fn ctx() -> Ctx {
        let mut reg = Registry::new();
        reg.add(FakePdfStrip);
        reg.add(Dec);
        reg.add(Enc);
        reg.add(FakeImageStrip);
        reg.add(Strip);
        Ctx::new(Arc::new(reg))
    }

    fn strip(ctx: &Ctx, blob: Blob) -> Result<Blob> {
        Strip
            .run(ctx, vec![blob.into()], &Options::empty())?
            .into_iter()
            .next()
            .unwrap()
            .into_blob()
    }

    #[test]
    fn delegates_to_byte_level_family_tool() {
        let out = strip(
            &ctx(),
            Blob::unknown(&b"%PDF AUTHOR body"[..]).named("a.pdf"),
        )
        .unwrap();
        assert_eq!(&out.data[..], b"%PDF  body");
        assert_eq!(out.format, Some(PDF));
        assert_eq!(out.name.as_deref(), Some("a.pdf"));
    }

    #[test]
    fn delegates_through_ir_and_reencodes() {
        let out = strip(
            &ctx(),
            Blob::new(&b"PNG EXIF pixels"[..], PNG).named("p.png"),
        )
        .unwrap();
        assert_eq!(&out.data[..], b"PNG  pixels");
        assert_eq!(out.format, Some(PNG));
    }

    #[test]
    fn unsupported_family_and_unknown_format() {
        let err = strip(&ctx(), Blob::new(&b"{}"[..], JSON)).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-STRIP-UNSUPPORTED");
        assert!(err.message.contains("json"));
        let err = strip(&ctx(), Blob::unknown(&b"\x00\x01garbage"[..])).unwrap_err();
        assert_eq!(err.code, "E-DETECT-UNKNOWN");
    }

    #[test]
    fn family_tool_errors_pass_through() {
        let err = strip(&ctx(), Blob::new(vec![0xff, 0xfe], PDF)).unwrap_err();
        assert_eq!(err.code, "E-PDF-CORRUPT");
        // An empty registry has no strip tools at all.
        let bare = Ctx::new(Arc::new(Registry::new()));
        let err = strip(&bare, Blob::new(&b"%PDF"[..], PDF)).unwrap_err();
        assert_eq!(err.code, "E-CRYPTO-STRIP-UNSUPPORTED");
    }
}
