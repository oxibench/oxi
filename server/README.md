# The website's server

`worker.js` runs beside the static site on Cloudflare Workers. It stores anonymous daily totals and feedback in a D1 database, sends the same counts to Google Analytics when that is set up, and redirects app downloads to GitHub Releases while counting them.

It costs nothing: the free plan allows 100,000 requests and 100,000 stored rows a day. Above that, counting and feedback stop until midnight UTC. Nothing is billed, and the site itself is static files, which are free and keep working.

## See the numbers

Open `/stats` on the site and enter the key. It shows visits, tools, saved files, downloads, errors, countries, and the feedback inbox.

## Commands

```sh
server/deploy.sh                       # stage the site and put everything online
server/deploy.sh --stage                 # make the website in target/site, nothing goes online
server/deploy.sh --redirect-old          # once, after a move to a domain (below)
server/deploy.sh --stage && node server/test.mjs     # test it on this computer; nothing goes online
cd server
npx wrangler secret put STATS_KEY      # the key for /stats
npx wrangler secret put GA_ID          # Google Analytics: the Measurement ID (G-…)
npx wrangler secret put GA_SECRET      # Google Analytics: a Measurement Protocol API secret
```

If wrangler sees several accounts, set `CLOUDFLARE_ACCOUNT_ID`.

## Pages and addresses

`server/deploy.sh` writes one HTML file per tool, category and common conversion (see [docs/seo.md](../docs/seo.md)). Cloudflare serves `merge-pdf.html` at `/merge-pdf`, and `404.html` with status 404 for an address that does not exist. These are static files: they do not run the Worker and do not count as requests.

## Connect a domain

Do this before you tell people about the site if you can, because moving later costs time in search results. The example uses `oxibench.com`.

1. Buy the domain. With Cloudflare Registrar (dashboard, Domain Registration, Register) it is on your account at once. If you buy it elsewhere, add the site in the Cloudflare dashboard on the free plan, enter the two nameservers it shows at the shop where you bought it, and wait until Cloudflare says Active. It must be the same Cloudflare account as the Worker.
2. In `server/deploy.sh` change the `SITE` line to `SITE=${SITE:-https://oxibench.com}`. Leave the line below it (`old=`) alone. The sitemap, canonical links, link previews and install scripts of the website follow this one line.
3. Put it online:

   ```sh
   server/deploy.sh
   ```

   This makes a second Worker named `oxibench-web` on the domain, with the same database. Cloudflare creates the DNS record and the certificate. The old address keeps working.
4. Set the secrets again, because they belong to one Worker:

   ```sh
   cd server
   npx wrangler secret put STATS_KEY --name oxibench-web
   npx wrangler secret put GA_ID --name oxibench-web        # only with Google Analytics
   npx wrangler secret put GA_SECRET --name oxibench-web    # only with Google Analytics
   ```

5. Open `https://oxibench.com`, `https://oxibench.com/merge-pdf` and `https://oxibench.com/stats`, and use one tool.
6. Send the old address to the new one:

   ```sh
   server/deploy.sh --redirect-old
   ```

   It refuses to run while the new address does not answer. Afterwards `/merge-pdf` on the old address answers 301 to `/merge-pdf` on the new one, for every path, with the query kept.
7. Send `www` to the domain: in the dashboard add a DNS record `www`, type `AAAA`, value `100::`, proxied. Then Rules, Redirect Rules, template "Redirect from WWW to root". Free.
8. Change the address in the README, the installers, the packages and the docs, look at the difference, and commit:

   ```sh
   git grep -lF https://oxibench.foysalplanck.workers.dev -- ':!server' | xargs perl -pi -e 's{https://oxibench\.foysalplanck\.workers\.dev}{https://oxibench.com}g'
   git grep -nF oxibench.foysalplanck.workers.dev -- ':!server'     # what is left: the bare name in a few texts
   ```

9. Set the address on GitHub: `gh repo edit oxibench/oxi --homepage https://oxibench.com`.
10. Follow the launch checklist in [docs/seo.md](../docs/seo.md).

### What the redirect costs

The old address gets rules in a static `_redirects` file. No Worker code runs there, so visits to it use nothing from the free plan's 100,000 requests a day. The alternative, a few lines in `worker.js`, would run on every visit to every page.

The price is that the old address stops being a site:

- Favourites, recent tools, settings and unsaved drafts are kept by the browser per address. They stay behind at the old address and cannot be moved by a redirect. Few people are affected before the launch, and more later.
- Copies installed as an app or kept for offline use learn about the move through `/coi-sw.js`, the one file that is not redirected. It clears the old copy and reloads the page.
- To go back, set `SITE` to the old address and run `server/deploy.sh`: it puts the first Worker back at the old address. Its secrets may need to be set again. Browsers remember a 301, so do not go back and forth.

## Google Analytics

In Google Analytics create a property with a Web data stream. The stream page shows the Measurement ID, and "Measurement Protocol API secrets" below it makes the secret. Events: `page_view`, `file_saved`, `problem_shown`, `app_download`, `web_app_installed`, `feedback_sent`. To see tools and sources in reports, add `tool`, `code`, `file` and `visit_source` as event-scoped custom dimensions.

Because no cookie is used, each page load is a new user in Google's reports.
