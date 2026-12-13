//! Stream compressors: gzip, bzip2, xz and zstd, alone (`.gz`) or around a TAR
//! (`.tar.gz`). Every decompressor is read through a [`Charging`] reader, so
//! the decompression limits stop a bomb at the limit, not after it was inflated.

use crate::model::{Codec, RawEntry, RawKind};
use crate::tarf;
use crate::util::{self, Budget, Charging, Mode};
use oxi_core::{Bytes, OxiError, Result};
use ruzstd::decoding::errors::{FrameDecoderError, ReadFrameHeaderError};
use ruzstd::decoding::{FrameDecoder, StreamingDecoder};
use std::io::{self, Cursor, Read, Write};

/// Memory limit for the xz dictionary, in KiB (256 MiB; `xz -9` needs 64 MiB).
const XZ_MEM_LIMIT_KB: u32 = 256 * 1024;
/// Largest zstd window accepted (128 MiB, the zstd CLI's default decoder limit).
const ZSTD_MAX_WINDOW: u64 = 128 << 20;

pub(crate) fn codec_name(codec: Codec) -> &'static str {
    match codec {
        Codec::Gzip => "gzip stream",
        Codec::Bzip2 => "bzip2 stream",
        Codec::Xz => "xz stream",
        Codec::Zstd => "zstd stream",
    }
}

/// Concatenated zstd frames, with skippable frames ignored and each frame's
/// content checksum verified when present.
struct ZstdFrames<'a> {
    input: &'a [u8],
    pos: usize,
    current: Option<StreamingDecoder<Cursor<&'a [u8]>, FrameDecoder>>,
}

impl Read for ZstdFrames<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            if self.current.is_none() {
                let rest = self.input.get(self.pos..).unwrap_or_default();
                if rest.is_empty() {
                    return Ok(0);
                }
                match StreamingDecoder::new_with_max_window_size(Cursor::new(rest), ZSTD_MAX_WINDOW)
                {
                    Ok(d) => self.current = Some(d),
                    Err(FrameDecoderError::ReadFrameHeaderError(
                        ReadFrameHeaderError::SkipFrame { length, .. },
                    )) => {
                        self.pos = self
                            .pos
                            .checked_add(8)
                            .and_then(|p| p.checked_add(length as usize))
                            .filter(|&p| p <= self.input.len())
                            .ok_or_else(|| {
                                io::Error::new(
                                    io::ErrorKind::UnexpectedEof,
                                    "zstd skippable frame is cut short",
                                )
                            })?;
                        continue;
                    }
                    Err(e) => {
                        return Err(io::Error::new(io::ErrorKind::InvalidData, e.to_string()));
                    }
                }
            }
            let Some(dec) = self.current.as_mut() else {
                return Ok(0);
            };
            let n = dec
                .read(buf)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
            if n > 0 || buf.is_empty() {
                return Ok(n);
            }
            // Frame finished: verify the checksum, then move past the frame.
            if let Some(done) = self.current.take() {
                let (cursor, frame) = done.into_parts();
                if let (Some(stored), Some(computed)) = (
                    frame.get_checksum_from_data(),
                    frame.get_calculated_checksum(),
                ) && stored != computed
                {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "zstd checksum mismatch",
                    ));
                }
                let used = usize::try_from(cursor.position()).unwrap_or(usize::MAX);
                if used == 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "zstd frame is empty",
                    ));
                }
                self.pos = self.pos.saturating_add(used);
            }
        }
    }
}

/// A decompressor over `input`.
pub(crate) fn decoder<'a>(codec: Codec, input: &'a [u8]) -> Box<dyn Read + 'a> {
    match codec {
        Codec::Gzip => Box::new(flate2::read::MultiGzDecoder::new(input)),
        Codec::Bzip2 => Box::new(bzip2_rs::DecoderReader::new(input)),
        Codec::Xz => Box::new(lzma_rust2::XzReader::new_mem_limit(
            input,
            true,
            XZ_MEM_LIMIT_KB,
        )),
        Codec::Zstd => Box::new(ZstdFrames {
            input,
            pos: 0,
            current: None,
        }),
    }
}

/// Decompress up to `n` bytes, for sniffing what is inside a compressed stream.
pub(crate) fn peek(codec: Codec, input: &[u8], n: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut dec = decoder(codec, input).take(n as u64);
    let mut buf = [0u8; 512];
    while out.len() < n {
        match dec.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(k) => out.extend_from_slice(buf.get(..k).unwrap_or_default()),
        }
    }
    out
}

/// Read a compressed TAR.
pub(crate) fn read_tar(
    codec: Codec,
    input: &[u8],
    budget: &Budget<'_>,
    mode: Mode,
) -> Result<Vec<RawEntry>> {
    let mut stream = Charging {
        inner: decoder(codec, input),
        budget,
    };
    let entries = tarf::read(&mut stream, budget, mode, false)?;
    if mode != Mode::List {
        // Read to the end of the stream so trailing checksums are verified.
        util::drain(&mut stream, budget, false, false, codec_name(codec))?;
    }
    Ok(entries)
}

/// Read a single-file stream (`.gz`, `.bz2`, `.xz`, `.zst`) as a one-entry archive
/// named after `stem` (the input's name without extension).
pub(crate) fn read_single(
    codec: Codec,
    input: &[u8],
    stem: Option<&str>,
    budget: &Budget<'_>,
    mode: Mode,
) -> Result<Vec<RawEntry>> {
    budget.expect_entries(1)?;
    budget.add_entry()?;
    let what = codec_name(codec);
    let (data, size, header_name, header_mtime) = if codec == Codec::Gzip {
        let mut dec = flate2::read::MultiGzDecoder::new(input);
        let (data, size) = {
            let mut stream = Charging {
                inner: &mut dec,
                budget,
            };
            util::drain(&mut stream, budget, mode.keeps(), false, what)?
        };
        let header = dec.header();
        let name = header
            .and_then(|h| h.filename())
            .map(util::name_string)
            .map(|n| util::basename(&n).to_string())
            .filter(|n| util::check_path(n).is_none() && !n.is_empty());
        let mtime = header.map(|h| h.mtime()).filter(|&m| m != 0).map(i64::from);
        (data, size, name, mtime)
    } else {
        let mut stream = Charging {
            inner: decoder(codec, input),
            budget,
        };
        let (data, size) = util::drain(&mut stream, budget, mode.keeps(), false, what)?;
        (data, size, None, None)
    };
    let name = stem
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(header_name)
        .unwrap_or_else(|| "data".to_string());
    let mut entry = RawEntry::new(name, RawKind::File);
    entry.size = size;
    entry.compressed = Some(input.len() as u64);
    entry.mtime = header_mtime;
    entry.data = Bytes::from(data);
    budget.ctx.progress(1, 1, "entry");
    Ok(vec![entry])
}

/// Uncompressed size declared by the stream header or trailer, without decompressing:
/// gzip's ISIZE (modulo 4 GiB, single member) and zstd's frame content size.
pub(crate) fn declared_size(codec: Codec, input: &[u8]) -> Option<u64> {
    match codec {
        Codec::Gzip => {
            let tail = input.len().checked_sub(4)?;
            let b = input.get(tail..)?;
            Some(u64::from(u32::from_le_bytes([b[0], b[1], b[2], b[3]])))
        }
        Codec::Zstd => zstd_content_size(input),
        Codec::Bzip2 | Codec::Xz => None,
    }
}

fn zstd_content_size(input: &[u8]) -> Option<u64> {
    if input.get(..4)? != [0x28, 0xB5, 0x2F, 0xFD] {
        return None;
    }
    let fhd = *input.get(4)?;
    let fcs_flag = fhd >> 6;
    let single_segment = fhd & 0x20 != 0;
    let dict_flag = fhd & 0x03;
    let mut pos = 5 + usize::from(!single_segment);
    pos += [0usize, 1, 2, 4][usize::from(dict_flag)];
    let len = match (fcs_flag, single_segment) {
        (0, true) => 1,
        (0, false) => return None,
        (1, _) => 2,
        (2, _) => 4,
        _ => 8,
    };
    let bytes = input.get(pos..pos + len)?;
    let mut v: u64 = 0;
    for (i, &b) in bytes.iter().enumerate() {
        v |= u64::from(b) << (8 * i);
    }
    if len == 2 {
        v += 256;
    }
    Some(v)
}

/// Options for writing a gzip header.
#[derive(Default)]
pub(crate) struct GzMeta<'a> {
    pub name: Option<&'a str>,
    pub mtime: Option<i64>,
}

/// Compress `data`. `level` is 0-9; `None` is the format's default.
pub(crate) fn compress(
    codec: Codec,
    data: &[u8],
    level: Option<u32>,
    gz: GzMeta<'_>,
) -> Result<Vec<u8>> {
    let fail =
        |e: io::Error| OxiError::internal(format!("{} compression failed: {e}", codec_name(codec)));
    match codec {
        Codec::Gzip => {
            let level = flate2::Compression::new(level.unwrap_or(6).min(9));
            let mut builder = flate2::GzBuilder::new().operating_system(255);
            if let Some(name) = gz.name {
                builder = builder.filename(name.as_bytes().to_vec());
            }
            let mtime = gz.mtime.and_then(|m| u32::try_from(m).ok()).unwrap_or(0);
            let mut enc = builder.mtime(mtime).write(Vec::new(), level);
            enc.write_all(data).map_err(fail)?;
            enc.finish().map_err(fail)
        }
        Codec::Bzip2 => {
            let level = level.unwrap_or(9).clamp(1, 9) as usize;
            let mut out = Vec::new();
            banzai::encode(data, io::BufWriter::new(&mut out), level).map_err(fail)?;
            Ok(out)
        }
        Codec::Xz => {
            let options = lzma_rust2::XzOptions::with_preset(level.unwrap_or(6).min(9));
            let mut enc = lzma_rust2::XzWriter::new(Vec::new(), options).map_err(fail)?;
            enc.write_all(data).map_err(fail)?;
            enc.finish().map_err(fail)
        }
        Codec::Zstd => {
            // ruzstd implements only its "uncompressed" and "fastest" encoders.
            let level = match level {
                Some(0) => ruzstd::encoding::CompressionLevel::Uncompressed,
                _ => ruzstd::encoding::CompressionLevel::Fastest,
            };
            Ok(ruzstd::encoding::compress_to_vec(data, level))
        }
    }
}
