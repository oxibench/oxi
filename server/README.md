# The website's server

`worker.js` runs beside the static site on Cloudflare Workers. It stores anonymous daily totals and feedback in a D1 database, sends the same counts to Google Analytics when that is set up, and redirects app downloads to GitHub Releases while counting them.

It costs nothing: the free plan allows 100,000 requests and 100,000 stored rows a day. Above that, counting and feedback stop until midnight UTC. Nothing is billed, and the site itself is static files, which are free and keep working.

## See the numbers

Open `/stats` on the site and enter the key. It shows visits, tools, saved files, downloads, errors, countries, and the feedback inbox.

## Commands

```sh
server/deploy.sh                       # stage the site and put everything online
server/deploy.sh --stage && node server/test.mjs     # test it on this computer; nothing goes online
cd server
npx wrangler secret put STATS_KEY      # the key for /stats
npx wrangler secret put GA_ID          # Google Analytics: the Measurement ID (G-…)
npx wrangler secret put GA_SECRET      # Google Analytics: a Measurement Protocol API secret
```

If wrangler sees several accounts, set `CLOUDFLARE_ACCOUNT_ID`.

## Google Analytics

In Google Analytics create a property with a Web data stream. The stream page shows the Measurement ID, and "Measurement Protocol API secrets" below it makes the secret. Events: `page_view`, `file_saved`, `problem_shown`, `app_download`, `web_app_installed`, `feedback_sent`. To see tools and sources in reports, add `tool`, `code`, `file` and `visit_source` as event-scoped custom dimensions.

Because no cookie is used, each page load is a new user in Google's reports.
