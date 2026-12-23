# Search engines and link previews

What is generated, which searches each group of pages is for, and what to do at launch.

## Addresses

One short name per page, directly under the domain: `/merge-pdf`, `/png-to-webp`, `/image-editor`, `/pdf-tools`, `/tools`.

- It is the search phrase itself, it is short enough to type, and it does not change when a tool moves to another category.
- The folder never changes, so the links to scripts, the engine, the editors and the offline worker are the same on every page.
- No `.html` and no slash at the end. `/merge-pdf.html` leads to `/merge-pdf`.
- The names are in `site/simple-catalog.js`. **Do not change one after launch.** If you must, add a line `/old /new 301` to a `_redirects` file in `site/`.

Old links such as `/#/t/pdf-merge` open the tool and change to the new address. The desktop app, GitHub Pages and a plain copy of `site/` still use `#/t/...`.

## What is generated, and where

`server/deploy.sh --stage` runs `site/scripts/pages.mjs`, which reads three sources: the tools (`site/simple-catalog.js`), the formats the engine lists, and the texts (`site/scripts/pages-text.txt`).

| Pages | How many | Example |
| :--- | ---: | :--- |
| Tools and editors | 154 | `/compress-pdf`, `/video-editor` |
| Conversions people search for | 35 | `/png-to-jpg`, `/mov-to-mp4` |
| Categories | 13 | `/image-tools` |
| All tools | 1 | `/tools` |
| Home and privacy | 2 | `/` |

Each page has its own title, description, canonical link, link preview, one main heading, steps, formats, options, limits, questions and links to related tools. The text is in the HTML, so it can be read without JavaScript. The structured data (JSON-LD) says only what the page shows: no ratings, no user numbers.

It also writes `sitemap.xml`, `404.html`, and the shortcuts in the web manifest. `robots.txt` allows everything.

**Adding a tool:** give it a name in the `TOOL` list of `site/simple-catalog.js` and a block in `site/scripts/pages-text.txt`. Staging stops when either is missing, and `node site/scripts/dev/seo-check.mjs` fails when a tool has no page. The same goes for a conversion (`OXI_PAIRS`). Add one only when the converter does it and there is something particular to say about it.

**Address of the site:** the `SITE` line in `server/deploy.sh`. See [server/README.md](../server/README.md#connect-a-domain).

## Which searches each group is for

These are chosen by what the tools do and how people name the job. No search volumes were measured. After a few weeks, compare them with the queries in Search Console and change the titles that miss.

| Group | Main searches | Page to strengthen first |
| :--- | :--- | :--- |
| Home | oxibench, free file tools, offline file converter, private file tools | `/` |
| PDF | merge pdf, compress pdf, split pdf, pdf to word, pdf to jpg, unlock pdf | `/merge-pdf`, `/compress-pdf` |
| Images | heic to jpg, compress image, resize image, png to webp, image to svg | `/heic-to-jpg` |
| Audio and video | trim video, compress video, video to gif, video to mp3, mkv to mp4 | `/trim-video` |
| Documents and data | word to pdf, markdown to pdf, excel to csv, csv to json, json formatter | `/markdown-to-pdf` |
| Privacy | remove photo metadata, password generator, encrypt file, sha256 checksum | `/remove-photo-metadata` |
| Text and developer | word counter, compare text, jwt decoder, regex tester, cron explainer | `/jwt-decoder` |
| AI and OCR | ocr pdf, image to text, transcribe audio, remove background, vocal remover | `/transcribe-audio` |
| Editors | online photo editor, pdf editor, video editor without watermark | `/pdf-editor` |

The largest words (merge pdf, pdf to word) belong to old sites with many links. The better chance at the start is the longer search with a condition the tools really meet: "without uploading", "offline", "no sign up", "no watermark". The descriptions say so where it is true.

## Launch checklist

Only the owner of the site can do these, because they need an account or a decision.

1. Connect the domain first ([steps](../server/README.md#connect-a-domain)). Then nothing has to move later.
2. **Google Search Console:** add a property of the type Domain, and add the TXT record it shows to the DNS in Cloudflare. Then Sitemaps: enter `https://<domain>/sitemap.xml`. Under URL inspection, ask for indexing of the home page, `/tools` and a few of the pages above.
3. **Bing Webmaster Tools:** sign in and import the site from Search Console. DuckDuckGo and others use Bing's results.
4. **IndexNow** (Bing, Yandex and others; not Google) is optional. Cloudflare can do it: dashboard, Caching, Configuration, Crawler Hints. It is a switch and is free.
5. **GitHub:** set the description, topics and homepage of the repository, and upload `site/og-card.png` under Settings, Social preview. That picture is what shows when someone shares the repository.
6. Look at a shared link in the apps you will post in, before you post. They keep the first preview they fetch.
7. If the site used the workers.dev address in public for a while, keep `server/deploy.sh --redirect-old` in place for at least a year.

After four weeks, look at Search Console: Pages (which ones are indexed, and why others are not) and Performance (which queries show which page). A page that is shown but not opened needs a better title. A page that is never shown needs links to it or a clearer subject.

New sites usually wait weeks to months before pages like these rank. Links from other sites (the launch posts, package pages, lists of tools) matter more at this stage than further changes to the pages.
