// Regenerates the six Stock Ticker dashboard SVGs in assets/stock/ from live GitHub data.
// All data is fetched and all SVGs are rendered in memory first; files are written only if everything succeeded,
// so an API failure leaves the last good SVGs untouched (the process exits non-zero instead).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LOGIN = process.env.PROFILE_LOGIN || "utkarsh-2006";
const TOKEN = process.env.GITHUB_TOKEN || ""; // optional locally; provided by Actions
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../assets/stock");
const WEEKS = 26;
const MAX_ROWS = 15;
// Holdings shown first, in this order; remaining repos fill the table by most recent push.
const PRIORITY = ["EQOVE", "Agentic-Sales-Consultant", "COSMOS110", "THE_DAILY_LEDGER", "TextSweep", "DOMPilot", "PostCheck", "NoteThread", "proof_of_existence", "Chicken-Gang-V2-GoDot", "dpl-task-1", "megafun-amusements-website", "saptaveda-website", "LeafScript", "Stickerz"];
const DESCRIPTION = ["Software engineer and undergraduate in Artificial Intelligence & Data Science,", "building AI applications, developer tools, and full-stack systems."];
const STAMP_RE = /<!--stamp-->.*?<!--\/stamp-->/s;

// ---------- pure calculations (unit-tested) ----------
export const sumWindow = (days, i, n = 30) => { let s = 0; for (let k = Math.max(0, i - n + 1); k <= i; k++) s += days[k].n; return s; };

/** Weekly candles over the rolling 30-day contribution total. Newest candle ends on the last day. */
export function buildCandles(days, weeks = WEEKS) {
  const today = days.length - 1, out = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const end = today - w * 7, start = end - 6, open = sumWindow(days, start - 1);
    const vals = [open]; let vol = 0;
    for (let i = start; i <= end; i++) { vals.push(sumWindow(days, i)); vol += days[i].n; }
    out.push({ o: open, c: sumWindow(days, end), h: Math.max(...vals), l: Math.min(...vals), vol });
  }
  return out;
}

/** Current streak (today may still be empty) and longest run, from daily counts. */
export function streaks(days) {
  let cur = 0;
  for (let i = days.length - 1; i >= 0; i--) { if (days[i].n > 0) cur++; else if (i === days.length - 1) continue; else break; }
  let best = 0, run = 0;
  for (const d of days) { run = d.n > 0 ? run + 1 : 0; best = Math.max(best, run); }
  return { current: cur, longest: best };
}

// ---------- fetching with rate-limit / failure handling ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CACHE = process.env.STOCK_DEV_CACHE; // dev only: replay responses from disk to avoid burning the unauthenticated rate limit
async function http(url, opts = {}) {
  if (!CACHE) return httpLive(url, opts);
  const p = path.join(CACHE, Buffer.from(url + (opts.body || "")).toString("base64url").slice(-120) + (opts.json === false ? ".bin" : ".json"));
  if (fs.existsSync(p)) { const b = fs.readFileSync(p); return opts.json === false ? new Response(b) : JSON.parse(b); }
  const r = await httpLive(url, opts); fs.mkdirSync(CACHE, { recursive: true });
  if (opts.json === false) { const b = Buffer.from(await r.arrayBuffer()); fs.writeFileSync(p, b); return new Response(b); }
  fs.writeFileSync(p, JSON.stringify(r)); return r;
}
async function httpLive(url, { json = true, body } = {}) {
  const headers = { "user-agent": "stock-dashboard-refresh", accept: json ? "application/vnd.github+json" : "*/*" };
  if (TOKEN && new URL(url).hostname.endsWith("github.com")) headers.authorization = `Bearer ${TOKEN}`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res;
    try { res = await fetch(url, { headers, method: body ? "POST" : "GET", body }); }
    catch (e) { if (attempt === 4) throw new Error(`network error for ${url}: ${e.message}`); await sleep(2000 * attempt); continue; }
    if (res.ok) return json ? res.json() : res;
    const limited = res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") || res.headers.has("retry-after");
    if ((limited || res.status >= 500) && attempt < 4) {
      const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000 - Date.now();
      const wait = Number(res.headers.get("retry-after")) * 1000 || (limited && reset > 0 ? reset + 1000 : 2000 * attempt);
      if (wait > 120000) throw new Error(`rate limited for ${Math.round(wait / 1000)}s on ${url}; giving up`);
      console.warn(`HTTP ${res.status} on ${url}; retrying in ${Math.round(wait / 1000)}s`);
      await sleep(wait); continue;
    }
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
}
const api = (p) => http(`https://api.github.com${p}`);

const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
async function contributionDays() {
  if (TOKEN) { // supported path: GraphQL contribution calendar (public contributions; GITHUB_TOKEN is enough)
    try {
      const q = `query($l:String!){user(login:$l){contributionsCollection{contributionCalendar{weeks{contributionDays{date contributionCount contributionLevel}}}}}}`;
      const j = await http("https://api.github.com/graphql", { body: JSON.stringify({ query: q, variables: { l: LOGIN } }) });
      const weeks = j.data?.user?.contributionsCollection?.contributionCalendar?.weeks;
      if (!weeks) throw new Error(JSON.stringify(j.errors || j).slice(0, 200));
      return weeks.flatMap((w) => w.contributionDays).map((d) => ({ date: d.date, n: d.contributionCount, level: LEVELS[d.contributionLevel] ?? 0 }));
    } catch (e) { console.warn(`GraphQL calendar failed (${e.message}); falling back to the public contributions page`); }
  }
  // fallback: public contributions fragment (unauthenticated, unofficial markup)
  const html = await (await http(`https://github.com/users/${LOGIN}/contributions`, { json: false })).text();
  const tips = Object.fromEntries([...html.matchAll(/<tool-tip[^>]*for="([^"]+)"[^>]*>([^<]*)<\/tool-tip>/g)].map((m) => [m[1], m[2]]));
  return [...html.matchAll(/<td[^>]*data-date="([^"]+)"[^>]*id="([^"]+)"[^>]*data-level="(\d)"/g)]
    .map((m) => ({ date: m[1], level: +m[3], n: +((tips[m[2]] || "").match(/^(\d+) contribution/)?.[1] || 0) }));
}

async function gather() {
  const user = await api(`/users/${LOGIN}`);
  const repos = [];
  for (let page = 1; ; page++) { // public, non-fork, owned repos
    const r = await api(`/users/${LOGIN}/repos?per_page=100&type=owner&sort=pushed&page=${page}`);
    repos.push(...r); if (r.length < 100) break;
  }
  const mine = repos.filter((r) => !r.fork && r.name.toLowerCase() !== LOGIN.toLowerCase());
  const days = (await contributionDays()).sort((a, b) => a.date.localeCompare(b.date));
  if (days.length < 200) throw new Error(`contribution calendar looks incomplete (${days.length} days)`);
  const avatar = Buffer.from(await (await http(`${user.avatar_url}&s=160`, { json: false })).arrayBuffer()).toString("base64");
  const since = new Date(Date.parse(days.at(-1).date) - 30 * 864e5).toISOString();
  const langBytes = {}, commits = {};
  for (const r of mine) {
    const l = await api(`/repos/${LOGIN}/${r.name}/languages`);
    for (const k in l) langBytes[k] = (langBytes[k] || 0) + l[k];
    try { commits[r.name] = (await api(`/repos/${LOGIN}/${r.name}/commits?author=${LOGIN}&since=${since}&per_page=100`)).length; }
    catch (e) { if (!/HTTP 409/.test(e.message)) throw e; commits[r.name] = 0; } // 409 = empty repository
  }
  if (!Object.keys(langBytes).length) throw new Error("no language data returned");
  return { user, repos: mine, days, avatar, langBytes, commits };
}

// ---------- rendering ----------
const W = 840;
const C = { page: "#0f1418", panel: "#0d1117", border: "#21262d", sep: "#1b2229", text: "#eaf0f7", body: "#c9d1d9", mute: "#8b949e", dim: "#6e7681", green: "#3fb950", red: "#f85149", track: "#3d444d" };
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace";
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const svg = (h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" font-family="${SANS}"><rect width="${W}" height="${h}" fill="${C.page}"/>${body}</svg>\n`;
const panel = (y, h, label) => `<rect x="20.5" y="${y}.5" width="${W - 41}" height="${h}" rx="6" fill="${C.panel}" stroke="${C.border}"/><text x="40" y="${y + 28}" font-family="${MONO}" font-size="9.5" letter-spacing="1.4" fill="${C.green}">▲ ${label}</text>`;
const LC = { Python: "#3572A5", JavaScript: "#f1e05a", TypeScript: "#3178c6", C: "#555555", "Jupyter Notebook": "#DA5B0B", Astro: "#ff5a03", Dart: "#00B4AB", GDScript: "#355570", HTML: "#e34c26", CSS: "#563d7c", "C++": "#f34b7d" };
const ABBR = { Python: "Py", JavaScript: "JS", TypeScript: "TS", C: "C", "Jupyter Notebook": "Nb", Astro: "As", Dart: "Da", GDScript: "GD" };
const lcol = (l) => LC[l] || "#6e7681";
const badge = (x, y, s, lang) => `<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="3" fill="${lcol(lang)}"/><text x="${x + s / 2}" y="${y + s * 0.7}" text-anchor="middle" font-family="${SANS}" font-weight="700" font-size="${s * 0.5}" fill="${lang === "JavaScript" ? "#1a1a1a" : "#fff"}">${esc(ABBR[lang] || (lang || "?").slice(0, 2))}</text>`;
const ticker = (name) => name.replace(/[^a-z]/gi, "").slice(0, 5).toUpperCase();

function render(d, stamp) {
  const { user, repos, days, avatar, langBytes, commits } = d;
  const today = days.length - 1, last = days[today].date;
  const candles = buildCandles(days);
  const headline = sumWindow(days, today), base = sumWindow(days, today - 28);
  const chg = base > 0 ? ((headline - base) / base) * 100 : null;
  const langTotal = Object.values(langBytes).reduce((a, b) => a + b, 0);
  const langs = Object.entries(langBytes).sort((a, b) => b[1] - a[1]);
  const stars = repos.reduce((a, r) => a + r.stargazers_count, 0);
  const cutoff = Date.parse(last) - 30 * 864e5;
  const files = {};

  // 1. header + candlestick chart
  {
    const cx0 = 20, cx1 = W - 20, cy0 = 96, cy1 = 386, volH = 52, pad = 14;
    const hi = Math.max(...candles.map((c) => c.h)), lo = Math.min(...candles.map((c) => c.l));
    const top = cy0 + pad, bot = cy1 - volH - 10;
    const Y = (v) => bot - ((v - lo) / Math.max(1, hi - lo)) * (bot - top);
    const slot = (cx1 - cx0 - 2 * pad) / WEEKS, bw = slot * 0.62, maxVol = Math.max(1, ...candles.map((c) => c.vol));
    let g = "";
    for (let i = 1; i < 6; i++) { const y = cy0 + ((cy1 - cy0) / 6) * i; g += `<line x1="${cx0}" x2="${cx1}" y1="${y}" y2="${y}" stroke="#1d2624"/>`; }
    candles.forEach((c, i) => {
      const x = cx0 + pad + slot * i + slot / 2, col = c.c >= c.o ? C.green : C.red, yo = Y(c.o), yc = Y(c.c);
      g += `<line x1="${x}" x2="${x}" y1="${Y(c.h)}" y2="${Y(c.l)}" stroke="${col}" stroke-width="1.4"/><rect x="${x - bw / 2}" y="${Math.min(yo, yc)}" width="${bw}" height="${Math.max(2, Math.abs(yo - yc))}" fill="${col}"/>`;
      const vh = Math.max(c.vol ? 2 : 0, (c.vol / maxVol) * volH);
      g += `<rect x="${x - bw / 2}" y="${cy1 - 22 - vh}" width="${bw}" height="${vh}" fill="#39414a" opacity=".85"/>`;
    });
    let strip = "", x = -38;
    for (const r of repos.slice(0, 12)) {
      const name = r.name.toUpperCase().slice(0, 16), up = (commits[r.name] || 0) > 0, tx = x + 20 + name.length * 6.5 + 8;
      strip += badge(x, 402, 14, r.language) + `<text x="${x + 20}" y="413" font-family="${MONO}" font-size="10.5" font-weight="700" fill="${C.body}">${esc(name)}</text><text x="${tx}" y="413" font-family="${MONO}" font-size="10.5" fill="${C.mute}">★${r.stargazers_count}</text><text x="${tx + 30}" y="413" font-family="${MONO}" font-size="10.5" fill="${up ? C.green : C.dim}">${up ? "▲" : "≡"}</text>`;
      x = tx + 58;
    }
    files["header.svg"] = svg(462, `
<defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#192024"/><stop offset="1" stop-color="#131919"/></linearGradient>
<clipPath id="av"><circle cx="42" cy="52" r="20"/></clipPath><clipPath id="st"><rect x="20" y="394" width="${W - 40}" height="26"/></clipPath></defs>
<image href="data:image/jpeg;base64,${avatar}" x="22" y="32" width="40" height="40" clip-path="url(#av)" preserveAspectRatio="xMidYMid slice"/>
<circle cx="42" cy="52" r="20" fill="none" stroke="${C.track}" stroke-width="1.5"/>
<text x="76" y="52" font-size="25" font-weight="800" fill="${C.text}">$${esc(user.login.replace(/[^a-z]/gi, "").toUpperCase())}</text>
<rect x="226" y="35" width="124" height="22" rx="11" fill="#1a2b31" stroke="#25424a"/>
<text x="288" y="50" text-anchor="middle" font-family="${MONO}" font-size="9.5" letter-spacing="1" fill="#9db4bd">SECTOR · ${esc(langs[0][0].toUpperCase())}</text>
<text x="76" y="76" font-size="12" fill="${C.mute}">${esc(user.name || user.login)} · GitHub · headline = contributions in the last 30 days</text>
<text x="${W - 20}" y="24" text-anchor="end" font-family="${MONO}" font-size="9.5" letter-spacing="1.4" fill="${C.dim}">30D CONTRIBUTIONS</text>
<text x="${W - 20}" y="58" text-anchor="end" font-size="33" font-weight="800" fill="${C.text}">${headline}</text>
<text x="${W - 20}" y="78" text-anchor="end" font-family="${MONO}" font-size="11" fill="${chg === null ? C.mute : chg >= 0 ? C.green : C.red}">${chg === null ? "n/a" : `${chg >= 0 ? "▲" : "▼"} ${Math.abs(chg).toFixed(1)}% · 4 weeks`}</text>
<rect x="${cx0}" y="${cy0}" width="${cx1 - cx0}" height="${cy1 - cy0}" rx="3" fill="url(#cg)"/>${g}
<text x="${cx0 + 6}" y="${cy1 - 6}" font-family="${MONO}" font-size="8.5" fill="${C.dim}">volume = contributions per week · last ${WEEKS} weeks</text>
<text x="${cx1 - 6}" y="${cy1 - 6}" text-anchor="end" font-family="${MONO}" font-size="8.5" fill="${C.dim}">gitskins.com</text>
<line x1="20" x2="${W - 20}" y1="394" y2="394" stroke="${C.sep}"/><line x1="20" x2="${W - 20}" y1="422" y2="422" stroke="${C.sep}"/>
<g clip-path="url(#st)">${strip}</g>
<text x="20" y="446" font-size="11" fill="${C.mute}">Not financial advice: a metaphor for GitHub activity, not a share price.</text>
<text x="${W - 20}" y="446" text-anchor="end" font-family="${MONO}" font-size="9.5" fill="${C.dim}"><!--stamp-->updated ${stamp} UTC<!--/stamp--></text>`);
  }

  // 2. company profile
  files["profile.svg"] = svg(170, panel(0, 150, "COMPANY PROFILE") + `
<defs><clipPath id="pa"><circle cx="738" cy="82" r="38"/></clipPath></defs>
<text x="40" y="68" font-size="21" font-weight="800" fill="${C.text}">${esc(user.name || user.login)}</text>
${DESCRIPTION.map((l, i) => `<text x="40" y="${92 + i * 17}" font-size="12.5" fill="${C.body}">${esc(l)}</text>`).join("")}
<text x="40" y="138" font-family="${MONO}" font-size="10" fill="${C.dim}">${user.followers} followers · ${user.public_repos} repositories · ★ ${stars} stars</text>
<image href="data:image/jpeg;base64,${avatar}" x="700" y="44" width="76" height="76" clip-path="url(#pa)" preserveAspectRatio="xMidYMid slice"/>
<circle cx="738" cy="82" r="38" fill="none" stroke="${C.green}" stroke-width="3"/>`);

  // 3. holdings
  {
    const byName = new Map(repos.map((r) => [r.name, r]));
    const first = PRIORITY.map((n) => byName.get(n)).filter(Boolean);
    const rest = repos.filter((r) => !PRIORITY.includes(r.name));
    const rows = [...first, ...rest].slice(0, MAX_ROWS), RH = 36, y0 = 48;
    let s = "";
    rows.forEach((r, i) => {
      const y = y0 + i * RH, active = Date.parse(r.pushed_at) >= cutoff, nm = r.name.length > 34 ? r.name.slice(0, 33) + "…" : r.name;
      s += `<line x1="40" x2="${W - 40}" y1="${y + RH}" y2="${y + RH}" stroke="${C.sep}"/>
<text x="40" y="${y + 22}" font-family="${MONO}" font-size="11" font-weight="700" fill="${C.text}">${ticker(r.name)}</text>${badge(112, y + 10, 16, r.language)}
<text x="138" y="${y + 22}" font-size="12.5" fill="${C.body}">${esc(nm)}</text>
<text x="548" y="${y + 22}" font-family="${MONO}" font-size="10" fill="${C.dim}">vol ${commits[r.name] ?? 0}</text>
<text x="672" y="${y + 22}" font-family="${MONO}" font-size="10.5" font-weight="700" fill="${C.text}">★ ${r.stargazers_count}</text>
<text x="${W - 40}" y="${y + 22}" text-anchor="end" font-family="${MONO}" font-size="10" fill="${active ? C.green : C.red}">${active ? "▲ active" : "▼ quiet"}</text>`;
    });
    const h = y0 + rows.length * RH + 14;
    files["holdings.svg"] = svg(h + 20, panel(0, h, "HOLDINGS") + s);
  }

  // 4. sector allocation (share of total language bytes)
  {
    let s = "";
    langs.slice(0, 4).forEach(([l, b], i) => {
      const y = 52 + i * 40, pct = (b / langTotal) * 100, bw = 530;
      s += `${badge(40, y, 18, l)}<text x="66" y="${y + 14}" font-size="12.5" font-weight="600" fill="${C.text}">${esc(l)}</text>
<rect x="190" y="${y + 5}" width="${bw}" height="9" rx="4.5" fill="${C.track}"/><rect x="190" y="${y + 5}" width="${Math.max(9, (bw * pct) / 100)}" height="9" rx="4.5" fill="${lcol(l)}"/>
<text x="${W - 40}" y="${y + 14}" text-anchor="end" font-family="${MONO}" font-size="10.5" fill="${C.mute}">${Math.round(pct)}%</text>`;
    });
    files["sector.svg"] = svg(240, panel(0, 218, "SECTOR ALLOCATION") + s);
  }

  // 5. volume / contribution history (last 26 calendar-week columns)
  {
    const cols = []; let cur = [];
    for (const x of days) { if (new Date(x.date).getUTCDay() === 0 && cur.length) { cols.push(cur); cur = []; } cur.push(x); }
    cols.push(cur);
    const g26 = cols.slice(-WEEKS), LV = ["#1c2325", "#0e4429", "#006d32", "#26a641", "#39d353"];
    let cells = "";
    g26.forEach((col, ci) => col.forEach((x) => { cells += `<rect x="${40 + ci * 16}" y="${50 + new Date(x.date).getUTCDay() * 16}" width="13" height="13" rx="2.5" fill="${LV[x.level]}"/>`; }));
    const st = streaks(days), total = g26.flat().reduce((a, x) => a + x.n, 0);
    const stat = (y, label, val) => `<text x="540" y="${y}" font-family="${MONO}" font-size="9" letter-spacing="1" fill="${C.dim}">${label}</text><text x="540" y="${y + 28}" font-size="24" font-weight="800" fill="${C.text}">${val}</text>`;
    const dd = (n) => `${n} day${n === 1 ? "" : "s"}`;
    files["volume.svg"] = svg(210, panel(0, 190, `VOLUME · ${WEEKS} WEEKS`) + cells + stat(48, "UP DAYS IN A ROW", dd(st.current)) + stat(96, "LONGEST RUN · 12 MONTHS", dd(st.longest)) + stat(144, "CONTRIBUTIONS · 26 WEEKS", total));
  }

  // 6. contact
  {
    const row = (y, k, v) => `<text x="40" y="${y}" font-family="${MONO}" font-size="10" letter-spacing="1" fill="${C.dim}">${k}</text><text x="140" y="${y}" font-family="${MONO}" font-size="12" fill="${C.body}">${v}</text><line x1="40" x2="${W - 40}" y1="${y + 12}" y2="${y + 12}" stroke="${C.sep}"/>`;
    files["footer.svg"] = svg(164, panel(0, 142, "CONTACT") + row(60, "GITHUB", "github.com/utkarsh-2006") + row(90, "LINKEDIN", "linkedin.com/in/utkarsh-sai-sidhardh-k") + row(120, "EMAIL", "utkarshsaisidhardh@gmail.com"));
  }
  return { files, summary: { headline, base, chg, last, langs: langs.slice(0, 4).map(([l, b]) => [l, +((b / langTotal) * 100).toFixed(2)]), streaks: streaks(days), followers: user.followers, repos: user.public_repos, stars } };
}

/** Write only SVGs whose content changed; a differing timestamp alone does not count as a change. */
export function writeIfChanged(files, dir = OUT) {
  fs.mkdirSync(dir, { recursive: true });
  const changed = [];
  for (const [name, content] of Object.entries(files)) {
    const p = path.join(dir, name);
    const old = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
    if (old !== null && old.replace(STAMP_RE, "") === content.replace(STAMP_RE, "")) continue;
    fs.writeFileSync(p, content); changed.push(name);
  }
  return changed;
}

async function main() {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const { files, summary } = render(await gather(), stamp);
  console.log("summary", JSON.stringify(summary));
  const changed = writeIfChanged(files);
  console.log(changed.length ? `updated: ${changed.join(", ")}` : "no data changes; SVGs untouched");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`refresh failed, existing SVGs kept: ${e.message}`); process.exitCode = 1; });
}
