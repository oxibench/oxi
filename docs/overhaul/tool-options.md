# What each tool lets you choose

Walked on 2026-12-24 with each tool's sample file. "Showed" is what the page offered before this change; "Expected and missing" compares it with well-known tool sites and desktop apps. Editors are not listed.

## Converter (images, video, audio, archives, fonts)

Documents, spreadsheets, slides, PDF and data sources are covered in the other half of this work.

| From, to | Before | Now |
| --- | --- | --- |
| Images to PDF | no options at all | page size (same as image, A3, A4, A5, Letter, Legal), orientation, margin, whole or fill, one PDF or one each, JPEG quality, exact pixels |
| Images to images | quality | width, height, percent, fit or crop, lossless WebP, ICO size, background for transparency, remove metadata |
| Images to SVG | none | tracing style |
| Video to video, audio, GIF, frames | few | size, remove the sound, trim, GIF width, frame rate and repeat, frames every N seconds |
| Audio | bitrate | sample rate, channels, trim, even out the volume, remove metadata |
| Archives | none | level, password (ZIP), password of the original |
| Fonts | none | keep only some characters |

Defaults that changed: several images now make one PDF (`images.pdf`), and "same as the image" pages are sized at 96 dpi.

Limits: only ZIP can be locked (the engine cannot encrypt 7z); a new size re-encodes to H.264, so it is not offered for WebM; video cuts land on keyframes.

## Tool pages

| Tool | Showed | Expected and missing | Done | Default result |
| --- | --- | --- | --- | --- |
| convert-any | nothing | options for images, audio, video, archives, fonts; none at all for PDF | see the converter table below | good |
| pdf-merge | Pages to use from sample-report.pdf (blank for all, Pages to use from sample-appendix.pdf (blank for a, Add a bookmark for each file (shown in the reader' | nothing important | kept | good |
| pdf-split | How to split, Pages, Save each selected page as its own PDF, Pages per file, One range per file | split by file size (upload and e-mail limits) | added "By size" | good |
| pdf-compress | Compression, Image quality, Downsample images above | nothing important | kept | good |
| pdf-rotate | Rotation, Pages | nothing important | kept | good |
| pdf-watermark | Mark, Watermark text, Layout, Colour, Opacity, Size, Picture width, Put it behind the page (hidden under scans), Pages | nothing important | kept | good |
| pdf-page-numbers | Number format, Custom format: {n} is the page number, {total} the, Font size, Start numbering at, Position, Edge, Pages | nothing important | kept | good |
| pdf-protect | Password, Repeat password, Forbid printing, Forbid copying text, Forbid editing | nothing important | kept | good |
| pdf-unlock | Current password | nothing important | kept | good |
| pdf-extract-text | Extracted text, Mark page breaks, Pages | nothing important | kept | good |
| pdf-images | Skip tiny images (under 32 px), Pages | nothing important | kept | good |
| pdf-to-svg | Pages (blank = all) | nothing important | kept | good |
| pdf-to-word | nothing | nothing: there is nothing to choose | kept | good |
| images-to-pdf | Page size, Orientation, Margin, Save as, Keep PNG, GIF and BMP pixel-exact (best for screen, JPEG quality | fill the page, more paper sizes | added "Image on the page" (whole or fill) | good |
| text-to-pdf | Text to convert, Format, Document title, Page size, Font size | nothing important | kept | good |
| pdf-strip | Keep title and author (remove only scripts, attach | nothing important | kept | good |
| pdf-info | nothing | nothing: there is nothing to choose | kept | good |
| image-compress | Format, File size goal, Largest file size (KB), Quality, Largest side, Keep the original when it is already smaller | colour behind transparency | added | good |
| image-convert | Convert to, Quality | colour behind transparency for JPEG and BMP; icon size | added both | good |
| apple-heic | Convert to, Quality | nothing important | kept | good |
| image-resize | Resize by, Size preset, Width (px), Height (px), Keep the aspect ratio, Fit to the box, Border, Scale, Never make an image larger, Format, Quality | nothing important | kept | good |
| image-crop | Aspect ratio, Zoom, Horizontal position, Vertical position, Format, Quality | nothing important | kept | good |
| image-avatar | Size, Format | nothing important | kept | good |
| image-rounded | Corner radius 8% of the short side, Format | nothing important | kept | good |
| image-rotate | Rotate clockwise, Mirror left to right, Flip upside down, Format, Quality | any angle | left to the image editor, which straightens | good |
| image-filters | Filter, Format, Quality | nothing important | kept | good |
| img-to-svg | Tracing mode, Threshold, Invert, Colours, Speckle filter, Smoothness, Smooth curves, Ink colour, Transparent background, Background colour, Trace size | nothing important | kept | good |
| image-bg-remove | Colour to remove, Background colour, Tolerance, Soft edge, Only the background touching the edges, Format | nothing important | kept | good |
| screenshot-studio | Backdrop, Padding, Window title bar, Format, Quality | nothing important | kept | good |
| image-watermark | Mark, Text, Colour, Placement, Size Auto, Angle, Opacity, Format, Quality | nothing important | kept | good |
| image-pixelate | Block size, Format, Quality | nothing important | kept | good |
| image-palette | Colours | nothing important | kept | good |
| image-base64 | Data URI | nothing important | kept | good |
| svg-to-png | Scale, Background, Format, Quality | exact output width | added "Or exact width" | good, 2x |
| image-icon | 16 px, 24 px, 32 px, 48 px, 64 px, 128 px, 256 px | nothing important | kept | good |
| video-trim | Start (seconds or m:ss), End (blank = to the end) | nothing important | kept | good |
| video-compress | Size, Quality, Sound | target size, frame rate | added "File size" goal and "Frame rate" | good |
| video-convert | Convert to | nothing important | kept | good |
| video-extract-audio | Save as, MP3 bitrate, Opus bitrate, Ogg Vorbis quality | nothing important | kept | good |
| video-to-gif | Start (seconds or m:ss), Length in seconds, Frame rate, Width | play once | added "Repeat" | good |
| video-thumbnail | Time (seconds or m:ss), Image format | nothing important | kept | good |
| video-frames | At these times (blank = use the step), Or every Nth frame, Image format | one picture every N seconds | added | good |
| video-strip | nothing | nothing: there is nothing to choose | kept | good |
| video-info | nothing | nothing: there is nothing to choose | kept | good |
| gif-to-video | Save as | nothing important | kept | good |
| audio-convert | Convert to, MP3 bitrate, Opus bitrate, Ogg Vorbis quality | sample rate, mono or stereo, even volume | added under "More options" | good |
| audio-trim | Start (seconds or m:ss), End (blank = to the end), Save as, MP3 bitrate, Opus bitrate, Ogg Vorbis quality | fade at the cut ends | added under "More options" | good |
| audio-fade | Fade in (seconds), Fade out (seconds), Curve, Save as, MP3 bitrate, Opus bitrate, Ogg Vorbis quality | nothing important | kept | good |
| audio-volume | Change (6 dB is about twice as loud), Save as, MP3 bitrate, Opus bitrate, Ogg Vorbis quality | nothing important | kept | good |
| audio-normalize | Loudness target, Save as, MP3 bitrate, Opus bitrate, Ogg Vorbis quality | nothing important | kept | good |
| audio-silence | Silence is quieter than, Save as, MP3 bitrate, Opus bitrate, Ogg Vorbis quality | nothing important | kept | good |
| audio-resample | Sample rate, Channels, Save as, MP3 bitrate, Opus bitrate, Ogg Vorbis quality | nothing important | kept | good |
| audio-tags | Title, Artist, Album, Year, Track number, Genre, Comment, Remove every other tag first (cover art is kept) | nothing important | kept | good |
| audio-strip | nothing | nothing: there is nothing to choose | kept | good |
| audio-info | nothing | nothing: there is nothing to choose | kept | good |
| audio-waveform | Size, Wave color, Background, Transparent background | nothing important | kept | good |
| docx-to-pdf | nothing | page size, margins | added: paper, orientation, margins, page numbers (the converter's controls) | good |
| md-to-pdf | nothing | page size, margins | added: paper, orientation, margins, page numbers, text size (the converter's controls) | good |
| docx-to-md | nothing | nothing: there is nothing to choose | kept | good |
| pptx-to-pdf | nothing | hidden slides, handouts | added: which slides, per page, notes, hidden slides, paper, orientation (the converter's controls) | good |
| md-preview | Show, Wrap as a full HTML page | nothing important | kept | good |
| html-to-md | nothing | nothing important | kept | good |
| html-to-text | nothing | nothing important | kept | good |
| office-inspect | nothing | nothing: there is nothing to choose | kept | good |
| json-format | Indent, Sort keys A → Z | nothing important | kept | good |
| json-minify | nothing | nothing important | kept | good |
| json-flatten | Direction | nothing important | kept | good |
| json-diff | JSON A (before), JSON B (after), Arrays are compared | nothing important | kept | good |
| json-path | JSONPath expression | nothing important | kept | good |
| csv-to-json | Delimiter, First row is the header, Turn numbers and true/false into JSON values | nothing important | kept | good |
| json-to-csv | Delimiter, Spread nested objects into columns (a.b) | nothing important | kept | good |
| json-yaml | Convert | nothing important | kept | good |
| json-toml | Convert | nothing important | kept | good |
| csv-clean | Input delimiter, Output delimiter, Trim spaces around every cell, Remove empty rows, Remove duplicate rows, Remove columns with no values, Sort rows (column by column) | nothing important | kept | good |
| csv-stats | Delimiter | nothing important | kept | good |
| xlsx-to-csv | nothing | which sheet, delimiter, encoding for Excel | added Sheet (or all), Delimiter, BOM | good: first sheet, comma |
| zip-create | ZIP file name, Compression | password | added (AES-256) | good |
| zip-extract | Keep folder paths in the names | password for locked archives (page sent people to the CLI) | added | good |
| file-inspect | nothing | nothing: there is nothing to choose | kept | good |
| hex-viewer | Go to offset, Find bytes, Bytes per row | nothing important | kept | good |
| file-compare | nothing | nothing: there is nothing to choose | kept | good |
| tar-create | Archive, Compression | nothing important | kept | good |
| 7z-extract | nothing | password | added | good |
| zstd-compress | Level | nothing important | kept | good |
| password-gen | Length, Uppercase A–Z, Lowercase a–z, Digits 0–9, Symbols !@#$%…, Skip look-alikes (0 O o 1 l I), Include at least one of each type, How many | nothing important | kept | good |
| passphrase-gen | Words, Separator, Capitalize each word, Add a number at the end, How many | nothing important | kept | good |
| uuid-gen | Version, How many, Uppercase, Keep hyphens | nothing important | kept | good |
| secret-key | Size, Format, Prefix (optional), How many | nothing important | kept | good |
| checksum | Text to checksum, Compare with a known checksum, Uppercase hex | nothing important | kept | good |
| file-encrypt | Passphrase, Repeat the passphrase, Show the passphrase | nothing important | kept | good |
| file-decrypt | Passphrase, Show the passphrase | nothing important | kept | good |
| redact-text | Text to clean, Email addresses, Phone numbers, Card numbers (checked with the Luhn test), Hide any 13–19 digit number as a card, US Social Security numbers, IPv4 addresses, Also hide these words (comma separated), Replace with | nothing important | kept | good |
| strip-exif | Keep the colour profile (recommended) | nothing important | kept | good |
| age-encrypt | Mode, Passphrase, Repeat passphrase, Or encrypt to age public keys, ASCII armor (text output) | nothing important | kept | good |
| word-count | Reading speed (words per minute), Speaking speed (words per minute) | nothing important | kept | good |
| case-convert | Convert each line separately | nothing important | kept | good |
| slugify | Separator, Lower case, Longest slug (0 = no limit), One slug per line | nothing important | kept | good |
| line-tools | Order, Remove duplicate lines, Duplicates are case-sensitive, Remove empty lines, Trim spaces around each line | nothing important | kept | good |
| find-replace | Find, Replace with, Regular expression, Match case, Whole words only, ^ and $ match at every line | nothing important | kept | good |
| text-diff | Text A (before), Text B (after), Compare by, Ignore upper/lower case, Ignore extra spaces | nothing important | kept | good |
| text-extract | Email addresses, Web links, #hashtags, @mentions, IPv4 addresses, Numbers, Remove duplicates, Sort A → Z | nothing important | kept | good |
| smart-quotes | Convert, Also convert dashes and … | nothing important | kept | good |
| line-numbers | Action, Start at, Separator, Alignment, Do not number empty lines | nothing important | kept | good |
| fancy-text | nothing | nothing important | kept | good |
| lorem-ipsum | Unit, How many, Start with “Lorem ipsum dolor sit amet” | nothing important | kept | good |
| text-clean | Remove invisible characters (zero-width, BOM, soft, Turn non-breaking and exotic spaces into normal sp, Collapse repeated spaces inside a line, Trim the end of every line, Trim the start of every line, Blank lines, Trim the start and end of the whole text, Line endings | nothing important | kept | good |
| base64 | Direction, URL-safe alphabet (- and _), Leave out = padding, Wrap lines at 76 characters | nothing important | kept | good |
| url-encode | Direction, Encode as | nothing important | kept | good |
| link-cleaner | Links, Remove every query parameter, Also remove these parameters | nothing important | kept | good |
| html-entities | Direction, Also convert non-ASCII characters (é → &eacute; / | nothing important | kept | good |
| text-encodings | Convert | nothing important | kept | good |
| jwt-decode | Token, HMAC secret (optional, to verify HS256/384/512) | nothing important | kept | good |
| regex-tester | Pattern, g global, i ignore case, m multiline, s dot matches newline, u unicode, Test text, Replace with (optional preview) | nothing important | kept | good |
| sql-format | SQL, Action, Keywords, Indent | nothing important | kept | good |
| code-minify | Source, Language, Action | nothing important | kept | good |
| cron-explain | Cron expression, Show next runs, Time zone | nothing important | kept | good |
| chmod-calc | Octal permissions, Symbolic permissions, Owner Read (4), Owner Write (2), Owner Execute (1), Group Read (4), Group Write (2), Group Execute (1), Everyone else Read (4), Everyone else Write (2), Everyone else Execute (1), Setuid (4), Setgid (2), Sticky (1) | nothing important | kept | good |
| cidr-calc | IPv4 address with prefix | nothing important | kept | good |
| http-status | Search status codes, Class | nothing important | kept | good |
| number-base | Number, Input base | nothing important | kept | good |
| color-picker | Colour: pick a colour, Colour | nothing important | kept | good |
| contrast-check | Text colour: pick a colour, Text colour, Background colour: pick a colour, Background colour | nothing important | kept | good |
| color-harmony | Base colour: pick a colour, Base colour, Scheme, Colour format, Export as, Name | nothing important | kept | good |
| color-shades | Base colour: pick a colour, Base colour, Colour format, Export as, Name | nothing important | kept | good |
| css-gradient | Stop 1 colour, Stop 1 colour text, Stop 1 position in percent, Stop 2 colour, Stop 2 colour text, Stop 2 position in percent, Type, Angle | nothing important | kept | good |
| box-shadow | Horizontal offset, Vertical offset, Blur, Spread, Shadow colour: pick a colour, Shadow colour, Opacity, Inner shadow (inset), Layered, smoother shadow (5 layers), Preview background: pick a colour, Preview background | nothing important | kept | good |
| glassmorphism | Glass colour: pick a colour, Glass colour, Glass opacity, Blur, Saturation, Border opacity, Corner radius, Soft outer shadow | nothing important | kept | good |
| css-clamp | Preview screen width, Smallest size, Largest size, Unit, From screen width (px), To screen width (px), Root font size (px) | nothing important | kept | good |
| px-rem | Value, From, Root font size (px) | nothing important | kept | good |
| svg-optimize | SVG code, Decimal places for numbers, Remove comments, metadata and editor data, Remove <title> and <desc>, Remove extra whitespace, Remove unused id attributes | nothing important | kept | good |
| qr-code | URL or text, Ink, Background, Error correction, PNG size (px) | quiet zone | added "Margin" | good |
| qr-wifi | Network name (SSID), Security, Password, Hidden network, Ink, Background, Error correction, PNG size (px) | quiet zone | added "Margin" | good |
| qr-vcard | Full name, Company, Phone, Email, Website, Ink, Background, Error correction, PNG size (px) | quiet zone | added "Margin" | good |
| unit-convert | Category, Value, From, To, Decimal places | nothing important | kept | good |
| byte-size | Size | nothing important | kept | good |
| timestamp | Timestamp or date, Show time in | nothing important | kept | good |
| date-diff | From, To, Count the end day too, Add days to the first date (optional) | nothing important | kept | good |
| aspect-ratio | Width, Height, New width (optional), New height (optional) | nothing important | kept | good |
| percent-calc | Question, Percent (X), Number (Y) | nothing important | kept | good |
| loan-calc | Loan amount, Annual interest rate (%), Years, Calculate, Extra payment per month, Currency symbol | nothing important | kept | good |
| timer | Mode, Countdown minutes, Countdown seconds, Focus minutes, Break minutes | nothing important | kept | good |
| random-picker | Choices, Mode, How many to pick, Sides per die, Never pick the same entry twice | nothing important | kept | good |
| ai-transcribe | Model, Spoken language | nothing important | kept | good |
| ai-upscale | Enlarge, Save as | nothing important | kept | good |
| ai-stems | Split into | nothing important | kept | good |
| apple-ocr-pdf | I accept the CC-BY-SA-4.0 licence of these weights, Recognition resolution, Also re-read pages that already have text | nothing important | kept | good |
| apple-ocr-doc | I accept the CC-BY-SA-4.0 licence of these weights | nothing important | kept | good |
| apple-lift | Edges | a plain background instead of transparency | added "Background" | good |
