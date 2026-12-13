# Test fixtures

All fixtures are synthetic: 0.5 s of a 1 kHz sine, stereo 44.1 kHz (left at -6 dBFS,
right at -12 dBFS), generated with Python's `wave` module and then encoded locally on
2026-12-13. They contain no third-party audio. Dedicated to the public domain (CC0-1.0).

Oxibench cannot encode MP3 or AAC (patent-encumbered encoders stay out of the default
build), so these files are the only way to test those decoders.

- `sine.mp3`: `lame -b 64` with ID3v2 tags (title "Fixture Tone", artist "Oxibench",
  album "Fixtures", year 2024, track 3, genre "Test").
- `sine.m4a`: `ffmpeg -c:a aac -b:a 64k` (AAC-LC in MP4) with the same tags.
- `sine.aac`: `ffmpeg -c:a aac -b:a 64k -f adts` (raw AAC-LC in ADTS frames), no tags.
- `sine-he.m4a` (encoded 2026-12-14): macOS `afconvert -f m4af -d aach -b 32000` (HE-AAC, SBR, in MP4;
  the encoder picked a 32 kHz output rate), from the same 0.5 s stereo sine.
- `sine-hev2.m4a`: `afconvert -f m4af -d aacp -b 24000` (HE-AAC v2: SBR and parametric
  stereo, backward-compatible signalling in the AudioSpecificConfig), same source.
- `sine-he.aac`: `afconvert -f adts -d aach -b 32000` (HE-AAC in ADTS; SBR is signalled
  only inside the audio), same source.

AAC Main, LTP and 960-sample-frame streams are made in the tests by patching the
AudioSpecificConfig of `sine.m4a`; RF64, float WAV and 192 kHz FLAC are generated in code.
