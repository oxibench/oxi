//! A business deck built in code, with the features real decks use: master and
//! layout inheritance, theme colours and fonts, bullets, autofit, shapes,
//! gradients, pictures, groups, tables, a chart, a hidden slide and notes.
//!
//! The package is a plain stored ZIP, so PowerPoint, Keynote and QuickLook
//! open it as well. `write_deck` in `fidelity.rs` saves it for visual checks.

#![allow(dead_code)]

/// Slide sizes in EMU.
pub const WIDE: (u64, u64) = (12_192_000, 6_858_000);
pub const STANDARD: (u64, u64) = (9_144_000, 6_858_000);
/// A custom portrait size (Letter paper).
pub const PORTRAIT: (u64, u64) = (7_772_400, 10_058_400);

/// 1 point in EMU.
pub const PT: i64 = 12_700;

const NS: &str = r#"xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main""#;
const RT: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";

// ------------------------------------------------------------------ zip

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// A stored (uncompressed) ZIP archive.
pub fn zip(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in entries {
        let offset = out.len() as u32;
        let crc = crc32(data);
        let n = name.as_bytes();
        let header = |sig: u32, central: bool| {
            let mut h = Vec::new();
            h.extend_from_slice(&sig.to_le_bytes());
            if central {
                h.extend_from_slice(&20u16.to_le_bytes());
            }
            h.extend_from_slice(&20u16.to_le_bytes()); // version needed
            h.extend_from_slice(&0u16.to_le_bytes()); // flags
            h.extend_from_slice(&0u16.to_le_bytes()); // stored
            h.extend_from_slice(&0u16.to_le_bytes()); // time
            h.extend_from_slice(&0x21u16.to_le_bytes()); // date 1980-01-01
            h.extend_from_slice(&crc.to_le_bytes());
            h.extend_from_slice(&(data.len() as u32).to_le_bytes());
            h.extend_from_slice(&(data.len() as u32).to_le_bytes());
            h.extend_from_slice(&(n.len() as u16).to_le_bytes());
            h.extend_from_slice(&0u16.to_le_bytes()); // extra
            if central {
                h.extend_from_slice(&0u16.to_le_bytes()); // comment
                h.extend_from_slice(&0u16.to_le_bytes()); // disk
                h.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
                h.extend_from_slice(&0u32.to_le_bytes()); // external attrs
                h.extend_from_slice(&offset.to_le_bytes());
            }
            h.extend_from_slice(n);
            h
        };
        out.extend(header(0x0403_4b50, false));
        out.extend_from_slice(data);
        central.extend(header(0x0201_4b50, true));
    }
    let cd_offset = out.len() as u32;
    let cd_len = central.len() as u32;
    out.extend(central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&[0, 0, 0, 0]);
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_len.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

// ------------------------------------------------------------------ picture

/// Quadrant colours of the test picture: top-left, top-right, bottom-left, bottom-right.
pub const QUAD: [[u8; 3]; 4] = [[220, 30, 30], [30, 160, 60], [30, 70, 220], [240, 200, 20]];

/// An 80 x 60 PNG with four coloured quadrants, so crop, flips and rotation show.
pub fn quad_png() -> Vec<u8> {
    let (w, h) = (80u32, 60u32);
    let mut data = Vec::with_capacity((w * h * 3) as usize);
    for y in 0..h {
        for x in 0..w {
            let q = usize::from(y >= h / 2) * 2 + usize::from(x >= w / 2);
            data.extend_from_slice(&QUAD[q]);
        }
    }
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgb);
        enc.set_depth(png::BitDepth::Eight);
        let mut wr = enc.write_header().expect("png header");
        wr.write_image_data(&data).expect("png data");
    }
    out
}

// ------------------------------------------------------------------ xml helpers

fn rels(list: &[(&str, &str, &str)]) -> String {
    let mut s = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
    );
    for (id, typ, target) in list {
        let full = if typ.starts_with("http") {
            (*typ).to_string()
        } else {
            format!("{RT}{typ}")
        };
        s.push_str(&format!(
            r#"<Relationship Id="{id}" Type="{full}" Target="{target}"/>"#
        ));
    }
    s.push_str("</Relationships>");
    s
}

fn tree(bg: &str, inner: &str) -> String {
    format!(
        r#"<p:cSld>{bg}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>{inner}</p:spTree></p:cSld>"#
    )
}

pub fn xfrm(x: i64, y: i64, w: i64, h: i64) -> String {
    format!(r#"<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>"#)
}

/// A shape. `nv` goes into `p:nvPr` (placeholders), `sppr` after the transform.
pub fn shape(id: u32, name: &str, nv: &str, xf: &str, sppr: &str, body: &str) -> String {
    format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="{name}"/><p:cNvSpPr/><p:nvPr>{nv}</p:nvPr></p:nvSpPr><p:spPr>{xf}{sppr}</p:spPr>{body}</p:sp>"#
    )
}

pub fn txbody(body_pr: &str, paras: &str) -> String {
    format!("<p:txBody>{body_pr}<a:lstStyle/>{paras}</p:txBody>")
}

pub fn para(ppr: &str, text: &str) -> String {
    format!(r#"<a:p>{ppr}<a:r><a:rPr lang="en-US" dirty="0"/><a:t>{text}</a:t></a:r></a:p>"#)
}

fn solid(scheme: &str) -> String {
    format!(r#"<a:solidFill><a:schemeClr val="{scheme}"/></a:solidFill>"#)
}

fn white_text(text: &str, size: u32) -> String {
    format!(
        r#"<a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="{size}" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>{text}</a:t></a:r></a:p>"#
    )
}

// ------------------------------------------------------------------ parts

fn theme() -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme {NS} name="Fidelity"><a:themeElements><a:clrScheme name="Fidelity"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2A44"/></a:dk2><a:lt2><a:srgbClr val="E8EEF4"/></a:lt2><a:accent1><a:srgbClr val="2E75B6"/></a:accent1><a:accent2><a:srgbClr val="C55A11"/></a:accent2><a:accent3><a:srgbClr val="7F7F7F"/></a:accent3><a:accent4><a:srgbClr val="BF9000"/></a:accent4><a:accent5><a:srgbClr val="548235"/></a:accent5><a:accent6><a:srgbClr val="7030A0"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Fidelity"><a:majorFont><a:latin typeface="Cambria"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Fidelity"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill><a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst><a:outerShdw blurRad="57150" dist="19050" dir="5400000" algn="ctr" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="63000"/></a:srgbClr></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/></a:schemeClr></a:solidFill><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="90000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="70000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"#
    )
}

/// Placeholder boxes on the master, scaled to the slide size.
struct Geo {
    w: i64,
    h: i64,
}

impl Geo {
    fn x(&self, f: f64) -> i64 {
        (self.w as f64 * f) as i64
    }
    fn y(&self, f: f64) -> i64 {
        (self.h as f64 * f) as i64
    }
}

fn master(g: &Geo) -> String {
    let title = shape(
        2,
        "Title Placeholder 1",
        r#"<p:ph type="title"/>"#,
        &xfrm(g.x(0.069), g.y(0.053), g.x(0.862), g.y(0.193)),
        r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>"#,
        &txbody(
            r#"<a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0" anchor="ctr"><a:normAutofit/></a:bodyPr>"#,
            &para("", "Click to edit Master title style"),
        ),
    );
    let body = shape(
        3,
        "Text Placeholder 2",
        r#"<p:ph type="body" idx="1"/>"#,
        &xfrm(g.x(0.069), g.y(0.266), g.x(0.862), g.y(0.634)),
        r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>"#,
        &txbody(
            r#"<a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0"><a:normAutofit/></a:bodyPr>"#,
            &para(r#"<a:pPr lvl="0"/>"#, "Click to edit Master text styles"),
        ),
    );
    let num = shape(
        4,
        "Slide Number Placeholder 3",
        r#"<p:ph type="sldNum" sz="quarter" idx="4"/>"#,
        &xfrm(g.x(0.706), g.y(0.927), g.x(0.225), g.y(0.053)),
        r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>"#,
        &txbody(
            r#"<a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0" anchor="ctr"/>"#,
            r#"<a:p><a:pPr algn="r"/><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US" sz="1200"><a:solidFill><a:schemeClr val="tx1"><a:tint val="75000"/></a:schemeClr></a:solidFill></a:rPr><a:t>‹#›</a:t></a:fld><a:endParaRPr lang="en-US"/></a:p>"#,
        ),
    );
    // A decorative band at the bottom of every slide (not a placeholder).
    let band = shape(
        7,
        "Footer Band",
        "",
        &xfrm(0, g.h - g.y(0.022), g.w, g.y(0.022)),
        &format!(
            r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>{}<a:ln><a:noFill/></a:ln>"#,
            solid("accent1")
        ),
        "",
    );
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster {NS}>{}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/><p:sldLayoutId id="2147483651" r:id="rId3"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="4000" kern="1200"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill><a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr marL="228600" indent="-228600" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPts val="1000"/></a:spcBef><a:buFont typeface="Arial" panose="020B0604020202020204" pitchFamily="34" charset="0"/><a:buChar char="•"/><a:defRPr sz="2400" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr><a:lvl2pPr marL="685800" indent="-228600" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPts val="500"/></a:spcBef><a:buFont typeface="Arial" panose="020B0604020202020204" pitchFamily="34" charset="0"/><a:buChar char="–"/><a:defRPr sz="2000" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl2pPr></p:bodyStyle><p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr><a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>"#,
        tree(
            r#"<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>"#,
            &(title + &body + &num + &band)
        )
    )
}

/// Layout 1: title slide with a gradient background and a centred title anchored at the bottom.
fn layout_title(g: &Geo) -> String {
    let title = shape(
        2,
        "Title 1",
        r#"<p:ph type="ctrTitle"/>"#,
        &xfrm(g.x(0.125), g.y(0.164), g.x(0.75), g.y(0.348)),
        "",
        r#"<p:txBody><a:bodyPr anchor="b"><a:normAutofit/></a:bodyPr><a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="5400"/></a:lvl1pPr></a:lstStyle><a:p><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master title style</a:t></a:r></a:p></p:txBody>"#,
    );
    let sub = shape(
        3,
        "Subtitle 2",
        r#"<p:ph type="subTitle" idx="1"/>"#,
        &xfrm(g.x(0.125), g.y(0.525), g.x(0.75), g.y(0.241)),
        "",
        r#"<p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle><a:lvl1pPr marL="0" indent="0" algn="ctr"><a:buNone/><a:defRPr sz="2400"><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle><a:p><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master subtitle style</a:t></a:r></a:p></p:txBody>"#,
    );
    let num = shape(
        4,
        "Slide Number Placeholder 3",
        r#"<p:ph type="sldNum" sz="quarter" idx="12"/>"#,
        "",
        "",
        r#"<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld><a:endParaRPr lang="en-US"/></a:p></p:txBody>"#,
    );
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout {NS} type="title" preserve="1">{}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#,
        tree(
            r#"<p:bg><p:bgPr><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="accent1"><a:lumMod val="20000"/><a:lumOff val="80000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="bg1"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill><a:effectLst/></p:bgPr></p:bg>"#,
            &(title + &sub + &num)
        )
    )
}

/// Layout 2: title and content; the placeholders carry no geometry, so they inherit it.
fn layout_content() -> String {
    let title = shape(
        2,
        "Title 1",
        r#"<p:ph type="title"/>"#,
        "",
        "",
        r#"<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master title style</a:t></a:r></a:p></p:txBody>"#,
    );
    let body = shape(
        3,
        "Content Placeholder 2",
        r#"<p:ph idx="1"/>"#,
        "",
        "",
        r#"<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr lvl="0"/><a:r><a:rPr lang="en-US"/><a:t>Click to edit Master text styles</a:t></a:r></a:p></p:txBody>"#,
    );
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout {NS} type="obj" preserve="1">{}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#,
        tree("", &(title + &body))
    )
}

/// Layout 3: a picture background and no master shapes.
fn layout_picture() -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout {NS} type="blank" preserve="1" showMasterSp="0">{}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#,
        tree(
            r#"<p:bg><p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="rId2"><a:alphaModFix amt="35000"/></a:blip><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>"#,
            ""
        )
    )
}

fn table_styles() -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:tblStyleLst {NS} def="{{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}}"><a:tblStyle styleId="{{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}}" styleName="Medium Style 2 - Accent 1"><a:wholeTbl><a:tcTxStyle><a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef><a:schemeClr val="dk1"/></a:tcTxStyle><a:tcStyle><a:tcBdr><a:left><a:ln w="12700" cmpd="sng"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:left><a:right><a:ln w="12700" cmpd="sng"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:right><a:top><a:ln w="12700" cmpd="sng"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:top><a:bottom><a:ln w="12700" cmpd="sng"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:bottom><a:insideH><a:ln w="12700" cmpd="sng"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:insideH><a:insideV><a:ln w="12700" cmpd="sng"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:insideV></a:tcBdr><a:fill><a:solidFill><a:schemeClr val="accent1"><a:tint val="20000"/></a:schemeClr></a:solidFill></a:fill></a:tcStyle></a:wholeTbl><a:band1H><a:tcStyle><a:tcBdr/><a:fill><a:solidFill><a:schemeClr val="accent1"><a:tint val="40000"/></a:schemeClr></a:solidFill></a:fill></a:tcStyle></a:band1H><a:band2H><a:tcStyle><a:tcBdr/></a:tcStyle></a:band2H><a:firstRow><a:tcTxStyle b="on"><a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef><a:schemeClr val="lt1"/></a:tcTxStyle><a:tcStyle><a:tcBdr><a:bottom><a:ln w="38100" cmpd="sng"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:bottom></a:tcBdr><a:fill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:fill></a:tcStyle></a:firstRow></a:tblStyle></a:tblStyleLst>"#
    )
}

fn chart_part() -> String {
    let series = |idx: u32, name: &str, color: &str, vals: [f64; 3]| {
        let pts: String = vals
            .iter()
            .enumerate()
            .map(|(i, v)| format!(r#"<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>"#))
            .collect();
        format!(
            r#"<c:ser><c:idx val="{idx}"/><c:order val="{idx}"/><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>{name}</c:v></c:pt></c:strCache></c:strRef></c:tx><c:spPr><a:solidFill><a:schemeClr val="{color}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/><c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>North</c:v></c:pt><c:pt idx="1"><c:v>South</c:v></c:pt><c:pt idx="2"><c:v>West</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/>{pts}</c:numCache></c:numRef></c:val></c:ser>"#
        )
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Revenue by Region</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>{}{}<c:gapWidth val="219"/><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:crossAx val="1"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>"#,
        series(0, "2025", "accent1", [42.0, 28.0, 35.0]),
        series(1, "2026", "accent2", [51.0, 33.0, 30.0]),
    )
}

// ------------------------------------------------------------------ slides

/// One slide: XML body, layout number (1 to 3), extra rels, notes, hidden flag.
pub struct Slide {
    pub body: String,
    pub layout: u32,
    pub rels: Vec<(String, String, String)>,
    pub notes: Option<String>,
    pub hidden: bool,
}

fn slide(layout: u32, body: String) -> Slide {
    Slide {
        body,
        layout,
        rels: Vec::new(),
        notes: None,
        hidden: false,
    }
}

fn title_ph(text: &str) -> String {
    shape(
        2,
        "Title 1",
        r#"<p:ph type="title"/>"#,
        "",
        "",
        &txbody("<a:bodyPr/>", &para("", text)),
    )
}

fn pic(id: u32, name: &str, xf: &str, blip_extra: &str) -> String {
    format!(
        r#"<p:pic><p:nvPicPr><p:cNvPr id="{id}" name="{name}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg"/>{blip_extra}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>{xf}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>"#
    )
}

fn img_rel() -> (String, String, String) {
    (
        "rIdImg".into(),
        "image".into(),
        "../media/image1.png".into(),
    )
}

/// The slides of the fidelity deck. Positions are fractions of `g` where the
/// layout matters, and absolute EMU for shapes the tests measure.
fn slides(g: &Geo) -> Vec<Slide> {
    let mut out = Vec::new();

    // 1. Title slide.
    let s1 = slide(
        1,
        shape(
            2,
            "Title 1",
            r#"<p:ph type="ctrTitle"/>"#,
            "",
            "",
            &txbody("<a:bodyPr/>", &para("", "Quarterly Business Review")),
        ) + &shape(
            3,
            "Subtitle 2",
            r#"<p:ph type="subTitle" idx="1"/>"#,
            "",
            "",
            &txbody(
                "<a:bodyPr/>",
                &para("", "Q3 2026 · Finance &amp; Operations"),
            ),
        ),
    );
    // No notes here: QuickLook hangs on a first slide with notes.
    out.push(s1);

    // 2. Bullets, numbering, spacing and theme colour transforms.
    let body = [
        para("", "Revenue grew 18% year over year"),
        para(r#"<a:pPr lvl="1"/>"#, "Driven by enterprise renewals"),
        r#"<a:p><a:pPr lvl="1"/><a:r><a:rPr lang="en-US"/><a:t>Churn fell to </a:t></a:r><a:r><a:rPr lang="en-US" b="1"><a:solidFill><a:schemeClr val="accent2"><a:lumMod val="75000"/></a:schemeClr></a:solidFill></a:rPr><a:t>4.1%</a:t></a:r></a:p>"#.to_string(),
        para(
            r#"<a:pPr><a:buClr><a:schemeClr val="accent6"/></a:buClr><a:buSzPct val="150000"/><a:buFont typeface="Wingdings" pitchFamily="2" charset="2"/><a:buChar char="§"/></a:pPr>"#,
            "Custom bullet colour and size",
        ),
        para(
            r#"<a:pPr marL="514350" indent="-514350"><a:spcBef><a:spcPts val="1800"/></a:spcBef><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/></a:pPr>"#,
            "First numbered step",
        ),
        para(
            r#"<a:pPr marL="514350" indent="-514350"><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/></a:pPr>"#,
            "Second numbered step",
        ),
        para(
            r#"<a:pPr marL="514350" indent="-514350"><a:lnSpc><a:spcPct val="150000"/></a:lnSpc><a:spcAft><a:spcPts val="600"/></a:spcAft><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/></a:pPr>"#,
            "Third numbered step with one and a half line spacing that wraps onto a second line of the frame",
        ),
    ]
    .concat();
    let mut s2 = slide(
        2,
        title_ph("Agenda and Highlights")
            + &shape(
                3,
                "Content Placeholder 2",
                r#"<p:ph idx="1"/>"#,
                "",
                "",
                &txbody("<a:bodyPr><a:normAutofit/></a:bodyPr>", &body),
            ),
    );
    s2.notes = Some("Speaker notes are not drawn on the slide.".into());
    out.push(s2);

    // 3. Shapes, lines, gradients and text frames.
    let mut shapes = title_ph("Shapes and Lines");
    let row = 1_828_800i64; // 2 in
    shapes += &shape(
        10,
        "Solid Rect",
        "",
        &xfrm(457_200, row, 1_828_800, 1_097_280),
        &format!(
            r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>{}<a:ln><a:noFill/></a:ln>"#,
            solid("accent1")
        ),
        &txbody(r#"<a:bodyPr anchor="ctr"/>"#, &white_text("Solid", 1800)),
    );
    shapes += &shape(
        11,
        "Linear Gradient",
        "",
        &xfrm(2_560_320, row, 1_828_800, 1_097_280),
        r#"<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 25000"/></a:avLst></a:prstGeom><a:gradFill flip="none" rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="accent1"/></a:gs><a:gs pos="100000"><a:schemeClr val="accent2"/></a:gs></a:gsLst><a:lin ang="0" scaled="1"/></a:gradFill><a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln>"#,
        &txbody(r#"<a:bodyPr anchor="ctr"/>"#, &white_text("Linear", 1800)),
    );
    shapes += &shape(
        12,
        "Path Gradient",
        "",
        &xfrm(4_663_440, row, 1_828_800, 1_097_280),
        r#"<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="FFFFFF"/></a:gs><a:gs pos="100000"><a:schemeClr val="accent5"/></a:gs></a:gsLst><a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path></a:gradFill>"#,
        &txbody(
            r#"<a:bodyPr anchor="ctr"/>"#,
            &para(r#"<a:pPr algn="ctr"/>"#, "Path"),
        ),
    );
    shapes += &shape(
        13,
        "Shadowed Arrow",
        "",
        &xfrm(6_766_560, row, 1_828_800, 1_097_280),
        &format!(
            r#"<a:prstGeom prst="rightArrow"><a:avLst/></a:prstGeom>{}<a:effectLst><a:outerShdw blurRad="76200" dist="38100" dir="2700000" algn="tl" rotWithShape="0"><a:prstClr val="black"><a:alpha val="40000"/></a:prstClr></a:outerShdw></a:effectLst>"#,
            solid("accent3")
        ),
        "",
    );
    shapes += &shape(
        14,
        "Triangle",
        "",
        &xfrm(8_869_680, row, 1_371_600, 1_097_280),
        &format!(
            r#"<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="50" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="100"/></a:lnTo><a:lnTo><a:pt x="0" y="100"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>{}"#,
            solid("accent4")
        ),
        "",
    );
    let row2 = 3_383_280i64;
    shapes += &shape(
        15,
        "Arrow Line",
        "",
        &xfrm(457_200, row2 + 274_320, 2_743_200, 0),
        r#"<a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="38100"><a:solidFill><a:schemeClr val="accent2"/></a:solidFill><a:tailEnd type="triangle" w="med" len="med"/></a:ln>"#,
        "",
    );
    shapes += &format!(
        r#"<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="16" name="Dashed Connector"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>{}<a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom><a:ln w="25400"><a:solidFill><a:schemeClr val="accent6"/></a:solidFill><a:prstDash val="dash"/><a:headEnd type="oval"/><a:tailEnd type="stealth" w="lg" len="lg"/></a:ln></p:spPr></p:cxnSp>"#,
        xfrm(457_200, row2 + 640_080, 2_743_200, 365_760)
    );
    shapes += &shape(
        17,
        "Dotted Outline",
        "",
        &xfrm(3_474_720, row2, 1_828_800, 1_097_280),
        r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="28575"><a:solidFill><a:schemeClr val="accent6"/></a:solidFill><a:prstDash val="sysDot"/></a:ln>"#,
        &txbody(
            r#"<a:bodyPr anchor="b" lIns="0" bIns="0"/>"#,
            &para("", "Anchored bottom"),
        ),
    );
    shapes += &shape(
        18,
        "Vertical Text",
        "",
        &xfrm(5_577_840, row2, 548_640, 2_011_680),
        &format!(
            r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>{}"#,
            solid("bg2")
        ),
        &txbody(
            r#"<a:bodyPr vert="vert270" anchor="ctr"/>"#,
            &para(r#"<a:pPr algn="ctr"/>"#, "Vertical label"),
        ),
    );
    shapes += &shape(
        19,
        "No Wrap",
        "",
        &xfrm(6_400_800, row2, 1_371_600, 365_760),
        "",
        &txbody(
            r#"<a:bodyPr wrap="none" rtlCol="0"><a:spAutoFit/></a:bodyPr>"#,
            &para("", "A text box that does not wrap at all"),
        ),
    );
    shapes += &shape(
        20,
        "Inset Box",
        "",
        &xfrm(6_400_800, row2 + 548_640, 3_200_400, 1_005_840),
        r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></a:ln>"#,
        &txbody(
            r#"<a:bodyPr lIns="365760" tIns="182880" rIns="91440" bIns="45720" anchor="t"/>"#,
            &para("", "Half-inch left inset and quarter-inch top inset"),
        ),
    );
    out.push(slide(2, shapes));

    // 4. Pictures: plain, cropped, rotated, flipped and as shape fills.
    let mut pics = title_ph("Pictures");
    let py = 1_828_800i64;
    let (pw, ph) = (1_828_800i64, 1_371_600i64);
    pics += &pic(10, "Plain", &xfrm(457_200, py, pw, ph), "");
    pics += &pic(
        11,
        "Cropped Right Half",
        &xfrm(2_560_320, py, pw / 2, ph),
        r#"<a:srcRect l="50000"/>"#,
    );
    pics += &pic(
        12,
        "Rotated",
        &format!(
            r#"<a:xfrm rot="5400000"><a:off x="3_840_480" y="{py}"/><a:ext cx="{pw}" cy="{ph}"/></a:xfrm>"#
        )
        .replace('_', ""),
        "",
    );
    pics += &pic(
        13,
        "Flipped",
        &format!(
            r#"<a:xfrm flipH="1"><a:off x="6_217_920" y="{py}"/><a:ext cx="{pw}" cy="{ph}"/></a:xfrm>"#
        )
        .replace('_', ""),
        "",
    );
    pics += &shape(
        14,
        "Picture Fill Stretch",
        "",
        &xfrm(457_200, 3_749_040, 2_743_200, 1_371_600),
        r#"<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="rIdImg"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill>"#,
        "",
    );
    pics += &shape(
        15,
        "Picture Fill Tile",
        "",
        &xfrm(3_657_600, 3_749_040, 2_743_200, 1_371_600),
        r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="rIdImg"/><a:srcRect/><a:tile tx="0" ty="0" sx="50000" sy="50000" flip="none" algn="tl"/></a:blipFill><a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln>"#,
        "",
    );
    let mut s4 = slide(2, pics);
    s4.rels.push(img_rel());
    out.push(s4);

    // 5. Groups with child transforms, one nested.
    let inner = format!(
        r#"<p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="Inner Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="1000000"/><a:ext cx="2000000" cy="500000"/><a:chOff x="0" y="0"/><a:chExt cx="4000000" cy="1000000"/></a:xfrm></p:grpSpPr>{}</p:grpSp>"#,
        shape(
            21,
            "Inner Rect",
            "",
            &xfrm(0, 0, 4_000_000, 1_000_000),
            &solid("accent5"),
            &txbody(r#"<a:bodyPr anchor="ctr"/>"#, &white_text("Nested", 2400)),
        )
    );
    let group = format!(
        r#"<p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="Outer Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="1000000" y="2000000"/><a:ext cx="4000000" cy="3000000"/><a:chOff x="0" y="0"/><a:chExt cx="2000000" cy="1500000"/></a:xfrm></p:grpSpPr>{}{}{}</p:grpSp>"#,
        shape(
            11,
            "Child A",
            "",
            &xfrm(0, 0, 1_000_000, 1_000_000),
            &format!(
                r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>{}"#,
                solid("accent1")
            ),
            &txbody(r#"<a:bodyPr anchor="ctr"/>"#, &white_text("A", 2000)),
        ),
        shape(
            12,
            "Child B",
            "",
            &xfrm(1_000_000, 0, 1_000_000, 1_000_000),
            &format!(
                r#"<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>{}"#,
                solid("accent2")
            ),
            &txbody(r#"<a:bodyPr anchor="ctr"/>"#, &white_text("B", 2000)),
        ),
        inner
    );
    out.push(slide(2, title_ph("Groups") + &group));

    // 6. A table with merged cells and a table style.
    let cell = |text: &str, attrs: &str| {
        format!(
            r#"<a:tc{attrs}><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1600"/><a:t>{text}</a:t></a:r></a:p></a:txBody><a:tcPr anchor="ctr"/></a:tc>"#
        )
    };
    let empty = |attrs: &str| {
        format!(
            r#"<a:tc{attrs}><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></a:txBody><a:tcPr/></a:tc>"#
        )
    };
    let rh = 457_200i64;
    let rows = [
        [
            cell("Region", ""),
            cell("Q1", ""),
            cell("Q2", ""),
            cell("Q3", ""),
        ]
        .concat(),
        [
            cell("North", r#" rowSpan="2""#),
            cell("12.0", ""),
            cell("13.5", ""),
            cell("15.1", ""),
        ]
        .concat(),
        [
            empty(r#" vMerge="1""#),
            cell("Merged across two columns", r#" gridSpan="2""#),
            empty(r#" hMerge="1""#),
            cell("9.9", ""),
        ]
        .concat(),
        [
            cell("South", ""),
            cell("8.1", ""),
            cell("8.4", ""),
            cell("9.0", ""),
        ]
        .concat(),
    ];
    let trs: String = rows
        .iter()
        .map(|r| format!(r#"<a:tr h="{rh}">{r}</a:tr>"#))
        .collect();
    let table = format!(
        r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="10" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="838200" y="1828800"/><a:ext cx="8229600" cy="{}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}}</a:tableStyleId></a:tblPr><a:tblGrid><a:gridCol w="2743200"/><a:gridCol w="1828800"/><a:gridCol w="1828800"/><a:gridCol w="1828800"/></a:tblGrid>{trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>"#,
        rh * 4
    );
    out.push(slide(2, title_ph("Table") + &table));

    // 7. A chart without a cached image.
    let chart = r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="10" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="838200" y="1690688"/><a:ext cx="7315200" cy="4114800"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rIdChart"/></a:graphicData></a:graphic></p:graphicFrame>"#;
    let mut s7 = slide(2, title_ph("Chart") + chart);
    s7.rels.push((
        "rIdChart".into(),
        "chart".into(),
        "../charts/chart1.xml".into(),
    ));
    out.push(s7);

    // 8. A hidden slide.
    let mut s8 = slide(2, title_ph("Hidden Slide"));
    s8.hidden = true;
    out.push(s8);

    // 9. Picture background from the layout, autofit and non-Latin text.
    let long: String = (1..=9)
        .map(|i| {
            para(
                "",
                &format!("Autofit paragraph {i} with enough words to need shrinking"),
            )
        })
        .collect();
    let fit = shape(
        2,
        "Autofit Box",
        "",
        &xfrm(457_200, 457_200, g.x(0.45), 2_743_200),
        r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln>"#,
        &txbody(
            r#"<a:bodyPr wrap="square"><a:normAutofit fontScale="62500" lnSpcReduction="20000"/></a:bodyPr>"#,
            &long,
        ),
    );
    let intl = shape(
        3,
        "International",
        "",
        &xfrm(g.x(0.55), 457_200, g.x(0.4), 2_743_200),
        r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln>"#,
        &txbody(
            r#"<a:bodyPr wrap="square"/>"#,
            &[
                para(
                    "",
                    "বাংলা ভাষা বিশ্বের অন্যতম প্রধান ভাষা এবং এই অনুচ্ছেদটি কয়েকটি লাইনে ভাঙবে",
                ),
                para(
                    "",
                    "日本語のテキストも正しい幅で折り返されるべきです。これは長い文章です。",
                ),
            ]
            .concat(),
        ),
    );
    let mut s9 = slide(3, fit + &intl);
    s9.notes = Some("Last slide.".into());
    out.push(s9);
    out
}

/// Build the deck at `size` (EMU).
pub fn build(size: (u64, u64)) -> Vec<u8> {
    zip(&entries(size))
}

/// The package entries of the deck, for tests that alter a part before zipping.
pub fn entries(size: (u64, u64)) -> Vec<(String, Vec<u8>)> {
    let g = Geo {
        w: size.0 as i64,
        h: size.1 as i64,
    };
    let slides = slides(&g);
    let n = slides.len();
    let mut e: Vec<(String, Vec<u8>)> = Vec::new();
    let mut add = |name: &str, data: Vec<u8>| e.push((name.to_string(), data));

    let mut ct = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/><Override PartName="/ppt/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/><Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/><Override PartName="/ppt/theme/theme2.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>"#,
    );
    for i in 1..=3 {
        ct.push_str(&format!(r#"<Override PartName="/ppt/slideLayouts/slideLayout{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>"#));
    }
    for (i, s) in slides.iter().enumerate() {
        let k = i + 1;
        ct.push_str(&format!(r#"<Override PartName="/ppt/slides/slide{k}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#));
        if s.notes.is_some() {
            ct.push_str(&format!(r#"<Override PartName="/ppt/notesSlides/notesSlide{k}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>"#));
        }
    }
    ct.push_str("</Types>");
    add("[Content_Types].xml", ct.into_bytes());
    add(
        "_rels/.rels",
        rels(&[
            ("rId1", "officeDocument", "ppt/presentation.xml"),
            (
                "rId2",
                "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
                "docProps/core.xml",
            ),
        ])
        .into_bytes(),
    );
    add(
        "docProps/core.xml",
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Fidelity Deck</dc:title><dc:creator>Oxibench Tests</dc:creator></cp:coreProperties>"#.as_bytes().to_vec(),
    );
    let ids: String = (1..=n)
        .map(|i| format!(r#"<p:sldId id="{}" r:id="rId{}"/>"#, 255 + i, 10 + i))
        .collect();
    add(
        "ppt/presentation.xml",
        format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation {NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId4"/></p:notesMasterIdLst><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="{}" cy="{}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr><a:lvl1pPr marL="0" algn="l" defTabSz="914400"><a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle></p:presentation>"#,
            size.0, size.1
        )
        .into_bytes(),
    );
    let mut prels: Vec<(String, String, String)> = vec![
        (
            "rId1".into(),
            "slideMaster".into(),
            "slideMasters/slideMaster1.xml".into(),
        ),
        ("rId2".into(), "theme".into(), "theme/theme1.xml".into()),
        (
            "rId3".into(),
            "tableStyles".into(),
            "tableStyles.xml".into(),
        ),
        (
            "rId4".into(),
            "notesMaster".into(),
            "notesMasters/notesMaster1.xml".into(),
        ),
    ];
    for i in 1..=n {
        prels.push((
            format!("rId{}", 10 + i),
            "slide".into(),
            format!("slides/slide{i}.xml"),
        ));
    }
    let pr: Vec<(&str, &str, &str)> = prels
        .iter()
        .map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_str()))
        .collect();
    add("ppt/_rels/presentation.xml.rels", rels(&pr).into_bytes());
    add("ppt/theme/theme1.xml", theme().into_bytes());
    add("ppt/tableStyles.xml", table_styles().into_bytes());
    add("ppt/theme/theme2.xml", theme().into_bytes());
    let notes_body = shape(
        2,
        "Notes Placeholder",
        r#"<p:ph type="body" sz="quarter" idx="3"/>"#,
        &xfrm(685_800, 4_400_550, 5_486_400, 3_600_450),
        "",
        &txbody("<a:bodyPr/>", &para("", "Notes")),
    );
    add(
        "ppt/notesMasters/notesMaster1.xml",
        format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notesMaster {NS}>{}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:notesMaster>"#,
            tree(r#"<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>"#, &notes_body)
        )
        .into_bytes(),
    );
    add(
        "ppt/notesMasters/_rels/notesMaster1.xml.rels",
        rels(&[("rId1", "theme", "../theme/theme2.xml")]).into_bytes(),
    );
    add("ppt/slideMasters/slideMaster1.xml", master(&g).into_bytes());
    add(
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        rels(&[
            ("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"),
            ("rId2", "slideLayout", "../slideLayouts/slideLayout2.xml"),
            ("rId3", "slideLayout", "../slideLayouts/slideLayout3.xml"),
            ("rId4", "theme", "../theme/theme1.xml"),
        ])
        .into_bytes(),
    );
    let layouts = [layout_title(&g), layout_content(), layout_picture()];
    for (i, l) in layouts.into_iter().enumerate() {
        let k = i + 1;
        add(
            &format!("ppt/slideLayouts/slideLayout{k}.xml"),
            l.into_bytes(),
        );
        let mut r = vec![("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")];
        if k == 3 {
            r.push(("rId2", "image", "../media/image1.png"));
        }
        add(
            &format!("ppt/slideLayouts/_rels/slideLayout{k}.xml.rels"),
            rels(&r).into_bytes(),
        );
    }
    add("ppt/media/image1.png", quad_png());
    add("ppt/charts/chart1.xml", chart_part().into_bytes());
    for (i, s) in slides.iter().enumerate() {
        let k = i + 1;
        let show = if s.hidden { r#" show="0""# } else { "" };
        add(
            &format!("ppt/slides/slide{k}.xml"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld {NS}{show}>{}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"#,
                tree("", &s.body)
            )
            .into_bytes(),
        );
        let mut r: Vec<(String, String, String)> = vec![(
            "rId1".into(),
            "slideLayout".into(),
            format!("../slideLayouts/slideLayout{}.xml", s.layout),
        )];
        if let Some(note) = &s.notes {
            r.push((
                "rId2".into(),
                "notesSlide".into(),
                format!("../notesSlides/notesSlide{k}.xml"),
            ));
            let body = shape(
                2,
                "Notes Placeholder",
                r#"<p:ph type="body" idx="1"/>"#,
                "",
                "",
                &txbody("<a:bodyPr/>", &para("", note)),
            );
            add(
                &format!("ppt/notesSlides/notesSlide{k}.xml"),
                format!(
                    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes {NS}>{}</p:notes>"#,
                    tree("", &body)
                )
                .into_bytes(),
            );
            add(
                &format!("ppt/notesSlides/_rels/notesSlide{k}.xml.rels"),
                rels(&[
                    ("rId1", "notesMaster", "../notesMasters/notesMaster1.xml"),
                    ("rId2", "slide", &format!("../slides/slide{k}.xml")),
                ])
                .into_bytes(),
            );
        }
        r.extend(s.rels.iter().cloned());
        let rr: Vec<(&str, &str, &str)> = r
            .iter()
            .map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_str()))
            .collect();
        add(
            &format!("ppt/slides/_rels/slide{k}.xml.rels"),
            rels(&rr).into_bytes(),
        );
    }
    e
}
