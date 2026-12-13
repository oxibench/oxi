# Oxibench Pipeline Recipes

Ready-to-run YAML recipes for `oxi run <recipe> <input> -o <output>`.
Preview any recipe's planned route without writing files by adding `--explain -n` (the `-o` output is still required).

| Recipe | What it does | Example |
| --- | --- | --- |
| [`logo-to-svg.yaml`](logo-to-svg.yaml) | Trace a PNG/JPG/WebP logo into crisp, editable vector SVG (`vtracer 1.0`) | `oxi run examples/recipes/logo-to-svg.yaml logo.png -o logo.svg` |
| [`web-hero-image.yaml`](web-hero-image.yaml) | Auto-orient, resize to 1600 px (no upscale), strip EXIF/GPS, export WebP | `oxi run examples/recipes/web-hero-image.yaml photo.jpg -o hero.webp` |
| [`privacy-clean-pdf.yaml`](privacy-clean-pdf.yaml) | Strip author, XMP, JavaScript & attachments, then compress PDF | `oxi run examples/recipes/privacy-clean-pdf.yaml draft.pdf -o share.pdf` |
| [`scan-to-searchable-pdf.yaml`](scan-to-searchable-pdf.yaml) | Add an invisible searchable OCR text layer (`auto` / `apple` / `ml`) & compress. `engine: ml` needs an `ml` build and `-X` | `oxi run examples/recipes/scan-to-searchable-pdf.yaml scan.pdf -o searchable.pdf` |
| [`contract-to-clean-pdf.yaml`](contract-to-clean-pdf.yaml) | Strip Office properties and render a clean PDF via built-in Typst | `oxi run examples/recipes/contract-to-clean-pdf.yaml contract.docx -o contract.pdf` |
| [`data-normalize-yaml.yaml`](data-normalize-yaml.yaml) | Parse JSON/NDJSON/TOML/XML/YAML and emit sorted, clean YAML (not CSV) | `oxi run examples/recipes/data-normalize-yaml.yaml config.json -o config.yaml` |
