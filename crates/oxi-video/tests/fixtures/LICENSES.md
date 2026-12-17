# Test fixtures

- `h264_bframes.mp4`: generated for this repository with FFmpeg 9.1 and libx264
  from the synthetic `color`+`geq` lavfi source (no third-party footage):
  `ffmpeg -f lavfi -i "color=c=black:s=96x64:r=10,geq=r='mod(N*37+X\,256)':g='mod(N*91+Y*N\,256)':b='mod(N*13+X*Y/16\,256)'" -t 1.6 -pix_fmt yuv420p -c:v libx264 -profile:v high -bf 3 -x264-params keyint=8:b-pyramid=normal -fflags +bitexact -map_metadata -1 h264_bframes.mp4`.
  The encoded bitstream is test data, CC0.
- `h264_bt709.mp4`: generated for this repository with FFmpeg and libx264 from
  the synthetic `smptehdbars` lavfi source, tagged BT.709:
  `ffmpeg -f lavfi -i "smptehdbars=s=64x36:r=10" -t 0.2 -pix_fmt yuv420p -c:v libx264 -profile:v high -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -x264-params keyint=2 -fflags +bitexact -map_metadata -1 h264_bt709.mp4`.
  CC0.
- `vp9_chroma.webm`: generated the same way with libvpx-vp9:
  `ffmpeg -f lavfi -i "color=c=black:s=64x48:r=10,geq=r='mod(N*37+X\,256)':g='mod(N*91+Y\,256)':b='mod(N*13+X*2\,256)'" -t 0.4 -pix_fmt yuv420p -c:v libvpx-vp9 -b:v 300k -deadline realtime -fflags +bitexact -map_metadata -1 vp9_chroma.webm`.
  CC0.
- `mediarecorder_vp8_opus.webm`: self-generated for this repository by recording
  one second of a synthetic canvas animation (`canvas.captureStream(30)`) and a
  440 Hz `OscillatorNode` with `MediaRecorder` (`video/webm;codecs=vp8,opus`) in
  headless Chrome for Testing. Unknown-size Segment and Clusters, no Cues, no
  Duration, video in BlockGroups: the shape every browser recording has. CC0.
