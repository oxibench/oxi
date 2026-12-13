//! DrawingML color parsing: sRGB, scheme, system, preset, scRGB and HSL colors
//! with the luminance, saturation, hue, alpha, tint and shade modifiers.

use crate::xml::XNode;
use oxi_core::ir::Color;
use std::collections::BTreeMap;

/// Parse `RRGGBB`.
pub(crate) fn hex(s: &str) -> Option<Color> {
    let s = s.trim().trim_start_matches('#');
    if s.len() != 6 || !s.is_ascii() {
        return None;
    }
    let v = u32::from_str_radix(s, 16).ok()?;
    Some(Color::rgba8((v >> 16) as u8, (v >> 8) as u8, v as u8, 255))
}

/// Theme colors plus the master's color map, used to resolve scheme colors.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ColorCtx<'a> {
    pub scheme: &'a BTreeMap<String, Color>,
    pub map: &'a BTreeMap<String, String>,
    /// Placeholder color (`phClr`) substituted inside theme style matrices.
    pub ph: Option<Color>,
}

impl<'a> ColorCtx<'a> {
    /// The same context with a placeholder color.
    pub fn with_ph(self, ph: Option<Color>) -> Self {
        Self { ph, ..self }
    }

    /// Resolve a scheme color name (`accent1`, `tx1`, `phClr`).
    pub fn scheme_color(&self, name: &str) -> Option<Color> {
        if name == "phClr" {
            return self.ph.or_else(|| self.scheme.get("dk1").copied());
        }
        let mapped = self.map.get(name).map_or(name, String::as_str);
        self.scheme
            .get(mapped)
            .or_else(|| self.scheme.get(name))
            .copied()
    }
}

/// The identity color map used when a master has none.
pub(crate) fn default_map() -> BTreeMap<String, String> {
    [
        ("bg1", "lt1"),
        ("tx1", "dk1"),
        ("bg2", "lt2"),
        ("tx2", "dk2"),
    ]
    .into_iter()
    .chain(
        [
            "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink",
        ]
        .into_iter()
        .map(|a| (a, a)),
    )
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect()
}

/// Office's default theme colors, for decks without a theme part.
pub(crate) fn default_scheme() -> BTreeMap<String, Color> {
    [
        ("dk1", "000000"),
        ("lt1", "FFFFFF"),
        ("dk2", "44546A"),
        ("lt2", "E7E6E6"),
        ("accent1", "4472C4"),
        ("accent2", "ED7D31"),
        ("accent3", "A5A5A5"),
        ("accent4", "FFC000"),
        ("accent5", "5B9BD5"),
        ("accent6", "70AD47"),
        ("hlink", "0563C1"),
        ("folHlink", "954F72"),
    ]
    .into_iter()
    .filter_map(|(k, v)| Some((k.to_string(), hex(v)?)))
    .collect()
}

const COLOR_ELEMENTS: &[&str] = &[
    "srgbClr",
    "schemeClr",
    "sysClr",
    "prstClr",
    "scrgbClr",
    "hslClr",
];

/// The first color element among `parent`'s children, resolved.
pub(crate) fn color_in(parent: &XNode, cc: &ColorCtx<'_>) -> Option<Color> {
    parent
        .elements()
        .find(|e| COLOR_ELEMENTS.contains(&e.local()))
        .and_then(|e| parse_color(e, cc))
}

fn preset(name: &str) -> Option<Color> {
    let h = match name {
        "black" => "000000",
        "white" => "FFFFFF",
        "red" => "FF0000",
        "green" => "008000",
        "lime" => "00FF00",
        "blue" => "0000FF",
        "yellow" => "FFFF00",
        "cyan" | "aqua" => "00FFFF",
        "magenta" | "fuchsia" => "FF00FF",
        "gray" | "grey" => "808080",
        "silver" => "C0C0C0",
        "orange" => "FFA500",
        "purple" => "800080",
        "navy" => "000080",
        "maroon" => "800000",
        "teal" => "008080",
        "olive" => "808000",
        "darkGray" | "dkGray" => "A9A9A9",
        "lightGray" | "ltGray" => "D3D3D3",
        _ => return None,
    };
    hex(h)
}

fn pct(node: &XNode) -> Option<f32> {
    node.attr_f("val").map(|v| (v / 100_000.0) as f32)
}

fn lin_to_srgb(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

/// RGB (0..1) to HSL (h in 0..360, s and l in 0..1).
pub(crate) fn rgb_to_hsl(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    let d = max - min;
    if d.abs() < f32::EPSILON {
        return (0.0, 0.0, l);
    }
    let s = d / (1.0 - (2.0 * l - 1.0).abs()).max(f32::EPSILON);
    let h = if (max - r).abs() < f32::EPSILON {
        ((g - b) / d).rem_euclid(6.0)
    } else if (max - g).abs() < f32::EPSILON {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    (h * 60.0, s.clamp(0.0, 1.0), l)
}

/// HSL back to RGB.
pub(crate) fn hsl_to_rgb(h: f32, s: f32, l: f32) -> (f32, f32, f32) {
    let s = s.clamp(0.0, 1.0);
    let l = l.clamp(0.0, 1.0);
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let hp = h.rem_euclid(360.0) / 60.0;
    let x = c * (1.0 - (hp.rem_euclid(2.0) - 1.0).abs());
    let (r, g, b) = match hp as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = l - c / 2.0;
    (r + m, g + m, b + m)
}

/// Parse one color element and apply its modifier children in order.
pub(crate) fn parse_color(el: &XNode, cc: &ColorCtx<'_>) -> Option<Color> {
    let mut color = match el.local() {
        "srgbClr" => hex(el.attr("val")?)?,
        "schemeClr" => cc.scheme_color(el.attr("val")?)?,
        "sysClr" => el
            .attr("lastClr")
            .and_then(hex)
            .or_else(|| match el.attr("val") {
                Some("window") | Some("btnHighlight") => Some(Color::WHITE),
                _ => Some(Color::BLACK),
            })?,
        "prstClr" => preset(el.attr("val")?)?,
        "scrgbClr" => {
            let get = |k: &str| el.attr_f(k).map_or(0.0, |v| (v / 100_000.0) as f32);
            Color {
                r: lin_to_srgb(get("r")),
                g: lin_to_srgb(get("g")),
                b: lin_to_srgb(get("b")),
                a: 1.0,
            }
        }
        "hslClr" => {
            let h = el.attr_f("hue").map_or(0.0, |v| (v / 60_000.0) as f32);
            let s = el.attr_f("sat").map_or(0.0, |v| (v / 100_000.0) as f32);
            let l = el.attr_f("lum").map_or(0.0, |v| (v / 100_000.0) as f32);
            let (r, g, b) = hsl_to_rgb(h, s, l);
            Color { r, g, b, a: 1.0 }
        }
        _ => return None,
    };
    for m in el.elements() {
        apply_modifier(&mut color, m);
    }
    Some(color)
}

fn apply_modifier(c: &mut Color, m: &XNode) {
    let Some(v) = pct(m) else {
        // Valueless modifiers.
        match m.local() {
            "inv" => {
                c.r = 1.0 - c.r;
                c.g = 1.0 - c.g;
                c.b = 1.0 - c.b;
            }
            "gray" => {
                let y = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
                c.r = y;
                c.g = y;
                c.b = y;
            }
            "comp" => {
                let (h, s, l) = rgb_to_hsl(c.r, c.g, c.b);
                (c.r, c.g, c.b) = hsl_to_rgb(h + 180.0, s, l);
            }
            _ => {}
        }
        return;
    };
    let hsl = |c: &mut Color, f: &dyn Fn(f32, f32, f32) -> (f32, f32, f32)| {
        let (h, s, l) = rgb_to_hsl(c.r, c.g, c.b);
        let (h, s, l) = f(h, s, l);
        (c.r, c.g, c.b) = hsl_to_rgb(h, s, l);
    };
    match m.local() {
        "alpha" => c.a = v.clamp(0.0, 1.0),
        "alphaMod" => c.a = (c.a * v).clamp(0.0, 1.0),
        "alphaOff" => c.a = (c.a + v).clamp(0.0, 1.0),
        "lumMod" => hsl(c, &|h, s, l| (h, s, l * v)),
        "lumOff" => hsl(c, &|h, s, l| (h, s, l + v)),
        "satMod" => hsl(c, &|h, s, l| (h, s * v, l)),
        "satOff" => hsl(c, &|h, s, l| (h, s + v, l)),
        // Hue values are in 60,000ths of a degree, so `pct` scaled them by 1/100,000.
        "hueOff" => hsl(c, &|h, s, l| (h + v * 100_000.0 / 60_000.0, s, l)),
        "hueMod" => hsl(c, &|h, s, l| (h * v, s, l)),
        "shade" => hsl(c, &|h, s, l| (h, s, l * v)),
        "tint" => hsl(c, &|h, s, l| (h, s, l * v + (1.0 - v))),
        "red" => c.r = v.clamp(0.0, 1.0),
        "green" => c.g = v.clamp(0.0, 1.0),
        "blue" => c.b = v.clamp(0.0, 1.0),
        _ => {}
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi_core::Limits;

    fn to8(c: Color) -> (u8, u8, u8) {
        let f = |v: f32| (v * 255.0).round() as u8;
        (f(c.r), f(c.g), f(c.b))
    }

    #[test]
    fn lum_mod_matches_powerpoint() {
        let scheme = default_scheme();
        let map = default_map();
        let cc = ColorCtx {
            scheme: &scheme,
            map: &map,
            ph: None,
        };
        let x = crate::xml::parse(
            br#"<a:schemeClr xmlns:a="x" val="accent1"><a:lumMod val="75000"/></a:schemeClr>"#,
            "c",
            &Limits::default(),
        )
        .unwrap();
        let (r, g, b) = to8(parse_color(&x, &cc).unwrap());
        // PowerPoint shows "Blue, Accent 1, Darker 25%" as #2F5597.
        assert!(r.abs_diff(0x2F) <= 1 && g.abs_diff(0x55) <= 1 && b.abs_diff(0x97) <= 1);
    }

    #[test]
    fn tx1_maps_through_color_map() {
        let scheme = default_scheme();
        let map = default_map();
        let cc = ColorCtx {
            scheme: &scheme,
            map: &map,
            ph: None,
        };
        assert_eq!(cc.scheme_color("tx1"), Some(Color::BLACK));
        assert_eq!(cc.scheme_color("bg1"), Some(Color::WHITE));
        assert_eq!(cc.scheme_color("nonsense"), None);
    }

    #[test]
    fn hsl_round_trip() {
        let (h, s, l) = rgb_to_hsl(0.2, 0.4, 0.6);
        let (r, g, b) = hsl_to_rgb(h, s, l);
        assert!((r - 0.2).abs() < 1e-4 && (g - 0.4).abs() < 1e-4 && (b - 0.6).abs() < 1e-4);
    }
}
