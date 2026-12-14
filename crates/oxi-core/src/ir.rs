//! Intermediate representations.
//!
//! Every format decodes into one of these and encodes out of one, so N formats
//! need about 2N codecs. All types are plain owned data: `Clone + Send + Sync`.

use bytes::Bytes;

// ---------------------------------------------------------------- Raster

/// Pixel layout. Samples are interleaved; 16-bit samples are native-endian.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize)]
#[allow(missing_docs)]
pub enum PixelFormat {
    L8,
    La8,
    Rgb8,
    Rgba8,
    L16,
    La16,
    Rgb16,
    Rgba16,
    RgbF32,
    RgbaF32,
}

impl PixelFormat {
    /// Channels per pixel.
    pub fn channels(self) -> usize {
        match self {
            Self::L8 | Self::L16 => 1,
            Self::La8 | Self::La16 => 2,
            Self::Rgb8 | Self::Rgb16 | Self::RgbF32 => 3,
            Self::Rgba8 | Self::Rgba16 | Self::RgbaF32 => 4,
        }
    }
    /// Bytes per sample.
    pub fn bytes_per_sample(self) -> usize {
        match self {
            Self::L8 | Self::La8 | Self::Rgb8 | Self::Rgba8 => 1,
            Self::L16 | Self::La16 | Self::Rgb16 | Self::Rgba16 => 2,
            Self::RgbF32 | Self::RgbaF32 => 4,
        }
    }
    /// Bytes per pixel.
    pub fn bytes_per_pixel(self) -> usize {
        self.channels() * self.bytes_per_sample()
    }
    /// Whether the layout has an alpha channel.
    pub fn has_alpha(self) -> bool {
        matches!(
            self,
            Self::La8 | Self::La16 | Self::Rgba8 | Self::Rgba16 | Self::RgbaF32
        )
    }
}

/// Color space of the pixel data when no ICC profile is attached.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, serde::Serialize)]
#[allow(missing_docs)]
pub enum ColorSpace {
    #[default]
    Srgb,
    LinearSrgb,
    DisplayP3,
    AdobeRgb,
    Gray,
    Cmyk,
}

/// One frame of a raster image.
#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    /// `width * height * format.bytes_per_pixel()` bytes, rows top to bottom.
    pub data: Vec<u8>,
    /// Display time in milliseconds; 0 for still images.
    pub delay_ms: u32,
}

/// Pixels plus the metadata needed to write them back faithfully.
#[derive(Debug, Clone, PartialEq)]
pub struct Raster {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// Pixel layout shared by all frames.
    pub format: PixelFormat,
    /// Color space when `icc` is `None`.
    pub color: ColorSpace,
    /// Embedded ICC profile.
    pub icc: Option<Bytes>,
    /// Raw EXIF block (TIFF structure, without the `Exif\0\0` prefix).
    pub exif: Option<Bytes>,
    /// Raw XMP packet.
    pub xmp: Option<Bytes>,
    /// Resolution in dots per inch, if known.
    pub dpi: Option<(f32, f32)>,
    /// One frame for stills, several for animations.
    pub frames: Vec<Frame>,
    /// Animation loop count; 0 means forever.
    pub loop_count: u32,
}

impl Raster {
    /// A still image from one buffer.
    pub fn still(width: u32, height: u32, format: PixelFormat, data: Vec<u8>) -> Self {
        Self {
            width,
            height,
            format,
            color: ColorSpace::Srgb,
            icc: None,
            exif: None,
            xmp: None,
            dpi: None,
            frames: vec![Frame { data, delay_ms: 0 }],
            loop_count: 0,
        }
    }
    /// Expected byte length of one frame.
    pub fn frame_len(&self) -> usize {
        (self.width as usize)
            .saturating_mul(self.height as usize)
            .saturating_mul(self.format.bytes_per_pixel())
    }
    /// Total pixels across all frames.
    pub fn pixel_count(&self) -> u64 {
        u64::from(self.width)
            .saturating_mul(u64::from(self.height))
            .saturating_mul(self.frames.len() as u64)
    }
    /// Whether the image has more than one frame.
    pub fn is_animated(&self) -> bool {
        self.frames.len() > 1
    }
}

// ---------------------------------------------------------------- Vector / Pages

/// Straight-alpha RGBA color, 0.0 to 1.0 per channel.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Color {
    #[allow(missing_docs)]
    pub r: f32,
    #[allow(missing_docs)]
    pub g: f32,
    #[allow(missing_docs)]
    pub b: f32,
    #[allow(missing_docs)]
    pub a: f32,
}

impl Color {
    /// Opaque black.
    pub const BLACK: Color = Color {
        r: 0.0,
        g: 0.0,
        b: 0.0,
        a: 1.0,
    };
    /// Opaque white.
    pub const WHITE: Color = Color {
        r: 1.0,
        g: 1.0,
        b: 1.0,
        a: 1.0,
    };
    /// From 8-bit channels.
    pub fn rgba8(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self {
            r: f32::from(r) / 255.0,
            g: f32::from(g) / 255.0,
            b: f32::from(b) / 255.0,
            a: f32::from(a) / 255.0,
        }
    }
}

/// 2D affine transform `[a b c d e f]`: `x' = a*x + c*y + e`, `y' = b*x + d*y + f`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transform(pub [f32; 6]);

impl Transform {
    /// The identity transform.
    pub const IDENTITY: Transform = Transform([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
    /// A translation.
    pub fn translate(x: f32, y: f32) -> Self {
        Transform([1.0, 0.0, 0.0, 1.0, x, y])
    }
    /// A scale.
    pub fn scale(x: f32, y: f32) -> Self {
        Transform([x, 0.0, 0.0, y, 0.0, 0.0])
    }
    /// `self` applied after `inner`.
    #[must_use]
    pub fn then(self, inner: Transform) -> Self {
        let [a, b, c, d, e, f] = self.0;
        let [a2, b2, c2, d2, e2, f2] = inner.0;
        Transform([
            a * a2 + c * b2,
            b * a2 + d * b2,
            a * c2 + c * d2,
            b * c2 + d * d2,
            a * e2 + c * f2 + e,
            b * e2 + d * f2 + f,
        ])
    }
}

impl Default for Transform {
    fn default() -> Self {
        Self::IDENTITY
    }
}

/// Path segment in user units.
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub enum PathSeg {
    MoveTo(f32, f32),
    LineTo(f32, f32),
    QuadTo(f32, f32, f32, f32),
    CubicTo(f32, f32, f32, f32, f32, f32),
    Close,
}

/// Fill of a shape or text run.
#[derive(Debug, Clone, PartialEq)]
pub enum Paint {
    /// Flat color.
    Solid(Color),
    /// Linear gradient between two points with `(offset, color)` stops.
    Linear {
        #[allow(missing_docs)]
        from: (f32, f32),
        #[allow(missing_docs)]
        to: (f32, f32),
        #[allow(missing_docs)]
        stops: Vec<(f32, Color)>,
    },
}

/// Stroke style.
#[derive(Debug, Clone, PartialEq)]
pub struct Stroke {
    /// Stroke paint.
    pub paint: Paint,
    /// Line width in user units.
    pub width: f32,
    /// Dash pattern; empty for solid.
    pub dash: Vec<f32>,
}

/// Font request for a text run. Resolution and substitution happen in `oxi-render`.
#[derive(Debug, Clone, PartialEq)]
pub struct FontSpec {
    /// Requested family name, such as `Calibri`.
    pub family: String,
    /// Size in points.
    pub size: f32,
    /// CSS weight, 100 to 900.
    pub weight: u16,
    /// Italic or oblique.
    pub italic: bool,
}

impl Default for FontSpec {
    fn default() -> Self {
        Self {
            family: "Liberation Sans".into(),
            size: 11.0,
            weight: 400,
            italic: false,
        }
    }
}

/// Drawing item. Origin is top-left, y grows downward, units are points.
#[derive(Debug, Clone, PartialEq)]
pub enum VecItem {
    /// A filled and/or stroked path.
    Path {
        #[allow(missing_docs)]
        segs: Vec<PathSeg>,
        #[allow(missing_docs)]
        fill: Option<Paint>,
        #[allow(missing_docs)]
        stroke: Option<Stroke>,
        #[allow(missing_docs)]
        transform: Transform,
    },
    /// One line of text; `(x, y)` is the baseline start.
    Text {
        #[allow(missing_docs)]
        text: String,
        #[allow(missing_docs)]
        x: f32,
        #[allow(missing_docs)]
        y: f32,
        #[allow(missing_docs)]
        font: FontSpec,
        #[allow(missing_docs)]
        fill: Paint,
        #[allow(missing_docs)]
        transform: Transform,
    },
    /// A raster placed in the rectangle `(x, y, w, h)`.
    Image {
        #[allow(missing_docs)]
        raster: std::sync::Arc<Raster>,
        #[allow(missing_docs)]
        x: f32,
        #[allow(missing_docs)]
        y: f32,
        #[allow(missing_docs)]
        w: f32,
        #[allow(missing_docs)]
        h: f32,
        #[allow(missing_docs)]
        transform: Transform,
    },
    /// Nested items with a shared transform, opacity and optional clip rectangle.
    Group {
        #[allow(missing_docs)]
        items: Vec<VecItem>,
        #[allow(missing_docs)]
        transform: Transform,
        #[allow(missing_docs)]
        opacity: f32,
        /// Clip rectangle `(x, y, w, h)`.
        clip: Option<(f32, f32, f32, f32)>,
    },
}

/// A resolution-independent drawing.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Vector {
    /// Width in points.
    pub width: f32,
    /// Height in points.
    pub height: f32,
    /// Items in paint order.
    pub items: Vec<VecItem>,
}

/// One fixed-layout page.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Page {
    /// Page content; `content.width` and `content.height` are the page size in points.
    pub content: Vector,
    /// Speaker notes or other attached text.
    pub notes: Option<String>,
}

/// Fixed-layout pages.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Pages {
    /// The pages in order.
    pub pages: Vec<Page>,
    /// Document metadata.
    pub meta: Meta,
}

/// Document metadata shared by `Pages` and `Doc`.
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[allow(missing_docs)]
pub struct Meta {
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Vec<String>,
    pub language: Option<String>,
    /// RFC 3339 timestamps.
    pub created: Option<String>,
    pub modified: Option<String>,
}

// ---------------------------------------------------------------- Doc

/// Flowing rich text, modelled on the pandoc AST.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Doc {
    /// Metadata.
    pub meta: Meta,
    /// Page setup of the first section.
    pub page: PageSetup,
    /// Body blocks.
    pub blocks: Vec<Block>,
    /// Header blocks repeated on every page.
    pub header: Vec<Block>,
    /// Footer blocks repeated on every page.
    pub footer: Vec<Block>,
    /// Images referenced by `Inline::Image::resource` index.
    pub resources: Vec<Resource>,
    /// Header of the first page when it differs from `header`. `Some(vec![])`
    /// means the first page has no header; `None` means it uses `header`.
    pub header_first: Option<Vec<Block>>,
    /// Footer of the first page when it differs from `footer`; as `header_first`.
    pub footer_first: Option<Vec<Block>>,
    /// Header of even-numbered pages when it differs from `header`.
    pub header_even: Option<Vec<Block>>,
    /// Footer of even-numbered pages when it differs from `footer`.
    pub footer_even: Option<Vec<Block>>,
    /// Paragraph formatting of headings by level (1 to 6), from the source's
    /// heading styles. A level that is not listed uses the renderer's default.
    pub heading_styles: Vec<(u8, ParaStyle)>,
    /// The kind of source, which picks the renderer's defaults for headings,
    /// quotes, code and tables. Explicit formatting in the blocks always wins.
    pub flavor: Flavor,
}

/// How a document expects to look when nothing in it says otherwise.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Flavor {
    /// A word-processor document: the renderer's print defaults.
    #[default]
    Print,
    /// A Markdown file: printed as a code host renders a README (heading
    /// rules, shaded code, quote bars, shaded table headers).
    Markdown,
    /// A web page: printed as a browser's print view (browser heading sizes,
    /// bold table headers).
    Web,
}

/// An embedded binary referenced from the document.
#[derive(Debug, Clone, PartialEq)]
pub struct Resource {
    /// Original name or path inside the container.
    pub name: String,
    /// MIME type.
    pub mime: String,
    /// The bytes.
    pub data: Bytes,
}

/// Page size and margins in points.
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct PageSetup {
    pub width: f32,
    pub height: f32,
    pub margin_top: f32,
    pub margin_right: f32,
    pub margin_bottom: f32,
    pub margin_left: f32,
    pub columns: u8,
}

impl Default for PageSetup {
    /// A4 with 1-inch margins.
    fn default() -> Self {
        Self {
            width: 595.28,
            height: 841.89,
            margin_top: 72.0,
            margin_right: 72.0,
            margin_bottom: 72.0,
            margin_left: 72.0,
            columns: 1,
        }
    }
}

/// Horizontal alignment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(missing_docs)]
pub enum Align {
    #[default]
    Left,
    Center,
    Right,
    Justify,
}

/// Vertical alignment of a table cell's content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(missing_docs)]
pub enum VAlign {
    #[default]
    Top,
    Middle,
    Bottom,
}

/// Alignment of the text at a tab stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(missing_docs)]
pub enum TabAlign {
    #[default]
    Left,
    Center,
    Right,
    /// The decimal separator sits at the stop.
    Decimal,
}

/// Characters that fill the gap before a tab stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(missing_docs)]
pub enum TabLeader {
    #[default]
    None,
    Dot,
    Hyphen,
    Underscore,
    MiddleDot,
}

/// One tab stop of a paragraph.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct TabStop {
    /// Position in points from the left edge of the text area (the page
    /// margin, not the paragraph indent).
    pub pos: f32,
    /// How the text after the tab aligns to the stop.
    pub align: TabAlign,
    /// Fill of the gap.
    pub leader: TabLeader,
}

/// Paragraph-level formatting. `None` means "inherit the default".
#[derive(Debug, Clone, PartialEq, Default)]
#[allow(missing_docs)]
pub struct ParaStyle {
    pub align: Align,
    /// Points.
    pub indent_left: f32,
    pub indent_right: f32,
    pub indent_first: f32,
    pub space_before: f32,
    pub space_after: f32,
    /// Multiple of the font's line height.
    pub line_height: Option<f32>,
    pub keep_with_next: bool,
    pub page_break_before: bool,
    /// Explicit tab stops, sorted by position. Empty means only the default
    /// stops (every half inch).
    pub tabs: Vec<TabStop>,
    /// This paragraph starts a new section: it begins a new page, and it and
    /// everything after it (until the next section start) use this page setup.
    pub section_start: Option<PageSetup>,
}

/// Character-level formatting. `None` means "inherit".
#[derive(Debug, Clone, PartialEq, Default)]
#[allow(missing_docs)]
pub struct TextStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub superscript: bool,
    pub subscript: bool,
    pub small_caps: bool,
    pub code: bool,
    pub font: Option<String>,
    /// Points.
    pub size: Option<f32>,
    pub color: Option<Color>,
    pub highlight: Option<Color>,
    /// Extra space between characters in points; negative condenses.
    pub letter_spacing: Option<f32>,
}

/// Block-level element.
#[derive(Debug, Clone, PartialEq)]
pub enum Block {
    /// A paragraph.
    Para {
        #[allow(missing_docs)]
        style: ParaStyle,
        #[allow(missing_docs)]
        inlines: Vec<Inline>,
    },
    /// A heading, level 1 to 6.
    Heading {
        #[allow(missing_docs)]
        level: u8,
        #[allow(missing_docs)]
        inlines: Vec<Inline>,
    },
    /// A list. Each item is a list of blocks.
    List {
        #[allow(missing_docs)]
        ordered: bool,
        /// First number of an ordered list.
        start: u32,
        #[allow(missing_docs)]
        items: Vec<Vec<Block>>,
        /// Number format, label and bullet. The default is the renderer's own
        /// numbering ("1.") or bullet.
        style: ListStyle,
    },
    /// A table.
    Table(DocTable),
    /// Preformatted code.
    Code {
        #[allow(missing_docs)]
        lang: Option<String>,
        #[allow(missing_docs)]
        text: String,
    },
    /// A block quote.
    Quote(Vec<Block>),
    /// A horizontal rule.
    Rule,
    /// A forced page break.
    PageBreak,
}

/// Number format of an ordered list level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(missing_docs)]
pub enum NumberFormat {
    /// 1, 2, 3.
    #[default]
    Decimal,
    /// 01, 02, ... 10.
    DecimalZero,
    LowerRoman,
    UpperRoman,
    LowerLetter,
    UpperLetter,
    /// No number is shown.
    None,
}

/// How a list labels its items.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ListStyle {
    /// Number format of this level (ordered lists).
    pub format: NumberFormat,
    /// Label template for ordered lists, as Word's level text: `%1` to `%9`
    /// are the counters of the enclosing list levels, outermost first, each
    /// in its own level's format; the last one in use is this list's own
    /// counter. Examples: `%1.`, `(%1)`, `%1.%2.`. Empty means `%N.` for
    /// this level `N`.
    pub label: String,
    /// Bullet text of an unordered list; empty means the renderer's default.
    pub bullet: String,
}

/// Inline element.
#[derive(Debug, Clone, PartialEq)]
pub enum Inline {
    /// A run of styled text.
    Text {
        #[allow(missing_docs)]
        text: String,
        #[allow(missing_docs)]
        style: TextStyle,
    },
    /// A hyperlink around other inlines.
    Link {
        #[allow(missing_docs)]
        url: String,
        #[allow(missing_docs)]
        inlines: Vec<Inline>,
    },
    /// An image from `Doc::resources`. Sizes are points.
    Image {
        /// Index into `Doc::resources`.
        resource: usize,
        #[allow(missing_docs)]
        alt: String,
        #[allow(missing_docs)]
        width: Option<f32>,
        #[allow(missing_docs)]
        height: Option<f32>,
    },
    /// A footnote.
    Footnote(Vec<Block>),
    /// A line break inside a paragraph.
    LineBreak,
    /// A field whose value the layout engine computes.
    Field(Field),
}

/// Computed fields.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(missing_docs)]
pub enum Field {
    PageNumber,
    PageCount,
}

/// How a border line is drawn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BorderStyle {
    /// One solid line.
    #[default]
    Solid,
    /// Dashes.
    Dashed,
    /// Dots.
    Dotted,
    /// Alternating dashes and dots.
    DashDot,
    /// Two thin lines; `width` covers both and the gap.
    Double,
}

/// One border line.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Border {
    /// Line width in points; zero or less means no line.
    pub width: f32,
    /// Line colour; `None` is automatic (black).
    pub color: Option<Color>,
    /// Line style.
    pub style: BorderStyle,
}

impl Border {
    /// No line.
    pub const NONE: Border = Border {
        width: 0.0,
        color: None,
        style: BorderStyle::Solid,
    };
    /// Whether the border draws a line.
    pub fn is_visible(&self) -> bool {
        self.width.is_finite() && self.width > 0.0
    }
}

/// Borders of a whole table. Every field defaults to no line.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[allow(missing_docs)]
pub struct TableBorders {
    pub top: Border,
    pub right: Border,
    pub bottom: Border,
    pub left: Border,
    /// Lines between rows.
    pub inside_h: Border,
    /// Lines between columns.
    pub inside_v: Border,
}

/// Borders set on one cell; `None` takes the side from the table.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[allow(missing_docs)]
pub struct CellBorders {
    pub top: Option<Border>,
    pub right: Option<Border>,
    pub bottom: Option<Border>,
    pub left: Option<Border>,
}

/// Table inside a `Doc`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct DocTable {
    /// Column widths in points; empty means auto.
    pub widths: Vec<f32>,
    /// Number of leading rows that are headers.
    pub header_rows: usize,
    /// Rows of cells.
    pub rows: Vec<Vec<Cell>>,
    /// Table borders. `None` means the renderer's default (a light grid);
    /// `Some` with every side `Border::NONE` is a borderless table.
    pub borders: Option<TableBorders>,
    /// Exact row heights in points, one per row; zero or missing means the
    /// row fits its content. A row with a height does not grow: content
    /// taller than the row is clipped at its edges, as spreadsheets and
    /// Word's "exactly" rows print it. Spreadsheets set every row.
    pub row_heights: Vec<f32>,
    /// Cell padding; `None` is the renderer's default.
    pub inset: Option<Insets>,
}

/// Padding inside a table cell, in points.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
#[allow(missing_docs)]
pub struct Insets {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
}

/// One table cell. A cell covered by a span is omitted from its row.
#[derive(Debug, Clone, PartialEq)]
#[allow(missing_docs)]
pub struct Cell {
    pub blocks: Vec<Block>,
    pub col_span: u32,
    pub row_span: u32,
    pub fill: Option<Color>,
    pub align: Align,
    /// Borders that override the table's on this cell.
    pub borders: CellBorders,
    /// Vertical alignment of the content.
    pub valign: VAlign,
}

impl Default for Cell {
    fn default() -> Self {
        Self {
            blocks: Vec::new(),
            col_span: 1,
            row_span: 1,
            fill: None,
            align: Align::Left,
            borders: CellBorders::default(),
            valign: VAlign::Top,
        }
    }
}

impl Inline {
    /// Plain unstyled text.
    pub fn plain(text: impl Into<String>) -> Self {
        Inline::Text {
            text: text.into(),
            style: TextStyle::default(),
        }
    }
}

impl Doc {
    /// All text of the document, blocks separated by newlines.
    pub fn plain_text(&self) -> String {
        fn inlines(out: &mut String, list: &[Inline]) {
            for i in list {
                match i {
                    Inline::Text { text, .. } => out.push_str(text),
                    Inline::Link { inlines: inner, .. } => inlines(out, inner),
                    Inline::LineBreak => out.push('\n'),
                    Inline::Image { .. } | Inline::Footnote(_) | Inline::Field(_) => {}
                }
            }
        }
        fn blocks(out: &mut String, list: &[Block]) {
            for b in list {
                match b {
                    Block::Para { inlines: i, .. } | Block::Heading { inlines: i, .. } => {
                        inlines(out, i);
                        out.push('\n');
                    }
                    Block::List { items, .. } => items.iter().for_each(|i| blocks(out, i)),
                    Block::Table(t) => {
                        for row in &t.rows {
                            for cell in row {
                                blocks(out, &cell.blocks);
                            }
                        }
                    }
                    Block::Code { text, .. } => {
                        out.push_str(text);
                        out.push('\n');
                    }
                    Block::Quote(inner) => blocks(out, inner),
                    Block::Rule | Block::PageBreak => {}
                }
            }
        }
        let mut out = String::new();
        blocks(&mut out, &self.blocks);
        out
    }
}

// ---------------------------------------------------------------- Table

/// One typed column. Every variant holds one `Option` per row.
#[derive(Debug, Clone, PartialEq)]
#[allow(missing_docs)]
pub enum Column {
    Bool(Vec<Option<bool>>),
    Int(Vec<Option<i64>>),
    Float(Vec<Option<f64>>),
    Str(Vec<Option<String>>),
    /// Milliseconds since the Unix epoch, UTC.
    DateTime(Vec<Option<i64>>),
}

impl Column {
    /// Number of rows.
    pub fn len(&self) -> usize {
        match self {
            Self::Bool(v) => v.len(),
            Self::Int(v) | Self::DateTime(v) => v.len(),
            Self::Float(v) => v.len(),
            Self::Str(v) => v.len(),
        }
    }
    /// Whether the column has no rows.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// Type name: `bool`, `int`, `float`, `string` or `datetime`.
    pub fn type_name(&self) -> &'static str {
        match self {
            Self::Bool(_) => "bool",
            Self::Int(_) => "int",
            Self::Float(_) => "float",
            Self::Str(_) => "string",
            Self::DateTime(_) => "datetime",
        }
    }
}

/// One sheet: named columns of equal length.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Sheet {
    /// Sheet name.
    pub name: String,
    /// `(column name, values)`.
    pub columns: Vec<(String, Column)>,
}

impl Sheet {
    /// Number of rows.
    pub fn rows(&self) -> usize {
        self.columns.first().map_or(0, |(_, c)| c.len())
    }
}

/// Columnar tabular data. Convertible to Arrow record batches in `oxi-sheet`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Table {
    /// One or more sheets.
    pub sheets: Vec<Sheet>,
}

// ---------------------------------------------------------------- Audio

/// Decoded PCM audio.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Audio {
    /// Samples per second.
    pub sample_rate: u32,
    /// Channel count.
    pub channels: u16,
    /// Interleaved samples in -1.0..=1.0.
    pub samples: Vec<f32>,
    /// Tags such as `title`, `artist`, `album`.
    pub tags: Vec<(String, String)>,
    /// Bit depth of the source, as an encoding hint.
    pub source_bits: Option<u16>,
}

impl Audio {
    /// Number of frames (samples per channel).
    pub fn frames(&self) -> usize {
        if self.channels == 0 {
            0
        } else {
            self.samples.len() / usize::from(self.channels)
        }
    }
    /// Duration in seconds.
    pub fn duration_secs(&self) -> f64 {
        if self.sample_rate == 0 {
            0.0
        } else {
            self.frames() as f64 / f64::from(self.sample_rate)
        }
    }
}

// ---------------------------------------------------------------- Archive

/// Kind of an archive entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EntryKind {
    /// Regular file.
    File,
    /// Directory.
    Dir,
    /// Symbolic link to the given target.
    Symlink(String),
}

/// One archive entry.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    /// Path with `/` separators, exactly as stored. May be hostile; see `is_safe_path`.
    pub path: String,
    /// Entry kind.
    pub kind: EntryKind,
    /// Unix mode bits, if stored.
    pub mode: Option<u32>,
    /// Modification time, seconds since the Unix epoch.
    pub mtime: Option<i64>,
    /// File contents; empty for directories and symlinks.
    pub data: Bytes,
}

impl Entry {
    /// Whether a symlink entry's target stays inside the extraction root. Always
    /// true for files and directories. Extractors must also refuse to write through
    /// any path whose parent was created as a link.
    pub fn is_safe_link_target(&self) -> bool {
        let EntryKind::Symlink(target) = &self.kind else {
            return true;
        };
        let target = target.replace('\\', "/");
        if target.starts_with('/')
            || target.as_bytes().get(1) == Some(&b':')
            || target.contains('\0')
        {
            return false;
        }
        let mut depth: i64 = self
            .path
            .replace('\\', "/")
            .split('/')
            .filter(|c| !c.is_empty() && *c != ".")
            .count() as i64
            - 1;
        for part in target.split('/') {
            match part {
                "" | "." => {}
                ".." => depth -= 1,
                _ => depth += 1,
            }
            if depth < 0 {
                return false;
            }
        }
        true
    }
    /// Whether the path is relative and free of `..` components (no zip-slip).
    pub fn is_safe_path(&self) -> bool {
        let p = self.path.replace('\\', "/");
        !(p.starts_with('/')
            || p.is_empty()
            || p.split('/').any(|c| c == "..")
            || p.as_bytes().get(1) == Some(&b':')
            || p.contains('\0'))
    }
}

/// A list of entries.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Archive {
    /// The entries in stored order.
    pub entries: Vec<Entry>,
}

// ---------------------------------------------------------------- Data

/// Typed value tree. Object keys keep their order.
#[derive(Debug, Clone, PartialEq, Default)]
#[allow(missing_docs)]
pub enum Data {
    #[default]
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    String(String),
    Array(Vec<Data>),
    Object(Vec<(String, Data)>),
}

impl From<serde_json::Value> for Data {
    fn from(v: serde_json::Value) -> Self {
        use serde_json::Value as J;
        match v {
            J::Null => Data::Null,
            J::Bool(b) => Data::Bool(b),
            J::Number(n) => n
                .as_i64()
                .map_or_else(|| Data::Float(n.as_f64().unwrap_or(f64::NAN)), Data::Int),
            J::String(s) => Data::String(s),
            J::Array(a) => Data::Array(a.into_iter().map(Data::from).collect()),
            J::Object(o) => Data::Object(o.into_iter().map(|(k, v)| (k, Data::from(v))).collect()),
        }
    }
}

impl From<Data> for serde_json::Value {
    fn from(d: Data) -> Self {
        use serde_json::Value as J;
        match d {
            Data::Null => J::Null,
            Data::Bool(b) => J::Bool(b),
            Data::Int(i) => J::from(i),
            Data::Float(f) => serde_json::Number::from_f64(f).map_or(J::Null, J::Number),
            Data::String(s) => J::String(s),
            Data::Array(a) => J::Array(a.into_iter().map(J::from).collect()),
            Data::Object(o) => J::Object(o.into_iter().map(|(k, v)| (k, J::from(v))).collect()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_round_trips_through_json() {
        let j: serde_json::Value = serde_json::json!({"b": 1, "a": [true, null, 1.5, "x"]});
        let d = Data::from(j.clone());
        assert_eq!(serde_json::Value::from(d), j);
    }

    #[test]
    fn zip_slip_paths_are_unsafe() {
        let e = |p: &str| Entry {
            path: p.into(),
            kind: EntryKind::File,
            mode: None,
            mtime: None,
            data: Bytes::new(),
        };
        assert!(e("a/b.txt").is_safe_path());
        assert!(!e("../etc/passwd").is_safe_path());
        assert!(!e("/etc/passwd").is_safe_path());
        assert!(!e("C:\\x").is_safe_path());
        assert!(!e("a/../../b").is_safe_path());
        let link = |p: &str, t: &str| Entry {
            kind: EntryKind::Symlink(t.into()),
            ..e(p)
        };
        assert!(link("a/b", "c").is_safe_link_target());
        assert!(link("a/b", "../c").is_safe_link_target());
        assert!(!link("a/b", "../../c").is_safe_link_target());
        assert!(!link("a", "/etc").is_safe_link_target());
    }
}
