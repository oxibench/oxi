/* Oxibench · the website's small server (Cloudflare Workers, free plan). See server/README.md.
 *
 *   POST /api/event         one anonymous count from site/connect.js; passed on to Google Analytics when it is set up
 *   POST /api/feedback      a problem report or an idea
 *   GET  /api/release       the newest release and which desktop downloads it has
 *   GET  /download/<name>   counts the download, then redirects to the file on GitHub
 *   GET  /stats             private page with the numbers and the messages; GET and DELETE /api/stats need STATS_KEY
 *
 * Files never come here: event bodies over 1 KB and feedback over 16 KB are refused, and every field has a fixed shape.
 * Addresses are used for the rate limit only and are never stored or passed on. */
import statsPage from "./stats.html";
import statsScript from "./stats.txt";

const DOWNLOADS = {
  mac: "Oxibench-mac-arm64.zip",
  "mac-intel": "Oxibench-mac-x64.zip",
  "mac-dmg": "Oxibench-mac-arm64.dmg",
  "mac-intel-dmg": "Oxibench-mac-x64.dmg",
  windows: "Oxibench-windows-x64-setup.exe",
  "windows-arm64": "Oxibench-windows-arm64-setup.exe",
  "windows-zip": "Oxibench-windows-x64.zip",
  "windows-arm64-zip": "Oxibench-windows-arm64.zip",
  linux: "Oxibench-linux-x64.AppImage",
  "linux-deb": "Oxibench-linux-x64.deb",
  "linux-tar": "Oxibench-linux-x64.tar.gz",
  "linux-arm64": "Oxibench-linux-arm64.AppImage",
  "linux-arm64-deb": "Oxibench-linux-arm64.deb",
  "linux-arm64-tar": "Oxibench-linux-arm64.tar.gz",
};
const EVENTS = { view: "page_view", save: "file_saved", problem: "problem_shown", install: "web_app_installed" };
const TOOL = /^[a-z0-9][a-z0-9-]{0,39}$/;
const CODE = /^E-[A-Z0-9][A-Z0-9-]{0,47}$/;
const HOST = /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63}){1,6}$/;
const ID = /^[0-9]{6,16}$/;
const FEEDBACK_A_DAY = 500;

const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Robots-Tag": "noindex",
};
const reply = (body, status = 200, type = "application/json") =>
  new Response(body === null ? null : type === "application/json" ? JSON.stringify(body) : body, { status, headers: { ...HEADERS, "Content-Type": `${type}; charset=utf-8` } });
const refuse = (status, error) => reply({ error }, status);

const today = () => new Date().toISOString().slice(0, 10);
const bump = (env, name, key) =>
  env.DB.prepare("INSERT INTO counts (day, name, key, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT (day, name, key) DO UPDATE SET n = n + 1").bind(today(), name, key);

/** The JSON object in a request, or null when it is too long, not JSON or not from this site. */
async function readJson(req, max) {
  if (req.headers.get("Origin") !== new URL(req.url).origin) return null;
  if (!/^application\/json\b/.test(req.headers.get("Content-Type") || "")) return null;
  if (!req.body || Number(req.headers.get("Content-Length") || 0) > max) return null;
  const parts = [];
  let size = 0;
  for await (const chunk of req.body) {
    size += chunk.byteLength;
    if (size > max) return null;
    parts.push(chunk);
  }
  try {
    const v = JSON.parse(await new Blob(parts).text());
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch { return null; }
}
const allowed = async (limiter, req) => !limiter || (await limiter.limit({ key: req.headers.get("CF-Connecting-IP") || "none" })).success;
const country = (req) => (/^[A-Z]{2}$/.test((req.cf && req.cf.country) || "") ? req.cf.country : "");

/** Google Analytics, from here instead of from the page: no Google script, no cookie, no address. Never fails a request. */
async function toGoogle(env, req, name, params, visit) {
  if (!env.GA_ID || !env.GA_SECRET) return;
  const q = new URLSearchParams({ measurement_id: env.GA_ID, api_secret: env.GA_SECRET });
  const where = country(req);
  try {
    await fetch(`${env.GA_URL || "https://www.google-analytics.com/mp/collect"}?${q}`, {
      method: "POST",
      body: JSON.stringify({
        client_id: `${visit}.1`,
        consent: { ad_user_data: "DENIED", ad_personalization: "DENIED" },
        ...(where ? { user_location: { country_id: where } } : {}),
        device: { category: /Mobi|Android|iPhone/.test(req.headers.get("User-Agent") || "") ? "mobile" : "desktop" },
        events: [{ name, params: { session_id: visit, ...params } }],
      }),
    });
  } catch { /* the count here is already made */ }
}

async function event(req, env, ctx) {
  if (!(await allowed(env.EVENTS, req))) return refuse(429, "Too many requests.");
  const b = await readJson(req, 1024);
  if (!b || ![b.name, b.tool, b.visit].every((v) => typeof v === "string") || !Object.hasOwn(EVENTS, b.name) || !TOOL.test(b.tool) || !ID.test(b.visit)) return refuse(400, "Not a count.");
  if (b.name === "problem" && !(typeof b.code === "string" && CODE.test(b.code))) return refuse(400, "Not a count.");
  const from = typeof b.from === "string" && HOST.test(b.from) ? b.from : "";
  const rows = [bump(env, b.name, b.name === "problem" ? `${b.code} ${b.tool}` : b.tool)];
  if (b.first === true) rows.push(bump(env, "visit", from || "direct"), bump(env, "country", country(req) || "unknown"));
  await env.DB.batch(rows);
  const params = { tool: b.tool, engagement_time_msec: Math.min(Math.max(Math.round(Number(b.ms)) || 1, 1), 1800000) };
  if (b.name === "view") {
    params.page_title = b.tool;
    params.page_location = `${new URL(req.url).origin}/${b.tool}`;
    if (from) { params.page_referrer = `https://${from}/`; params.visit_source = from; }
  }
  if (b.name === "problem") params.code = b.code;
  ctx.waitUntil(toGoogle(env, req, EVENTS[b.name], params, b.visit));
  return reply(null, 204);
}

async function feedback(req, env, ctx) {
  if (!(await allowed(env.FEEDBACK, req))) return refuse(429, "That was a lot of messages in a minute. Wait a little and send it again.");
  const b = await readJson(req, 16384);
  const text = (v, max) => (typeof v === "string" && v.length <= max ? v.trim() : null);
  const message = b && text(b.message, 4000);
  const email = b && text(b.email, 200);
  const about = b && text(b.about, 1000);
  if (!b || !["problem", "idea"].includes(b.kind) || !message || email === null || about === null) return refuse(400, "The message is empty or too long.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return refuse(400, "That email address does not look right.");
  // One statement, so messages sent at the same moment cannot pass the daily limit together.
  const r = await env.DB.prepare(
    "INSERT INTO feedback (at, kind, message, email, about) SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT COUNT(*) FROM feedback WHERE at >= ?6) < ?7",
  ).bind(new Date().toISOString(), b.kind, message, email, about, today(), FEEDBACK_A_DAY).run();
  if (!r.meta.changes) return refuse(429, "The inbox is full for today. Send it tomorrow, or post it on GitHub.");
  ctx.waitUntil(toGoogle(env, req, "feedback_sent", { kind: b.kind }, String(1e9 + Math.floor(Math.random() * 1e9))));
  return reply({ ok: true }, 201);
}

/* What the newest release has. Asked at most every five minutes per server; a failed check counts as "nothing yet". */
let known = { at: 0, value: { version: null, files: [] } };
async function release(env) {
  if (Date.now() - known.at < 300000) return known.value;
  const base = `${env.GITHUB || "https://github.com"}/${env.REPO}/releases`;
  const value = { version: null, files: [] };
  try {
    const latest = await fetch(`${base}/latest`, { method: "HEAD", redirect: "manual" });
    const tag = /\/tag\/v(\d+\.\d+\.\d+)$/.exec(latest.headers.get("Location") || "");
    if (tag) {
      value.version = tag[1];
      const found = await Promise.all(Object.entries(DOWNLOADS).map(async ([name, file]) =>
        ((await fetch(`${base}/download/v${tag[1]}/${file}`, { method: "HEAD", redirect: "manual" })).status === 302 ? name : null)));
      value.files = found.filter(Boolean);
    }
  } catch { /* GitHub did not answer */ }
  known = { at: Date.now(), value };
  return value;
}

async function download(req, env, ctx, name) {
  if (!Object.hasOwn(DOWNLOADS, name)) return refuse(404, "There is no such download.");
  const r = await release(env);
  if (!r.files.includes(name)) return Response.redirect(`${new URL(req.url).origin}/?mode=advanced#app`, 302);
  if (req.method === "GET" && !/bot|crawl|spider|preview|facebookexternalhit/i.test(req.headers.get("User-Agent") || "")) {
    ctx.waitUntil(bump(env, "download", name).run().catch(() => {}));
    ctx.waitUntil(toGoogle(env, req, "app_download", { file: name, version: r.version }, String(1e9 + Math.floor(Math.random() * 1e9))));
  }
  return new Response(null, { status: 302, headers: { ...HEADERS, Location: `https://github.com/${env.REPO}/releases/download/v${r.version}/${DOWNLOADS[name]}` } });
}

async function hasKey(req, env) {
  if (!env.STATS_KEY) return false;
  const digest = (s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  const [a, b] = await Promise.all([digest(req.headers.get("Authorization") || ""), digest(`Bearer ${env.STATS_KEY}`)]);
  return crypto.subtle.timingSafeEqual(a, b);
}
async function stats(req, env, url) {
  if (!(await allowed(env.EVENTS, req))) return refuse(429, "Too many requests.");
  if (!(await hasKey(req, env))) return refuse(401, "Wrong key.");
  if (req.method === "DELETE") {
    const id = Number(url.searchParams.get("id"));
    if (!Number.isSafeInteger(id)) return refuse(400, "Which message?");
    await env.DB.prepare("DELETE FROM feedback WHERE id = ?1").bind(id).run();
    return reply(null, 204);
  }
  const days = Math.min(Math.max(Math.round(Number(url.searchParams.get("days"))) || 30, 1), 365);
  const since = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  const [totals, daily, messages] = await env.DB.batch([
    env.DB.prepare("SELECT name, key, SUM(n) AS n FROM counts WHERE day >= ?1 GROUP BY name, key ORDER BY n DESC LIMIT 1000").bind(since),
    env.DB.prepare("SELECT day, name, SUM(n) AS n FROM counts WHERE day >= ?1 AND name IN ('visit', 'download', 'save') GROUP BY day, name ORDER BY day").bind(since),
    env.DB.prepare("SELECT id, at, kind, message, email, about FROM feedback ORDER BY id DESC LIMIT 200"),
  ]);
  return reply({ days, since, google: Boolean(env.GA_ID && env.GA_SECRET), release: await release(env), totals: totals.results, daily: daily.results, messages: messages.results });
}

async function route(req, env, ctx) {
  const url = new URL(req.url);
  const at = `${req.method} ${url.pathname}`;
  if (at === "POST /api/event") return event(req, env, ctx);
  if (at === "POST /api/feedback") return feedback(req, env, ctx);
  if (at === "GET /api/release") return reply(await release(env));
  if (at === "GET /api/stats" || at === "DELETE /api/stats") return stats(req, env, url);
  if (at === "GET /api/stats.js") return reply(statsScript, 200, "text/javascript");
  if (at === "GET /stats") return reply(statsPage, 200, "text/html");
  if (/^(GET|HEAD) \/download\//.test(at)) return download(req, env, ctx, url.pathname.slice(10));
  return refuse(404, "Not found.");
}

export default {
  async fetch(req, env, ctx) {
    try { return await route(req, env, ctx); } catch (err) {
      console.error(err && err.message);
      return refuse(503, "The server cannot take this right now.");
    }
  },
};
