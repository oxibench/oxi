//! CTC collapse, word boxes, and the JSON shapes `ml.ocr` and `ml.transcribe` return.

use oxi_core::format::TXT;
use oxi_core::ir::Data;
use oxi_core::{Blob, OxiError, Result, Value};

/// One character box in pixel coordinates, origin at the top left.
#[derive(Debug, Clone, PartialEq)]
pub struct CharBox {
    /// Character or glyph text.
    pub text: String,
    /// Left edge.
    pub x: f32,
    /// Top edge.
    pub y: f32,
    /// Width.
    pub w: f32,
    /// Height.
    pub h: f32,
    /// Detector score, typically 0 to 1.
    pub confidence: f32,
}

/// A word made by joining character boxes.
#[derive(Debug, Clone, PartialEq)]
pub struct WordBox {
    /// Joined text, with no space inserted.
    pub text: String,
    /// Left edge of the union.
    pub x: f32,
    /// Top edge of the union.
    pub y: f32,
    /// Width of the union.
    pub w: f32,
    /// Height of the union.
    pub h: f32,
    /// Mean of the character scores.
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

/// Greedy CTC: drop a repeat of the previous id, then drop `blank`.
pub fn ctc_collapse(ids: &[u32], blank: u32) -> Vec<u32> {
    let mut out = Vec::new();
    let mut prev: Option<u32> = None;
    for &id in ids {
        if prev == Some(id) {
            continue;
        }
        prev = Some(id);
        if id != blank {
            out.push(id);
        }
    }
    out
}

/// Argmax over each row of `logits` (`steps * classes`, row-major), then [`ctc_collapse`].
/// Ties keep the earlier class.
pub fn ctc_greedy(logits: &[f32], steps: usize, classes: usize, blank: usize) -> Result<Vec<u32>> {
    if steps == 0 || classes == 0 || blank >= classes {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            "CTC needs steps, classes, and a blank id inside the classes",
        ));
    }
    let need = steps.saturating_mul(classes);
    if logits.len() != need {
        return Err(OxiError::corrupt(
            "E-ML-PREPROCESS",
            format!(
                "CTC logits have {} values; {steps}×{classes} needs {need}",
                logits.len()
            ),
        ));
    }
    let mut ids = Vec::with_capacity(steps);
    for step in 0..steps {
        let row = logits
            .get(step * classes..(step + 1) * classes)
            .ok_or_else(|| OxiError::corrupt("E-ML-PREPROCESS", "CTC read past the logits"))?;
        let mut best_i = 0u32;
        let mut best = f32::NEG_INFINITY;
        for (i, value) in row.iter().enumerate() {
            if !value.is_finite() {
                return Err(OxiError::corrupt(
                    "E-ML-PREPROCESS",
                    "a CTC logit is not finite",
                ));
            }
            if *value > best {
                best = *value;
                best_i = u32::try_from(i).unwrap_or(0);
            }
        }
        ids.push(best_i);
    }
    let blank_id = u32::try_from(blank).unwrap_or(0);
    Ok(ctc_collapse(&ids, blank_id))
}

/// Group character boxes into lines, then into words.
///
/// A box starts a new line when its top is more than half the line's height
/// below the line's first top. Inside a line, a gap wider than `gap_ratio`
/// times the previous height starts a new word. Empty text, non-positive size
/// and non-finite numbers are skipped.
pub fn group_words(chars: &[CharBox], gap_ratio: f32) -> Vec<WordBox> {
    let mut items: Vec<&CharBox> = chars
        .iter()
        .filter(|c| {
            !c.text.is_empty()
                && c.w > 0.0
                && c.h > 0.0
                && c.x.is_finite()
                && c.y.is_finite()
                && c.w.is_finite()
                && c.h.is_finite()
                && c.confidence.is_finite()
        })
        .collect();
    items.sort_by(|a, b| {
        a.y.total_cmp(&b.y)
            .then(a.x.total_cmp(&b.x))
            .then(a.text.cmp(&b.text))
    });
    let mut lines: Vec<Vec<&CharBox>> = Vec::new();
    for ch in items {
        let new_line = match lines.last().and_then(|line| line.first().copied()) {
            Some(anchor) => ch.y > anchor.y + anchor.h * 0.5,
            None => true,
        };
        if new_line {
            lines.push(vec![ch]);
        } else if let Some(line) = lines.last_mut() {
            line.push(ch);
        }
    }
    let gap_ratio = if gap_ratio.is_finite() {
        gap_ratio.max(0.0)
    } else {
        0.0
    };
    let mut words = Vec::new();
    for mut line in lines {
        line.sort_by(|a, b| a.x.total_cmp(&b.x).then(a.text.cmp(&b.text)));
        let mut cur: Vec<&CharBox> = Vec::new();
        for ch in line {
            let split = cur.last().is_some_and(|prev| {
                let gap = ch.x - (prev.x + prev.w);
                gap > gap_ratio * prev.h.max(ch.h)
            });
            if split {
                if let Some(word) = merge(&cur) {
                    words.push(word);
                }
                cur.clear();
            }
            cur.push(ch);
        }
        if let Some(word) = merge(&cur) {
            words.push(word);
        }
    }
    words
}

fn merge(chars: &[&CharBox]) -> Option<WordBox> {
    let first = *chars.first()?;
    let mut x0 = first.x;
    let mut y0 = first.y;
    let mut x1 = first.x + first.w;
    let mut y1 = first.y + first.h;
    let mut conf = 0.0f32;
    let mut text = String::new();
    for ch in chars {
        x0 = x0.min(ch.x);
        y0 = y0.min(ch.y);
        x1 = x1.max(ch.x + ch.w);
        y1 = y1.max(ch.y + ch.h);
        conf += ch.confidence;
        text.push_str(&ch.text);
    }
    let n = chars.len() as f32;
    Some(WordBox {
        text,
        x: x0,
        y: y0,
        w: x1 - x0,
        h: y1 - y0,
        confidence: if n > 0.0 { conf / n } else { 0.0 },
    })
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

/// `srt` or `vtt` as a text blob named `transcript.srt` or `transcript.vtt`.
pub fn subtitle_text(kind: &str, segments: &[Segment]) -> Result<Value> {
    let (body, name) = match kind {
        "srt" => (to_srt(segments)?, "transcript.srt"),
        "vtt" => (to_vtt(segments)?, "transcript.vtt"),
        _ => {
            return Err(OxiError::usage(
                "E-ML-CAPTION",
                format!("subtitle format `{kind}` is not srt or vtt"),
            ));
        }
    };
    Ok(Value::Bytes(Blob::new(body.into_bytes(), TXT).named(name)))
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

    fn ch(text: &str, x: f32, y: f32, w: f32, h: f32, confidence: f32) -> CharBox {
        CharBox {
            text: text.into(),
            x,
            y,
            w,
            h,
            confidence,
        }
    }

    #[test]
    fn ctc_collapses_repeats_and_keeps_ids_split_by_blank() {
        assert_eq!(ctc_collapse(&[1, 1, 0, 2, 2], 0), vec![1, 2]);
        assert_eq!(ctc_collapse(&[1, 0, 1], 0), vec![1, 1]);
        assert_eq!(ctc_collapse(&[0, 0, 0], 0), Vec::<u32>::new());
    }

    #[test]
    fn ctc_greedy_reads_rows_and_rejects_a_bad_buffer() {
        let logits = [
            0.1, 0.9, 0.0, // 1
            0.1, 0.8, 0.0, // 1
            0.9, 0.0, 0.0, // blank
            0.0, 0.1, 0.9, // 2
        ];
        assert_eq!(ctc_greedy(&logits, 4, 3, 0).unwrap(), vec![1, 2]);
        assert_eq!(ctc_greedy(&logits, 4, 3, 0).unwrap().len(), 2);
        let err = ctc_greedy(&[0.0, 1.0], 4, 3, 0).unwrap_err();
        assert_eq!(err.code, "E-ML-PREPROCESS");
        let err = ctc_greedy(&[f32::NAN, 0.0, 0.0], 1, 3, 0).unwrap_err();
        assert_eq!(err.code, "E-ML-PREPROCESS");
    }

    #[test]
    fn boxes_join_into_words_and_lines_and_skip_garbage() {
        let chars = vec![
            ch("A", 0.0, 0.0, 10.0, 10.0, 0.5),
            ch("B", 12.0, 0.0, 10.0, 10.0, 1.0),
            ch("C", 40.0, 0.0, 10.0, 10.0, 1.0),
            ch("D", 0.0, 40.0, 10.0, 10.0, 1.0),
            ch("", 0.0, 0.0, 10.0, 10.0, 1.0),
            ch("Z", f32::NAN, 0.0, 10.0, 10.0, 1.0),
        ];
        let words = group_words(&chars, 0.5);
        assert_eq!(words.len(), 3);
        assert_eq!(words[0].text, "AB");
        assert!((words[0].x - 0.0).abs() < 1e-5);
        assert!((words[0].w - 22.0).abs() < 1e-5);
        assert!((words[0].confidence - 0.75).abs() < 1e-5);
        assert_eq!(words[1].text, "C");
        assert!((words[1].x - 40.0).abs() < 1e-5);
        assert_eq!(words[2].text, "D");
        let data = ocr_data(&words);
        let json = serde_json::Value::from(data);
        assert_eq!(json["text"].as_str(), Some("AB C D"));
        assert_eq!(json["words"][0]["text"].as_str(), Some("AB"));
        assert_eq!(json["words"][0]["x"].as_f64(), Some(0.0));
        assert!(json["words"][0].get("confidence").is_some());
        assert!(json["words"][0].get("y").is_some());
        assert!(json["words"][0].get("w").is_some());
        assert!(json["words"][0].get("h").is_some());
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
        let blob = subtitle_text("srt", &segs).unwrap();
        let bytes = blob.as_blob().unwrap();
        assert_eq!(bytes.name.as_deref(), Some("transcript.srt"));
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
