//! In-memory movie used by the stream-copy tools.
//!
//! There is no video IR in `oxi-core`. Containers are parsed into this private
//! model, edited, and muxed back. Frames leave the crate only as `Raster`.

use oxi_core::format::{FormatId, M4A, MKV, MOV, MP4, WEBM};

/// How much of a container to materialise.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Load {
    /// Headers, sample tables and bounds checks. Payloads stay in the file.
    Header,
    /// Copy sample payloads out, after the same bounds checks.
    Samples,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Container {
    Mp4,
    Mov,
    Webm,
    Mkv,
    M4a,
}

impl Container {
    pub fn format(self) -> FormatId {
        match self {
            Self::Mp4 => MP4,
            Self::Mov => MOV,
            Self::Webm => WEBM,
            Self::Mkv => MKV,
            Self::M4a => M4A,
        }
    }

    pub fn from_format(id: FormatId) -> Option<Self> {
        if id == MP4 {
            Some(Self::Mp4)
        } else if id == MOV {
            Some(Self::Mov)
        } else if id == WEBM {
            Some(Self::Webm)
        } else if id == MKV {
            Some(Self::Mkv)
        } else if id == M4A {
            Some(Self::M4a)
        } else {
            None
        }
    }

    pub fn is_iso(self) -> bool {
        matches!(self, Self::Mp4 | Self::Mov | Self::M4a)
    }

    pub fn is_ebml(self) -> bool {
        matches!(self, Self::Webm | Self::Mkv)
    }

    pub fn name(self) -> &'static str {
        self.format().as_str()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrackKind {
    Video,
    Audio,
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Codec {
    Av1,
    Vp8,
    Vp9,
    H264,
    Hevc,
    Aac,
    Opus,
    Vorbis,
    Other,
}

impl Codec {
    pub fn name(self) -> &'static str {
        match self {
            Self::Av1 => "av1",
            Self::Vp8 => "vp8",
            Self::Vp9 => "vp9",
            Self::H264 => "h264",
            Self::Hevc => "hevc",
            Self::Aac => "aac",
            Self::Opus => "opus",
            Self::Vorbis => "vorbis",
            Self::Other => "unknown",
        }
    }

    /// Pure-Rust decoders we ship. HEVC has none.
    pub fn decodable(self) -> bool {
        matches!(self, Self::Av1 | Self::Vp8 | Self::Vp9 | Self::H264)
    }

    /// What to call the codec in messages for people.
    pub fn display(self) -> &'static str {
        match self {
            Self::Av1 => "AV1",
            Self::Vp8 => "VP8",
            Self::Vp9 => "VP9",
            Self::H264 => "H.264",
            Self::Hevc => "HEVC (H.265)",
            Self::Aac => "AAC",
            Self::Opus => "Opus",
            Self::Vorbis => "Vorbis",
            Self::Other => "an unknown codec",
        }
    }

    pub fn legal_in(self, container: Container) -> bool {
        match container {
            // VP9 in MP4 follows the VP codec ISO binding (`vp09` + `vpcC`);
            // QuickTime does not play it, so MOV keeps the classic set.
            Container::Mp4 => matches!(
                self,
                Self::Av1 | Self::H264 | Self::Hevc | Self::Vp9 | Self::Aac | Self::Opus
            ),
            Container::Mov | Container::M4a => matches!(
                self,
                Self::Av1 | Self::H264 | Self::Hevc | Self::Aac | Self::Opus
            ),
            Container::Webm => {
                matches!(
                    self,
                    Self::Av1 | Self::Vp8 | Self::Vp9 | Self::Opus | Self::Vorbis
                )
            }
            Container::Mkv => !matches!(self, Self::Other),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Sample {
    pub data: Vec<u8>,
    /// Duration in the track timescale.
    pub duration: u32,
    /// Timestamp in the track timescale as the container stores it: the
    /// decode time in MP4/MOV (`stts`), the presentation time in Matroska.
    pub pts: u64,
    /// Composition offset (MP4 `ctts`): presentation time minus `pts`, in the
    /// track timescale. Zero when the container has none or stores
    /// presentation times directly.
    pub cto: i32,
    pub keyframe: bool,
}

impl Sample {
    /// Presentation time in the track timescale.
    pub fn present(&self) -> i64 {
        i64::try_from(self.pts)
            .unwrap_or(i64::MAX)
            .saturating_add(i64::from(self.cto))
    }
}

#[derive(Clone, Debug)]
pub struct Track {
    pub id: u32,
    pub kind: TrackKind,
    pub codec: Codec,
    /// Sample-entry fourcc as read from an MP4/MOV file (`mebx`, `apac`,
    /// `tmcd`); zeros when unknown or not from an ISO file.
    pub fourcc: [u8; 4],
    /// Codec configuration (av1C, avcC, OpusHead, Vorbis private, esds).
    pub config: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub sample_rate: u32,
    pub channels: u16,
    pub timescale: u32,
    pub samples: Vec<Sample>,
    /// Sample count from the header, even when payloads were not copied.
    pub sample_count: u32,
    /// Duration of one sample when the table is constant, in `timescale`.
    pub default_duration: u32,
    /// Sum of sample durations in `timescale`. Header parses fill this too.
    pub duration_ticks: u64,
    /// Presentation shift in `timescale`: the media time of the first `elst`
    /// edit in MP4/MOV (B-frame reorder delay or encoder priming). Players
    /// show sample presentation time minus this. Always 0 in Matroska.
    pub delay: u64,
    /// Matroska `CodecDelay` in nanoseconds (audio priming such as AAC's
    /// 1024 samples or Opus pre-skip). Always 0 in MP4/MOV, where an audio
    /// edit list (`delay`) says the same thing.
    pub codec_delay_ns: u64,
    /// Display rotation in degrees as FFmpeg reports it (0, 90, 180, 270):
    /// the `tkhd` matrix in MP4/MOV, `ProjectionPoseRoll` in Matroska.
    pub rotation: u16,
    /// ISO 639-2 language code; `und` when unknown.
    pub language: [u8; 3],
}

impl Track {
    /// What to call the track's codec in messages: the fourcc when it is
    /// printable, else the codec name.
    pub fn codec_label(&self) -> String {
        if self.fourcc != [0; 4]
            && self
                .fourcc
                .iter()
                .all(|b| b.is_ascii_graphic() || *b == b' ')
        {
            String::from_utf8_lossy(&self.fourcc).trim_end().to_string()
        } else {
            self.codec.name().to_string()
        }
    }

    pub fn frame_rate(&self) -> f64 {
        if self.default_duration > 0 && self.timescale > 0 {
            f64::from(self.timescale) / f64::from(self.default_duration)
        } else if self.duration_ticks > 0 && self.sample_count > 0 {
            f64::from(self.sample_count) * f64::from(self.timescale) / self.duration_ticks as f64
        } else {
            0.0
        }
    }
}

#[derive(Clone, Debug)]
pub struct Movie {
    pub container: Container,
    pub timescale: u32,
    pub duration: u64,
    pub tracks: Vec<Track>,
    pub tags: Vec<(String, String)>,
    pub gps: bool,
    pub chapters: Vec<String>,
    pub cover: Option<Vec<u8>>,
}

impl Movie {
    pub fn duration_secs(&self) -> f64 {
        if self.timescale == 0 {
            0.0
        } else {
            self.duration as f64 / f64::from(self.timescale)
        }
    }

    pub fn video(&self) -> Option<&Track> {
        self.tracks.iter().find(|t| t.kind == TrackKind::Video)
    }

    pub fn audio(&self) -> Option<&Track> {
        self.tracks.iter().find(|t| t.kind == TrackKind::Audio)
    }
}

/// Same codec, frame size and codec configuration.
pub fn same_parameters(a: &Track, b: &Track) -> bool {
    a.kind == b.kind
        && a.codec == b.codec
        && a.config == b.config
        && a.width == b.width
        && a.height == b.height
        && a.sample_rate == b.sample_rate
        && a.channels == b.channels
}
