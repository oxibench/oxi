//! Property tests: no decoder panics on arbitrary bytes, and JSON round-trips.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use oxi_core::Blob;
use oxi_core::Value;
use oxi_core::format::{JSON, YAML};
use oxi_core::ir::Data;
use proptest::prelude::*;

fn decode_any(bytes: &[u8]) {
    let c = ctx();
    for fmt in DATA_FORMATS {
        let tool = c.registry.get(&format!("data.decode.{fmt}")).unwrap();
        let opts = tool.options().resolve(&serde_json::Map::new()).unwrap();
        let _ = tool.run(
            &c,
            vec![Value::Bytes(Blob::new(bytes.to_vec(), fmt))],
            &opts,
        );
        let blob = Blob::new(bytes.to_vec(), fmt);
        let mut report = oxi_core::ProbeReport::new(
            oxi_core::Detection {
                format: fmt,
                confidence: 1.0,
                ext_mismatch: false,
            },
            bytes.len() as u64,
        );
        let _ = c
            .registry
            .prober_for(fmt)
            .unwrap()
            .probe(&c, &blob, &mut report);
    }
}

/// Bytes biased towards the syntax of the formats under test.
fn syntaxy() -> impl Strategy<Value = Vec<u8>> {
    let atoms = prop::sample::select(vec![
        "{",
        "}",
        "[",
        "]",
        ":",
        ",",
        "\"",
        "'",
        "\\",
        "\n",
        " ",
        "-",
        "&a",
        "*a",
        "<<",
        "!t",
        "#",
        "<",
        ">",
        "/",
        "=",
        "&lt;",
        "&x;",
        "<!DOCTYPE",
        "<![CDATA[",
        "]]>",
        "1",
        "1.5e3",
        "true",
        "null",
        "a",
        "é",
        "\u{0}",
        "---",
        "? ",
        "|",
        ">-",
        "[[",
        "]]",
        "\"\"\"",
        "0x1",
        "1e999",
    ]);
    prop::collection::vec(atoms, 0..64).prop_map(|v| v.concat().into_bytes())
}

fn leaf() -> impl Strategy<Value = Data> {
    prop_oneof![
        Just(Data::Null),
        any::<bool>().prop_map(Data::Bool),
        any::<i64>().prop_map(Data::Int),
        any::<f64>()
            .prop_filter("finite", |f| f.is_finite())
            .prop_map(Data::Float),
        ".*".prop_map(Data::String),
    ]
}

fn tree() -> impl Strategy<Value = Data> {
    leaf().prop_recursive(4, 32, 6, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..6).prop_map(Data::Array),
            prop::collection::vec(("[a-z]{1,6}", inner), 0..6).prop_map(|entries| {
                // Unique keys: duplicates would be merged by the decoder.
                let mut seen = std::collections::HashSet::new();
                Data::Object(
                    entries
                        .into_iter()
                        .filter(|(k, _)| seen.insert(k.clone()))
                        .collect(),
                )
            }),
        ]
    })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    #[test]
    fn decoders_never_panic_on_random_bytes(bytes in prop::collection::vec(any::<u8>(), 0..512)) {
        decode_any(&bytes);
    }

    #[test]
    fn decoders_never_panic_on_syntax_soup(bytes in syntaxy()) {
        decode_any(&bytes);
    }

    #[test]
    fn json_and_yaml_round_trip(d in tree()) {
        for fmt in [JSON, YAML] {
            let text = encode(&d, fmt).unwrap();
            prop_assert_eq!(&decode(&text, fmt).unwrap(), &d, "{}", text);
        }
    }
}
