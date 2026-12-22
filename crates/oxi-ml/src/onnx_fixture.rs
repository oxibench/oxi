//! Hand-encoded ONNX protobufs for tests. No network, no binary fixtures.
//!
//! Field numbers follow `onnx.proto` (ModelProto, GraphProto, NodeProto,
//! AttributeProto, TensorProto, ValueInfoProto, TypeProto).

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

fn varint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let byte = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(byte);
            return;
        }
        out.push(byte | 0x80);
    }
}

fn int(out: &mut Vec<u8>, field: u32, v: i64) {
    varint(out, u64::from(field) << 3);
    varint(out, v as u64);
}

fn bytes(out: &mut Vec<u8>, field: u32, data: &[u8]) {
    varint(out, (u64::from(field) << 3) | 2);
    varint(out, data.len() as u64);
    out.extend_from_slice(data);
}

fn string(out: &mut Vec<u8>, field: u32, s: &str) {
    bytes(out, field, s.as_bytes());
}

/// A dimension: a fixed size or a symbolic name.
pub(crate) enum Dim {
    Fixed(i64),
    Sym(&'static str),
}

fn value_info(name: &str, dims: &[Dim]) -> Vec<u8> {
    typed_value_info(name, 1, dims)
}

/// `elem` is the ONNX element type: 1 FLOAT, 7 INT64.
fn typed_value_info(name: &str, elem: i64, dims: &[Dim]) -> Vec<u8> {
    let mut shape = Vec::new();
    for d in dims {
        let mut dim = Vec::new();
        match d {
            Dim::Fixed(n) => int(&mut dim, 1, *n),
            Dim::Sym(s) => string(&mut dim, 2, s),
        }
        bytes(&mut shape, 1, &dim);
    }
    let mut tensor = Vec::new();
    int(&mut tensor, 1, elem);
    bytes(&mut tensor, 2, &shape);
    let mut ty = Vec::new();
    bytes(&mut ty, 1, &tensor);
    let mut vi = Vec::new();
    string(&mut vi, 1, name);
    bytes(&mut vi, 2, &ty);
    vi
}

/// An attribute value.
pub(crate) enum Attr {
    Int(i64),
    Ints(Vec<i64>),
}

/// One graph node.
pub(crate) struct Node {
    pub op: &'static str,
    pub inputs: Vec<&'static str>,
    pub output: &'static str,
    pub attrs: Vec<(&'static str, Attr)>,
}

fn node(n: &Node) -> Vec<u8> {
    let mut out = Vec::new();
    for i in &n.inputs {
        string(&mut out, 1, i);
    }
    string(&mut out, 2, n.output);
    string(&mut out, 3, n.output);
    string(&mut out, 4, n.op);
    for (name, attr) in &n.attrs {
        let mut a = Vec::new();
        string(&mut a, 1, name);
        match attr {
            Attr::Int(v) => {
                int(&mut a, 3, *v);
                int(&mut a, 20, 2);
            }
            Attr::Ints(vs) => {
                for v in vs {
                    int(&mut a, 8, *v);
                }
                int(&mut a, 20, 7);
            }
        }
        bytes(&mut out, 5, &a);
    }
    out
}

/// A constant tensor.
pub(crate) enum Init {
    F32(&'static str, Vec<i64>, Vec<f32>),
    I64(&'static str, Vec<i64>, Vec<i64>),
}

fn initializer(init: &Init) -> Vec<u8> {
    let mut out = Vec::new();
    let (name, dims, ty, raw) = match init {
        Init::F32(name, dims, data) => (
            name,
            dims,
            1,
            data.iter()
                .flat_map(|v| v.to_le_bytes())
                .collect::<Vec<u8>>(),
        ),
        Init::I64(name, dims, data) => (
            name,
            dims,
            7,
            data.iter()
                .flat_map(|v| v.to_le_bytes())
                .collect::<Vec<u8>>(),
        ),
    };
    for d in dims {
        int(&mut out, 1, *d);
    }
    int(&mut out, 2, ty);
    string(&mut out, 8, name);
    bytes(&mut out, 9, &raw);
    out
}

/// Encode a single-input, single-output opset-13 model.
pub(crate) fn model(
    input: (&str, &[Dim]),
    output: (&str, &[Dim]),
    nodes: &[Node],
    inits: &[Init],
) -> Vec<u8> {
    let mut graph = Vec::new();
    for n in nodes {
        bytes(&mut graph, 1, &node(n));
    }
    string(&mut graph, 2, "test");
    for i in inits {
        bytes(&mut graph, 5, &initializer(i));
    }
    bytes(&mut graph, 11, &value_info(input.0, input.1));
    bytes(&mut graph, 12, &value_info(output.0, output.1));

    let mut opset = Vec::new();
    string(&mut opset, 1, "");
    int(&mut opset, 2, 13);

    let mut m = Vec::new();
    int(&mut m, 1, 8); // ir_version
    string(&mut m, 2, "oxi-ml-test");
    bytes(&mut m, 7, &graph);
    bytes(&mut m, 8, &opset);
    m
}

/// Encode an opset-13 model with several typed inputs and float outputs.
pub(crate) fn model_io(
    inputs: &[(&str, i64, &[Dim])],
    outputs: &[(&str, &[Dim])],
    nodes: &[Node],
    inits: &[Init],
) -> Vec<u8> {
    let mut graph = Vec::new();
    for n in nodes {
        bytes(&mut graph, 1, &node(n));
    }
    string(&mut graph, 2, "test");
    for i in inits {
        bytes(&mut graph, 5, &initializer(i));
    }
    for (name, elem, dims) in inputs {
        bytes(&mut graph, 11, &typed_value_info(name, *elem, dims));
    }
    for (name, dims) in outputs {
        bytes(&mut graph, 12, &value_info(name, dims));
    }
    let mut opset = Vec::new();
    string(&mut opset, 1, "");
    int(&mut opset, 2, 13);
    let mut m = Vec::new();
    int(&mut m, 1, 8);
    string(&mut m, 2, "oxi-ml-test");
    bytes(&mut m, 7, &graph);
    bytes(&mut m, 8, &opset);
    m
}

/// `[1, 3, 320, 320]` image → channel mean → `[1, 1, 320, 320]` matte.
/// Bright pixels give a high matte, dark pixels a low one.
pub(crate) fn mean_matte() -> Vec<u8> {
    model(
        (
            "input",
            &[
                Dim::Fixed(1),
                Dim::Fixed(3),
                Dim::Fixed(320),
                Dim::Fixed(320),
            ],
        ),
        (
            "matte",
            &[
                Dim::Fixed(1),
                Dim::Fixed(1),
                Dim::Fixed(320),
                Dim::Fixed(320),
            ],
        ),
        &[Node {
            op: "ReduceMean",
            inputs: vec!["input"],
            output: "matte",
            attrs: vec![("axes", Attr::Ints(vec![1])), ("keepdims", Attr::Int(1))],
        }],
        &[],
    )
}

/// ocrs-shaped detector for an exactly `w × h` page: dark pixels are text.
/// `[1, 1, h, w]` greyscale in `[-0.5, 0.5]` → `sigmoid(-20 x)`.
pub(crate) fn dark_detector(w: i64, h: i64) -> Vec<u8> {
    model(
        (
            "image",
            &[Dim::Fixed(1), Dim::Fixed(1), Dim::Fixed(h), Dim::Fixed(w)],
        ),
        (
            "prob",
            &[Dim::Fixed(1), Dim::Fixed(1), Dim::Fixed(h), Dim::Fixed(w)],
        ),
        &[
            Node {
                op: "Mul",
                inputs: vec!["image", "gain"],
                output: "scaled",
                attrs: vec![],
            },
            Node {
                op: "Sigmoid",
                inputs: vec!["scaled"],
                output: "prob",
                attrs: vec![],
            },
        ],
        &[Init::F32("gain", vec![], vec![-20.0])],
    )
}

/// ocrs-shaped recogniser for the alphabet `" X"`: `[N, 1, 64, W]` line
/// images → `[W/4, N, 3]` scores. A dark 4-column strip reads `X`, a light one
/// a space; class 0 is the CTC blank.
pub(crate) fn dark_recogniser() -> Vec<u8> {
    model(
        (
            "line",
            &[
                Dim::Sym("batch"),
                Dim::Fixed(1),
                Dim::Fixed(64),
                Dim::Sym("width"),
            ],
        ),
        (
            "scores",
            &[Dim::Sym("seq"), Dim::Sym("batch"), Dim::Fixed(3)],
        ),
        &[
            Node {
                op: "AveragePool",
                inputs: vec!["line"],
                output: "pooled",
                attrs: vec![
                    ("kernel_shape", Attr::Ints(vec![64, 4])),
                    ("strides", Attr::Ints(vec![64, 4])),
                ],
            },
            Node {
                op: "Transpose",
                inputs: vec!["pooled"],
                output: "seq_first",
                attrs: vec![("perm", Attr::Ints(vec![3, 0, 1, 2]))],
            },
            Node {
                op: "Reshape",
                inputs: vec!["seq_first", "shape"],
                output: "column",
                attrs: vec![],
            },
            Node {
                op: "Mul",
                inputs: vec!["column", "weights"],
                output: "scores",
                attrs: vec![],
            },
        ],
        &[
            Init::I64("shape", vec![3], vec![0, 0, 1]),
            Init::F32("weights", vec![3], vec![0.0, 10.0, -10.0]),
        ],
    )
}

/// Nearest-neighbour super-resolution stand-in: `[1, 3, H, W]` →
/// `Resize(scales = [1, 1, f, f], mode = nearest)` → `[1, 3, fH, fW]`.
/// `side` fixes H and W; `then` appends one unary op (such as `Log`).
pub(crate) fn nearest_upscaler(f: i64, side: Option<i64>, then: Option<&'static str>) -> Vec<u8> {
    let (h, w) = match side {
        Some(n) => (Dim::Fixed(n), Dim::Fixed(n)),
        None => (Dim::Sym("h"), Dim::Sym("w")),
    };
    let (oh, ow) = match side {
        Some(n) => (Dim::Fixed(n * f), Dim::Fixed(n * f)),
        None => (Dim::Sym("oh"), Dim::Sym("ow")),
    };
    let resize_out = if then.is_some() { "up" } else { "output" };
    let mut nodes = vec![Node {
        op: "Resize",
        inputs: vec!["input", "", "scales"],
        output: resize_out,
        attrs: vec![],
    }];
    if let Some(op) = then {
        nodes.push(Node {
            op,
            inputs: vec!["up"],
            output: "output",
            attrs: vec![],
        });
    }
    model(
        ("input", &[Dim::Fixed(1), Dim::Fixed(3), h, w]),
        ("output", &[Dim::Fixed(1), Dim::Fixed(3), oh, ow]),
        &nodes,
        &[Init::F32(
            "scales",
            vec![4],
            vec![1.0, 1.0, f as f32, f as f32],
        )],
    )
}

/// Open-Unmix-shaped separator stand-in: `[1, 2, 2049, frames]` magnitudes
/// times `gain`. `bins` other than 2049 makes a wrong-shaped model.
pub(crate) fn scaled_magnitude(gain: f32, bins: i64) -> Vec<u8> {
    let dims = [
        Dim::Fixed(1),
        Dim::Fixed(2),
        Dim::Fixed(bins),
        Dim::Sym("frames"),
    ];
    model(
        ("magnitude", &dims),
        ("estimate", &dims),
        &[Node {
            op: "Mul",
            inputs: vec!["magnitude", "gain"],
            output: "estimate",
            attrs: vec![],
        }],
        &[Init::F32("gain", vec![], vec![gain])],
    )
}

/// `[1, 3, H, W]` → `Identity` → `[1, 3, H, W]`: a 1× "upscaler".
pub(crate) fn identity_image() -> Vec<u8> {
    model(
        (
            "input",
            &[Dim::Fixed(1), Dim::Fixed(3), Dim::Sym("h"), Dim::Sym("w")],
        ),
        (
            "output",
            &[Dim::Fixed(1), Dim::Fixed(3), Dim::Sym("h"), Dim::Sym("w")],
        ),
        &[Node {
            op: "Identity",
            inputs: vec!["input"],
            output: "output",
            attrs: vec![],
        }],
        &[],
    )
}

/// Writes the fixtures the WebAssembly node tests install as models, when
/// `OXI_ML_WRITE_FIXTURES` names a directory (otherwise does nothing):
/// `cargo test -p oxi-ml write_wasm_fixtures` with
/// `OXI_ML_WRITE_FIXTURES=crates/oxi-wasm/tests/fixtures`.
#[test]
#[allow(clippy::unwrap_used)]
fn write_wasm_fixtures() {
    let Some(dir) = std::env::var_os("OXI_ML_WRITE_FIXTURES") else {
        return;
    };
    let dir = std::path::PathBuf::from(dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("mean-matte.onnx"), mean_matte()).unwrap();
    std::fs::write(
        dir.join("dark-detector-200x64.onnx"),
        dark_detector(200, 64),
    )
    .unwrap();
    std::fs::write(dir.join("dark-recogniser.onnx"), dark_recogniser()).unwrap();
}
