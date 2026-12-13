//! Ogg Opus and Ogg Vorbis writers for `video.extract-audio`.

use crate::model::Track;
use crate::util::corrupt;
use oxi_core::Result;

const CRC_POLY: u32 = 0x04C1_1DB7;

fn ogg_crc(page: &[u8]) -> u32 {
    let mut crc = 0u32;
    for &byte in page {
        crc ^= u32::from(byte) << 24;
        for _ in 0..8 {
            if crc & 0x8000_0000 != 0 {
                crc = (crc << 1) ^ CRC_POLY;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

fn page(serial: u32, seq: u32, granule: u64, flags: u8, packet: &[u8]) -> Vec<u8> {
    let mut segs = Vec::new();
    let mut left = packet.len();
    if packet.is_empty() {
        segs.push(0u8);
    } else {
        while left >= 255 {
            segs.push(255);
            left -= 255;
        }
        segs.push(left as u8);
        if packet.len().is_multiple_of(255) {
            segs.push(0);
        }
    }
    let mut out = Vec::with_capacity(27 + segs.len() + packet.len());
    out.extend_from_slice(b"OggS");
    out.push(0);
    out.push(flags);
    out.extend_from_slice(&granule.to_le_bytes());
    out.extend_from_slice(&serial.to_le_bytes());
    out.extend_from_slice(&seq.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.push(segs.len() as u8);
    out.extend_from_slice(&segs);
    out.extend_from_slice(packet);
    let sum = ogg_crc(&out);
    if let Some(slot) = out.get_mut(22..26) {
        slot.copy_from_slice(&sum.to_le_bytes());
    }
    out
}

fn opus_tags() -> Vec<u8> {
    let vendor = b"oxibench";
    let mut tags = b"OpusTags".to_vec();
    tags.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
    tags.extend_from_slice(vendor);
    tags.extend_from_slice(&0u32.to_le_bytes());
    tags
}

pub fn write_opus(track: &Track) -> Result<Vec<u8>> {
    if track.config.len() < 19 {
        return Err(corrupt("OPUS", "the Opus track has no OpusHead"));
    }
    let head = track.config.clone();
    let serial = 0x4F58_4900;
    let mut out = page(serial, 0, 0, 0x02, &head);
    out.extend(page(serial, 1, 0, 0, &opus_tags()));
    let mut granule = 0u64;
    let hop = 960u64;
    for (i, sample) in track.samples.iter().enumerate() {
        granule = granule.saturating_add(hop);
        let last = i + 1 == track.samples.len();
        let flags = if last { 0x04 } else { 0 };
        out.extend(page(serial, (i as u32) + 2, granule, flags, &sample.data));
    }
    if track.samples.is_empty() {
        out.extend(page(serial, 2, 0, 0x04, &[]));
    }
    Ok(out)
}

pub fn write_vorbis(track: &Track) -> Result<Vec<u8>> {
    let headers = split_xiph(&track.config)?;
    if headers.len() < 3 {
        return Err(corrupt(
            "VORBIS",
            "Vorbis codec private data needs three headers",
        ));
    }
    let serial = 0x4F58_4901;
    let mut out = Vec::new();
    for (i, header) in headers.iter().enumerate() {
        let flags = if i == 0 { 0x02 } else { 0 };
        out.extend(page(serial, i as u32, 0, flags, header));
    }
    let mut granule = 0u64;
    for (i, sample) in track.samples.iter().enumerate() {
        granule = granule.saturating_add(u64::from(sample.duration.max(1)));
        let last = i + 1 == track.samples.len();
        let flags = if last { 0x04 } else { 0 };
        let seq = (headers.len() + i) as u32;
        out.extend(page(serial, seq, granule, flags, &sample.data));
    }
    Ok(out)
}

fn split_xiph(private: &[u8]) -> Result<Vec<Vec<u8>>> {
    let n = *private
        .first()
        .ok_or_else(|| corrupt("VORBIS", "empty codec private"))? as usize;
    let mut at = 1usize;
    let mut sizes = Vec::new();
    for _ in 0..n {
        let mut size = 0usize;
        loop {
            let byte = *private
                .get(at)
                .ok_or_else(|| corrupt("VORBIS", "Vorbis lacing is truncated"))?;
            at += 1;
            size = size.saturating_add(usize::from(byte));
            if byte < 255 {
                break;
            }
        }
        sizes.push(size);
    }
    let mut packets = Vec::new();
    for size in sizes {
        let end = at.saturating_add(size);
        let packet = private
            .get(at..end)
            .ok_or_else(|| corrupt("VORBIS", "a Vorbis header runs past the private data"))?;
        packets.push(packet.to_vec());
        at = end;
    }
    packets.push(private.get(at..).unwrap_or_default().to_vec());
    Ok(packets)
}
