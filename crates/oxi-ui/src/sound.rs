//! Tactile UI sounds, synthesised on the fly with the Web Audio API.
//!
//! No audio files ship with the app. Each cue is a few short oscillator notes
//! described in Rust and turned into a self-contained JavaScript snippet that
//! the desktop webview or the browser runs with `document::eval`. Every Web
//! Audio call sits inside `try { } catch { }`, so a webview without audio, a
//! headless test page or a suspended context never logs an error.
//!
//! This module is plain Rust so the snippets are covered by `cargo test`.

/// `localStorage` key that remembers whether sound is on.
pub const STORAGE_KEY: &str = "oxibench.sound";

/// A UI sound cue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sound {
    /// Ultra-soft tick: pill, tab or tool selected.
    Click,
    /// Warm low-mid thud: files opened or dropped.
    Drop,
    /// Two-note chime: export finished.
    Success,
    /// Bright pop: Save As or Copy.
    Save,
    /// Muted low pulse: error or cancel.
    Error,
}

/// One oscillator note: a pitch glide under a short gain envelope.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Note {
    /// Start frequency, Hz.
    pub from_hz: f32,
    /// End frequency, Hz (exponential glide).
    pub to_hz: f32,
    /// Start offset from the cue, milliseconds.
    pub delay_ms: u32,
    /// Note length, milliseconds.
    pub length_ms: u32,
    /// Peak gain, 0..1. Kept well under 0.1: these are tactile, not alerts.
    pub gain: f32,
    /// Oscillator wave: `sine` or `triangle`.
    pub wave: &'static str,
    /// Low-pass cutoff, Hz. Rounds off the attack click.
    pub cutoff_hz: f32,
}

impl Sound {
    /// Every cue, for tests and previews.
    pub const ALL: [Sound; 5] = [
        Sound::Click,
        Sound::Drop,
        Sound::Success,
        Sound::Save,
        Sound::Error,
    ];

    /// Stable lowercase name.
    pub fn name(self) -> &'static str {
        match self {
            Sound::Click => "click",
            Sound::Drop => "drop",
            Sound::Success => "success",
            Sound::Save => "save",
            Sound::Error => "error",
        }
    }

    /// The notes that make up this cue.
    pub fn notes(self) -> &'static [Note] {
        const CLICK: [Note; 1] = [Note {
            from_hz: 880.0,
            to_hz: 620.0,
            delay_ms: 0,
            length_ms: 18,
            gain: 0.03,
            wave: "triangle",
            cutoff_hz: 2400.0,
        }];
        const DROP: [Note; 1] = [Note {
            from_hz: 220.0,
            to_hz: 110.0,
            delay_ms: 0,
            length_ms: 45,
            gain: 0.05,
            wave: "sine",
            cutoff_hz: 900.0,
        }];
        // C5 then G5: a perfect fifth, warm and resolved.
        const SUCCESS: [Note; 2] = [
            Note {
                from_hz: 523.25,
                to_hz: 523.25,
                delay_ms: 0,
                length_ms: 90,
                gain: 0.045,
                wave: "sine",
                cutoff_hz: 3200.0,
            },
            Note {
                from_hz: 783.99,
                to_hz: 783.99,
                delay_ms: 70,
                length_ms: 90,
                gain: 0.04,
                wave: "sine",
                cutoff_hz: 3200.0,
            },
        ];
        const SAVE: [Note; 1] = [Note {
            from_hz: 660.0,
            to_hz: 990.0,
            delay_ms: 0,
            length_ms: 70,
            gain: 0.04,
            wave: "sine",
            cutoff_hz: 3600.0,
        }];
        const ERROR: [Note; 1] = [Note {
            from_hz: 190.0,
            to_hz: 140.0,
            delay_ms: 0,
            length_ms: 90,
            gain: 0.045,
            wave: "triangle",
            cutoff_hz: 700.0,
        }];
        match self {
            Sound::Click => &CLICK,
            Sound::Drop => &DROP,
            Sound::Success => &SUCCESS,
            Sound::Save => &SAVE,
            Sound::Error => &ERROR,
        }
    }

    /// Total length of the cue, milliseconds.
    pub fn length_ms(self) -> u32 {
        self.notes()
            .iter()
            .map(|note| note.delay_ms.saturating_add(note.length_ms))
            .max()
            .unwrap_or(0)
    }
}

/// The JavaScript that plays `sound`, or `None` when sound is off.
///
/// The snippet reuses one `AudioContext` (`window.__obAudio`), resumes it if
/// the webview suspended it, schedules every note, and swallows every error.
pub fn sound_js(sound: Sound, enabled: bool) -> Option<String> {
    if !enabled {
        return None;
    }
    let notes: Vec<String> = sound
        .notes()
        .iter()
        .map(|note| {
            format!(
                "[{:.2},{:.2},{:.3},{:.3},{:.4},\"{}\",{:.0}]",
                note.from_hz.max(1.0),
                note.to_hz.max(1.0),
                f64::from(note.delay_ms) / 1000.0,
                f64::from(note.length_ms.max(1)) / 1000.0,
                note.gain.clamp(0.0, 0.2),
                note.wave,
                note.cutoff_hz.max(20.0),
            )
        })
        .collect();
    Some(format!(
        "try{{(function(n){{\
var w=window,A=w.AudioContext||w.webkitAudioContext;if(!A)return;\
var c=w.__obAudio;if(!c||c.state===\"closed\"){{c=w.__obAudio=new A();}}\
if(c.state===\"suspended\"&&c.resume){{try{{c.resume().catch(function(){{}});}}catch(e){{}}}}\
var t0=c.currentTime+0.004;\
n.forEach(function(p){{try{{\
var t=t0+p[2],d=p[3],o=c.createOscillator(),f=c.createBiquadFilter(),g=c.createGain();\
o.type=p[5];o.frequency.setValueAtTime(p[0],t);\
if(p[1]!==p[0]){{o.frequency.exponentialRampToValueAtTime(p[1],t+d);}}\
f.type=\"lowpass\";f.frequency.setValueAtTime(p[6],t);\
g.gain.setValueAtTime(0.0001,t);\
g.gain.exponentialRampToValueAtTime(p[4],t+Math.min(0.006,d/3));\
g.gain.exponentialRampToValueAtTime(0.0001,t+d);\
o.connect(f);f.connect(g);g.connect(c.destination);\
o.start(t);o.stop(t+d+0.02);\
o.onended=function(){{try{{o.disconnect();f.disconnect();g.disconnect();}}catch(e){{}}}};\
}}catch(e){{}}}});\
}})([{}]);}}catch(e){{}}",
        notes.join(",")
    ))
}

/// JavaScript that stores the sound preference in `localStorage`.
pub fn store_pref_js(enabled: bool) -> String {
    let value = if enabled { "on" } else { "off" };
    format!("try{{localStorage.setItem(\"{STORAGE_KEY}\",\"{value}\");}}catch(e){{}}")
}

/// JavaScript that returns the stored preference, or `null`.
pub fn load_pref_js() -> String {
    format!("try{{return localStorage.getItem(\"{STORAGE_KEY}\");}}catch(e){{return null;}}")
}

/// Read a stored preference. Sound is on unless it was explicitly turned off.
pub fn parse_pref(stored: &serde_json::Value) -> bool {
    !matches!(
        stored.as_str().map(str::trim),
        Some("off" | "false" | "0" | "muted")
    )
}
