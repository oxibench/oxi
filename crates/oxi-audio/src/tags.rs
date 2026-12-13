//! Tags: reading into `Audio::tags`, writing into encoded files, and the
//! `audio.tags`, `audio.set-tags` and `audio.strip` tools, which edit the encoded
//! file in place without touching its audio.

use lofty::config::{ParseOptions, WriteOptions};
use lofty::file::{TaggedFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag, TagExt};
use oxi_core::format::Family;
use oxi_core::ir::Data;
use oxi_core::{
    Blob, Ctx, FormatId, IrKind, Kind, OptionSchema, Options, OxiError, Result, Role, Signature,
    Tool, ToolOptions, Value,
};
use std::io::Cursor;

/// Tag keys we read and write, in output order.
pub(crate) const KEYS: [&str; 7] = [
    "title", "artist", "album", "track", "year", "genre", "comment",
];

/// Pseudo-tag set on decode when the file carries cover art; never written.
pub(crate) const COVER_ART: &str = "cover_art";

fn parse_err(e: lofty::error::FileParseError) -> OxiError {
    OxiError::corrupt("E-AUDIO-TAGS", format!("the tags cannot be read: {e}"))
}

fn write_err(e: lofty::error::FileEncodingError) -> OxiError {
    OxiError::unsupported(
        "E-AUDIO-TAGS-WRITE",
        format!("the tags cannot be written: {e}"),
    )
}

fn io_err(e: std::io::Error) -> OxiError {
    OxiError::corrupt(
        "E-AUDIO-TAGS",
        format!("the file cannot be read for tags: {e}"),
    )
}

/// Parse the tags (and optionally the stream properties) of an encoded file.
pub(crate) fn tagged(data: &[u8], properties: bool) -> Result<TaggedFile> {
    let mut cur = Cursor::new(data);
    Probe::new(&mut cur)
        .options(
            ParseOptions::new()
                .read_properties(properties)
                .read_cover_art(true),
        )
        .guess_file_type()
        .map_err(io_err)?
        .read()
        .map_err(parse_err)
}

/// The leading year of a date such as `2024-05-01`.
fn year_of(date: &str) -> Option<String> {
    let y: String = date
        .trim()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    (y.len() == 4).then_some(y)
}

fn get(tag: &Tag, key: &str) -> Option<String> {
    let v = match key {
        "title" => tag.title().map(|s| s.into_owned()),
        "artist" => tag.artist().map(|s| s.into_owned()),
        "album" => tag.album().map(|s| s.into_owned()),
        "genre" => tag.genre().map(|s| s.into_owned()),
        "comment" => tag.comment().map(|s| s.into_owned()),
        "track" => tag.track().map(|n| n.to_string()),
        "year" => tag
            .get_string(ItemKey::Year)
            .or_else(|| tag.get_string(ItemKey::RecordingDate))
            .or_else(|| tag.get_string(ItemKey::ReleaseDate))
            .and_then(year_of),
        _ => None,
    }?;
    let v = v.trim().to_string();
    (!v.is_empty()).then_some(v)
}

/// Canonical tags of a parsed file: the primary tag first, then the others.
pub(crate) fn read_from(file: &TaggedFile) -> Vec<(String, String)> {
    let mut ordered: Vec<&Tag> = Vec::new();
    if let Some(p) = file.primary_tag() {
        ordered.push(p);
    }
    ordered.extend(
        file.tags()
            .iter()
            .filter(|t| t.tag_type() != file.primary_tag_type()),
    );
    let mut out = Vec::new();
    for key in KEYS {
        if let Some(v) = ordered.iter().find_map(|t| get(t, key)) {
            out.push((key.to_string(), v));
        }
    }
    if file.tags().iter().any(|t| t.picture_count() > 0) {
        out.push((COVER_ART.to_string(), "true".to_string()));
    }
    out
}

/// Read the canonical tags of an encoded file.
pub(crate) fn read(data: &[u8]) -> Result<Vec<(String, String)>> {
    Ok(read_from(&tagged(data, false)?))
}

/// The pairs of `tags` that can be written, first occurrence of each key.
pub(crate) fn writable(tags: &[(String, String)]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for (k, v) in tags {
        let k = k.to_ascii_lowercase();
        if KEYS.contains(&k.as_str()) && !out.iter().any(|(o, _)| *o == k) {
            out.push((k, v.clone()));
        }
    }
    out
}

fn set(tag: &mut Tag, key: &str, value: &str) -> Result<()> {
    let value = value.trim();
    if value.is_empty() {
        match key {
            "title" => tag.remove_title(),
            "artist" => tag.remove_artist(),
            "album" => tag.remove_album(),
            "genre" => tag.remove_genre(),
            "comment" => tag.remove_comment(),
            "track" => tag.remove_track(),
            "year" => {
                tag.remove_key(ItemKey::Year);
                tag.remove_key(ItemKey::RecordingDate);
            }
            _ => {}
        }
        return Ok(());
    }
    match key {
        "title" => tag.set_title(value.to_string()),
        "artist" => tag.set_artist(value.to_string()),
        "album" => tag.set_album(value.to_string()),
        "genre" => tag.set_genre(value.to_string()),
        "comment" => tag.set_comment(value.to_string()),
        "track" => {
            let n: u32 = value
                .split('/')
                .next()
                .and_then(|n| n.trim().parse().ok())
                .ok_or_else(|| {
                    OxiError::usage(
                        "E-AUDIO-TAG-VALUE",
                        format!("track `{value}` is not a number"),
                    )
                })?;
            tag.set_track(n);
        }
        "year" => {
            let y = year_of(value).ok_or_else(|| {
                OxiError::usage("E-AUDIO-TAG-VALUE", format!("year `{value}` is not a year"))
            })?;
            tag.remove_key(ItemKey::Year);
            tag.insert_text(ItemKey::RecordingDate, y);
        }
        _ => {}
    }
    Ok(())
}

/// Write `pairs` into the encoded file's primary tag and into every other
/// writable tag it already has (an MP3's ID3v1 alongside its ID3v2, say), so no
/// stale value is left to be read back. With `replace`, each tag starts empty
/// (cover art kept); otherwise existing fields are updated in place.
pub(crate) fn apply(data: Vec<u8>, pairs: &[(String, String)], replace: bool) -> Result<Vec<u8>> {
    let file = tagged(&data, false)?;
    let file_type = file.file_type();
    let mut types = vec![file.primary_tag_type()];
    for t in file.tags() {
        let tt = t.tag_type();
        if !types.contains(&tt) && file_type.tag_support(tt).is_writable() {
            types.push(tt);
        }
    }
    let mut cur = Cursor::new(data);
    for tag_type in types {
        let mut tag = match file.tag(tag_type) {
            Some(t) if !replace => t.clone(),
            Some(t) => {
                let mut fresh = Tag::new(tag_type);
                for p in t.pictures() {
                    fresh.push_picture(p.clone());
                }
                fresh
            }
            None => Tag::new(tag_type),
        };
        for (k, v) in pairs {
            set(&mut tag, k, v)?;
        }
        cur.set_position(0);
        tag.save_to(&mut cur, WriteOptions::default())
            .map_err(write_err)?;
    }
    Ok(cur.into_inner())
}

/// Remove every writable tag, cover art included, without touching the audio.
pub(crate) fn strip(ctx: &Ctx, data: Vec<u8>) -> Result<Vec<u8>> {
    let file = tagged(&data, false)?;
    let file_type = file.file_type();
    let mut cur = Cursor::new(data);
    for tag in file.tags() {
        let tt = tag.tag_type();
        if !file_type.tag_support(tt).is_writable() {
            ctx.warn(
                "W-AUDIO-TAGS-KEPT",
                format!("a {tt:?} tag is read-only in this format and was left in place"),
            );
            continue;
        }
        cur.set_position(0);
        tt.remove_from(&mut cur, WriteOptions::default())
            .map_err(write_err)?;
    }
    Ok(cur.into_inner())
}

/// The input of a tag tool: an encoded audio file.
fn audio_file(ctx: &Ctx, inputs: Vec<Value>) -> Result<(Blob, FormatId)> {
    let blob = inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::internal("tag tool called without input"))?
        .into_blob()?;
    ctx.limits.check_input(blob.data.len() as u64)?;
    let format = ctx.format_of(&blob)?;
    if format.info().map(|i| i.family) != Some(Family::Audio) {
        return Err(OxiError::unsupported(
            "E-AUDIO-NOT-AUDIO",
            format!("{format} is not an audio format"),
        )
        .with_hint("tag tools work on wav, flac, ogg, opus, mp3, aac and m4a files"));
    }
    Ok((blob, format))
}

fn output(blob: &Blob, data: Vec<u8>, format: FormatId) -> Vec<Value> {
    let mut out = Blob::new(data, format);
    out.name.clone_from(&blob.name);
    vec![out.into()]
}

/// `audio.tags`: read the tags of an audio file.
pub(crate) struct TagsTool;

impl Tool for TagsTool {
    fn id(&self) -> &'static str {
        "audio.tags"
    }
    fn summary(&self) -> &'static str {
        "Read title, artist, album, track, year, genre and cover-art presence"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let (blob, _) = audio_file(ctx, inputs)?;
        let pairs = read(&blob.data)?;
        let cover = pairs.iter().any(|(k, _)| k == COVER_ART);
        let mut obj: Vec<(String, Data)> = pairs
            .into_iter()
            .filter(|(k, _)| k != COVER_ART)
            .map(|(k, v)| (k, Data::String(v)))
            .collect();
        obj.push((COVER_ART.to_string(), Data::Bool(cover)));
        Ok(vec![Data::Object(obj).into()])
    }
}

#[derive(ToolOptions)]
struct SetTagsOpts {
    /// Title; an empty value removes it
    title: Option<String>,
    /// Artist
    artist: Option<String>,
    /// Album
    album: Option<String>,
    /// Track number
    track: Option<String>,
    /// Year, four digits
    year: Option<String>,
    /// Genre
    genre: Option<String>,
    /// Comment
    comment: Option<String>,
    /// Remove every other field first (cover art is kept)
    replace: bool,
}

/// `audio.set-tags`: write tags into an audio file without re-encoding it.
pub(crate) struct SetTags;

impl Tool for SetTags {
    fn id(&self) -> &'static str {
        "audio.set-tags"
    }
    fn summary(&self) -> &'static str {
        "Write tags into an audio file without re-encoding its audio"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn options(&self) -> &'static OptionSchema {
        SetTagsOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = SetTagsOpts::from_options(opts)?;
        let (blob, format) = audio_file(ctx, inputs)?;
        let pairs: Vec<(String, String)> = [
            ("title", o.title),
            ("artist", o.artist),
            ("album", o.album),
            ("track", o.track),
            ("year", o.year),
            ("genre", o.genre),
            ("comment", o.comment),
        ]
        .into_iter()
        .filter_map(|(k, v)| v.map(|v| (k.to_string(), v)))
        .collect();
        if pairs.is_empty() && !o.replace {
            return Err(
                OxiError::usage("E-AUDIO-TAGS-NONE", "no tag to set").with_hint(
                    "pass at least one of title, artist, album, track, year, genre, comment",
                ),
            );
        }
        let data = apply(blob.data.to_vec(), &pairs, o.replace)?;
        Ok(output(&blob, data, format))
    }
}

/// `audio.strip`: remove all tags and cover art without re-encoding.
pub(crate) struct Strip;

impl Tool for Strip {
    fn id(&self) -> &'static str {
        "audio.strip"
    }
    fn summary(&self) -> &'static str {
        "Remove all tags and cover art without re-encoding the audio"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let (blob, format) = audio_file(ctx, inputs)?;
        let data = strip(ctx, blob.data.to_vec())?;
        Ok(output(&blob, data, format))
    }
}
