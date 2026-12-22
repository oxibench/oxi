//! Word boxes, captions, and the JSON shapes `ml.ocr` and `ml.transcribe` return.

use oxi_core::ir::Data;
use oxi_core::{OxiError, Result};

/// A recognised word and its box in pixel coordinates.
#[derive(Debug, Clone, PartialEq)]
pub struct WordBox {
    /// The text.
    pub text: String,
    /// Left edge of the box.
    pub x: f32,
    /// Top edge of the box.
    pub y: f32,
    /// Width of the box.
    pub w: f32,
    /// Height of the box.
    pub h: f32,
    /// Score, typically 0 to 1.
    pub confidence: f32,
}

/// One speech segment, times in seconds.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    /// Start time.
    pub start: f64,
    /// End time.
    pub end: f64,
    /// Transcript of the segment.
    pub text: String,
}

fn finite_num(value: f32) -> Data {
    if value.is_finite() {
        Data::Float(f64::from(value))
    } else {
        Data::Null
    }
}

/// `{"words":[{"text","x","y","w","h","confidence"}], "text"}` in pixel coordinates.
pub fn ocr_data(words: &[WordBox]) -> Data {
    let mut list = Vec::with_capacity(words.len());
    let mut parts = Vec::with_capacity(words.len());
    for word in words {
        if word.text.is_empty() {
            continue;
        }
        parts.push(word.text.as_str());
        list.push(Data::Object(vec![
            ("text".into(), Data::String(word.text.clone())),
            ("x".into(), finite_num(word.x)),
            ("y".into(), finite_num(word.y)),
            ("w".into(), finite_num(word.w)),
            ("h".into(), finite_num(word.h)),
            ("confidence".into(), finite_num(word.confidence)),
        ]));
    }
    Data::Object(vec![
        ("words".into(), Data::Array(list)),
        ("text".into(), Data::String(parts.join(" "))),
    ])
}

/// `{"segments":[{"start","end","text"}], "text", "language"}`.
pub fn transcript_data(segments: &[Segment], language: &str) -> Data {
    let mut list = Vec::with_capacity(segments.len());
    let mut parts = Vec::with_capacity(segments.len());
    for seg in segments {
        let text = seg.text.trim();
        if text.is_empty() {
            continue;
        }
        parts.push(text.to_string());
        list.push(Data::Object(vec![
            ("start".into(), Data::Float(seg.start)),
            ("end".into(), Data::Float(seg.end)),
            ("text".into(), Data::String(text.to_string())),
        ]));
    }
    Data::Object(vec![
        ("segments".into(), Data::Array(list)),
        ("text".into(), Data::String(parts.join(" "))),
        ("language".into(), Data::String(language.to_string())),
    ])
}

/// SubRip cues. Times that are not finite are `E-ML-CAPTION`.
pub fn to_srt(segments: &[Segment]) -> Result<String> {
    let mut out = String::new();
    for (i, seg) in segments.iter().enumerate() {
        let start = stamp(seg.start, ',')?;
        let end = stamp(seg.end, ',')?;
        let n = i + 1;
        out.push_str(&format!("{n}\n{start} --> {end}\n{}\n\n", seg.text));
    }
    Ok(out)
}

/// WebVTT cues, with a `WEBVTT` header.
pub fn to_vtt(segments: &[Segment]) -> Result<String> {
    let mut out = String::from("WEBVTT\n\n");
    for (i, seg) in segments.iter().enumerate() {
        let start = stamp(seg.start, '.')?;
        let end = stamp(seg.end, '.')?;
        let n = i + 1;
        out.push_str(&format!("{n}\n{start} --> {end}\n{}\n\n", seg.text));
    }
    Ok(out)
}

fn stamp(secs: f64, decimal: char) -> Result<String> {
    if !secs.is_finite() {
        return Err(OxiError::corrupt(
            "E-ML-CAPTION",
            "a caption time is not a finite number",
        ));
    }
    let ms = secs.max(0.0) * 1000.0;
    if ms > 8_640_000_000.0 {
        return Err(OxiError::corrupt(
            "E-ML-CAPTION",
            "a caption time is past 100 days",
        ));
    }
    let total = ms.round() as u64;
    let h = total / 3_600_000;
    let m = (total / 60_000) % 60;
    let s = (total / 1_000) % 60;
    let milli = total % 1_000;
    Ok(format!("{h:02}:{m:02}:{s:02}{decimal}{milli:03}"))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn words_become_json_and_empty_ones_are_skipped() {
        let word = |text: &str, x| WordBox {
            text: text.into(),
            x,
            y: 0.0,
            w: 10.0,
            h: 10.0,
            confidence: f32::NAN,
        };
        let data = ocr_data(&[word("AB", 0.0), word("", 5.0), word("C", 40.0)]);
        let json = serde_json::Value::from(data);
        assert_eq!(json["text"].as_str(), Some("AB C"));
        assert_eq!(json["words"][1]["x"].as_f64(), Some(40.0));
        assert!(json["words"][0]["confidence"].is_null());
    }

    #[test]
    fn captions_and_transcript_json() {
        let segs = vec![Segment {
            start: 1.5,
            end: 2.0,
            text: "Hello".into(),
        }];
        assert_eq!(
            to_srt(&segs).unwrap(),
            "1\n00:00:01,500 --> 00:00:02,000\nHello\n\n"
        );
        assert_eq!(
            to_vtt(&segs).unwrap(),
            "WEBVTT\n\n1\n00:00:01.500 --> 00:00:02.000\nHello\n\n"
        );
        assert!(
            to_srt(&[Segment {
                start: f64::NAN,
                end: 1.0,
                text: "x".into()
            }])
            .is_err()
        );
        let data = transcript_data(&segs, "en");
        let json = serde_json::Value::from(data);
        assert_eq!(json["text"].as_str(), Some("Hello"));
        assert_eq!(json["language"].as_str(), Some("en"));
        assert_eq!(json["segments"][0]["start"].as_f64(), Some(1.5));
        assert_eq!(json["segments"][0]["end"].as_f64(), Some(2.0));
        assert_eq!(json["segments"][0]["text"].as_str(), Some("Hello"));
    }
}
