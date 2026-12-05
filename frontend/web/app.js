/* BBCF Replay Database website: one page, hash routes, data from /api/v2 on this server.
   Routes: #/ overview, #/replays?..., #/players?..., #/player/<steamid>?character=c, #/leaderboards?... */
"use strict";

// ---------------------------------------------------------------------------------------------
// Data about the game
const CHARS = ["Ragna", "Jin", "Noel", "Rachel", "Taokaka", "Tager", "Litchi", "Arakune", "Bang", "Carl",
  "Hakumen", "Nu", "Tsubaki", "Hazama", "Mu", "Makoto", "Valkenhayn", "Platinum", "Relius", "Izayoi",
  "Amane", "Bullet", "Azrael", "Kagura", "Kokonoe", "Terumi", "Celica", "Lambda", "Hibiki", "Nine",
  "Naoto", "Izanami", "Susanoo", "Es", "Mai", "Jubei"];
// one colour per character, roughly their palette in the game
const CHAR_COLOURS = ["#b3262e", "#2f6fd1", "#3b5bb5", "#7b3fa0", "#d09a2a", "#a3472d", "#2f8f73", "#6b6f3a", "#b5652a", "#7a5a3a",
  "#8a8f99", "#5f6f86", "#c0453f", "#2f7a46", "#4d74c7", "#c26b2f", "#6a4f8a", "#d55a9a", "#3f4a8a", "#9a3b6a",
  "#3a8f8a", "#c4532b", "#2f3f6f", "#8a2f3f", "#c45a5a", "#2f8a3f", "#4f8fd0", "#6f7a8a", "#4a5f7a", "#8a3fb5",
  "#2f5fa0", "#6a3f8a", "#d0b03a", "#9a6f3a", "#d07a9a", "#8a6a3a"];
const charName = c => CHARS[c] || ("#" + c);
// unique short labels for the chips (Ragna/Rachel, Hakumen/Hazama, Izayoi/Izanami, Taokaka/Tager would collide)
const SHORT = ["Rg", "Jn", "Nl", "Rc", "Tk", "Tg", "Lt", "Ar", "Bg", "Cl", "Hk", "Nu", "Ts", "Hz", "Mu", "Mk", "Vk", "Pt", "Rl", "Iy",
  "Am", "Bu", "Az", "Kg", "Ko", "Te", "Ce", "La", "Hi", "Ni", "Na", "Iz", "Su", "Es", "Mai", "Jb"];
const initials = c => SHORT[c] || String(c);
const RANK_NAMES = { 36: "Leader", 37: "Hero", 38: "Kisshin", 39: "Hades", 40: "Ruler" };
const rankName = l => l == null ? "" : (RANK_NAMES[l] || ("LV" + l));

// ---------------------------------------------------------------------------------------------
// Helpers
const $ = sel => document.querySelector(sel);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch]));
const fmt = n => n == null ? "-" : Number(n).toLocaleString();
const pct = (w, g) => g ? Math.round(1000 * w / g) / 10 : null;
const cache = new Map();

async function api(path, { fresh = false } = {}) {
  if (!fresh && cache.has(path)) return cache.get(path);
  const p = fetch(path).then(async r => {
    if (!r.ok) throw new Error(r.status + " " + (await r.text()).replace(/<[^>]+>/g, " ").trim().slice(0, 200));
    return r.json();
  });
  cache.set(path, p);
  p.catch(() => cache.delete(path));
  return p;
}

function qs(obj) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== "" && v != null) u.set(k, v);
  const s = u.toString();
  return s ? "?" + s : "";
}

function route() {
  const h = location.hash.replace(/^#/, "") || "/";
  const [path, query] = h.split("?");
  return { parts: path.split("/").filter(Boolean), params: Object.fromEntries(new URLSearchParams(query || "")) };
}
const go = (path, params) => { location.hash = "#" + path + qs(params || {}); };

const chip = (c, small) => `<span class="chip${small ? " sm" : ""}" style="background:${CHAR_COLOURS[c] || "#555"}" title="${esc(charName(c))}">${esc(initials(c))}</span>`;
const charLabel = c => `<span class="char">${chip(c, true)}${esc(charName(c))}</span>`;
function rankBadge(l) {
  if (l == null) return "";
  const cls = l >= 40 ? "r40" : l >= 38 ? "r38" : l >= 36 ? "r36" : l >= 30 ? "r30" : "";
  return `<span class="rank ${cls}">${esc(rankName(l))}</span>`;
}
function wrBar(w, g) {
  const p = pct(w, g);
  if (p == null) return '<span class="muted">-</span>';
  return `<span class="wr"><span class="bar ${p >= 50 ? "good" : "bad"}"><i style="width:${p}%"></i></span><b>${p}%</b></span>`;
}
const charOptions = (sel, any = "Any character") =>
  `<option value="">${esc(any)}</option>` + CHARS.map((n, i) => ({ n, i })).sort((a, b) => a.n.localeCompare(b.n))
    .map(({ n, i }) => `<option value="${i}"${String(sel) === String(i) ? " selected" : ""}>${esc(n)}</option>`).join("");

// ---------------------------------------------------------------------------------------------
// Match times. A replay stores the match time as the recorder's own clock (no time zone), the
// server stores when it was uploaded (UTC). Almost every replay is uploaded right after its
// match, so the difference is the recorder's time zone: rounded to 15 minutes it puts the match
// back in UTC, shown here in the viewer's own time zone. A replay uploaded much later keeps the
// recorder's clock and says so.
function parseNaive(s) {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s);
  if (m) return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  const t = Date.parse(s);   // "Sat, 05 Dec 2026 13:23:37 GMT" (old routes)
  return isNaN(t) ? null : t;
}
function matchTime(r) {
  const local = parseNaive(r.datetime_), up = parseNaive(r.upload_datetime_);
  if (local == null) return { text: "?", sub: "", title: "" };
  const diffMin = up == null ? null : (local - up) / 60000;
  let when, approx = false, tz = null;
  if (diffMin != null && diffMin <= 14 * 60 + 15 && diffMin >= -(12 * 60 + 15) - 60 * 24 * 0) {
    tz = Math.round(diffMin / 15) * 15;          // the recorder's UTC offset, in minutes
    when = new Date(local - tz * 60000);
  } else {
    when = new Date(local);                       // uploaded long after: recorder's clock, as is
    approx = true;
  }
  const d = approx
    ? new Date(when.getTime()).toLocaleDateString(undefined, { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" })
    : when.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  const t = approx
    ? when.toLocaleTimeString(undefined, { timeZone: "UTC", hour: "2-digit", minute: "2-digit" })
    : when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const tzText = tz == null ? "" : "UTC" + (tz >= 0 ? "+" : "-") + Math.floor(Math.abs(tz) / 60) + (Math.abs(tz) % 60 ? ":" + String(Math.abs(tz) % 60).padStart(2, "0") : "");
  const title = approx
    ? "Uploaded long after the match: this is the time on the recorder's own clock"
    : "Your time. The recorder's clock said " + (r.datetime_ || "").slice(0, 16) + " (" + tzText + ")";
  return { text: d, sub: t + (approx ? " (their clock)" : ""), title };
}

const isOffline = r => String(r.p1_steamid64) === "0" && String(r.p2_steamid64) === "0";

// ---------------------------------------------------------------------------------------------
// Opening a replay in the game: the mod registers bbcfim:// for the current Windows user; the
// browser asks "Open BlazBlue Centralfiction?" and the mod downloads the replay and plays it.
const playUrl = f => "bbcfim://replay/" + encodeURIComponent(f);
const downloadUrl = f => "/download/" + encodeURIComponent(f);

function openReplay(f, label) {
  const m = $("#modal");
  m.innerHTML = `<div class="box" role="dialog" aria-modal="true">
    <h2>Watch in the game</h2>
    <p class="soft">${esc(label)}</p>
    <p>Your browser will ask to open <b>BlazBlue Centralfiction</b>. The game (with the BBCF Improvement Mod)
    downloads the replay and plays it in the replay theater. If the game is closed, Steam starts it first.</p>
    <p class="muted">Nothing happens? The link needs a mod version that has replay links. You can still download the file
    and put it in the game's replay folder.</p>
    <div class="acts">
      <a class="btn" href="${downloadUrl(f)}" download>Download the file</a>
      <button class="btn" data-close>Cancel</button>
      <a class="btn primary" href="${playUrl(f)}" data-close>Open in BlazBlue</a>
    </div></div>`;
  m.hidden = false;
}
document.addEventListener("click", e => {
  const close = e.target.closest("[data-close]");
  if (close || e.target === $("#modal")) {
    if (close && close.tagName === "A") setTimeout(() => { $("#modal").hidden = true; }, 50);
    else $("#modal").hidden = true;
  }
});
document.addEventListener("keydown", e => { if (e.key === "Escape") $("#modal").hidden = true; });

// ---------------------------------------------------------------------------------------------
// Pages
const view = () => $("#view");
const loading = () => { view().innerHTML = '<div class="loading">Loading...</div>'; };
const fail = e => { view().innerHTML = `<div class="error">Could not load this page: ${esc(e.message || e)}</div>`; };

// ---- Overview ----
async function pageOverview() {
  loading();
  const o = await api("/api/v2/stats/overview");
  const days = o.uploads_per_day || [];
  const maxDay = Math.max(1, ...days.map(d => d[1]));
  const chars = (o.characters || []).slice().sort((a, b) => b.games - a.games);
  const maxGames = Math.max(1, ...chars.map(c => c.games));
  const ranks = (o.players_by_rank || []).filter(r => r[0] >= 1);
  const maxRank = Math.max(1, ...ranks.map(r => r[1]));
  view().innerHTML = `
    <h1>Every uploaded match</h1>
    <p class="sub">Replays uploaded by players of the BBCF Improvement Mod. Click a player to see their characters, matchups and replays.</p>
    <div class="tiles">
      <a class="tile" href="#/replays"><div class="num">${fmt(o.replays)}</div><div class="lbl">Replays</div><div class="hint">Every match uploaded so far</div></a>
      <a class="tile" href="#/players"><div class="num">${fmt(o.players)}</div><div class="lbl">Players</div><div class="hint">${fmt(o.ranked_players)} of them above LV1</div></a>
      <a class="tile" href="#/replays?sort=uploaded"><div class="num">${fmt(o.uploads_30d)}</div><div class="lbl">Last 30 days</div><div class="hint">${fmt(o.uploads_7d)} this week, ${fmt(o.uploads_1d)} today</div></a>
      <a class="tile" href="#/leaderboards"><div class="num">${chars.length ? esc(charName(chars[0].character)) : "-"}</div><div class="lbl">Most played</div><div class="hint">${chars.length ? fmt(chars[0].games) + " games" : ""}</div></a>
    </div>
    <div class="row-flex" style="margin-top:16px">
      <div class="panel grow">
        <h2>Uploads per day</h2>
        <div class="cols">${days.map(d => `<i style="height:${Math.max(1, 100 * d[1] / maxDay)}%" title="${esc(d[0])}: ${fmt(d[1])}"></i>`).join("")}</div>
        <div class="cols-axis"><span>${esc(days.length ? days[0][0] : "")}</span><span>${esc(days.length ? days[days.length - 1][0] : "")}</span></div>
      </div>
      <div class="panel grow">
        <h2>Players by rank</h2>
        <div class="cols">${ranks.map(r => `<i style="height:${Math.max(1, 100 * r[1] / maxRank)}%" title="${esc(rankName(r[0]))}: ${fmt(r[1])} players"></i>`).join("")}</div>
        <div class="cols-axis"><span>LV1</span><span>Ruler</span></div>
      </div>
    </div>
    <h2>Characters</h2>
    <div class="chars">${chars.map(c => `
      <a class="charcard" href="#/leaderboards?character=${c.character}">
        ${chip(c.character)}
        <span class="meta"><b>${esc(charName(c.character))}</b><span>${fmt(c.games)} games · ${fmt(c.players)} players</span>
          <span class="bar" style="margin-top:6px"><i style="width:${100 * c.games / maxGames}%"></i></span></span>
        <span class="soft" title="win rate">${pct(c.wins, c.games)}%</span>
      </a>`).join("")}</div>
    <h2>Matchups</h2>
    <p class="sub">Win rate of the row character against the column character (ranked and unranked). Hover for the numbers.</p>
    <div class="panel heat">${heatmap(o.matchups || [])}</div>
    ${o.most_replays && o.most_replays.length ? `<h2>Most replays</h2>
      <table class="table"><thead><tr><th>Player</th><th class="r">Replays</th></tr></thead><tbody>
      ${o.most_replays.map(p => `<tr class="click" data-go="#/player/${esc(p.steamid64)}"><td>${esc(p.name)}</td><td class="num">${fmt(p.replays)}</td></tr>`).join("")}
      </tbody></table>` : ""}`;
}

function heatmap(rows) {
  const games = {}, wins = {};
  for (const [a, b, g, w] of rows) { games[a + "_" + b] = g; wins[a + "_" + b] = w; }
  const order = CHARS.map((n, i) => ({ n, i })).sort((x, y) => x.n.localeCompare(y.n)).map(x => x.i);
  const cell = (a, b) => {
    const g = games[a + "_" + b] || 0;
    if (a === b || g < 50) return `<td title="${esc(charName(a))} vs ${esc(charName(b))}: ${fmt(g)} games" style="background:var(--track)"></td>`;
    const p = wins[a + "_" + b] / g;
    const d = Math.max(-1, Math.min(1, (p - .5) / .15));   // +-15 points = full colour
    const col = d >= 0 ? `rgba(92,209,133,${(.15 + .75 * d).toFixed(2)})` : `rgba(242,115,102,${(.15 - .75 * d).toFixed(2)})`;
    return `<td style="background:${col}" title="${esc(charName(a))} vs ${esc(charName(b))}: ${(100 * p).toFixed(1)}% over ${fmt(g)} games">${Math.round(100 * p)}</td>`;
  };
  return `<table><thead><tr><th></th>${order.map(b => `<th class="colh">${esc(charName(b))}</th>`).join("")}</tr></thead><tbody>
    ${order.map(a => `<tr><th class="rowh">${esc(charName(a))}</th>${order.map(b => cell(a, b)).join("")}</tr>`).join("")}</tbody></table>`;
}

// ---- Replays ----
const REPLAY_FIELDS = ["name", "player", "character", "opponent_name", "opponent_character", "result", "min_level", "sort"];
async function pageReplays(params) {
  const f = {};
  for (const k of REPLAY_FIELDS) f[k] = params[k] || "";
  view().innerHTML = `
    <h1>Replays</h1>
    <p class="sub">Search by player, character and opponent. <b>Watch</b> opens it in the game.</p>
    <form class="filters" id="rf">
      <label>Player<input type="search" name="name" value="${esc(f.name)}" placeholder="Any name they used"></label>
      <label>Playing<select name="character">${charOptions(f.character)}</select></label>
      <label>Opponent<input type="search" name="opponent_name" value="${esc(f.opponent_name)}" placeholder="Any opponent"></label>
      <label>Opponent playing<select name="opponent_character">${charOptions(f.opponent_character)}</select></label>
      <label>Result<select name="result">
        <option value="">Any</option><option value="win"${f.result === "win" ? " selected" : ""}>Player won</option><option value="loss"${f.result === "loss" ? " selected" : ""}>Player lost</option></select></label>
      <label>At least<select name="min_level"><option value="">Any rank</option>
        ${[10, 20, 30, 36, 37, 38, 39, 40].map(l => `<option value="${l}"${String(f.min_level) === String(l) ? " selected" : ""}>${esc(rankName(l))}</option>`).join("")}</select></label>
      <label>Order<select name="sort">
        <option value="newest">Newest match</option><option value="uploaded"${f.sort === "uploaded" ? " selected" : ""}>Newest upload</option><option value="oldest"${f.sort === "oldest" ? " selected" : ""}>Oldest match</option></select></label>
      ${f.player ? `<input type="hidden" name="player" value="${esc(f.player)}">` : ""}
      <button class="btn primary" type="submit">Search</button>
      ${Object.values(f).some(Boolean) ? '<a class="btn" href="#/replays">Clear</a>' : ""}
    </form>
    ${f.player ? `<p class="soft">Only the replays of <a href="#/player/${esc(f.player)}" id="pname">this player</a>. <a href="#/replays${qs({ ...f, player: "" })}">Show everyone's</a></p>` : ""}
    <div id="rcount" class="muted"></div>
    <table class="table replays"><thead><tr><th>Played</th><th>Match</th><th></th></tr></thead><tbody id="rrows"></tbody></table>
    <div class="more" id="rmore"></div>`;
  $("#rf").addEventListener("submit", e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target).entries());
    go("/replays", fd);
  });
  if (f.player) api("/api/v2/players/" + encodeURIComponent(f.player)).then(p => { const a = $("#pname"); if (a) a.textContent = p.name; }).catch(() => {});

  const query = { limit: 50, count: 1 };
  if (f.player) query.player = f.player;
  if (f.name && !f.player) query.name = f.name;
  if (f.character !== "") query.character = f.character;
  if (f.opponent_name) query.opponent_name = f.opponent_name;
  if (f.opponent_character !== "") query.opponent_character = f.opponent_character;
  if (f.result && (f.name || f.player)) query.result = f.result;
  if (f.min_level) query.min_level = f.min_level;
  if (f.sort) query.sort = f.sort;
  let cursor = null;
  const more = async () => {
    const q = { ...query };
    if (cursor) { q.cursor = cursor; delete q.count; }
    $("#rmore").innerHTML = '<span class="muted">Loading...</span>';
    try {
      const d = await api("/api/v2/replays" + qs(q));
      if (d.count != null) $("#rcount").textContent = d.count_capped ? `More than ${fmt(d.count)} matches` : `${fmt(d.count)} matches`;
      $("#rrows").insertAdjacentHTML("beforeend", d.replays.map(replayRow).join(""));
      if (!d.replays.length && !cursor) $("#rrows").innerHTML = '<tr><td colspan="3" class="empty">No replay matches this search.</td></tr>';
      cursor = d.next_cursor;
      $("#rmore").innerHTML = cursor ? '<button class="btn" id="morebtn">Show more</button>' : "";
      if (cursor) $("#morebtn").onclick = more;
    } catch (e) { $("#rmore").innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  };
  more();
}

function sideHtml(r, s) {
  const id = r["p" + s + "_steamid64"], name = r["p" + s] || "", c = r["p" + s + "_toon"], lv = r["p" + s + "_level"];
  const won = String(r.winner) === String(s - 1);
  const who = String(id) === "0" ? `<span class="muted">${name ? esc(name) : "Local player"}</span>`
    : `<a href="#/player/${esc(id)}">${esc(name || id)}</a>`;
  return `<div class="side p${s}${won ? " won" : ""}">${chip(c)}<span class="who"><span class="name">${who}</span>
    <span class="soft">${esc(charName(c))}</span> ${rankBadge(lv)}</span></div>`;
}
function replayRow(r) {
  const t = matchTime(r);
  const label = `${r.p1 || "P1"} (${charName(r.p1_toon)}) vs ${r.p2 || "P2"} (${charName(r.p2_toon)})`;
  return `<tr>
    <td class="when" title="${esc(t.title)}"><div class="d">${esc(t.text)}</div><div class="t">${esc(t.sub)}</div></td>
    <td><div class="vs">${sideHtml(r, 1)}<span class="vsmark">VS${isOffline(r) ? ' <span class="tag offline" title="An offline match: the game stores no players for it">Offline</span>' : ""}</span>${sideHtml(r, 2)}</div></td>
    <td><div class="acts">
      <button class="btn small primary" data-play="${esc(r.filename)}" data-label="${esc(label)}" title="Open in BlazBlue">
        <svg viewBox="0 0 24 24"><path d="M7 5v14l12-7z"/></svg>Watch</button>
      <a class="btn small" href="${downloadUrl(r.filename)}" download title="Download the replay file">
        <svg viewBox="0 0 24 24"><path d="M11 4h2v9l3.5-3.5 1.4 1.4L12 16.8 6.1 10.9l1.4-1.4L11 13z M5 18h14v2H5z"/></svg></a>
    </div></td></tr>`;
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-play]");
  if (b) openReplay(b.dataset.play, b.dataset.label);
  const row = e.target.closest("[data-go]");
  if (row && !e.target.closest("a,button")) location.hash = row.dataset.go;
});

// ---- Players ----
async function pagePlayers(params) {
  const q = params.q || "", sort = params.sort || "games", plays = params.plays || "", page = +(params.page || 0);
  const per = 50;
  view().innerHTML = `
    <h1>Players</h1>
    <p class="sub">Everyone with an uploaded replay. Search a name (any name they ever used) or a Steam ID.</p>
    <form class="filters" id="pf">
      <label>Name or Steam ID<input type="search" name="q" value="${esc(q)}" placeholder="Anyone"></label>
      <label>Plays<select name="plays">${charOptions(plays)}</select></label>
      <label>Order<select name="sort">
        ${[["games", "Most games"], ["win_rate", "Best win rate"], ["rank", "Highest rank"], ["recent", "Played lately"], ["uploads", "Most uploads"]]
          .map(([v, t]) => `<option value="${v}"${sort === v ? " selected" : ""}>${t}</option>`).join("")}</select></label>
      <button class="btn primary" type="submit">Search</button>
    </form>
    <div id="pcount" class="muted"></div>
    <table class="table"><thead><tr><th>Player</th><th>Characters</th><th class="r">Games</th><th>Win rate</th><th>Best rank</th><th>Last played</th></tr></thead>
    <tbody id="prows"><tr><td colspan="6" class="loading">Loading...</td></tr></tbody></table>
    <div class="more" id="ppages"></div>`;
  $("#pf").addEventListener("submit", e => { e.preventDefault(); go("/players", Object.fromEntries(new FormData(e.target).entries())); });
  const steam = /^\d{17}$/.test(q.trim()) ? q.trim() : "";
  const query = { limit: per, offset: page * per, sort };
  if (steam) query.steam = steam; else if (q) query.q = q;
  if (plays !== "") query.plays = plays;
  try {
    const d = await api("/api/v2/directory" + qs(query));
    $("#pcount").textContent = `${fmt(d.total)} players`;
    $("#prows").innerHTML = d.players.length ? d.players.map(p => {
      const cs = `<span class="chips">${(p.characters || []).slice(0, 5).map(c => chip(c[0], true)).join("")}</span>`;
      return `<tr class="click" data-go="#/player/${esc(p.steamid64)}">
        <td><b>${esc(p.name)}</b>${p.names && p.names.length > 1 ? `<div class="muted" style="font-size:12px">also ${esc(p.names.filter(n => n !== p.name).slice(0, 3).join(", "))}</div>` : ""}</td>
        <td><span class="chips">${cs}${p.n_chars > 5 ? `<span class="muted">+${p.n_chars - 5}</span>` : ""}</span></td>
        <td class="num">${fmt(p.games)}</td><td style="min-width:160px">${wrBar(p.wins, p.games)}</td>
        <td>${rankBadge(p.max_level)}</td><td class="soft">${esc((p.last_played || "").slice(0, 10))}</td></tr>`;
    }).join("") : '<tr><td colspan="6" class="empty">Nobody matches that.</td></tr>';
    const pages = Math.ceil(d.total / per);
    $("#ppages").innerHTML = pages > 1 ? `
      ${page > 0 ? `<a class="btn" href="#/players${qs({ q, sort, plays, page: page - 1 })}">Previous</a>` : ""}
      <span class="muted" style="padding:7px 12px">Page ${page + 1} of ${fmt(pages)}</span>
      ${page + 1 < pages ? `<a class="btn" href="#/players${qs({ q, sort, plays, page: page + 1 })}">Next</a>` : ""}` : "";
  } catch (e) { $("#prows").innerHTML = `<tr><td colspan="6"><div class="error">${esc(e.message)}</div></td></tr>`; }
}

// ---- One player ----
async function pagePlayer(id, params) {
  loading();
  const p = await api("/api/v2/players/" + encodeURIComponent(id));
  const chars = (p.characters || []).slice().sort((a, b) => b.replays - a.replays);
  const sel = params.character !== undefined ? +params.character : (chars[0] ? chars[0].character : 0);
  view().innerHTML = `
    <div class="profile-head">
      <div class="avatar">${esc((p.name || "?").trim().charAt(0).toUpperCase())}</div>
      <div>
        <h1>${esc(p.name)}</h1>
        <div class="soft">${fmt(p.replays)} replays · ${fmt(p.uploads)} uploaded by them · last played ${esc((p.last_played || "").slice(0, 10))}
          · <a href="https://steamcommunity.com/profiles/${esc(p.steamid64)}" rel="noopener" target="_blank">Steam profile</a></div>
        ${p.names && p.names.length > 1 ? `<div class="names">Also played as: ${esc(p.names.filter(n => n !== p.name).join(", "))}</div>` : ""}
      </div>
      <a class="btn primary" style="margin-left:auto" href="#/replays${qs({ player: p.steamid64 })}">Their replays</a>
    </div>
    <h2>Characters</h2>
    <div class="chars">${chars.map(c => `
      <a class="charcard" href="#/player/${esc(p.steamid64)}?character=${c.character}" style="${c.character === sel ? "outline:2px solid var(--accent)" : ""}">
        ${chip(c.character)}
        <span class="meta"><b>${esc(charName(c.character))}</b><span>${fmt(c.replays)} games · ${pct(c.wins, c.replays)}% won</span>
          <span style="display:block;margin-top:4px">${rankBadge(c.max_level)}</span></span>
      </a>`).join("")}</div>
    <h2>${esc(charName(sel))}: matchups</h2>
    <div class="row-flex"><div class="grow"><table class="table"><thead><tr><th>Against</th><th class="r">Games</th><th>Win rate</th><th class="r">Ranked</th><th>Ranked win rate</th><th></th></tr></thead>
      <tbody id="mrows"><tr><td colspan="6" class="loading">Loading...</td></tr></tbody></table></div></div>`;
  try {
    const m = await api(`/api/v2/players/${encodeURIComponent(id)}/matchups?character=${sel}`);
    const rows = (m.matchups || []).filter(r => r.games > 0).sort((a, b) => b.games - a.games);
    $("#mrows").innerHTML = rows.length ? rows.map(r => `<tr>
      <td>${charLabel(r.opp_toon)}</td><td class="num">${fmt(r.games)}</td><td style="min-width:150px">${wrBar(r.wins, r.games)}</td>
      <td class="num">${fmt(r.ranked_games)}</td><td style="min-width:150px">${wrBar(r.ranked_wins, r.ranked_games)}</td>
      <td class="r"><a class="btn small" href="#/replays${qs({ player: id, character: sel, opponent_character: r.opp_toon })}">Replays</a></td></tr>`).join("")
      : '<tr><td colspan="6" class="empty">No games on this character.</td></tr>';
  } catch (e) { $("#mrows").innerHTML = `<tr><td colspan="6"><div class="error">${esc(e.message)}</div></td></tr>`; }
}

// ---- Leaderboards ----
async function pageLeaderboards(params) {
  const character = params.character !== undefined ? params.character : "0";
  const opponent = params.opponent || "", sort = params.sort || "win_rate", games = params.games || "ranked";
  view().innerHTML = `
    <h1>Leaderboards</h1>
    <p class="sub">The best players of a character, overall or against one character. Win rates are adjusted for how many games they played, so a short lucky streak does not top the list.</p>
    <form class="filters" id="lf">
      <label>Character<select name="character">${charOptions(character, "Pick one").replace('<option value="">Pick one</option>', "")}</select></label>
      <label>Against<select name="opponent">${charOptions(opponent, "Everyone")}</select></label>
      <label>Order<select name="sort">${[["win_rate", "Win rate"], ["games", "Games"], ["rank", "Rank"]].map(([v, t]) => `<option value="${v}"${sort === v ? " selected" : ""}>${t}</option>`).join("")}</select></label>
      <label>Games<select name="games"><option value="ranked">Ranked only</option><option value="all"${games === "all" ? " selected" : ""}>All games</option></select></label>
      <button class="btn primary" type="submit">Show</button>
    </form>
    <table class="table"><thead><tr><th>#</th><th>Player</th><th class="r">Games</th><th>Win rate</th><th>Rank</th><th>Last played</th></tr></thead>
    <tbody id="lrows"><tr><td colspan="6" class="loading">Loading...</td></tr></tbody></table>`;
  $("#lf").addEventListener("submit", e => { e.preventDefault(); go("/leaderboards", Object.fromEntries(new FormData(e.target).entries())); });
  $("#lf").addEventListener("change", e => { e.currentTarget.requestSubmit(); });
  const q = { character, sort, games, limit: 100 };
  if (opponent !== "") q.opponent = opponent;
  try {
    const d = await api("/api/v2/leaderboard" + qs(q));
    $("#lrows").innerHTML = d.players.length ? d.players.map((p, i) => `<tr class="click" data-go="#/player/${esc(p.steamid64)}?character=${esc(character)}">
      <td class="soft">${i + 1}</td><td><b>${esc(p.name)}</b></td><td class="num">${fmt(p.games)}</td>
      <td style="min-width:160px">${wrBar(p.wins, p.games)}</td><td>${rankBadge(p.max_level)}</td><td class="soft">${esc((p.last_played || "").slice(0, 10))}</td></tr>`).join("")
      : `<tr><td colspan="6" class="empty">Nobody has ${esc(d.min_games)}+ games here yet.</td></tr>`;
  } catch (e) { $("#lrows").innerHTML = `<tr><td colspan="6"><div class="error">${esc(e.message)}</div></td></tr>`; }
}

// ---------------------------------------------------------------------------------------------
// Router
async function render() {
  const { parts, params } = route();
  const tab = parts[0] === "player" ? "players" : (parts[0] || "overview");
  document.querySelectorAll("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === tab));
  $("#modal").hidden = true;
  window.scrollTo(0, 0);
  try {
    if (!parts.length) await pageOverview();
    else if (parts[0] === "replays") await pageReplays(params);
    else if (parts[0] === "players") await pagePlayers(params);
    else if (parts[0] === "player" && parts[1]) await pagePlayer(parts[1], params);
    else if (parts[0] === "leaderboards") await pageLeaderboards(params);
    else view().innerHTML = '<div class="empty">Nothing here. <a href="#/">Back to the overview</a></div>';
  } catch (e) { fail(e); }
}
window.addEventListener("hashchange", render);
$("#quick").addEventListener("submit", e => {
  e.preventDefault();
  const q = $("#quickq").value.trim();
  if (/^\d{17}$/.test(q)) go("/player/" + q);
  else go("/players", { q });
});
render();
