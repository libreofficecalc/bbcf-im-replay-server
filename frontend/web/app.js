/* BBCF Replay Database website: the mod's replay database window (ReplayStatsView.cpp,
   ReplayBrowserWindow.cpp) as a web page. Data from /api/v2 on this server.
   Routes: #/ overview, #/players?..., #/player/<steamid>?character=c, #/replays?... */
"use strict";

// ---------------------------------------------------------------------------------------------
// The game
const CHARS = ["Ragna", "Jin", "Noel", "Rachel", "Taokaka", "Tager", "Litchi", "Arakune", "Bang", "Carl",
  "Hakumen", "Nu", "Tsubaki", "Hazama", "Mu", "Makoto", "Valkenhayn", "Platinum", "Relius", "Izayoi",
  "Amane", "Bullet", "Azrael", "Kagura", "Kokonoe", "Terumi", "Celica", "Lambda", "Hibiki", "Nine",
  "Naoto", "Izanami", "Susanoo", "Es", "Mai", "Jubei"];
const NC = CHARS.length;
const charName = c => CHARS[c] || "?";
const RANK_NAMES = { 36: "Leader", 37: "Hero", 38: "Kisshin", 39: "Hades", 40: "Ruler" };
const rankName = r => r > 0 ? (RANK_NAMES[r] || "LV" + r) : "Unranked";
// RankedProgressWindow GetVisibleRankColor
const rankRgb = r => !(r > 0) ? [115, 128, 148] : r <= 19 ? [131, 214, 3] : r <= 29 ? [0, 255, 253] : r <= 35 ? [248, 69, 0] : [254, 238, 0];
const rankColour = r => `rgb(${rankRgb(r).join(",")})`;

// ---------------------------------------------------------------------------------------------
// Formats (ReplayStatsView Num / Short / Percent / Ago / Day)
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch]));
const Num = n => n == null ? "-" : Math.round(n).toLocaleString("en-US");
const Short = n => n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e4 ? (n / 1e3).toFixed(1) + "K" : Num(n);
const Percent = r => (100 * r).toFixed(0) + "%";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function parseUtc(s) {   // "YYYY-MM-DD hh:mm:ss" (UTC) -> ms
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?/.exec(s || "");
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : null;
}
function Ago(s) {
  const t = parseUtc(s);
  if (t == null) return "-";
  const h = (Date.now() - t) / 3600e3, d = h / 24;
  if (h < 1) return "just now";
  if (h < 24) return Math.floor(h) + " h ago";
  if (d < 2) return "yesterday";
  if (d < 45) return Math.floor(d) + " days ago";
  if (d < 700) return Math.floor(d / 30) + " months ago";
  return Math.floor(d / 365) + " years ago";
}
const Day = s => { const t = parseUtc(s); if (t == null) return "-"; const d = new Date(t); return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] + " " + d.getUTCFullYear(); };
const MonthLabel = ym => { const [y, m] = ym.split("-"); return MONTHS[+m - 1] + " " + y.slice(2); };

// DbTheme::RateColour: 35% and below fully bad, 65% and above fully good, soft text at 50%
function rateColour(rate) {
  const bad = [242, 115, 102], soft = (window.BBTheme && window.BBTheme.soft) || [168, 181, 201], good = [92, 209, 133];   // soft follows the look (themes.js)
  const t = Math.max(0, Math.min(1, (rate - 0.35) / 0.30));
  const [a, b, k] = t < 0.5 ? [bad, soft, t * 2] : [soft, good, (t - 0.5) * 2];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * k)).join(",")})`;
}
// A character picture: <span class="spr"> sized by its class (ic16, ...), holding an .art box of
// the picture's own shape at the bottom centre (as the mod's CharacterIcon draws it), so that
// themes.js can put the seasonal hat on the head at any size. colour: a colour slot 0-23 of the
// replay header (img/colors, tools/make_colour_sprites.py), else the character's first colour.
const GAME = window.GAME_DATA || { stages: {}, music: {}, sprites: [] };
function spr(c, cls = "ic16", colour) {
  if (!(c >= 0 && c < NC)) return "";
  const [w, h] = GAME.sprites[c] || [1, 1];
  const src = colour >= 0 && colour < 24 ? `img/colors/${c}_${colour}.webp` : `chars/${c}.png`;
  return `<span class="spr ${cls}" data-c="${c}" style="--ar:${(w / h).toFixed(4)}"><span class="art"><img src="${src}" alt="${esc(charName(c))}" loading="lazy"></span></span>`;
}
const icon = spr;
const colourName = s => s >= 0 && s < 24 ? "Colour " + (s + 1) : "";
// Stages and music by the replay header's ids (gamedata.js, the mod's own names)
const stageName = id => id == null ? "" : GAME.stages[id] || "Stage " + id;
const musicName = id => id == null ? "" : GAME.music[id] || "Track " + id;
const stageImg = id => id != null && GAME.stages[id] ? `img/stages/${id}.webp` : "";
function rankBadge(r, scale) {
  if (!(r > 0)) return `<span class="rank none">Unranked</span>`;
  const [R, G, B] = rankRgb(r);
  return `<span class="rank" style="color:rgb(${R},${G},${B});background:rgba(${R},${G},${B},.16);border-color:rgba(${R},${G},${B},.55)${scale ? ";font-size:" + scale + "em" : ""}">${esc(rankName(r))}</span>`;
}
const rateBar = rate => `<span class="rbar"><i style="width:${Math.max(0, Math.min(100, 100 * rate))}%;background:${rateColour(rate)}"></i><b></b></span>`;
const avatar = (name, size, steam) => `<span class="avatar"${steam && steam !== "0" ? ` data-steam="${esc(steam)}" data-big="${size > 4 ? 1 : 0}"` : ""} style="width:${size}em;height:${size}em"><span style="font-size:${(size * 0.42).toFixed(2)}em">${esc((name || "?").trim().charAt(0).toUpperCase() || "?")}</span></span>`;
// a player's name as stored (cut at 18 letters by the game): filled in with the Steam name later
const pname = (name, steam) => steam && steam !== "0" ? `<span data-sname="${esc(steam)}" data-stored="${esc(name)}">${esc(name)}</span>` : esc(name);

// ---------------------------------------------------------------------------------------------
// Steam names and avatars (/api/v2/steam): the replay keeps 18 letters of a name and no avatar.
// A name the game cut ("...") becomes the Steam name when that starts with what was kept (the
// mod's rule); avatars from Steam's image server.
const steamKnown = new Map();
const AVATAR = (h, big) => `https://avatars.steamstatic.com/${h}${big ? "_full" : "_medium"}.jpg`;
function steamApply(root) {
  root.querySelectorAll("[data-steam]").forEach(el => {
    const p = steamKnown.get(el.dataset.steam);
    if (p && p.avatar && !el.querySelector("img")) el.innerHTML = `<img src="${AVATAR(p.avatar, el.dataset.big === "1")}" alt="" loading="lazy">`;
  });
  root.querySelectorAll("[data-sname]").forEach(el => {
    const p = steamKnown.get(el.dataset.sname), kept = el.dataset.stored || "";
    if (!p || !p.name || !kept.endsWith("...")) return;
    const cut = kept.slice(0, -3);
    // the current Steam name first, then their past names (Steam keeps the last 10)
    const full = [p.name, ...(p.aliases || [])].find(n => n.startsWith(cut));
    if (full) {
      p.name_ = full;
      el.textContent = full;
      // the same name in tooltips and menus around it (a row, a header)
      const scope = el.closest(".prow, .rep, .phead, .lrow") || root;
      [scope, ...scope.querySelectorAll("[data-tip]")].forEach(t => {
        if (t.dataset.tip && t.dataset.tip.includes(kept)) t.dataset.tip = t.dataset.tip.split(kept).join(full);
      });
      const jk = JSON.stringify(kept).slice(1, -1), jf = JSON.stringify(full).slice(1, -1);
      [scope, ...scope.querySelectorAll("[data-rtip]")].forEach(t => {
        if (t.dataset.rtip && t.dataset.rtip.includes(jk)) t.dataset.rtip = t.dataset.rtip.split(jk).join(jf);
      });
      if (scope.dataset.name === kept) scope.dataset.name = full;
      [scope, ...scope.querySelectorAll("[data-label]")].forEach(t => {
        if (t.dataset.label && t.dataset.label.includes(kept)) t.dataset.label = t.dataset.label.split(kept).join(full);
      });
    }
  });
}
async function steamFill(root, tries = 0) {
  if (!root) return;
  const ids = [...new Set([...root.querySelectorAll("[data-steam],[data-sname]")].map(e => e.dataset.steam || e.dataset.sname))]
    .filter(id => /^7656\d{13}$/.test(id) && !steamKnown.has(id));
  let pending = [];
  for (let i = 0; i < ids.length; i += 60) {
    try {
      const r = await fetch("/api/v2/steam?ids=" + ids.slice(i, i + 60).join(","));
      if (!r.ok) break;
      const d = await r.json();
      for (const [id, p] of Object.entries(d.profiles || {})) steamKnown.set(id, p);
      for (const id of ids.slice(i, i + 60)) if (!(d.pending || []).includes(id) && !steamKnown.has(id)) steamKnown.set(id, null);
      pending = pending.concat(d.pending || []);
    } catch (e) { break; }
  }
  steamApply(root);
  // the server asks Steam in the background: look again a little later each time
  if (pending.length && tries < 6 && root.isConnected) setTimeout(() => steamFill(root, tries + 1), 1500 * (tries + 1));
}
const tipAttr = t => t ? ` data-tip="${esc(t)}"` : "";

// ---------------------------------------------------------------------------------------------
// Data
const cache = new Map();
const sleep = ms => new Promise(res => setTimeout(res, ms));
// A busy answer (503: a query over the time limit on a cold cache, 429: too many calls) is asked
// again twice: what the first try read is in the database's cache by then, so the retry is quick.
async function fetchJson(path) {
  for (let tries = 0; ; ++tries) {
    let r;
    try { r = await fetch(path); }
    catch (e) { if (tries < 2) { await sleep(800 * (tries + 1)); continue; } throw e; }
    if (r.ok) return r.json();
    if ((r.status === 503 || r.status === 429) && tries < 2) { await sleep(r.status === 429 ? 4000 : 400 + 800 * tries); continue; }
    const text = await r.text();
    let code = "";
    try { code = JSON.parse(text).error || ""; } catch (e) { /* an HTML error page */ }
    const err = new Error(text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) || r.status);
    err.status = r.status;
    err.code = code;
    throw err;
  }
}
// An account with nothing on the database: 404 {"error": "player_not_found"}, or (servers before
// that code) the same 404 as an HTML page saying "no replays of this player". Any other 404 is a
// missing endpoint, not this.
const isPlayerNotFound = e => !!e && e.status === 404 && (e.code === "player_not_found" || /no replays of this player/i.test(e.message || ""));
function api(path) {
  if (cache.has(path)) return cache.get(path);
  const p = fetchJson(path);
  cache.set(path, p);
  p.catch(() => cache.delete(path));
  return p;
}
function qs(obj) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== "" && v != null && v !== false) u.set(k, v);
  const s = u.toString();
  return s ? "?" + s : "";
}
function route() {
  const h = location.hash.replace(/^#/, "") || "/";
  const [path, query] = h.split("?");
  return { parts: path.split("/").filter(Boolean), params: Object.fromEntries(new URLSearchParams(query || "")) };
}
// The same address again (Search on an unchanged search) fires no hashchange: render it anyway.
const go = (path, params) => { const h = "#" + path + qs(params || {}); if (location.hash === h) render(); else location.hash = h; };
const view = () => $("#view");
// Every render() is numbered. A page's code that waited for the server checks that its render is
// still the current one (current(tok)) before writing: an answer that arrives after the visitor
// moved on (another page, the same page with other filters) is dropped instead of being written
// over the new page, or into an element the new page no longer has.
let renderSeq = 0;
const current = tok => tok === renderSeq;
// innerHTML into an element that may be gone by now (a stale answer): false when it is.
function put(el, html) {
  if (typeof el === "string") el = $(el);
  if (!el || !el.isConnected) return false;
  el.innerHTML = html;
  return true;
}
const loadingHtml = '<div class="centre"><span class="faint loading">Loading</span></div>';
const failHtml = e => `<div class="centre"><div><div class="err">Could not load this.</div><div class="faint">${esc(e && e.message || e)}</div></div></div>`;

// ---------------------------------------------------------------------------------------------
// Tooltips (ImGui-like) and right-click menus
// Structured tooltips (data-rtip, made by rtip()): a title, a line under it, label / value rows
// with the numbers that matter coloured, and what a click does, in small grey at the bottom.
const rtip = o => ` data-rtip="${esc(JSON.stringify(o))}"`;
function rtipHtml(o) {
  const row = r => `<span class="l">${esc(r[0])}</span><span class="v"${r[2] ? ` style="color:${esc(r[2])}"` : ""}>${esc(r[1])}</span>`;
  return (o.t ? `<div class="tt">${o.i != null ? icon(o.i, "ic16") : ""}${esc(o.t)}</div>` : "")
    + (o.s ? `<div class="ts">${esc(o.s)}</div>` : "")
    + (o.r && o.r.length ? `<div class="tr">${o.r.map(row).join("")}</div>` : "")
    + (o.n ? `<div class="tn">${esc(o.n)}</div>` : "")
    + (o.h && o.h.length ? `<div class="th">${o.h.map(esc).join("<br>")}</div>` : "");
}
document.addEventListener("mousemove", e => {
  const t = e.target.closest && e.target.closest("[data-tip],[data-rtip]");
  const tip = $("#tip");
  if (!t) { tip.hidden = true; return; }
  if (t.dataset.rtip) {
    if (tip.dataset.src !== t.dataset.rtip) { try { tip.innerHTML = rtipHtml(JSON.parse(t.dataset.rtip)); } catch (err) { tip.textContent = ""; } tip.dataset.src = t.dataset.rtip; }
    tip.classList.add("rich");
  } else {
    tip.textContent = t.dataset.tip; tip.dataset.src = ""; tip.classList.remove("rich");
  }
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.min(e.clientX + 16, innerWidth - w - 8) + "px";
  tip.style.top = (e.clientY + 18 + h > innerHeight ? e.clientY - h - 10 : e.clientY + 18) + "px";
});
document.addEventListener("scroll", () => { $("#tip").hidden = true; }, true);

let menuEl = null;
function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
function openMenu(x, y, items) {
  closeMenu();
  menuEl = document.createElement("div");
  menuEl.className = "menu";
  menuEl.innerHTML = items.map((it, i) => it === "-" ? "<hr>" : it.title ? `<div class="t">${esc(it.title)}</div>`
    : it.href ? `<a href="${esc(it.href)}"${it.ext ? ' target="_blank" rel="noopener"' : ""}>${esc(it.label)}</a>` : `<button data-i="${i}">${esc(it.label)}</button>`).join("");
  document.body.appendChild(menuEl);
  menuEl.style.left = Math.min(x, innerWidth - menuEl.offsetWidth - 8) + "px";
  menuEl.style.top = Math.min(y, innerHeight - menuEl.offsetHeight - 8) + "px";
  menuEl.addEventListener("click", ev => {
    const b = ev.target.closest("button[data-i]");
    if (b) items[+b.dataset.i].run();
    closeMenu();
  });
}
document.addEventListener("click", e => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") { closeMenu(); $("#modal").hidden = true; closePops(); } });

function playerMenu(id, name, withProfile, character) {
  const items = [{ title: name }];
  if (withProfile) items.push({ label: "Open their profile", run: () => go("/player/" + id, { character }) });
  items.push({ label: "See their replays", run: () => go("/replays", { player: id, pname: name }) });
  items.push("-");
  items.push({ label: "Open their Steam profile", href: "https://steamcommunity.com/profiles/" + id, ext: true });
  items.push({ label: "Add as a Steam friend", href: "steam://friends/add/" + id });
  items.push({ label: "Copy their Steam ID", run: () => navigator.clipboard && navigator.clipboard.writeText(id) });
  return items;
}

// ---------------------------------------------------------------------------------------------
// Pickers: a character (box with the portrait, a grid of 36 portraits) and a rank (typeable list)
let openPop = null;
function closePops() { if (openPop) { openPop.remove(); openPop = null; } document.querySelectorAll(".pick.open, .fb-char.open, .fb-more.open").forEach(p => p.classList.remove("open")); }
// (a rank list opened from inside a panel is a pop of its own: a click in it keeps the panel)
document.addEventListener("mousedown", e => { if (openPop && !openPop.contains(e.target) && !e.target.closest(".pick, .fb-char, #rfb, #rgo, .rankbox, .rlist")) closePops(); });
function placePop(pop, anchor) {
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(r.left + scrollX, scrollX + innerWidth - pop.offsetWidth - 8)) + "px";
  pop.style.top = (r.bottom + scrollY + 4) + "px";
}

function charPick(id, value, anyText, width) {
  const v = value === "" || value == null ? -1 : +value;
  return `<span class="pick" id="${id}" data-value="${v}" data-any="${esc(anyText)}" style="width:${width}em">${v >= 0 ? icon(v, "") + esc(charName(v)) : `<span class="ph">${esc(anyText)}</span>`}</span>`;
}
function bindCharPick(id, onPick) {
  const box = document.getElementById(id);
  if (!box) return;
  box.addEventListener("click", () => {
    if (box.classList.contains("open")) { closePops(); return; }
    closePops();
    const cur = +box.dataset.value;
    const pop = document.createElement("div");
    pop.className = "pop";
    pop.innerHTML = `<button class="any${cur < 0 ? " on" : ""}" data-c="-1">${esc(box.dataset.any)}</button>
      <div class="cgrid">${CHARS.map((n, c) => `<button data-c="${c}" class="${c === cur ? "on" : ""}"${tipAttr(n)}>${spr(c, "cg")}</button>`).join("")}</div>`;
    document.body.appendChild(pop);
    placePop(pop, box);
    box.classList.add("open");
    openPop = pop;
    pop.addEventListener("click", e => {
      const b = e.target.closest("[data-c]");
      if (!b) return;
      closePops();
      onPick(+b.dataset.c);
    });
  });
}
function rankPick(id, value, anyText, width) {
  const v = +value || 0;
  return `<input type="text" class="rankbox" id="${id}" data-value="${v}" placeholder="${esc(anyText)}" value="${v ? esc(rankName(v)) : ""}"
    style="width:${width}em${v ? ";color:" + rankColour(v) : ""}"${tipAttr('Type a rank ("20", "lead") or pick one')} autocomplete="off">`;
}
function bindRankPick(id, onPick) {
  const box = document.getElementById(id);
  if (!box) return;
  const all = [];
  for (let r = 40; r >= 1; --r) all.push(r);
  const matches = t => {
    t = t.trim().toLowerCase();
    if (!t) return all;
    const exact = all.filter(r => rankName(r).toLowerCase() === t || (String(r) === t && r <= 35));
    const pre = all.filter(r => !exact.includes(r) && rankName(r).toLowerCase().startsWith(t));
    const sub = all.filter(r => !exact.includes(r) && !pre.includes(r) && rankName(r).toLowerCase().includes(t));
    return exact.concat(pre, sub);
  };
  let pop = null;
  const show = () => {
    if (pop) { pop.remove(); if (openPop === pop) openPop = null; }
    const t = box.value === rankName(+box.dataset.value) ? "" : box.value;
    const list = matches(t);
    pop = document.createElement("div");
    pop.className = "pop rlist";
    pop.innerHTML = (t ? "" : `<button data-r="0">Any</button>`) +
      (list.length ? list.map((r, i) => `<button data-r="${r}" class="${t && i === 0 ? "first" : ""}" style="color:${rankColour(r)}">${esc(rankName(r))}</button>`).join("") : '<div class="none">No such rank</div>');
    document.body.appendChild(pop);
    placePop(pop, box);
    pop.style.minWidth = Math.max(box.offsetWidth, 120) + "px";
    pop.style.zIndex = 35;
    const mine = pop;
    pop.addEventListener("mousedown", e => {
      const b = e.target.closest("[data-r]");
      if (!b) return;
      e.preventDefault();
      mine.remove();
      onPick(+b.dataset.r);
    });
  };
  box.addEventListener("focus", () => { box.select(); show(); });
  box.addEventListener("input", show);
  box.addEventListener("blur", () => setTimeout(() => { if (pop) { pop.remove(); pop = null; } }, 150));
  box.addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const t = box.value.trim();
    if (pop) { pop.remove(); pop = null; }
    if (!t) return onPick(0);
    const m = matches(t);
    if (m.length) onPick(m[0]);
  });
}

// ---------------------------------------------------------------------------------------------
// Opening a replay in the game: the mod registers bbcfim:// for the Windows user; the browser
// asks to open BlazBlue Centralfiction; the mod downloads the replay and plays it.
// The first mod version with replay links (bbcfim://).
const WATCH_NEEDS = "version 9.0 or newer";
const WATCH_TIP = `Watch in-game\nOpens the game (Steam starts it if it is closed) and tells the BBCF Improvement Mod to download this replay and play it in the replay theater. Your browser asks first.\n\nNeeds the BBCF Improvement Mod installed, ${WATCH_NEEDS}.`;
const SAVE_TIP = "Download the replay file\nPut it in the game's Save/Replay folder to watch it without the mod's replay links.";
const EYE = '<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M12 5C6.5 5 2.4 8.6 1 12c1.4 3.4 5.5 7 11 7s9.6-3.6 11-7c-1.4-3.4-5.5-7-11-7zm0 11.5A4.5 4.5 0 1 1 12 7.5a4.5 4.5 0 0 1 0 9zm0-7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z"/></svg>';
const DOWNLOAD = '<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M11 3h2v10.2l3.6-3.6 1.4 1.4-6 6-6-6 1.4-1.4 3.6 3.6zM4 19h16v2H4z"/></svg>';
const playUrl = f => "bbcfim://replay/" + encodeURIComponent(f);
const downloadUrl = f => "/download/" + encodeURIComponent(f);
function watchModal(f, label) {
  const m = $("#modal");
  m.innerHTML = `<div class="box" role="dialog" aria-modal="true">
    <h2>Watch in the game</h2>
    <div class="soft">${esc(label)}</div>
    <p>Your browser will ask to open <b>BlazBlue Centralfiction</b>. The game, with the BBCF Improvement Mod, downloads this
    replay and plays it in the replay theater. If the game is closed, Steam starts it first.</p>
    <p class="faint">Nothing happens? Watching from the browser needs a mod version with replay links. You can still download
    the file and put it in the game's replay folder.</p>
    <div class="acts">
      <a class="btn" href="${downloadUrl(f)}" download>Download the file</a>
      <button class="btn ghost" data-close>Cancel</button>
      <a class="btn primary" href="${playUrl(f)}" data-close style="width:128px">Watch</a>
    </div></div>`;
  m.hidden = false;
}
document.addEventListener("click", e => {
  if (e.target.closest("[data-close]") || e.target === $("#modal")) setTimeout(() => { $("#modal").hidden = true; }, 30);
  const w = e.target.closest("[data-watch]");
  if (w) watchModal(w.dataset.watch, w.dataset.label);
});

// ---------------------------------------------------------------------------------------------
// The "Ignore LV1 / AUTH players" switch (RankedSwitch) and sortable column titles (ColumnTitle)
const RANKED_TIP = "Leave out every game where either player was LV1 / AUTH on their character (never ranked it up). This is not \"ranked matches only\": a replay does not say whether it was a ranked or a lobby match, so lobby games between two ranked-up players still count. It leaves out most casual games, which often have lopsided results.";
const rankedSwitch = (id, on, available = true) => available
  ? `<label class="check"${tipAttr(RANKED_TIP)}><input type="checkbox" id="${id}"${on ? " checked" : ""}>Ignore LV1 / AUTH players</label>`
  : `<label class="check faint"${tipAttr("Every game here has a LV1 / AUTH player: every game is counted.")}><input type="checkbox" disabled>Ignore LV1 / AUTH players</label>`;

// cols: [key, title, tip, sortable]
// gap: the rows' column-gap, so each title sits over its column; a fifth entry "r" right-aligns
// the title over a right-aligned (number) column.
function colTitles(cols, sort, desc, template, gap) {
  return `<div class="cols" style="grid-template-columns:${template}${gap ? ";column-gap:" + gap : ""}">${cols.map(([k, t, tip, can, align]) => {
    const cur = can && k === sort;
    const full = [tip, can ? "Click to sort by this; again to reverse" : ""].filter(Boolean).join("\n");
    return `<span class="${can ? "sort" : ""}${cur ? " cur" + (desc ? "" : " asc") : ""}${align === "r" ? " ar" : align === "c" ? " ac" : ""}" data-sort="${can ? k : ""}"${tipAttr(full)}>${esc(t)}</span>`;
  }).join("")}</div>`;
}
const steamSeed = profiles => { for (const [id, p] of Object.entries(profiles || {})) if (!steamKnown.has(id)) steamKnown.set(id, p); };
function bindSort(root, sort, desc, apply, ascFirst = []) {
  root.querySelectorAll(".cols [data-sort]").forEach(s => {
    if (!s.dataset.sort) return;
    s.addEventListener("click", () => {
      const k = s.dataset.sort;
      if (k === sort) apply(k, !desc);
      else apply(k, !ascFirst.includes(k));
    });
  });
}

// =============================================================================================
// Overview (DrawOverview)
const ov = { muCharacter: -1, muOpponent: -1, muMinGames: 0, muRanked: true, muSort: 1, muDesc: false, byYear: false, ignoreColour1: true };

async function pageOverview() {
  const tok = renderSeq;
  view().innerHTML = loadingHtml;
  const o = await api("/api/v2/stats/overview");
  if (!current(tok)) return;
  const perDay = (o.uploads_per_day || []).slice(-30);
  const maxDay = Math.max(1, ...perDay.map(d => d[1]));
  view().innerHTML = `
    <div class="grid4">
      <a class="card click tile" href="#/replays?sort=newest" style="color:inherit"${tipAttr("Click: the newest replays")}>
        <div class="lbl">Replays</div><div class="val">${Num(o.replays)}</div><div class="note">every match uploaded so far</div></a>
      <a class="card click tile" href="#/players" style="color:inherit"${tipAttr("Click: every player")}>
        <div class="lbl">Players</div><div class="val">${Num(o.players)}</div><div class="note">${Num(o.ranked_players)} of them above LV1</div></a>
      <a class="card click tile" href="#/replays?sort=uploaded" style="color:inherit"${tipAttr("Click: the newest uploads")}>
        <div class="lbl">Uploaded this week</div><div class="val">${Num(o.uploads_7d)}</div><div class="note">${Num(o.uploads_1d)} today</div>
        <div class="spark">${perDay.map(d => { const v = d[1] / maxDay; return `<i style="height:${Math.max(2, 100 * v)}%;opacity:${(0.25 + 0.55 * v).toFixed(2)}"${tipAttr(Day(d[0]) + ": " + Num(d[1]) + " uploads\nClick: the newest uploads")}></i>`; }).join("")}</div></a>
      <a class="card click tile" href="#/replays?sort=uploaded" style="color:inherit"${tipAttr("Click: the newest uploads")}>
        <div class="lbl">Uploaded this month</div><div class="val">${Num(o.uploads_30d)}</div><div class="note">last 30 days</div></a>
    </div>
    <div class="grid2" style="grid-template-columns:40fr 60fr;height:max(22em, 58vh)">
      <div class="card" id="charsCard"></div>
      <div class="card" id="muCard"></div>
    </div>
    <div class="grid2" style="grid-template-columns:40fr 60fr;height:max(14em, 30vh)">
      <div class="card" id="ranksCard"></div>
      <div class="card" id="actCard"></div>
    </div>
    <div class="grid2" style="grid-template-columns:62fr 38fr;height:max(24em, 50vh)">
      <div class="card" id="rivCard"></div>
      <div class="card" id="playCard"></div>
    </div>
    <div class="grid2" style="grid-template-columns:1fr 1fr;height:max(20em, 36vh)">
      <div class="card" id="stageCard"></div>
      <div class="card" id="musicCard"></div>
    </div>
    <div class="card" id="colCard" style="margin-top:12px"></div>
    <div class="notice">IMPORTANT: Replays from 2026-02-09 to 2026-05-23 are gone due to the previous VPS provider (Hostslick) abruptly stopping services and not responding to tickets, forcing us to change providers.</div>`;
  drawCharacters(o);
  drawMatchups(o);
  drawRanks(o);
  drawActivity(o);
  drawRivalries();
  drawPlay(o);
  drawStages(o);
  drawMusic(o);
  drawColours(o);
}

// A table in a card: a search box at the card's top right, sortable column titles that scroll
// with the rows (sticky, inside the same scroll box: the rows' scrollbar takes the same width
// from both, so every title stays over its column) and the rows.
// cols: [key, title, tip, sortable, "r" right-aligned]
function cardTable(el, { title, sub, searchId, searchPh, searchVal, listId }) {
  el.innerHTML = `<div class="ttl">${title}</div><div class="sub">${sub}</div>
    <div class="cardsearch"><input type="search" id="${searchId}" value="${esc(searchVal)}" placeholder="${esc(searchPh)}" autocomplete="off"></div>
    <div class="scroll tbl" id="${listId}"></div>`;
}
function tableHead(cols, sort, desc, template, gap) {
  return colTitles(cols, sort, desc, template, gap).replace('<div class="cols"', '<div class="cols sticky"');
}
// Typing in a card's search box: the list follows after a short pause (each answer checked
// against the newest search, so a slow early answer never replaces a later one).
function bindSearch(input, onSearch, delay = 250) {
  let t = 0;
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => onSearch(input.value.trim()), delay); });
  input.addEventListener("keydown", e => { if (e.key === "Enter") { clearTimeout(t); onSearch(input.value.trim()); } });
}

// Biggest rivalries (/api/v2/stats/rivalries, migration 012): the pairs of players who met most.
// Searched (a player's name: that player on the left) and sorted by the server, every column.
const riv = { q: "", sort: "games", desc: true, limit: 20 };
let rivSeq = 0;
const RIV_COLS = [["games", "#", "Their place among the biggest rivalries", true], ["player", "PLAYER", "", true],
  ["record", "RECORD", "Wins of each, left - right. Sorted by the left player's share of the wins", true, "c"],
  ["opponent", "OPPONENT", "", true, "r"], ["games", "GAMES", "", true, "r"], ["last", "LAST GAME", "Their last replay together", true, "r"]];
async function drawRivalries() {
  const el = $("#rivCard");
  if (!el) return;
  if (!$("#rivList")) {
    cardTable(el, { title: `Biggest rivalries <span class="faint" id="rivCount"></span>`, sub: "The two players who met each other most often. Click a pair for their replays together.",
      searchId: "rivQ", searchPh: "Search a player", searchVal: riv.q, listId: "rivList" });
    bindSearch($("#rivQ"), q => { if (q.length === 1) return; riv.q = q; riv.limit = 20; drawRivalries(); });
    $("#rivList").innerHTML = loadingHtml;
  }
  const list = $("#rivList"), seq = ++rivSeq;
  const tpl = "3.6em minmax(0,1fr) 8.5em minmax(0,1fr) 4.2em 7.6em", gap = "10px";
  let d;
  try { d = await api("/api/v2/stats/rivalries" + qs({ limit: riv.limit, q: riv.q, sort: riv.sort, order: riv.desc ? "desc" : "asc" })); }
  catch (e) { if (seq === rivSeq) put(list, failHtml(e)); return; }
  if (seq !== rivSeq || !list.isConnected) return;
  steamSeed(d.steam);
  const who = (id, name, c, right) => `<span class="rv-p${right ? " r" : ""}">${spr(c, "ic26 hat" + (right ? "" : " flip"))}${avatar(name, 1.9, id)}
    <span class="rv-n"><a class="ell" href="#/player/${esc(id)}"${tipAttr("Click: their profile")}>${pname(name, id)}</a><span class="faint ell">${c != null ? esc(charName(c)) : ""}</span></span></span>`;
  const rows = (d.rivalries || []).map(r => {
    const draws = r.games - r.a_wins - r.b_wins, ra = r.games ? r.a_wins / r.games : 0, rb = r.games ? r.b_wins / r.games : 0;
    const tip = rtip({ t: `${r.a_name} vs ${r.b_name}`, s: `${Num(r.games)} games against each other`,
      r: [[r.a_name, `${Num(r.a_wins)} wins (${Percent(ra)})`, rateColour(ra)], [r.b_name, `${Num(r.b_wins)} wins (${Percent(rb)})`, rateColour(rb)],
        ...(draws > 0 ? [["Draws", Num(draws)]] : []), ["Last game", r.last_played ? `${Day(r.last_played)} (${Ago(r.last_played)})` : "-"]],
      h: ["Click: their replays together", "Click a name: their profile"] });
    return `<div class="lrow rv" data-a="${esc(r.a)}" data-b="${esc(r.b)}" data-an="${esc(r.a_name)}" data-bn="${esc(r.b_name)}" style="grid-template-columns:${tpl};column-gap:${gap}"${tip}>
      <span class="faint num">${r.rank != null ? Num(r.rank) : ""}</span>${who(r.a, r.a_name, r.a_character, false)}
      <span class="rv-rec"><span class="num"><b style="color:${rateColour(ra)}">${Num(r.a_wins)}</b><span class="faint"> - </span><b style="color:${rateColour(rb)}">${Num(r.b_wins)}</b></span>
        <span class="rv-bar"><i style="width:${(100 * ra).toFixed(1)}%;background:${rateColour(ra)}"></i><i style="width:${(100 * rb).toFixed(1)}%;background:${rateColour(rb)}"></i></span></span>
      ${who(r.b, r.b_name, r.b_character, true)}
      <span class="soft num ar">${Num(r.games)}</span><span class="faint ar">${esc(Ago(r.last_played))}</span></div>`;
  }).join("");
  const matched = d.matched != null ? d.matched : d.pairs;
  const cnt = $("#rivCount");
  if (cnt) cnt.textContent = riv.q ? `${Num(matched)} of ${Num(d.pairs)} pairs` : `${Num(d.pairs)} pairs with ${d.min_games}+ games`;
  const shown = (d.rivalries || []).length;
  list.innerHTML = tableHead(RIV_COLS, riv.sort === "games" ? "games" : riv.sort, riv.desc, tpl, gap)
    + (rows || `<div class="centre faint" style="min-height:8em">${riv.q ? "No rivalry with a player of that name." : "No two players have met that often yet."}</div>`)
    + (shown < matched && riv.limit < 100 ? `<button class="btn ghost wide" id="rvmore">Show more</button>` : "");
  // "#" and GAMES are the same order: only one of them shows the arrow
  const t = list.querySelectorAll(".cols > span");
  if (riv.sort === "games" && t[0]) t[0].classList.remove("cur", "asc");
  list.querySelectorAll(".lrow.rv").forEach(r => r.addEventListener("click", e => {
    if (e.target.closest("a")) return;
    go("/replays", { player: r.dataset.a, pname: fullName(r.dataset.an, r.dataset.a), opponent: r.dataset.b, oname: fullName(r.dataset.bn, r.dataset.b), sort: "newest" });
  }));
  bindSort(list, riv.sort, riv.desc, (k, dsc) => { riv.sort = k; riv.desc = dsc; riv.limit = 20; drawRivalries(); }, ["player", "opponent"]);
  const more = $("#rvmore");
  if (more) more.onclick = () => { more.disabled = true; more.textContent = "Loading..."; riv.limit = Math.min(100, riv.limit + 20); drawRivalries(); };
  steamApply(list);
  steamFill(list);
}

// How the matches were played (the replay headers, migration 012): online or on one PC, Stylish.
// Every character's Stylish share, searchable by name and sortable by each column (all in the
// overview's numbers: no call).
const sty = { q: "", sort: "share", desc: true };
const STY_COLS = [["name", "CHARACTER", "", true], ["share", "STYLISH", "Share of their players who used Stylish controls", true],
  ["share", "", "", false], ["n", "PLAYED", "Times the character was played (each side of a match counts)", true, "r"]];
function drawPlay(o) {
  const el = $("#playCard");
  if (!el) return;
  const on = o.online_matches || 0, loc = o.local_matches || 0, tot = on + loc;
  const all = (o.stylish || []).map(([c, st, te]) => ({ c, st, te, n: st + te, r: st + te ? st / (st + te) : 0 })).filter(x => x.n > 0);
  const stAll = all.reduce((a, x) => a + x.st, 0), nAll = all.reduce((a, x) => a + x.n, 0);
  el.innerHTML = `<div class="ttl">How they play</div><div class="sub">From the settings each replay file keeps.</div>
    ${tot ? `<div class="split"${tipAttr(`${Num(on)} online matches\n${Num(loc)} local versus matches (two players on one PC)`)}>
      <div class="split-l"><b>${Percent(on / tot)}</b> online</div><div class="split-r"><b>${(100 * loc / tot).toFixed(1)}%</b> on one PC</div>
      <span class="rv-bar big"><i style="width:${(100 * on / tot).toFixed(2)}%;background:var(--accent)"></i><i style="width:${(100 * loc / tot).toFixed(2)}%;background:var(--faint)"></i></span></div>` : ""}
    ${nAll ? `<div class="kv"><span>Stylish controls</span><b>${(100 * stAll / nAll).toFixed(1)}%</b><span class="faint">of the players in a match</span></div>
      <div class="subhead"><span class="cap small faint">STYLISH BY CHARACTER</span><input type="search" id="styQ" value="${esc(sty.q)}" placeholder="Search a character" autocomplete="off"></div>
      <div class="scroll tbl" id="styList"></div>` : ""}`;
  if (!nAll) return;
  const tpl = "minmax(0,1fr) minmax(3em,6em) 3.6em 4.6em", gap = "10px";
  const top = Math.max(0.0001, ...all.map(x => x.r));
  const rowsOf = () => {
    const t = sty.q.toLowerCase();
    const rows = all.filter(x => !t || charName(x.c).toLowerCase().includes(t));
    const k = sty.sort;
    rows.sort((x, y) => {
      const c = k === "name" ? charName(x.c).localeCompare(charName(y.c)) : k === "n" ? x.n - y.n : x.r - y.r;
      return (sty.desc ? -c : c) || y.n - x.n;
    });
    return rows;
  };
  const list = $("#styList");
  const fill = () => {
    const rows = rowsOf();
    list.innerHTML = tableHead(STY_COLS, sty.sort, sty.desc, tpl, gap) + (rows.map(x => `<div class="lrow" data-c="${x.c}" style="grid-template-columns:${tpl};column-gap:${gap}"${tipAttr(`${charName(x.c)}: ${Num(x.st)} of ${Num(x.n)} played with Stylish controls\nClick: their replays`)}>
        <span class="cell">${spr(x.c, "ic22 hat")}<span class="ell">${esc(charName(x.c))}</span></span><span class="pbar"><i style="width:${(100 * x.r / top).toFixed(1)}%"></i></span>
        <span class="num ar soft">${(100 * x.r).toFixed(1)}%</span><span class="num ar faint">${Short(x.n)}</span></div>`).join("")
      || '<div class="centre faint" style="min-height:6em">No character by that name.</div>');
    list.querySelectorAll(".lrow[data-c]").forEach(r => r.addEventListener("click", () => go("/replays", { character: r.dataset.c })));
    bindSort(list, sty.sort, sty.desc, (k, dsc) => { sty.sort = k; sty.desc = dsc; fill(); }, ["name"]);
  };
  fill();
  bindSearch($("#styQ"), q => { sty.q = q; fill(); }, 60);
}

function drawStages(o) {
  const el = $("#stageCard");
  if (!el) return;
  const rows = (o.stages || []).filter(x => x[1] > 0), tot = rows.reduce((a, x) => a + x[1], 0), top = Math.max(1, ...rows.map(x => x[1]));
  el.innerHTML = `<div class="ttl">Most played stages</div><div class="sub">Where the matches were fought. Click one for its replays.</div>
    <div class="scroll">${rows.map(([id, n]) => `<div class="lrow stg-row" data-s="${id}" style="grid-template-columns:5.4em minmax(0,1fr) minmax(4em,7em) 3.6em;column-gap:10px"${tipAttr(`${stageName(id)}\n${Num(n)} matches (${(100 * n / tot).toFixed(1)}%)\nClick: its replays`)}>
      <span class="stg-th"${stageImg(id) ? ` style="background-image:url(${stageImg(id)})"` : ""}></span><span class="ell">${esc(stageName(id))}</span>
      <span class="pbar"><i style="width:${(100 * n / top).toFixed(1)}%"></i></span><span class="num ar soft">${(100 * n / tot).toFixed(1)}%</span></div>`).join("")
      || '<div class="centre faint" style="min-height:8em">No stage read from the replays yet.</div>'}</div>`;
  el.querySelectorAll(".lrow[data-s]").forEach(r => r.addEventListener("click", () => go("/replays", { stage: r.dataset.s })));
}

function drawMusic(o) {
  const el = $("#musicCard");
  if (!el) return;
  const rows = (o.music || []).filter(x => x[1] > 0), tot = rows.reduce((a, x) => a + x[1], 0), top = Math.max(1, ...rows.map(x => x[1]));
  el.innerHTML = `<div class="ttl">Most heard music</div><div class="sub">The battle theme each match played to.</div>
    <div class="scroll">${rows.map(([id, n], i) => `<div class="lrow" style="grid-template-columns:1.8em minmax(0,1fr) minmax(4em,7em) 3.6em;column-gap:10px;cursor:default"${tipAttr(`${musicName(id)}\n${Num(n)} matches (${(100 * n / tot).toFixed(1)}%)`)}>
      <span class="faint num">${i + 1}</span><span class="ell"><span class="note">&#9835;</span> ${esc(musicName(id))}</span>
      <span class="pbar"><i style="width:${(100 * n / top).toFixed(1)}%"></i></span><span class="num ar soft">${(100 * n / tot).toFixed(1)}%</span></div>`).join("")
      || '<div class="centre faint" style="min-height:8em">No music read from the replays yet.</div>'}</div>`;
}

// Each character's most picked colour (the colour pictures, tools/make_colour_sprites.py).
// "Ignore Colour 1" (on by default, as in the mod): Colour 1 is every character's default and
// tops nearly every character, so it is left out of the ranking and the percentages.
const COLOUR1_TIP = "Colour 1 is every character's default colour, so it tops nearly every character. Leaving it out shows which of the other colours people actually pick; the percentages count only those.";
function drawColours(o) {
  const el = $("#colCard");
  if (!el) return;
  const by = {};
  for (const [c, slot, n] of o.colours || []) if (!(ov.ignoreColour1 && slot === 0)) (by[c] = by[c] || []).push([slot, n]);
  const cells = Object.keys(by).map(Number).sort((a, b) => charName(a).localeCompare(charName(b))).map(c => {
    const list = by[c].sort((a, b) => b[1] - a[1]), tot = list.reduce((a, x) => a + x[1], 0), [slot, n] = list[0];
    const tip = rtip({ t: charName(c), i: c, s: "Most picked colours", r: list.slice(0, 5).map(([s2, n2]) => [colourName(s2), `${(100 * n2 / tot).toFixed(1)}%`]), h: ["Click: their replays"] });
    return `<div class="colcell" data-c="${c}"${tip}>${spr(c, "colart", slot)}<div class="nm">${esc(charName(c))}</div><div class="faint">${esc(colourName(slot))} &middot; ${Percent(n / tot)}</div></div>`;
  }).join("");
  el.innerHTML = `<div class="ttl">Favourite colours</div><div class="sub">The colour each character is picked in most. Hover for the runners-up.</div>
    <div class="subsw"><label class="check"${tipAttr(COLOUR1_TIP)}><input type="checkbox" id="col1"${ov.ignoreColour1 ? " checked" : ""}>Ignore Colour 1</label></div>
    <div class="colgrid">${cells || '<div class="centre faint" style="min-height:6em">No colours read from the replays yet.</div>'}</div>`;
  el.querySelectorAll(".colcell").forEach(x => x.addEventListener("click", () => go("/replays", { character: x.dataset.c })));
  $("#col1").addEventListener("change", e => { ov.ignoreColour1 = e.target.checked; drawColours(o); });
}

function drawCharacters(o) {
  const chars = (o.characters || []).slice().sort((a, b) => b.games - a.games);
  const total = chars.reduce((s, c) => s + c.games, 0), top = Math.max(1, ...chars.map(c => c.games));
  const el = $("#charsCard");
  if (!el) return;
  el.innerHTML = `<div class="ttl">Characters</div><div class="sub">Play rate and win rate. Click one for its replays.</div>
    <div class="scroll">${chars.map(c => {
      const share = total ? c.games / total : 0, rate = c.games ? c.wins / c.games : 0;
      const tip = `${charName(c.character)}\n${Num(c.games)} games played (${Percent(share)} of all)\n${Num(c.players)} players\n${Num(c.top_players)} players ranked Leader or above\n\nClick: their replays\nRight-click: players, matchups`;
      return `<div class="lrow" data-c="${c.character}" style="grid-template-columns:2.2em 7.5em 1fr 3.2em 6.4em;column-gap:8px"${tipAttr(tip)}>
        ${icon(c.character, "ic19")}<span>${esc(charName(c.character))}</span>
        <span class="pbar"><i style="width:${100 * c.games / top}%"></i></span>
        <span class="soft" style="text-align:right">${Percent(share)}</span><span style="color:${rateColour(rate)}">${Percent(rate)} wins</span></div>`;
    }).join("")}</div>`;
  el.querySelectorAll(".lrow").forEach(r => {
    const c = +r.dataset.c;
    r.addEventListener("click", () => go("/replays", { character: c }));
    r.addEventListener("contextmenu", e => {
      e.preventDefault();
      openMenu(e.clientX, e.clientY, [{ title: charName(c) },
        { label: `See ${charName(c)} replays`, run: () => go("/replays", { character: c }) },
        { label: `${charName(c)} players`, run: () => go("/players", { character: c, sort: "games" }) },
        { label: `Best ${charName(c)} players`, run: () => go("/players", { character: c, sort: "win_rate" }) },
        { label: `${charName(c)} matchups`, run: () => { ov.muCharacter = c; ov.muOpponent = -1; drawMatchups(o); } }]);
    });
  });
}

function drawMatchups(o) {
  const el = $("#muCard");
  if (!el) return;
  const games = {}, wins = {};
  for (const [a, b, g, w, rg, rw] of o.matchups || []) {
    games[a * 64 + b] = ov.muRanked ? rg : g;
    wins[a * 64 + b] = ov.muRanked ? rw : w;
  }
  const rows = [];
  for (let a = 0; a < NC; ++a) {
    if (ov.muCharacter >= 0 && a !== ov.muCharacter) continue;
    for (let b = 0; b < NC; ++b) {
      if (a === b || (ov.muOpponent >= 0 && b !== ov.muOpponent)) continue;
      const g = games[a * 64 + b] || 0;
      if (g <= 0 || g < ov.muMinGames) continue;
      rows.push({ a, b, g, w: wins[a * 64 + b] || 0, rate: (wins[a * 64 + b] || 0) / g });
    }
  }
  rows.sort((x, y) => {
    let c = 0;
    if (ov.muSort === 0) c = x.a !== y.a ? charName(x.a).localeCompare(charName(y.a)) : charName(x.b).localeCompare(charName(y.b));
    else if (ov.muSort === 1) c = x.rate - y.rate;
    else c = x.g - y.g;
    if (c === 0) return y.g - x.g;
    return ov.muDesc ? -c : c;
  });
  const sortKey = ["name", "rate", "games"][ov.muSort];
  const tpl = "minmax(0,1fr) minmax(9em,32%) 6.5em";
  el.innerHTML = `<div class="ttl">Matchups</div><div class="sub">How each character does against each other one. Click a matchup for its replays.</div>
    <div class="fields" style="margin:4px 0 2px">
      <div class="field"><span class="cap">Character</span>${charPick("muc", ov.muCharacter, "Any character", 11)}</div>
      <div class="field"><span class="cap">Against</span>${charPick("muo", ov.muOpponent, "Any character", 11)}</div>
      <div class="field"><span class="cap">Games, at least</span><input type="number" id="mug" min="0" step="100" value="${ov.muMinGames}" style="width:7em"></div>
      <div class="field blank"><span class="cap">.</span><span style="height:36px;display:flex;align-items:center">${rankedSwitch("mur", ov.muRanked)}</span></div>
    </div>
    ${colTitles([["name", "MATCHUP", "", true], ["rate", "WIN RATE", "", true], ["games", "GAMES", "", true]], sortKey, ov.muDesc, tpl)}
    <div class="scroll" id="murows">${rows.length ? "" : `<div class="centre" style="min-height:8em">${ov.muMinGames > 0 ? 'No matchup has that many games. Lower "Games, at least".' : "No games yet."}</div>`}</div>`;
  const box = $("#murows");
  const rowHtml = r => {
    const tip = `${charName(r.a)} wins ${Percent(r.rate)} against ${charName(r.b)}\n${Num(r.w)} wins out of ${Num(r.g)} games\n\nClick: the replays of this matchup`;
    return `<div class="lrow" data-a="${r.a}" data-b="${r.b}" style="grid-template-columns:${tpl}"${tipAttr(tip)}>
      <span style="display:flex;align-items:center;gap:8px;min-width:0">${icon(r.a, "ic16 flip")}<span style="width:6.5em">${esc(charName(r.a))}</span>
        <span class="faint">vs</span>${icon(r.b)}<span class="soft">${esc(charName(r.b))}</span></span>
      <span class="rate">${rateBar(r.rate)}<span style="width:3em;color:${rateColour(0.5 + (r.rate - 0.5) * 2.5)}">${Percent(r.rate)}</span></span>
      <span class="soft">${Short(r.g)}</span></div>`;
  };
  if (rows.length) box.innerHTML = rows.slice(0, 150).map(rowHtml).join("");
  if (rows.length > 150) setTimeout(() => box.insertAdjacentHTML("beforeend", rows.slice(150).map(rowHtml).join("")), 0);
  box.addEventListener("click", e => { const r = e.target.closest(".lrow"); if (r) go("/replays", { character: r.dataset.a, opponent_character: r.dataset.b }); });
  bindCharPick("muc", c => { ov.muCharacter = c; drawMatchups(o); });
  bindCharPick("muo", c => { ov.muOpponent = c; drawMatchups(o); });
  $("#mug").addEventListener("change", e => { ov.muMinGames = Math.max(0, +e.target.value || 0); drawMatchups(o); });
  $("#mur").addEventListener("change", e => { ov.muRanked = e.target.checked; drawMatchups(o); });
  bindSort(el, sortKey, ov.muDesc, (k, d) => { ov.muSort = ["name", "rate", "games"].indexOf(k); ov.muDesc = d; drawMatchups(o); }, ["name", "rate"]);
}

function drawRanks(o) {
  const by = o.players_by_rank || [];
  const sum = (lo, hi) => by.filter(r => r[0] >= lo && r[0] <= hi).reduce((s, r) => s + r[1], 0);
  const b = [[1, 9], [10, 19], [20, 29], [30, 35]].map(([lo, hi]) => ({ label: `LV${lo}-${hi}`, n: sum(lo, hi), r: hi, lo, hi }));
  for (let r = 36; r <= 40; ++r) b.push({ label: rankName(r), n: sum(r, r), r, lo: r, hi: r });
  const top = Math.max(1, ...b.map(x => x.n));
  const el = $("#ranksCard");
  if (!el) return;
  el.innerHTML = `<div class="ttl">Players by rank</div><div class="sub">Each player at their highest rank. Click a bar to list them.</div>
    <div class="bars">${b.map(x => `<div class="b" data-lo="${x.lo}" data-hi="${x.hi}"${tipAttr(`${x.label}: ${Num(x.n)} players\nClick: list them`)}>
      <span class="n">${Short(x.n)}</span><i style="height:calc((100% - 3.2em) * ${(x.n / top).toFixed(4)});min-height:2px;background:${rankColour(x.r)};opacity:.8"></i>
      <span class="l" style="color:${rankColour(x.r)}">${esc(x.label)}</span></div>`).join("")}</div>`;
  el.querySelectorAll(".b").forEach(x => {
    x.addEventListener("mouseenter", () => { x.querySelector("i").style.opacity = 1; });
    x.addEventListener("mouseleave", () => { x.querySelector("i").style.opacity = .8; });
    x.addEventListener("click", () => go("/players", { min_rank: x.dataset.lo, max_rank: x.dataset.hi, sort: "rank" }));
  });
}

function drawActivity(o) {
  const el = $("#actCard");
  if (!el) return;
  const per = o.matches_per_month || [];
  let bars;
  if (ov.byYear) {
    const years = {};
    for (const [ym, n] of per) years[ym.slice(0, 4)] = (years[ym.slice(0, 4)] || 0) + n;
    bars = Object.keys(years).sort().map(y => ({ label: y, tip: y, n: years[y], from: y + "-01-01", to: y + "-12-31" }));
  } else {
    bars = per.slice(-24).map(([ym, n]) => ({ label: MonthLabel(ym), tip: MonthLabel(ym), n, from: ym + "-01", to: ym + "-31" }));
  }
  const top = Math.max(1, ...bars.map(x => x.n));
  const every = Math.max(1, Math.ceil(bars.length / 12));
  el.innerHTML = `<div class="ttl">${ov.byYear ? "Matches per year" : "Matches per month"}</div>
    <div class="sub">When the replays in the database were played. Click a bar for its replays.</div>
    <div class="cardchips"><button class="chip${ov.byYear ? "" : " on"}" data-y="0">Months</button><button class="chip${ov.byYear ? " on" : ""}" data-y="1">Years</button></div>
    <div class="bars">${bars.map((x, i) => `<div class="b" data-from="${x.from}" data-to="${x.to}"${tipAttr(`${x.tip}: ${Num(x.n)} matches\nClick: the replays played then`)}>
      ${ov.byYear ? `<span class="n">${Short(x.n)}</span>` : ""}<i style="height:calc((100% - ${ov.byYear ? 3.2 : 1.8}em) * ${(x.n / top).toFixed(4)});min-height:2px;background:var(--accent);opacity:.7;width:70%;border-radius:3px 3px 0 0"></i>
      <span class="l faint">${i % every === 0 || i === bars.length - 1 ? esc(x.label) : ""}</span></div>`).join("")}</div>`;
  el.querySelectorAll(".b").forEach(x => {
    x.addEventListener("mouseenter", () => { x.querySelector("i").style.opacity = 1; });
    x.addEventListener("mouseleave", () => { x.querySelector("i").style.opacity = .7; });
    x.addEventListener("click", () => go("/replays", { from: x.dataset.from, to: x.dataset.to }));
  });
  el.querySelectorAll("[data-y]").forEach(c => c.addEventListener("click", () => { ov.byYear = c.dataset.y === "1"; drawActivity(o); }));
}

// =============================================================================================
// Players (DrawPlayers)
const SORT_PHRASE = {
  games: ["most games first", "fewest games first"], win_rate: ["best win rate first", "worst win rate first"],
  rank: ["highest rank first", "lowest rank first"], recent: ["played most recently first", "played longest ago first"],
  name: ["by name, Z to A", "by name, A to Z"], characters: ["most characters first", "fewest characters first"],
  uploads: ["most uploads first", "fewest uploads first"] };
const charsNamed = t => { t = t.trim().toLowerCase(); return t.length < 3 ? [] : CHARS.map((n, i) => i).filter(i => CHARS[i].toLowerCase().includes(t)); };
function steamOf(text) {
  const t = (text || "").trim();
  if (/^7656\d{13}$/.test(t)) return t;
  const m = /steamcommunity\.com\/profiles\/(7656\d{13})/.exec(t);
  return m ? m[1] : "";
}

async function pagePlayers(p) {
  const f = {
    q: p.q || "", character: p.character !== undefined && p.character !== "" ? +p.character : -1,
    opponent: p.opponent !== undefined && p.opponent !== "" ? +p.opponent : -1,
    min_rank: +p.min_rank || 0, max_rank: +p.max_rank || 0, min_games: p.min_games !== undefined ? +p.min_games : 50,
    played: p.played || "", ranked: p.ranked !== "0", sort: SORT_PHRASE[p.sort] ? p.sort : "games", desc: p.order !== "asc" };
  const set = ch => go("/players", { q: f.q, character: f.character >= 0 ? f.character : "", opponent: f.opponent >= 0 ? f.opponent : "",
    min_rank: f.min_rank || "", max_rank: f.max_rank || "", min_games: f.min_games, played: f.played, ranked: f.ranked ? "" : "0",
    sort: f.sort, order: f.desc ? "" : "asc", ...ch });
  const steam = steamOf(f.q);
  const named = steam ? [] : charsNamed(f.q);
  const who = (f.character >= 0 ? `${charName(f.character)} players` : "Players") + (f.opponent >= 0 ? ` against ${charName(f.opponent)}` : "");
  const order = SORT_PHRASE[f.sort][f.desc ? 0 : 1];
  const title = steam ? "The player with that Steam ID" : f.q.trim().length >= 2 ? `${who}, closest names first, then ${order}` : `${who}, ${order}`;
  const tpl = "3em 3.2em minmax(0,1fr) minmax(7em,15em) 7em 9.5em 6.5em 6.5em 7.5em";
  view().innerHTML = `
    <div class="fields">
      <div class="field"><span class="cap">Search</span><input type="search" id="pq" value="${esc(f.q)}" placeholder="A name, a character, a Steam ID or link" style="width:16em"
        ${tipAttr("Any name a player used. A character's name (3 letters or more) also finds everyone who played that character. A Steam ID or a Steam profile link finds that one account.")}></div>
      <div class="field"><span class="cap">Character</span>${charPick("pc", f.character, "Any character", 11)}</div>
      <div class="field"><span class="cap">Against</span>${charPick("po", f.opponent, "Any character", 11)}</div>
      <div class="field"><span class="cap">Best rank, from</span>${rankPick("prf", f.min_rank, "Any", 7.5)}</div>
      <div class="field"><span class="cap">to</span>${rankPick("prt", f.max_rank, "Any", 7.5)}</div>
      <div class="field"><span class="cap">Games, at least</span><input type="number" id="pg" min="0" step="50" value="${f.min_games}" style="width:8em"></div>
      <div class="field"><span class="cap">Played</span><select id="pp" style="width:9em">${[["", "Any time"], ["7", "This week"], ["30", "This month"], ["90", "Last 3 months"], ["365", "This year"]]
        .map(([v, t]) => `<option value="${v}"${f.played === v ? " selected" : ""}>${t}</option>`).join("")}</select></div>
      <div class="field blank"><span class="cap">.</span><span style="height:36px;display:flex;align-items:center">${rankedSwitch("prk", f.ranked)}</span></div>
    </div>
    <div style="font-size:1.25em;margin-top:10px">${esc(title)}</div>
    <div class="faint" id="psub">&nbsp;</div>
    ${colTitles([["pos", "#", "Place in this list", false], ["av", "", "", false], ["name", "PLAYER", "", true],
      ["characters", "CHARACTERS", "Every character they played, most played first", true], ["rank", "BEST RANK", "The highest rank they reached", true],
      ["win_rate", "WIN RATE", "Sorted by win rate adjusted for how many games it comes from: 30 wins out of 40 ranks above 3 out of 3.", true],
      ["games", "GAMES", "", true], ["uploads", "UPLOADED", "Replays they uploaded themselves: they were the one who recorded the match", true],
      ["recent", "LAST PLAYED", "", true]], f.sort, f.desc, tpl)}
    <div id="prows">${loadingHtml}</div>
    <div id="pmore" style="margin-top:6px"></div>`;
  $("#pq").addEventListener("keydown", e => { if (e.key === "Enter") set({ q: e.target.value }); });
  $("#pq").addEventListener("search", e => { if (!e.target.value) set({ q: "" }); });
  bindCharPick("pc", c => set({ character: c >= 0 ? c : "" }));
  bindCharPick("po", c => set({ opponent: c >= 0 ? c : "" }));
  bindRankPick("prf", r => set({ min_rank: r || "" }));
  bindRankPick("prt", r => set({ max_rank: r || "" }));
  $("#pg").addEventListener("change", e => set({ min_games: Math.max(0, +e.target.value || 0) }));
  $("#pp").addEventListener("change", e => set({ played: e.target.value }));
  $("#prk").addEventListener("change", e => set({ ranked: e.target.checked ? "" : "0" }));
  bindSort(view(), f.sort, f.desc, (k, d) => set({ sort: k, order: d ? "" : "asc" }), ["name"]);

  const base = { sort: f.sort, order: f.desc ? "desc" : "asc" };
  if (f.ranked) base.ranked = 1;
  if (f.character >= 0) base.character = f.character;
  if (f.opponent >= 0) base.opponent = f.opponent;
  if (steam) base.steam = steam;
  else {
    if (f.min_games > 0) base.min_games = f.min_games;
    if (f.min_rank) base.min_rank = f.min_rank;
    if (f.max_rank) base.max_rank = f.max_rank;
    if (f.played) base.active_days = f.played;
    if (f.q.trim().length >= 2) base.q = f.q.trim();
    if (named.length) base.plays = named.join(",");
  }
  let shown = 0;
  const tok = renderSeq;
  const more = async first => {
    try {
      const d = await api("/api/v2/directory" + qs({ ...base, limit: 50, offset: shown }));
      if (!current(tok) || !$("#prows")) return;
      if (first) {
        const parts = [`${Num(d.total)} players`];
        if (f.character >= 0 && f.opponent >= 0) {
          try {
            const o = await api("/api/v2/stats/overview");
            const m = (o.matchups || []).find(x => x[0] === f.character && x[1] === f.opponent);
            if (m) { const g = f.ranked ? m[4] : m[2], w = f.ranked ? m[5] : m[3]; parts.push(`${charName(f.character)} wins ${Percent(g ? w / g : 0)} of ${Num(g)} games against ${charName(f.opponent)}`); }
          } catch (e) { /* the subtitle only */ }
          if (!current(tok)) return;
        } else if (f.character >= 0) parts.push(`numbers on ${charName(f.character)} only`);
        if (named.length) parts.push(`including everyone who played ${named.slice(0, 3).map(charName).join(", ")}`);
        if (f.ranked) parts.push("games with a LV1 / AUTH player left out");
        $("#psub").textContent = parts.join("  -  ");
        $("#prows").innerHTML = d.total ? "" : `<div class="centre">${steam ? "That account has no replays on the database." : "No player matches these filters."}</div>`;
      }
      $("#prows").insertAdjacentHTML("beforeend", d.players.map((pl, i) => playerRow(pl, shown + i, tpl)).join(""));
      steamFill($("#prows"));
      shown += d.players.length;
      $("#pmore").innerHTML = shown < d.total ? '<button class="btn" style="width:100%" id="pm">Show more</button>' : "";
      if (shown < d.total) $("#pm").onclick = () => more(false);
    } catch (e) { if (current(tok)) put("#prows", failHtml(e)); }
  };
  $("#prows").addEventListener("click", e => {
    const r = e.target.closest(".prow");
    if (r) go("/player/" + r.dataset.id, { character: f.character >= 0 ? f.character : "" });
  });
  $("#prows").addEventListener("contextmenu", e => {
    const r = e.target.closest(".prow");
    if (!r) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY, playerMenu(r.dataset.id, r.dataset.name, true, f.character >= 0 ? f.character : ""));
  });
  more(true);
}

function playerRow(pl, pos, tpl) {
  const rate = pl.games ? pl.wins / pl.games : 0;
  const others = (pl.names || []).filter(n => n !== pl.name);
  const chars = pl.characters || [];
  const maxIcons = 7;
  const charTip = chars.map(c => `${charName(c[0])}  -  ${Num(c[1])} games, ${Percent(c[1] ? c[2] / c[1] : 0)} wins${c[3] ? ", best " + rankName(c[3]) : ""}`).join("\n");
  const rowTip = `${pl.name}\nRecord: ${Num(pl.wins)} - ${Num(pl.games - pl.wins)} (${Percent(rate)})\n\nClick: their profile\nRight-click: replays, Steam`;
  return `<div class="prow" data-id="${esc(pl.steamid64)}" data-name="${esc(pl.name)}" style="grid-template-columns:${tpl}"${tipAttr(rowTip)}>
    <span class="faint" style="padding-left:12px">${pos + 1}</span>
    ${avatar(pl.name, 2.4, pl.steamid64)}
    <span style="min-width:0;padding-left:12px"${others.length ? tipAttr(pl.name + "\n\nAlso played as:\n  " + others.join("\n  ")) : ""}>
      <span style="display:block;font-size:1.08em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${pname(pl.name, pl.steamid64)}</span>
      ${others.length ? `<span class="faint" style="display:block;font-size:.82em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">aka ${others.map(n => pname(n, pl.steamid64)).join(", ")}</span>` : ""}</span>
    <span style="display:flex;align-items:center;gap:3px;overflow:hidden"${tipAttr(charTip)}>${chars.slice(0, maxIcons).map(c => icon(c[0], "ic155")).join("")}${chars.length > maxIcons ? `<span class="faint" style="margin-left:4px">+${chars.length - maxIcons}</span>` : ""}</span>
    <span>${rankBadge(pl.max_level)}</span>
    <span class="rate" style="padding-right:1em">${rateBar(rate)}<span style="color:${rateColour(rate)};width:3em">${Percent(rate)}</span></span>
    <span class="soft">${Num(pl.games)}</span><span class="faint">${Num(pl.uploads)}</span><span class="faint">${Ago(pl.last_played)}</span></div>`;
}

// =============================================================================================
// Profile (/api/v2/players/<id>/profile, ReplayStatsView DrawProfile): who they are, their
// highest rank, every character, matchups, the players they met most, when they play, their rank
// over time and their matches. The character chips filter everything under them.
const prof = { muSort: "games", muDesc: true, opSort: "games", opDesc: true, chSort: "games", chDesc: true,
  ranked: true, year: "", key: "", clock: "" };
// Best / worst matchup: at least this many games (then the lower number, for newer players), so
// that 2 wins out of 2 games is not anyone's best matchup. The server uses the same rule.
const MATCHUP_MIN = [20, 5];
const tzName = z => "UTC" + (z >= 0 ? "+" : "-") + Math.floor(Math.abs(z) / 60) + (Math.abs(z) % 60 ? ":" + String(Math.abs(z) % 60).padStart(2, "0") : "");
const standingText = s => {
  if (!s || !s.ranked_players) return "";
  const top = Math.max(0.1, 100 * (s.higher + 1) / s.ranked_players);
  return `Top ${top < 1 ? top.toFixed(1) : Math.round(top)}% of ${Num(s.ranked_players)} ranked players`;
};
const standingTip = (s, what) => s ? `${Num(s.higher)} of ${Num(s.ranked_players)} ranked players${what} reached a higher rank; ${Num(s.same - 1)} others reached the same one.` : "";

async function pagePlayer(id, p) {
  const tok = renderSeq;
  view().innerHTML = loadingHtml;
  const sel = p.character !== undefined && p.character !== "" ? +p.character : -1;
  // One call: the profile and the Steam names the server knows (the rank chart asks for its own).
  let pr;
  try { pr = await api(`/api/v2/players/${encodeURIComponent(id)}/profile${sel >= 0 ? "?character=" + sel : ""}`); }
  catch (e) {
    if (!isPlayerNotFound(e)) throw e;   // the server failed: render() shows "Could not load this."
    if (current(tok)) playerNotFound(id);
    return;
  }
  if (!current(tok)) return;
  steamSeed(pr.steam);
  if (prof.key !== id + "_" + sel) { prof.year = ""; prof.key = id + "_" + sel; }
  const chars = pr.characters || [];
  const all = chars.reduce((a, c) => ({ g: a.g + c.games, w: a.w + c.wins }), { g: 0, w: 0 });
  const rate = pr.games ? pr.wins / pr.games : 0;
  const br = pr.best_rank, cr = pr.character_rank;
  const shown = sel >= 0 ? (cr ? { level: cr.level, reached: cr.reached, character: sel, s: cr } : null) : (br ? { level: br.level, reached: br.reached, character: br.character, s: br } : null);
  const [R, G, B] = rankRgb(shown ? shown.level : 0);
  const selName = sel >= 0 ? charName(sel) : "";
  // Their favourites from the replay headers (migration 012): the stage behind their header, their
  // signature colour on the character art and as the header's tint, their song.
  const T = pr.tastes || [];
  const tops = (kind, f) => T.filter(t => t[0] === kind && (!f || f(t))).sort((a, b) => b[3] - a[3]);
  const total = (kind, f) => tops(kind, f).reduce((a, t) => a + t[3], 0);
  const favStage = tops(1)[0], favSong = tops(2)[0];
  const colourOf = c => { const l = tops(3, t => t[1] === c); return l.length ? l[0][2] : null; };
  const artChar = shown ? shown.character : sel >= 0 ? sel : chars[0] ? chars[0].character : -1;
  const sigChar = sel >= 0 ? sel : chars[0] ? chars[0].character : -1;
  const sig = sigChar >= 0 ? colourOf(sigChar) : null;
  const sigGames = sigChar >= 0 ? total(3, t => t[1] === sigChar) : 0;
  const sigShare = sig != null && sigGames ? tops(3, t => t[1] === sigChar)[0][3] / sigGames : 0;
  const accent = (c, slot) => slot != null && GAME.accents && GAME.accents[c] ? GAME.accents[c][slot] : "";
  const sigRgb = accent(artChar, colourOf(artChar));
  const online = total(4, t => t[1] === 1), local = total(4, t => t[1] === 0);
  const styC = sel >= 0 ? (t => t[1] === sel) : null;
  const stylish = total(5, t => t[2] === 1 && (!styC || styC(t))), styAll = total(5, styC);
  const stageTot = total(1), songTot = total(2);
  const rankTip = shown ? rtip({ t: `${rankName(shown.level)} on ${charName(shown.character)}`, i: shown.character,
    s: shown.reached ? "First reached " + Day(shown.reached) : "",
    r: [["Ranked players" + (sel >= 0 ? " of " + selName : ""), Num(shown.s.ranked_players)], ["Reached a higher rank", Num(shown.s.higher), rankColour(Math.min(40, shown.level + 1))],
      ["Reached the same one", Num(Math.max(0, shown.s.same - 1))], ["Standing", standingText(shown.s).replace(/ of .*/, ""), rankColour(shown.level)]] }) : "";
  view().innerHTML = `
    <button class="chip back" id="pback">&lt; Back</button>
    <section class="hero${favStage ? " staged" : ""}" id="phead" style="--rk:${R},${G},${B}${sigRgb ? ";--sig:" + sigRgb : ""}">
      ${favStage && stageImg(favStage[1]) ? `<div class="hero-bg" style="background-image:url(${stageImg(favStage[1])})"${tipAttr("Their most played stage: " + stageName(favStage[1]))}></div>` : ""}
      <div class="hero-main">
        ${avatar(pr.name, 6.5, id)}
        <div class="hero-id">
          <div class="hero-name">${pname(pr.name, id)}</div>
          ${pr.names.length ? `<div class="hero-aka"${tipAttr("Also played as:\n" + pr.names.join("\n"))}>aka ${pr.names.slice(0, 6).map(n => pname(n, id)).join(", ")}${pr.names.length > 6 ? ` +${pr.names.length - 6}` : ""}</div>` : ""}
          <div class="hero-links">
            <button class="idchip" id="copyid"${tipAttr("Click: copy their Steam ID")}><span class="faint">Steam ID</span> ${esc(id)}</button>
            <a class="btn sm" href="https://steamcommunity.com/profiles/${esc(id)}" target="_blank" rel="noopener">Steam profile</a>
            <a class="btn sm" href="steam://friends/add/${esc(id)}">Add friend</a>
            <a class="btn sm primary" id="allreps" href="#/replays${qs({ player: id, pname: pr.name, character: sel >= 0 ? sel : "" })}">All their replays</a>
          </div>
        </div>
      </div>
      <div class="hero-rank"${rankTip}>
        ${artChar >= 0 ? spr(artChar, "hero-art", colourOf(artChar)) : ""}
        <div class="hero-rtext">
        <div class="cap">${sel >= 0 ? "HIGHEST RANK ON " + esc(selName.toUpperCase()) : "HIGHEST RANK"}</div>
        ${shown ? `<div class="rk">${esc(rankName(shown.level))}</div>
          <div class="soft">${sel >= 0 ? "" : "on " + esc(charName(shown.character)) + "  ·  "}${shown.reached ? "first reached " + esc(Day(shown.reached)) : ""}</div>
          <div class="faint">${esc(standingText(shown.s))}</div>`
        : `<div class="rk none">Unranked</div><div class="faint">${sel >= 0 ? "Never ranked up " + esc(selName) : "No ranked level in their replays"}</div>`}
        </div>
      </div>
    </section>
    <div class="tiles">
      <div class="stile"><div class="lbl">Games${sel >= 0 ? " as " + esc(selName) : ""}</div><div class="v">${Num(pr.games)}</div>
        <div class="faint">${sel >= 0 ? Percent(all.g ? pr.games / all.g : 0) + " of all " + Num(all.g) : "in the database"}</div></div>
      <div class="stile"><div class="lbl">Win rate</div><div class="v" style="color:${rateColour(rate)}">${(100 * rate).toFixed(1)}%</div>
        <div class="faint">${Num(pr.wins)} W  -  ${Num(pr.games - pr.wins)} L</div></div>
      <div class="stile"><div class="lbl">Characters</div><div class="v">${chars.length}</div>
        <div class="ticons">${chars.slice(0, 6).map(c => `<span${rtip({ t: charName(c.character), i: c.character, r: [["Games", Num(c.games)], ["Win rate", Percent(c.games ? c.wins / c.games : 0), rateColour(c.games ? c.wins / c.games : 0)]] })}>${icon(c.character, "ic19")}</span>`).join("")}${chars.length > 6 ? `<span class="faint">+${chars.length - 6}</span>` : ""}</div></div>
      <div class="stile"><div class="lbl">Last played</div><div class="v sm">${esc(Ago(pr.last_played))}</div>
        <div class="faint">${esc(Day(pr.last_played))}</div></div>
      <div class="stile"${tipAttr("Replays they uploaded themselves: they were the one who recorded the match")}><div class="lbl">Uploaded by them</div><div class="v">${Num(pr.uploads)}</div>
        <div class="faint">${Percent(pr.replays ? pr.uploads / pr.replays : 0)} of their replays</div></div>
    </div>
    ${T.length ? `<div class="favs">
      <div class="fav stg"${favStage && stageImg(favStage[1]) ? ` style="background-image:linear-gradient(90deg, var(--panel) 30%, rgba(0,0,0,.25)), url(${stageImg(favStage[1])})"` : ""}>
        <div class="lbl">Favourite stage</div><div class="v ell">${favStage ? esc(stageName(favStage[1])) : "-"}</div>
        <div class="faint">${favStage ? `${Percent(favStage[3] / stageTot)} of their matches` : "not known yet"}</div></div>
      <div class="fav"><div class="lbl">Favourite music</div><div class="v ell">${favSong ? `<span class="note">&#9835;</span> ${esc(musicName(favSong[1]))}` : "-"}</div>
        <div class="faint">${favSong ? `${Percent(favSong[3] / songTot)} of their matches` : "not known yet"}</div></div>
      <div class="fav col"${sig != null ? tipAttr(`${charName(sigChar)}'s colours they pick most:\n` + tops(3, t => t[1] === sigChar).slice(0, 5).map(t => `${colourName(t[2])}: ${Percent(t[3] / sigGames)}`).join("\n")) : ""}>
        ${sig != null ? spr(sigChar, "favart", sig) : ""}<div><div class="lbl">Signature colour</div>
        <div class="v"${sig != null ? ` style="color:${accent(sigChar, sig)}"` : ""}>${sig != null ? esc(colourName(sig)) : "-"}</div>
        <div class="faint">${sig != null ? `on ${esc(charName(sigChar))}, ${Percent(sigShare)} of the time` : "not known yet"}</div></div></div>
      <div class="fav"><div class="lbl">How they play</div><div class="v">${online + local ? Percent(online / (online + local)) + " online" : "-"}</div>
        <div class="faint">${styAll ? `${Percent(stylish / styAll)} with Stylish controls${sel >= 0 ? " as " + esc(selName) : ""}` : ""}${local ? `  ·  ${Num(local)} on one PC` : ""}</div></div>
    </div>` : ""}
    <div class="filterbar"><span class="cap small faint">VIEW WITH</span>
      <button class="fchip${sel < 0 ? " on" : ""}" data-c="-1"><b>All characters</b><span class="n">${Num(all.g)}</span></button>
      ${chars.map(c => `<button class="fchip${c.character === sel ? " on" : ""}" data-c="${c.character}"${rtip({ t: charName(c.character), i: c.character,
        r: [["Games", Num(c.games)], ["Win rate", Percent(c.games ? c.wins / c.games : 0), rateColour(c.games ? c.wins / c.games : 0)], ["Highest rank", rankName(c.max_level), rankColour(c.max_level)]],
        h: [c.character === sel ? "Click: every character" : "Click: only " + charName(c.character)] })}>
        ${icon(c.character, "ic16")}<span>${esc(charName(c.character))}</span><span class="n">${Num(c.games)}</span>${c.max_level ? `<i class="dot" style="background:${rankColour(c.max_level)}"></i>` : ""}</button>`).join("")}
    </div>
    <div class="prow2">
      <div class="card" id="phours"></div>
      <div class="mustack"><div id="pbest"></div><div id="pworst"></div></div>
    </div>
    <div class="prow3">
      <div class="card" id="pchars"></div><div class="card" id="pmu"></div><div class="card" id="popp"></div>
    </div>
    <div class="prow4">
      <div class="card" id="prank"></div><div class="card" id="phist"></div>
    </div>`;
  steamFill($("#phead"));
  $("#pback").onclick = () => history.length > 1 ? history.back() : go("/players");
  $("#copyid").onclick = e => { navigator.clipboard && navigator.clipboard.writeText(id); e.currentTarget.classList.add("done"); };
  $("#phead").addEventListener("contextmenu", e => { e.preventDefault(); openMenu(e.clientX, e.clientY, playerMenu(id, fullName(pr.name, id), false)); });
  $("#allreps").addEventListener("click", e => { e.preventDefault(); go("/replays", { player: id, pname: fullName(pr.name, id), character: sel >= 0 ? sel : "" }); });
  view().querySelectorAll(".fchip").forEach(c => c.addEventListener("click", () => location.replace("#/player/" + id + (+c.dataset.c >= 0 ? "?character=" + c.dataset.c : ""))));
  const ctx = { id, pr, sel, name: () => fullName(pr.name, id) };
  profileHours(pr);
  profileMatchups(ctx);
  profileChars(id, pr, sel);
  profileOpponents(ctx);
  profileRanks(ctx);
  // The match history is the only part read from the replays themselves: asked for when it is
  // about to come into view (at once on a tall screen).
  whenVisible($("#phist"), () => profileHistory(id, pr, sel));
}

// A player's name as the page shows it: the Steam name when the replay cut it ("...").
function fullName(stored, steam) {
  const p = steamKnown.get(String(steam)), kept = stored || "";
  if (!p || !p.name || !kept.endsWith("...")) return kept;
  return [p.name, ...(p.aliases || [])].find(n => n.startsWith(kept.slice(0, -3))) || kept;
}
function whenVisible(el, run) {
  if (!el) return;
  if (!("IntersectionObserver" in window)) { run(); return; }
  const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); run(); } }, { rootMargin: "300px" });
  io.observe(el);
}

// Play times: a bar per hour of the day, in their time (their own UTC offset, when they uploaded
// replays themselves), your time or UTC.
function profileHours(pr) {
  const el = $("#phours");
  const mine = -new Date().getTimezoneOffset();
  const clocks = [];
  if (pr.tz != null) clocks.push(["their", `Their time (${tzName(pr.tz)})`, pr.tz]);
  clocks.push(["yours", `Your time (${tzName(mine)})`, mine], ["utc", "UTC", 0]);
  if (!clocks.some(c => c[0] === prof.clock)) prof.clock = clocks[0][0];
  const [, clockName, off] = clocks.find(c => c[0] === prof.clock);
  const shift = Math.round(off / 60);
  const h = Array.from({ length: 24 }, (_, i) => pr.hours_utc[((i - shift) % 24 + 24) % 24]);
  const top = Math.max(1, ...h), total = pr.hours_games;
  let peak = 0; h.forEach((v, i) => { if (v > h[peak]) peak = i; });
  const hh = i => String(i).padStart(2, "0") + ":00";
  el.innerHTML = `<div class="ttl">Play times</div>
    <div class="sub">${total ? `When their ${Num(total)} matches with a known time were played. Busiest: ${hh(peak)}-${hh((peak + 1) % 24)}` : "No match of theirs has a known time of day."}</div>
    <div class="seg" id="pclock">${clocks.map(c => `<button class="${c[0] === prof.clock ? "on" : ""}" data-k="${c[0]}">${esc(c[1])}</button>`).join("")}</div>
    <div class="hbars">${h.map((v, i) => `<div class="hb"${rtip({ t: `${hh(i)} - ${hh((i + 1) % 24)}`, s: clockName,
      r: [["Matches", Num(v)], ["Share of the day", Percent(total ? v / total : 0)]], h: i === peak && v ? ["Their busiest hour"] : [] })}><i style="height:${Math.max(v ? 3 : 0, 100 * v / top)}%;opacity:${0.35 + 0.65 * v / top}"></i></div>`).join("")}</div>
    <div class="haxis">${h.map((v, i) => `<span>${i % 3 === 0 ? i : ""}</span>`).join("")}</div>`;
  el.querySelectorAll("#pclock button").forEach(b => b.addEventListener("click", () => { prof.clock = b.dataset.k; profileHours(pr); }));
}

function muRows(pr) {
  const any = pr.matchups.some(m => m[3] > 0);
  const ranked = prof.ranked && any;
  return { any, ranked, rows: pr.matchups.map(m => ({ c: m[0], g: ranked ? m[3] : m[1], w: ranked ? m[4] : m[2] })).filter(r => r.g > 0) };
}
// A profile link (a right-click on a name, the mod's "Replay database profile") to an account
// with nothing on the database: say so, and why, instead of an error.
function playerNotFound(id) {
  view().innerHTML = `
    <button class="chip back" id="pback">&lt; Back</button>
    <div class="centre nf-wrap"><div class="nf" id="nf">
      ${avatar("?", 5.5, id)}
      <div class="nf-t">No replays from this player yet</div>
      <p class="soft">Nothing from this Steam account is on the replay database. Their matches show up here once they
        play online against someone who uploads replays with the Improvement Mod, unless they have turned replay uploads off.</p>
      <div class="nf-acts">
        <button class="idchip" id="copyid"${tipAttr("Click: copy their Steam ID")}><span class="faint">Steam ID</span> ${esc(id)}</button>
        <a class="btn sm" href="https://steamcommunity.com/profiles/${esc(id)}" target="_blank" rel="noopener">Steam profile</a>
        <a class="btn sm" href="#/players">Find a player</a>
      </div>
    </div></div>`;
  steamFill($("#nf"));
  $("#pback").onclick = () => history.length > 1 ? history.back() : go("/players");
  $("#copyid").onclick = e => { navigator.clipboard && navigator.clipboard.writeText(id); e.currentTarget.classList.add("done"); };
}

// The replays behind a number on the profile: this player (by id, their name shown), the
// character chosen above, and the opponent's character or account; newest matches first.
function profileReplays(ctx, extra) {
  go("/replays", { player: ctx.id, pname: ctx.name(), character: ctx.sel >= 0 ? ctx.sel : "", sort: "newest", ...extra });
}
function muTip(ctx, r, need) {
  const who = ctx.sel >= 0 ? charName(ctx.sel) : ctx.name();
  const rate = r.w / r.g;
  return rtip({ t: `${who} vs ${charName(r.c)}`, i: r.c, r: [["Win rate", Percent(rate), rateColour(rate)], ["Record", `${Num(r.w)} W - ${Num(r.g - r.w)} L`], ["Games", Num(r.g)]],
    n: need ? `Best and worst count only matchups with ${need}+ games.` : (prof.ranked ? "Games with a LV1 / AUTH player left out." : ""), h: ["Click: these replays"] });
}
function muCard(el, r, best, ctx, need) {
  if (!r) { el.innerHTML = `<div class="mucard none"><div class="cap small">${best ? "BEST" : "WORST"} MATCHUP</div><div class="faint">Not enough games yet (${need}+ against a character)</div></div>`; return; }
  const rate = r.w / r.g;
  el.innerHTML = `<div class="mucard ${best ? "good" : "bad"}"${muTip(ctx, r, need)}>
    ${spr(r.c, "muart")}
    <div class="cap small">${best ? "BEST" : "WORST"} MATCHUP</div>
    <div class="mu-vs">vs ${esc(charName(r.c))}</div>
    <div class="mu-n"><span class="pct">${Percent(rate)}</span><span class="faint">${Num(r.w)}-${Num(r.g - r.w)}  ·  ${Num(r.g)} games</span></div></div>`;
  el.firstElementChild.addEventListener("click", () => profileReplays(ctx, { opponent_character: r.c }));
}

function profileMatchups(ctx) {
  const { pr } = ctx;
  const el = $("#pmu");
  const { any, ranked, rows } = muRows(pr);
  // best / worst first: the same rows, the same switch
  let need = MATCHUP_MIN[0], ok = [];
  for (const n of MATCHUP_MIN) { need = n; ok = rows.filter(r => r.g >= n); if (ok.length >= 2) break; }
  // highest / lowest win rate; a tie goes to the one with more games
  const pick = worst => ok.length >= 2 ? ok.reduce((m, r) => { const d = r.w / r.g - m.w / m.g; return (worst ? d < 0 : d > 0) || (d === 0 && r.g > m.g) ? r : m; }) : null;
  muCard($("#pbest"), pick(false), true, ctx, need);
  muCard($("#pworst"), pick(true), false, ctx, need);
  rows.sort((x, y) => {
    const c = prof.muSort === "name" ? charName(x.c).localeCompare(charName(y.c)) : prof.muSort === "rate" ? x.w / x.g - y.w / y.g : x.g - y.g;
    return c === 0 ? y.g - x.g : prof.muDesc ? -c : c;
  });
  const top = Math.max(1, ...rows.map(r => r.g));
  const tpl = "minmax(0,1fr) minmax(6em,9em) 8.5em", gap = "10px";
  el.innerHTML = `<div class="ttl">Matchups <span class="faint">vs each character</span></div>
    <div class="subsw">${rankedSwitch("pmr", ranked, any)}</div>
    ${colTitles([["name", "OPPONENT", "", true], ["games", "GAMES", "", true, "r"], ["rate", "WIN RATE", "", true, "r"]], prof.muSort, prof.muDesc, tpl, gap)}
    <div class="scroll">${rows.length ? rows.map(r => {
      const rate = r.w / r.g;
      return `<div class="lrow" data-c="${r.c}" style="grid-template-columns:${tpl};column-gap:${gap}"${muTip(ctx, r, 0)}>
        <span class="cell">${icon(r.c)}<span class="ell">${esc(charName(r.c))}</span></span>
        <span class="cell"><span class="pbar" style="height:6px;flex:1"><i style="width:${100 * r.g / top}%;min-width:6px"></i></span><span class="soft num" style="min-width:3.2em;text-align:right">${Num(r.g)}</span></span>
        <span class="rate ar">${rateBar(rate)}<span class="num" style="color:${rateColour(rate)};min-width:2.6em;text-align:right">${Percent(rate)}</span></span></div>`;
    }).join("") : '<div class="centre faint" style="min-height:8em">No games here.</div>'}</div>`;
  const sw = $("#pmr");
  if (sw) sw.addEventListener("change", e => { prof.ranked = e.target.checked; profileMatchups(ctx); });
  bindSort(el, prof.muSort, prof.muDesc, (k, d) => { prof.muSort = k; prof.muDesc = d; profileMatchups(ctx); }, ["name"]);
  el.querySelectorAll(".lrow").forEach(r => r.addEventListener("click", () => profileReplays(ctx, { opponent_character: r.dataset.c })));
}

// Most played characters: highest rank, games, win rate. A click filters the page to it.
function profileChars(id, pr, sel) {
  const el = $("#pchars");
  const rows = pr.characters.slice();
  rows.sort((x, y) => {
    const c = prof.chSort === "name" ? charName(x.character).localeCompare(charName(y.character)) : prof.chSort === "rank" ? (x.max_level || 0) - (y.max_level || 0)
      : prof.chSort === "rate" ? x.wins / x.games - y.wins / y.games : x.games - y.games;
    return c === 0 ? y.games - x.games : prof.chDesc ? -c : c;
  });
  const tpl = "minmax(0,1fr) 6em 4.5em 3.5em", gap = "10px";
  el.innerHTML = `<div class="ttl">Most played <span class="faint">${pr.characters.length} ${pr.characters.length === 1 ? "character" : "characters"}</span></div>
    ${colTitles([["name", "CHARACTER", "", true], ["rank", "HIGHEST", "The highest rank they reached on the character", true], ["games", "GAMES", "", true, "r"], ["rate", "WR", "Win rate", true, "r"]], prof.chSort, prof.chDesc, tpl, gap)}
    <div class="scroll">${rows.map(c => {
      const rate = c.games ? c.wins / c.games : 0;
      const tip = rtip({ t: charName(c.character), i: c.character, s: "Last played " + Ago(c.last_played),
        r: [["Games", Num(c.games)], ["Win rate", Percent(rate), rateColour(rate)], ["Record", `${Num(c.wins)} W - ${Num(c.games - c.wins)} L`],
          ["Highest rank", rankName(c.max_level), rankColour(c.max_level)], ...(c.max_level_reached ? [["First reached", Day(c.max_level_reached)]] : [])],
        h: [c.character === sel ? "Click: every character" : "Click: only " + charName(c.character)] });
      return `<div class="lrow${c.character === sel ? " on" : ""}" data-c="${c.character}" style="grid-template-columns:${tpl};column-gap:${gap}"${tip}>
        <span class="cell">${icon(c.character)}<span class="ell">${esc(charName(c.character))}</span></span>
        <span>${c.max_level ? `<span class="rank sm" style="color:${rankColour(c.max_level)}">${esc(rankName(c.max_level))}</span>` : '<span class="faint">-</span>'}</span>
        <span class="soft num ar">${Num(c.games)}</span><span class="num ar" style="color:${rateColour(rate)}">${Percent(rate)}</span></div>`;
    }).join("")}</div>`;
  bindSort(el, prof.chSort, prof.chDesc, (k, d) => { prof.chSort = k; prof.chDesc = d; profileChars(id, pr, sel); }, ["name"]);
  el.querySelectorAll(".lrow").forEach(r => r.addEventListener("click", () => location.replace("#/player/" + id + (+r.dataset.c === sel ? "" : "?character=" + r.dataset.c))));
}

// The players they met most (the first 100 by games), sortable. "Last" is their last replay
// together in the database (both players' Steam IDs on it), not the last time either played.
function profileOpponents(ctx) {
  const { pr } = ctx;
  const el = $("#popp");
  const rows = pr.opponents.slice();
  rows.sort((x, y) => {
    const c = prof.opSort === "name" ? (x.name || "").localeCompare(y.name || "") : prof.opSort === "rate" ? x.wins / x.games - y.wins / y.games
      : prof.opSort === "recent" ? (x.last_played || "").localeCompare(y.last_played || "") : x.games - y.games;
    return c === 0 ? y.games - x.games : prof.opDesc ? -c : c;
  });
  const tpl = "minmax(0,1fr) 4.2em 3.4em 7.4em", gap = "10px";
  el.innerHTML = `<div class="ttl">Most played against <span class="faint">${Num(pr.opponents_total)} players</span></div>
    ${colTitles([["name", "PLAYER", "", true], ["games", "GAMES", "", true, "r"], ["rate", "WR", "Their win rate against this player", true, "r"],
      ["recent", "LAST GAME", "Their last replay together in the database", true, "r"]], prof.opSort, prof.opDesc, tpl, gap)}
    <div class="scroll">${rows.length ? rows.map(o => {
      const rate = o.games ? o.wins / o.games : 0;
      const tip = rtip({ t: o.name, s: ctx.sel >= 0 ? `Against them as ${charName(ctx.sel)}` : "",
        r: [["Games together", Num(o.games)], [`${ctx.name()}'s win rate`, Percent(rate), rateColour(rate)], ["Record", `${Num(o.wins)} W - ${Num(o.games - o.wins)} L`],
          ["Last replay together", o.last_played ? `${Day(o.last_played)} (${Ago(o.last_played)})` : "-"]],
        h: ["Click: the replays of these two", "Right-click: their profile, Steam"] });
      return `<div class="lrow" data-id="${esc(o.steamid64)}" data-name="${esc(o.name)}" style="grid-template-columns:${tpl};column-gap:${gap}"${tip}>
        <span class="cell">${avatar(o.name, 1.7, o.steamid64)}<span class="ell">${pname(o.name, o.steamid64)}</span></span>
        <span class="soft num ar">${Num(o.games)}</span><span class="num ar" style="color:${rateColour(rate)}">${Percent(rate)}</span><span class="faint num ar"><span class="agol">${esc(Ago(o.last_played))}</span><span class="agos">${esc(Ago(o.last_played).replace(/ months? ago/, " mo").replace(/ years? ago/, " y").replace(/ days ago/, " d").replace(" h ago", " h"))}</span></span></div>`;
    }).join("") : '<div class="centre faint" style="min-height:8em">No other player here.</div>'}</div>`;
  bindSort(el, prof.opSort, prof.opDesc, (k, d) => { prof.opSort = k; prof.opDesc = d; profileOpponents(ctx); }, ["name"]);
  el.querySelectorAll(".lrow").forEach(r => {
    r.addEventListener("click", () => profileReplays(ctx, { opponent: r.dataset.id, oname: fullName(r.dataset.name, r.dataset.id) }));
    r.addEventListener("contextmenu", e => { e.preventDefault(); openMenu(e.clientX, e.clientY, playerMenu(r.dataset.id, fullName(r.dataset.name, r.dataset.id), true)); });
  });
  steamApply(el);
  steamFill(el);
}

// Their matches, newest first, 30 at a time.
async function profileHistory(id, pr, sel, cursor, keep) {
  const el = $("#phist");
  if (!el) return;
  if (!keep) el.innerHTML = `<div class="ttl">Match history${sel >= 0 ? ` <span class="faint">as ${esc(charName(sel))}</span>` : ""}</div><div class="sub">Newest first. Click a name for their profile.</div><div class="scroll" id="phl">${loadingHtml}</div>`;
  const list = $("#phl");
  let d;
  try { d = await api("/api/v2/replays" + qs({ player: id, character: sel >= 0 ? sel : "", limit: 30, sort: "newest", cursor: cursor || "" })); }
  catch (e) { put(list, failHtml(e)); return; }
  if (!list.isConnected) return;
  const rows = (d.replays || []).map(r => histRow(r, id)).join("");
  const more = d.next_cursor ? `<button class="btn ghost wide" id="phmore">Show more</button>` : "";
  if (!keep) list.innerHTML = rows || '<div class="centre faint" style="min-height:8em">No matches.</div>';
  else { const b = $("#phmore"); if (b) b.remove(); list.insertAdjacentHTML("beforeend", rows); }
  if (more) list.insertAdjacentHTML("beforeend", more);
  const b = $("#phmore");
  if (b) b.onclick = () => { b.disabled = true; b.textContent = "Loading..."; profileHistory(id, pr, sel, d.next_cursor, true); };
  steamApply(list);
  steamFill(list);
}
// One match of a profile's history. Same fields as a Replays row (replayRow), from the profile's
// side: result and rounds, both characters in their colours, the stage, the opponent (character,
// rank, Stylish), the music and the length (Local when played on one PC), when, watch / download.
// The mod's Match history (ReplayStatsView DrawMatchHistory) shows the same, in the same order.
function histRow(r, id) {
  const me = String(r.p1_steamid64) === id ? 1 : 2, them = 3 - me;
  const won = String(r.winner) === String(me - 1);
  const oid = String(r["p" + them + "_steamid64"]), oname = r["p" + them] || "Offline player";
  const olv = r["p" + them + "_level"], mlv = r["p" + me + "_level"];
  const w = matchWhen(r);
  const opp = oid === "0" ? `<span class="nm">${esc(oname)}</span>` : `<a class="nm" href="#/player/${esc(oid)}">${pname(oname, oid)}</a>`;
  const rt = roundsText(r, me);
  const who = s => charName(r["p" + s + "_toon"]) + (r["p" + s + "_color"] != null ? ", " + colourName(r["p" + s + "_color"]) : "");
  const myTip = [who(me), mlv > 0 ? "Rank: " + rankName(mlv) : "", r["p" + me + "_stylish"] ? "Stylish controls" : ""].filter(Boolean).join("\n");
  const sty = r["p" + them + "_stylish"] ? ` <span class="tag"${tipAttr("Played with Stylish controls")}>Stylish</span>` : "";
  const local = r.netplay === 0 ? `<span class="tag"${tipAttr("Played on one PC (local versus)")}>Local</span>` : "";
  return `<div class="hrow ${won ? "w" : "l"}">
    <span class="res">${won ? "WIN" : "LOSS"}${rt.sc ? `<span class="sc"${tipAttr(rt.tip)}>${rt.sc}</span>` : ""}</span>
    <span class="hm"><span${tipAttr(myTip)}>${spr(r["p" + me + "_toon"], "ic2 flip", r["p" + me + "_color"])}</span><span class="vs">vs</span><span${tipAttr(who(them))}>${spr(r["p" + them + "_toon"], "ic2", r["p" + them + "_color"])}</span></span>
    ${stageHtml(r, "hs")}
    <span class="ho"><span class="ell">${opp}</span><span class="sl ell">${esc(charName(r["p" + them + "_toon"]))}${olv ? `  ·  <span style="color:${rankColour(olv)}">${esc(rankName(olv))}</span>` : ""}${sty}</span></span>
    <span class="hx">${musicHtml(r)}<span class="sl"${tipAttr(rt.tip)}>${rt.len || ""}${local ? (rt.len ? " &middot; " : "") + local : ""}</span></span>
    <span class="hd"${tipAttr(w.tip)}><span>${esc(w.d)}</span><span class="faint">${esc(w.t)}</span></span>
    <span class="ha"><a class="btn ib sm" href="${playUrl(r.filename)}"${tipAttr(WATCH_TIP)}>${EYE}</a><a class="btn ib sm" href="${downloadUrl(r.filename)}" download${tipAttr(SAVE_TIP)}>${DOWNLOAD}</a></span></div>`;
}
// The match's music, with the note: "" when the replay does not say.
function musicHtml(r) {
  return r.bgm != null ? `<span class="mus ell"${tipAttr("Music: " + musicName(r.bgm))}><span class="note">&#9835;</span> ${esc(musicName(r.bgm))}</span>` : "";
}

// Rank over time: one line through every ranked match (/rank_series), oldest to newest. With
// "All characters" each ranked character keeps its own line (ranks are per character: one line
// hopping between two characters' ranks every other match would be a solid block).
//
// The x axis is the match number, not the calendar: every match gets the same width, so a busy
// month is as readable as a quiet one; two weeks or more without ranked games is a narrow break with
// how long it lasted, so time off shows without taking up the chart. Dates label the axis.
// Thousands of matches: the line is drawn per pixel column (first, lowest, highest and last rank
// of the matches in it), the hover finds the exact match.
const RANK_GAP = 14 * 86400;   // seconds between two matches that count as time off
const CHAR_LINE = ["rgb(69,143,245)", "rgb(240,160,70)", "rgb(92,209,133)", "rgb(214,112,214)"];

function rankSeries(s) {
  const n = s.count || 0, t = new Array(n), out = { n, t, lv: s.lv, oc: s.oc, ol: s.ol, w: s.w, ch: s.ch || null };
  let at = s.t0 || 0;
  for (let i = 0; i < n; ++i) { at += s.dt[i]; t[i] = at; }
  return out;
}
function rankSlice(s, keep) {   // the matches whose index passes keep(i)
  const idx = []; for (let i = 0; i < s.n; ++i) if (keep(i)) idx.push(i);
  const pick = a => a ? idx.map(i => a[i]) : null;
  return { n: idx.length, t: pick(s.t), lv: pick(s.lv), oc: pick(s.oc), ol: pick(s.ol), w: idx.map(i => s.w[i]).join(""), ch: pick(s.ch) };
}
const localYear = t => new Date(t * 1000).getFullYear();
const whenText = t => { const d = new Date(t * 1000); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`; };
const spanText = sec => { const d = Math.round(sec / 86400); return d >= 60 ? Math.round(d / 30.4) + " months" : d >= 14 ? Math.round(d / 7) + " weeks" : d + " days"; };

async function profileRanks(ctx) {
  const { id, sel } = ctx, el = $("#prank");
  if (!el) return;
  const head = `<div class="ttl">Rank over time${sel >= 0 ? ` <span class="faint">on ${esc(charName(sel))}</span>` : ""}</div>`;
  el.innerHTML = head + loadingHtml;
  let raw;
  try { raw = await api(`/api/v2/players/${encodeURIComponent(id)}/rank_series${sel >= 0 ? "?character=" + sel : ""}`); }
  catch (e) { put(el, head + failHtml(e)); return; }
  if (!el.isConnected) return;
  const all = rankSeries(raw);
  const years = new Map();
  for (let i = 0; i < all.n; ++i) {
    const y = localYear(all.t[i]), o = years.get(y) || { year: y, games: 0, best: 0 };
    o.games++; o.best = Math.max(o.best, all.lv[i]); years.set(y, o);
  }
  const ys = [...years.values()].sort((a, b) => b.year - a.year);
  if (prof.year && !years.has(+prof.year)) prof.year = "";
  const s = prof.year ? rankSlice(all, i => localYear(all.t[i]) === +prof.year) : all;
  // the characters with a line, most matches first (All characters)
  const per = new Map();
  if (s.ch) for (let i = 0; i < s.n; ++i) per.set(s.ch[i], (per.get(s.ch[i]) || 0) + 1);
  const lines = s.ch ? [...per.entries()].sort((a, b) => b[1] - a[1]).map(([c], k) => ({ c, colour: CHAR_LINE[k] || "rgb(140,150,165)" })) : [{ c: sel, colour: null }];
  const sub = !all.n ? "" : `${Num(s.n)} ranked match${s.n === 1 ? "" : "es"}${prof.year ? " in " + prof.year : ""}, oldest to newest${s.ch && lines.length > 1 ? ", a line per character" : ""}`;
  el.innerHTML = head + `<div class="sub">${sub || "Their rank in every ranked match"}</div>
    ${ys.length ? `<select id="pyear" style="position:absolute;top:16px;right:20px;width:11em"${tipAttr("One year at a time, with the highest rank of each year")}>
      <option value="">Every year</option>${ys.map(y => `<option value="${y.year}"${String(prof.year) === String(y.year) ? " selected" : ""} style="color:${rankColour(y.best)}">${y.year}  -  ${rankName(y.best)}</option>`).join("")}
    </select>` : ""}
    <div class="chart" id="rchart"></div>
    <div class="rlegend">${lines.length > 1 ? lines.slice(0, 5).map((l, k) => `<span${tipAttr(`Their rank on ${charName(l.c)}, match by match`)}><i style="border-color:${k ? l.colour : "var(--accent)"}"></i>${icon(l.c, "ic16")} ${esc(charName(l.c))}</span>`).join("")
      : `<span${tipAttr("Their rank in each ranked match, coloured by rank")}><i class="grad"></i>Rank</span>`}<span${tipAttr("Each time they reached a rank higher than ever before on that character")}><b class="dot"></b>New high</span><span${tipAttr("Two weeks or more without ranked matches: the chart skips it (hover it for how long)")}><b class="gap"></b>Time off</span></div>`;
  const yearSel = $("#pyear");
  if (yearSel) yearSel.addEventListener("change", e => { prof.year = e.target.value; profileRanks(ctx); });
  const box = $("#rchart");
  const draw = () => rankChart(box, s, lines, ctx);
  draw();
  let w = box.clientWidth, timer = 0;
  const onResize = () => {
    if (!box.isConnected) { removeEventListener("resize", onResize); return; }
    clearTimeout(timer);
    timer = setTimeout(() => { if (box.clientWidth !== w) { w = box.clientWidth; draw(); } }, 120);
  };
  addEventListener("resize", onResize);
}

// Zoom: the wheel (or a pinch) zooms around the pointer, a drag moves along, a double click, "Fit"
// or Escape shows everything again; the strip under the chart is the whole series with the part
// shown, which can be dragged or clicked. Down to single matches (about 48 px each), where every
// match is a dot with its result as a ring. The zoom survives a resize (box.rz).
function rankChart(box, s, lines, ctx) {
  if (!s.n) { box.innerHTML = `<div class="centre faint" style="min-height:10em">No ranked matches${prof.year ? " in " + prof.year : ctx.sel >= 0 ? " on this character" : ""}</div>`; return; }
  const W = Math.max(200, box.clientWidth || 600), H = Math.max(180, box.clientHeight || 280), em = 15;
  const narrow = W < 420;
  const brushH = 16;
  const x0 = (narrow ? 3.4 : 4.5) * em, x1 = W - 10, y0 = 28, y1 = H - 1.7 * em - brushH - 6;   // y0: room for the zoom buttons
  const yb0 = H - brushH, yb1 = H - 1;
  const pw = x1 - x0;
  // the ranks shown: those of every match, or zoomed in, of the matches in view (rankRange)
  const rankRange = (a, b) => {
    let l = 40, h = 1;
    for (let i = a; i <= b; ++i) { const v = s.lv[i]; if (v < l) l = v; if (v > h) h = v; }
    l = Math.max(1, l - 1); h = Math.min(40, h + 1);
    if (h - l < 4) { l = Math.max(1, h - 4); h = Math.min(40, l + 4); }
    return [l, h];
  };
  const [loAll, hiAll] = rankRange(0, s.n - 1);
  let lo = loAll, hi = hiAll;
  const Y = r => y1 - (r - lo) / Math.max(1, hi - lo) * (y1 - y0);
  // x: the match number, with a fixed narrow break for each stretch of time off
  const gaps = [], G = new Int32Array(s.n);
  for (let i = 1; i < s.n; ++i) { if (s.t[i] - s.t[i - 1] > RANK_GAP) gaps.push(i); G[i] = gaps.length; }
  const single = lines.length === 1;
  const chOf = i => s.ch ? s.ch[i] : ctx.sel;
  const colOf = new Map(lines.map(l => [l.c, l.colour]));
  let pk = 0;
  for (let i = 1; i < s.n; ++i) if (s.lv[i] > s.lv[pk]) pk = i;
  // where match i sits at zoom k (no offset): x0 + base(i)
  const layout = k => {
    const wv = pw * k, gp = gaps.length ? Math.min(16 * Math.sqrt(k), 0.22 * wv / gaps.length) : 0;
    return { wv, gp, unit: s.n > 1 ? (wv - gaps.length * gp) / (s.n - 1) : 0 };
  };
  const baseOf = (L, i) => s.n > 1 ? i * L.unit + G[i] * L.gp : pw / 2;
  const kMax = Math.max(1, 48 * (s.n - 1) / pw);
  const z = box.rz && box.rz.n === s.n ? box.rz : (box.rz = { n: s.n, k: 1, frac: 0 });
  z.k = Math.min(z.k, kMax);
  let L = layout(z.k), off = z.frac * L.wv;
  const X = new Float64Array(s.n);
  const clampOff = () => { off = Math.max(0, Math.min(L.wv - pw, off)); z.frac = L.wv ? off / L.wv : 0; };
  clampOff();

  // the overview strip: the whole series, worked out once
  let strip = "";
  { const L1 = layout(1), cols = new Map();
    for (let i = 0; i < s.n; ++i) {
      const x = Math.round(x0 + baseOf(L1, i)), v = s.lv[i], c = cols.get(x);
      if (c) { c[0] = Math.min(c[0], v); c[1] = Math.max(c[1], v); } else cols.set(x, [v, v]);
    }
    const yS = r => yb1 - 2 - (r - loAll) / Math.max(1, hiAll - loAll) * (brushH - 4);
    let d = "";
    for (const [x, [a, b]] of cols) d += `M${x} ${yS(a).toFixed(1)}V${(yS(b) - 0.8).toFixed(1)}`;
    strip = `<rect x="${x0}" y="${yb0}" width="${pw}" height="${brushH}" rx="3" fill="rgb(115,128,148)" fill-opacity=".08"/><path d="${d}" stroke="rgb(140,150,165)" stroke-opacity=".7" stroke-width="1"/>`; }

  box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="cursor:crosshair;touch-action:pan-y"></svg>
    <div class="rzoom"><button class="btn ghost" data-z="out"${tipAttr("Zoom out")}>&minus;</button><button class="btn ghost" data-z="in"${tipAttr("Zoom in")}>+</button><button class="btn ghost" data-z="fit"${tipAttr("Show every match again (or double click the chart)")}>Fit</button></div>`;
  const el = box.querySelector("svg"), zoomBar = box.querySelector(".rzoom");
  let hov = null, hovd = null, cur = -1, iA = 0, iB = s.n - 1;

  const render = () => {
    for (let i = 0; i < s.n; ++i) X[i] = x0 - off + baseOf(L, i);
    const unit = L.unit;
    // the matches in view, one more either side so the line runs to the edges
    const first = mx => { let a = 0, b = s.n; while (a < b) { const m = (a + b) >> 1; if (X[m] < mx) a = m + 1; else b = m; } return a; };
    iA = Math.max(0, first(x0) - 1); iB = Math.min(s.n - 1, first(x1 + 0.01));
    [lo, hi] = z.k > 1.001 ? rankRange(iA, iB) : [loAll, hiAll];
    let svg = `<defs><clipPath id="rclip"><rect x="${x0 - 4}" y="0" width="${pw + 8}" height="${y1 + 2}"/></clipPath><linearGradient id="rgrad" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${Y(1)}" y2="${Y(40)}">`;
    for (const [a, b] of [[1, 19], [20, 29], [30, 35], [36, 40]]) {
      const f = r => Math.max(0, Math.min(1, (r - 1) / 39)).toFixed(4);
      svg += `<stop offset="${f(a - 0.5)}" stop-color="${rankColour(a)}"/><stop offset="${f(b + 0.5)}" stop-color="${rankColour(a)}"/>`;
    }
    svg += `</linearGradient><linearGradient id="rfill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="rgb(69,143,245)" stop-opacity=".22"/><stop offset="1" stop-color="rgb(69,143,245)" stop-opacity="0"/></linearGradient></defs>`;
    // rank guides: every named rank and every 5 levels, a label where there is room
    let lastY = -1e9;
    const step = hi - lo > 20 ? 5 : hi - lo > 10 ? 2 : 1;
    for (let r = hi; r >= lo; --r) {
      if (!(r >= 36 || r % step === 0)) continue;
      const y = Y(r);
      svg += `<line x1="${x0}" x2="${x1}" y1="${y}" y2="${y}" stroke="rgb(51,61,77)" stroke-opacity=".55"/>`;
      if (y - lastY >= 0.95 * em) { svg += `<text x="0" y="${y + 4}" font-size="${0.78 * em}" fill="${rankColour(r)}">${esc(rankName(r))}</text>`; lastY = y; }
    }
    let plot = "";
    // time off: a dashed band (the ones in view)
    for (const i of gaps) {
      if (i < iA || i - 1 > iB) continue;
      const a = X[i - 1] + unit / 2, b = X[i] - unit / 2, m = (a + b) / 2;
      plot += `<rect x="${a + 1}" y="${y0}" width="${Math.max(1, b - a - 2)}" height="${y1 - y0}" fill="rgb(115,128,148)" fill-opacity=".07"/>`;
      plot += `<line x1="${m}" x2="${m}" y1="${y0}" y2="${y1}" stroke="rgb(115,128,148)" stroke-opacity=".45" stroke-dasharray="2 3"/>`;
    }
    // date ticks for what is in view: months, days or hours, the most telling first, each where it has room
    { const span = s.t[iB] - s.t[iA];
      const unitT = span > 75 * 86400 ? "m" : span > 2.5 * 86400 ? "d" : "h";
      const ticks = [];
      let prevKey = -1;
      for (let i = iA; i <= iB; ++i) {
        const d = new Date(s.t[i] * 1000), y = d.getFullYear(), m = d.getMonth(), day = d.getDate(), h = d.getHours();
        const k = unitT === "m" ? y * 12 + m : unitT === "d" ? (y * 12 + m) * 32 + day : ((y * 12 + m) * 32 + day) * 24 + h;
        if (k === prevKey) continue;
        prevKey = k;
        if (X[i] < x0 - 1 || X[i] > x1 + 1) continue;
        const prio = unitT === "m" ? (m === 0 ? 0 : m === 6 ? 1 : m % 3 === 0 ? 2 : 3)
          : unitT === "d" ? (day === 1 ? 0 : d.getDay() === 1 ? 1 : 2) : (ticks.length === 0 || h === 0 ? 0 : h % 6 === 0 ? 1 : 2);
        ticks.push({ i, y, m, day, h, prio, newDay: unitT === "h" && (h === 0 || !ticks.some(o => o.day === day)) });
      }
      const tickW = (unitT === "m" ? (narrow ? 3.6 : 4.4) : unitT === "d" ? 4 : 8) * em, placed = [];
      for (let p = 0; p < 4; ++p)
        for (const tk of ticks) if (tk.prio === p && placed.every(o => Math.abs(X[o.i] - X[tk.i]) >= tickW)) placed.push(tk);
      placed.sort((a, b) => a.i - b.i);
      placed.forEach((tk, k) => {
        const hh = new Date(s.t[tk.i] * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        const lbl = unitT === "m" ? (tk.m === 0 || k === 0 ? `${MONTHS[tk.m]} ${tk.y}` : MONTHS[tk.m])
          : unitT === "d" ? `${tk.day} ${MONTHS[tk.m]}${k === 0 || (tk.m === 0 && tk.day === 1) ? " " + tk.y : ""}`
          : (k === 0 || tk.newDay ? `${tk.day} ${MONTHS[tk.m]}, ` : "") + hh;
        svg += `<line x1="${X[tk.i]}" x2="${X[tk.i]}" y1="${y1}" y2="${y1 + 4}" stroke="rgb(115,128,148)"/>`;
        svg += `<text x="${X[tk.i]}" y="${y1 + 1.15 * em}" text-anchor="${X[tk.i] < x0 + 2 * em ? "start" : X[tk.i] > x1 - 2 * em ? "end" : "middle"}" font-size="${0.75 * em}" fill="rgb(115,128,148)">${lbl}</text>`;
      }); }
    svg += `<line x1="${x0}" x2="${x1}" y1="${y1}" y2="${y1}" stroke="rgb(51,61,77)"/>`;
    // the lines, per pixel column; broken at time off (a faint dash carries the rank across)
    let fill = "", ln = "", marks = "";
    for (let li = lines.length - 1; li >= 0; --li) {
      const Ln = lines[li];
      let d = "", col = -1, cf = 0, cmin = 0, cmax = 0, clast = 0, prevT = null, started = false, bridge = "";
      let areaStart = null;
      const flush = () => {
        if (!started) { d += `M${col} ${Y(cf).toFixed(1)}`; started = true; if (areaStart == null) areaStart = col; }
        else d += `H${col}V${Y(cf).toFixed(1)}`;
        if (cmin !== cmax) d += `V${Y(cmin).toFixed(1)}V${Y(cmax).toFixed(1)}V${Y(clast).toFixed(1)}`;
        else if (clast !== cf) d += `V${Y(clast).toFixed(1)}`;
      };
      let lastX = 0, lastLv = 0, have = false;
      // the line of a character that last played before the view still runs in from the left
      let from = iA;
      if (!single) { while (from > 0 && chOf(from) !== Ln.c) --from; }
      for (let i = from; i <= iB; ++i) {
        if (chOf(i) !== Ln.c) continue;
        const v = s.lv[i], x = Math.round(X[i]);
        if (prevT != null && s.t[i] - prevT > RANK_GAP && started) {
          flush(); col = -1; have = false;
          if (single) { fill += `M${areaStart} ${y1}` + d.replace(/^M/, "L") + `H${lastX}V${y1}Z`; }
          bridge += `M${lastX} ${Y(lastLv).toFixed(1)}H${x}`;
          ln += `<path d="${d}" fill="none" stroke="${Ln.colour || "url(#rgrad)"}" stroke-width="${single ? 1.6 : li ? 1.3 : 1.6}" stroke-linejoin="round"/>`;
          d = ""; started = false; areaStart = null;
        }
        if (!have || x !== col) { if (have) flush(); col = x; cf = cmin = cmax = clast = v; have = true; }
        else { cmin = Math.min(cmin, v); cmax = Math.max(cmax, v); clast = v; }
        prevT = s.t[i]; lastX = x; lastLv = v;
      }
      if (have) flush();
      // a character that keeps playing after the view: its rank runs on to the right edge
      if (started && !single) { let j = iB + 1; while (j < s.n && chOf(j) !== Ln.c) ++j; if (j < s.n && s.t[j] - prevT <= RANK_GAP) d += `H${Math.round(Math.min(X[j], x1 + 4))}`; }
      if (single && started) fill += `M${areaStart} ${y1}` + d.replace(/^M/, "L") + `H${lastX}V${y1}Z`;
      if (bridge) ln += `<path d="${bridge}" fill="none" stroke="${Ln.colour || "url(#rgrad)"}" stroke-opacity=".35" stroke-dasharray="2 3"/>`;
      if (d) ln += `<path d="${d}" fill="none" stroke="${Ln.colour || "url(#rgrad)"}" stroke-width="${single ? 1.6 : li ? 1.3 : 1.6}" stroke-linejoin="round"/>`;
    }
    // new highs of each character (worked out over the whole series, drawn in view)
    { const best = new Map();
      for (let i = 0; i <= iB; ++i) {
        const c = chOf(i), v = s.lv[i], b = best.get(c) || 0;
        if (v > b) { if (b && i >= iA) marks += `<circle cx="${X[i].toFixed(1)}" cy="${Y(v).toFixed(1)}" r="2.6" fill="${rankColour(v)}" stroke="var(--panel)" stroke-width="1"/>`; best.set(c, v); }
      } }
    if (fill) plot += `<path d="${fill}" fill="url(#rfill)"/>`;
    plot += ln;
    // a dot per match when they have room; zoomed in further, its result as a ring
    if (unit >= 5) {
      const r = Math.min(3.6, 1.2 + unit * 0.12), ring = unit >= 12;
      for (let i = iA; i <= iB; ++i) {
        const c = single ? rankColour(s.lv[i]) : colOf.get(chOf(i)) || "rgb(140,150,165)";
        plot += `<circle cx="${X[i].toFixed(1)}" cy="${Y(s.lv[i]).toFixed(1)}" r="${r}" fill="${c}"${ring ? ` stroke="${s.w[i] === "1" ? "var(--good)" : "var(--bad)"}" stroke-width="1.5"` : ""}/>`;
      }
    }
    plot += marks;
    // the peak: the first match at their highest rank
    if (pk >= iA && pk <= iB) {
      const v = s.lv[pk], px = X[pk], py = Y(v), c = rankColour(v);
      const label = `Peak: ${rankName(v)}`, lw = label.length * 0.5 * em;
      const lx = Math.max(x0 + lw / 2, Math.min(x1 - lw / 2, px));
      plot += `<circle cx="${px}" cy="${py}" r="4.5" fill="${c}" stroke="var(--panel)" stroke-width="1.5"/>`;
      // above the point, or under it where the zoom buttons (top right) would cover it
      const ly = Math.max(12, py - 8), under = ly < y0 + 4 && lx + lw / 2 > x1 - 120;
      plot += `<text x="${lx}" y="${under ? py + 18 : ly}" text-anchor="middle" font-size="${0.82 * em}" font-weight="600" fill="${c}">${esc(label)}</text>`;
    }
    svg += `<g clip-path="url(#rclip)">${plot}</g>`;
    // the strip: the whole series, the part in view lit
    const wa = x0 + off / z.k, ww = Math.max(6, pw / z.k);
    svg += strip + `<rect x="${wa.toFixed(1)}" y="${yb0}" width="${ww.toFixed(1)}" height="${brushH}" rx="3" fill="rgb(69,143,245)" fill-opacity="${z.k > 1.001 ? .22 : .1}" stroke="rgb(69,143,245)" stroke-opacity="${z.k > 1.001 ? .8 : .3}" style="cursor:grab"/>`;
    svg += `<line id="hov" x1="0" x2="0" y1="${y0}" y2="${y1}" stroke="rgb(168,181,201)" stroke-opacity="0"/><circle id="hovd" r="4" cx="-20" cy="-20" fill="none" stroke-width="2"/>`;
    el.innerHTML = svg;
    hov = el.querySelector("#hov"); hovd = el.querySelector("#hovd");
    zoomBar.classList.toggle("zoomed", z.k > 1.001);
    const shown = iB - iA + 1;
    zoomBar.dataset.n = z.k > 1.001 ? `${Num(Math.max(1, Math.min(s.n, shown - 2)))} of ${Num(s.n)}` : "";
    cur = -1;
  };
  let queued = false;
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; render(); if (lastMove) showAt(lastMove); }); } };

  // zoom to k around the screen x mx: the match under it stays under it
  const zoomTo = (k, mx) => {
    k = Math.max(1, Math.min(kMax, k));
    if (Math.abs(k - z.k) < 1e-6) return;
    mx = Math.max(x0, Math.min(x1, mx));
    let i = 0; { let a = 0, b = s.n - 1; while (a < b) { const m = (a + b + 1) >> 1; if (X[m] <= mx) a = m; else b = m - 1; } i = a; }
    const j = Math.min(s.n - 1, i + 1), t = j > i && X[j] > X[i] ? Math.max(0, Math.min(1, (mx - X[i]) / (X[j] - X[i]))) : 0;
    z.k = k; L = layout(k);
    off = x0 + baseOf(L, i) + t * (baseOf(L, j) - baseOf(L, i)) - mx;
    clampOff(); later();
  };
  const fit = () => { z.k = 1; L = layout(1); off = 0; clampOff(); later(); };
  const toX = e => { const r = el.getBoundingClientRect(); return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height }; };

  // hover: the match drawn nearest to the pointer, or the time off under it
  const nearest = mx => {
    let a = iA, b = iB;
    while (a < b) { const m = (a + b) >> 1; if (X[m] < mx) a = m + 1; else b = m; }
    return a > iA && mx - X[a - 1] < X[a] - mx ? a - 1 : a;
  };
  let lastMove = null;
  const off_ = () => { cur = -1; if (hov) { hov.setAttribute("stroke-opacity", 0); hovd.setAttribute("cx", -20); } delete el.dataset.rtip; };
  const showAt = p => {
    const { x: mx, y: my } = p;
    if (mx < x0 - 6 || mx > x1 + 6 || my > y1 + 4) {
      off_();
      if (my >= yb0 - 2) el.dataset.rtip = JSON.stringify({ t: "Every ranked match", s: "Drag the lit part, or click where to look" });
      return;
    }
    const unit = L.unit;
    const gi = gaps.find(g => g - 1 >= iA && g <= iB && mx > X[g - 1] + unit / 2 && mx < X[g] - unit / 2);
    if (gi) {
      cur = -1; hovd.setAttribute("cx", -20); hov.setAttribute("stroke-opacity", 0);
      el.dataset.rtip = JSON.stringify({ t: `No ranked matches for ${spanText(s.t[gi] - s.t[gi - 1])}`, s: `${whenText(s.t[gi - 1])}  -  ${whenText(s.t[gi])}` });
      return;
    }
    const i = nearest(mx);
    if (i === cur) return;
    cur = i;
    const v = s.lv[i], won = s.w[i] === "1", c = chOf(i);
    hov.setAttribute("x1", X[i]); hov.setAttribute("x2", X[i]); hov.setAttribute("stroke-opacity", .5);
    hovd.setAttribute("cx", X[i]); hovd.setAttribute("cy", Y(v)); hovd.setAttribute("stroke", rankColour(v));
    const rows = [["Rank", rankName(v), rankColour(v)], ["Result", won ? "Win" : "Loss", won ? "var(--good)" : "var(--bad)"],
      ["Opponent", charName(s.oc[i]) + (s.ol[i] > 0 ? "  ·  " + rankName(s.ol[i]) : ""), s.ol[i] > 0 ? rankColour(s.ol[i]) : ""],
      ["Match", `${Num(i + 1)} of ${Num(s.n)}`]];
    if (i === pk) rows.unshift(["Peak", "First time at " + rankName(v), rankColour(v)]);
    el.dataset.rtip = JSON.stringify({ t: whenText(s.t[i]), i: c >= 0 ? c : null, s: `${charName(c)} vs ${charName(s.oc[i])}`, r: rows,
      h: ["Click: this match in Replays (that day, that matchup)", "Scroll: zoom  -  drag: move"] });
  };

  // pointers: one drags (the chart or the strip), two pinch; a press that does not move is a click
  const ptrs = new Map();
  let drag = null, pinch = null;
  el.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    const p = toX(e);
    ptrs.set(e.pointerId, p);
    el.setPointerCapture(e.pointerId);
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch = { d: Math.abs(a.x - b.x) || 1, k: z.k }; drag = null; return;
    }
    if (p.y >= yb0 - 3) {   // the strip: drag the lit part (a press outside it jumps there first)
      const wa = x0 + off / z.k, ww = pw / z.k;
      if (p.x < wa || p.x > wa + ww) { off = (p.x - x0 - ww / 2) * z.k; clampOff(); later(); }
      drag = { strip: true, x: p.x, off, moved: true };
    } else drag = { strip: false, x: p.x, off, moved: false };
  });
  el.addEventListener("pointermove", e => {
    const p = toX(e);
    if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, p);
    if (pinch && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      zoomTo(pinch.k * (Math.abs(a.x - b.x) || 1) / pinch.d, (a.x + b.x) / 2);
      return;
    }
    if (drag) {
      const dx = p.x - drag.x;
      if (!drag.moved && Math.abs(dx) > 4) { drag.moved = true; el.style.cursor = "grabbing"; }
      if (drag.moved) { off = drag.strip ? drag.off + dx * z.k : drag.off - dx; clampOff(); later(); off_(); return; }
    }
    lastMove = p;
    showAt(p);
  });
  const up = e => {
    if (!ptrs.delete(e.pointerId)) return;
    if (ptrs.size < 2) pinch = null;
    const d = drag; drag = null; el.style.cursor = "crosshair";
    if (d && !d.moved && !d.strip && e.type === "pointerup" && cur >= 0) {
      const day = new Date(s.t[cur] * 1000).toISOString().slice(0, 10);   // the server's dates are UTC
      profileReplays({ ...ctx, sel: chOf(cur) }, { opponent_character: s.oc[cur], from: day, to: day, winner: s.w[cur] === "1" ? "win" : "loss" });
    }
  };
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
  el.addEventListener("mouseleave", () => { lastMove = null; off_(); });
  el.addEventListener("wheel", e => {
    const p = toX(e);
    if (p.x < x0 - 6 || p.x > x1 + 6) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    if (Math.abs(e.deltaX) > Math.abs(dy)) { off += e.deltaX; clampOff(); later(); return; }   // a sideways swipe moves along
    zoomTo(z.k * Math.exp(-dy * 0.0025), p.x);
  }, { passive: false });
  el.addEventListener("dblclick", fit);
  zoomBar.addEventListener("click", e => {
    const b = e.target.closest("[data-z]");
    if (!b) return;
    const w = b.dataset.z, mid = cur >= 0 ? X[cur] : (x0 + x1) / 2;
    if (w === "fit") fit(); else zoomTo(w === "in" ? z.k * 2 : z.k / 2, mid);
  });
  box.tabIndex = -1;
  box.onkeydown = e => { if (e.key === "Escape" && z.k > 1) fit(); };
  render();
}

// =============================================================================================
// Replays (ReplayBrowserWindow, "Online database")
// The filter bar: one row with who against whom (a name box with suggestions and a character
// chip per side), "More filters", the order and Search; under it, every other filter that is on
// as a chip that removes it, and "Clear all". The rest of the filters live in the "More filters"
// panel, edited as a draft and applied together. Everything is in the address (#/replays?...), so
// a reload or a shared link shows the same search.
const LIMIT = 100;
const SORTS = [["uploaded", "Newest uploads", "Newest first, by when the replay was uploaded"],
  ["newest", "Newest matches", "Newest first, by when the match was played"],
  ["oldest", "Oldest matches", "Oldest first, by when the match was played"]];
const ROUND_TIMES = [[99, "99 s (usual)"], [75, "75 s"], [60, "60 s"], [45, "45 s"], [30, "30 s"], [0, "No timer"]];
const ROUNDS = [[1, "First to 1"], [2, "First to 2 (usual)"], [3, "First to 3"]];
const ANY_CHAR = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-3.3 0-8 1.7-8 5v1h16v-1c0-3.3-4.7-5-8-5z" opacity=".55"/></svg>';
const FUNNEL = '<svg viewBox="0 0 14 14" width="14" height="14"><path d="M0 1h14L8.5 7.5V13l-3-1.5V7.5z" fill="currentColor"/></svg>';
const SEARCH_ICON = '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M10 3a7 7 0 0 1 5.6 11.2l5.1 5.1-1.4 1.4-5.1-5.1A7 7 0 1 1 10 3zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10z"/></svg>';
const optInt = v => v !== undefined && v !== "" && v !== null && !isNaN(+v) ? +v : -1;
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || "");

function replayFilters(p) {
  return {
    player: p.player || "", pname: p.pname || "", name: p.name || "", character: optInt(p.character),
    // the opponent as an account (a profile's "most played against"): its id filters, its name shows;
    // an older link put the id in opponent_name
    opponent: p.opponent || steamOf(p.opponent_name || ""), oname: p.oname || "",
    opponent_name: steamOf(p.opponent_name || "") ? "" : p.opponent_name || "", opponent_character: optInt(p.opponent_character),
    winner: p.winner === "win" || p.winner === "loss" ? p.winner : "", min_level: +p.min_level || 0, opponent_min_level: +p.opponent_min_level || 0,
    from: isDate(p.from) ? p.from : "", to: isDate(p.to) ? p.to : "",
    uploaded_from: isDate(p.uploaded_from) ? p.uploaded_from : "", uploaded_to: isDate(p.uploaded_to) ? p.uploaded_to : "",
    stage: optInt(p.stage), netplay: p.netplay === "0" || p.netplay === "1" ? p.netplay : "",
    round_time: optInt(p.round_time), rounds: optInt(p.rounds), stylish: p.stylish === "0" || p.stylish === "1" ? p.stylish : "",
    recorder: (p.recorder || "").trim(),
    sort: ["newest", "oldest"].includes(p.sort) ? p.sort : "uploaded", page: +(p.page || 0) };
}
// The address of a set of filters (only what is set; the defaults stay out of it).
function replayState(f) {
  return { player: f.player, pname: f.pname, name: f.name, character: f.character >= 0 ? f.character : "", opponent: f.opponent, oname: f.oname,
    opponent_name: f.opponent_name, opponent_character: f.opponent_character >= 0 ? f.opponent_character : "", winner: f.winner,
    min_level: f.min_level || "", opponent_min_level: f.opponent_min_level || "", from: f.from, to: f.to,
    uploaded_from: f.uploaded_from, uploaded_to: f.uploaded_to, stage: f.stage >= 0 ? f.stage : "", netplay: f.netplay,
    round_time: f.round_time >= 0 ? f.round_time : "", rounds: f.rounds >= 0 ? f.rounds : "", stylish: f.stylish, recorder: f.recorder,
    sort: f.sort === "uploaded" ? "" : f.sort };
}
// The filters behind "More filters" that are on, each as [label, the change that removes it].
function moreChips(f) {
  const left = f.character >= 0 ? charName(f.character) : f.pname || f.name || "Left side";
  const right = f.opponent_character >= 0 ? charName(f.opponent_character) : f.oname || f.opponent_name || "Right side";
  const range = (a, b) => a && b ? `${a} to ${b}` : a ? `from ${a}` : `until ${b}`;
  const out = [];
  if (f.winner) out.push([`Winner: ${f.winner === "win" ? left : right}`, { winner: "" }]);
  if (f.min_level) out.push([`${left}: ${rankName(f.min_level)}+`, { min_level: "" }, rankColour(f.min_level)]);
  if (f.opponent_min_level) out.push([`${right}: ${rankName(f.opponent_min_level)}+`, { opponent_min_level: "" }, rankColour(f.opponent_min_level)]);
  if (f.from || f.to) out.push([`Played ${range(f.from, f.to)}`, { from: "", to: "" }]);
  if (f.uploaded_from || f.uploaded_to) out.push([`Uploaded ${range(f.uploaded_from, f.uploaded_to)}`, { uploaded_from: "", uploaded_to: "" }]);
  if (f.stage >= 0) out.push([`Stage: ${stageName(f.stage)}`, { stage: "" }]);
  if (f.netplay) out.push([f.netplay === "1" ? "Online" : "On one PC", { netplay: "" }]);
  if (f.rounds >= 0) out.push([(ROUNDS.find(r => r[0] === f.rounds) || [0, `First to ${f.rounds}`])[1], { rounds: "" }]);
  if (f.round_time >= 0) out.push([`Timer: ${(ROUND_TIMES.find(r => r[0] === f.round_time) || [0, f.round_time + " s"])[1]}`, { round_time: "" }]);
  if (f.stylish) out.push([`${left}: ${f.stylish === "1" ? "Stylish" : "Technical"} controls`, { stylish: "" }]);
  if (f.recorder) out.push([`Uploaded by ${f.recorder}`, { recorder: "" }]);
  return out;
}

async function pageReplays(p) {
  const tok = renderSeq;
  const f = replayFilters(p);
  const set = ch => go("/replays", { ...replayState(f), page: "", ...ch });
  const chips = moreChips(f);
  const any = chips.length || f.player || f.name || f.opponent || f.opponent_name || f.character >= 0 || f.opponent_character >= 0;
  // A side: the chosen account (avatar, name, x) or a name box with suggestions, and its character chip.
  const side = (k, id, name, typed, charId, c, ph) => `<div class="fb-side">
      ${id ? `<span class="fb-who acct"${tipAttr("Steam ID " + id)}>${avatar(name || "?", 1.5, id)}<span class="ell" data-acct="${esc(id)}">${name ? pname(name, id) : '<span class="faint">...</span>'}</span>
        <button class="fb-x" id="${k}x"${tipAttr("Any player")} aria-label="Any player">&times;</button></span>`
      : `<label class="fb-who">${SEARCH_ICON}<input type="search" id="${k}n" value="${esc(typed)}" placeholder="${esc(ph)}" autocomplete="off"
          ${tipAttr("A name (any name the player used). Pick a player from the list to search that one account.")}></label>`}
      <button class="fb-char${c >= 0 ? " on" : ""}" id="${charId}" data-value="${c}" data-any="Any character"${tipAttr(c >= 0 ? charName(c) + "\nClick: another character" : "Any character\nClick: pick one")} aria-label="${c >= 0 ? esc(charName(c)) : "Any character"}">
        <span class="fb-ci">${c >= 0 ? spr(c, "ic16 hat" + (k === "rp" ? " flip" : "")) : ANY_CHAR}</span><span class="fb-cn">${c >= 0 ? esc(charName(c)) : "Any"}</span></button></div>`;
  view().innerHTML = `
    <div class="fbar">
      <div class="fb-row">
        ${side("rp", f.player, f.pname && f.pname !== f.player ? f.pname : "", f.name, "rpc", f.character, "Player")}
        <span class="fb-vs">vs</span>
        ${side("ro", f.opponent, f.oname, f.opponent_name, "roc", f.opponent_character, "Opponent")}
        <div class="fb-acts">
          <button class="btn fb-more${chips.length ? " on" : ""}" id="rfb"${tipAttr("Winner, ranks, dates, stage, online or local, rules, controls, uploader")}>${FUNNEL}<span class="fb-ml">More filters</span>${chips.length ? `<span class="fb-n">${chips.length}</span>` : ""}</button>
          <label class="fb-sort"${tipAttr("The order of the list")}><span>Sort</span><select id="rsort">${SORTS.map(([v, t, tip]) => `<option value="${v}"${f.sort === v ? " selected" : ""} title="${esc(tip)}">${t}</option>`).join("")}</select></label>
          <button class="btn primary fb-go" id="rgo">Search</button>
        </div>
      </div>
      ${any ? `<div class="fb-chips">${chips.map(([t, ch, col], i) => `<button class="fb-chip" data-i="${i}"${tipAttr("Click: remove this filter")}${col ? ` style="--chip:${col}"` : ""}>${esc(t)}<span>&times;</span></button>`).join("")}
        <a class="fb-clear" href="#/replays">Clear all</a></div>` : ""}
    </div>
    <div id="rrows" style="margin-top:12px"><div class="centre"><span class="soft loading">Asking the online database</span></div></div>
    <div class="footbar"><span id="rcount"></span><span class="pager" id="rpager"></span></div>`;
  view().querySelectorAll(".fb-chip").forEach(b => b.addEventListener("click", () => set(chips[+b.dataset.i][1])));
  $("#rfb").addEventListener("click", () => openMoreFilters(f, set));
  // Search with "More filters" still open applies the panel too: a rank picked there and then
  // Search (not Apply) used to be thrown away with the panel, and the same search ran again.
  const run = () => {
    const typed = { name: $("#rpn") ? $("#rpn").value.trim() : f.name, opponent_name: $("#ron") ? $("#ron").value.trim() : f.opponent_name };
    if (openPop && openPop.classList.contains("morepop") && openPop.applyFilters) return openPop.applyFilters(typed);
    set(typed);
  };
  $("#rgo").addEventListener("click", run);
  [["rpn", "player", "pname", "name"], ["ron", "opponent", "oname", "opponent_name"]].forEach(([id, key, nameKey, typedKey]) => {
    const box = $("#" + id);
    if (box) bindPlayerSuggest(box, run, pl => set({ [key]: pl.steamid64, [nameKey]: pl.name, [typedKey]: "" }));
  });
  if ($("#rpx")) $("#rpx").addEventListener("click", () => set({ player: "", pname: "" }));
  if ($("#rox")) $("#rox").addEventListener("click", () => set({ opponent: "", oname: "" }));
  // a link without the name (or an old one): the name from the database, then Steam's full one
  view().querySelectorAll("[data-acct]").forEach(async el => {
    const id = el.dataset.acct;
    if (!el.querySelector("[data-sname]")) {
      try { const pl = await api("/api/v2/players/" + encodeURIComponent(id)); if (el.isConnected) el.innerHTML = pname(pl.name, id); }
      catch (e) { if (el.isConnected) el.textContent = id; return; }
    }
    if (el.isConnected) { steamApply(el.parentElement); steamFill(el.parentElement); }
  });
  bindCharPick("rpc", c => set({ character: c >= 0 ? c : "" }));
  bindCharPick("roc", c => set({ opponent_character: c >= 0 ? c : "" }));
  $("#rsort").addEventListener("change", e => set({ sort: e.target.value === "uploaded" ? "" : e.target.value }));

  const q = { limit: LIMIT, count: 1 };
  if (f.page) q.offset = f.page * LIMIT;
  if (f.player) q.player = f.player; else if (f.name.length >= 2) q.name = f.name;
  if (f.character >= 0) q.character = f.character;
  if (f.opponent) q.opponent = f.opponent; else if (f.opponent_name.length >= 2) q.opponent_name = f.opponent_name;
  if (f.opponent_character >= 0) q.opponent_character = f.opponent_character;
  if (f.winner) q.result = f.winner;
  if (f.min_level) q.min_level = f.min_level;
  if (f.opponent_min_level) q.opponent_min_level = f.opponent_min_level;
  // The dates are the visitor's days, as the list shows them; the database's times are UTC.
  if (f.from) q.from = utcBound(f.from, false);
  if (f.to) q.to = utcBound(f.to, true);
  if (f.uploaded_from) q.uploaded_from = utcBound(f.uploaded_from, false);
  if (f.uploaded_to) q.uploaded_to = utcBound(f.uploaded_to, true);
  if (f.stage >= 0) q.stage = f.stage;
  if (f.netplay) q.netplay = f.netplay;
  if (f.rounds >= 0) q.rounds_to_win = f.rounds;
  if (f.round_time >= 0) q.round_time = f.round_time;
  if (f.stylish) q.stylish = f.stylish;
  if (f.recorder.length >= 2) q.recorder_name = f.recorder;
  q.sort = f.sort;
  // "Who won" needs a side: with nobody searched, the left side is the first player of the replay
  if (q.result && !(q.player || q.name || q.character != null || q.opponent || q.opponent_name || q.opponent_character != null)) { q.winner = q.result === "win" ? 1 : 2; delete q.result; }
  try {
    const d = await api("/api/v2/replays" + qs(q));
    if (!current(tok) || !$("#rrows")) return;
    const reps = d.replays || [];
    $("#rrows").innerHTML = reps.length ? reps.map(r => replayRow(r, f.sort === "uploaded")).join("") : '<div class="centre">No replay matches these filters.</div>';
    steamFill($("#rrows"));
    const total = d.count || 0, capped = d.count_capped;
    const pages = Math.max(1, Math.ceil(Math.min(total, 10000) / LIMIT));
    $("#rcount").textContent = reps.length ? `Replays ${Num(f.page * LIMIT + 1)}-${Num(f.page * LIMIT + reps.length)} of ${capped ? "10,000+" : Num(total)}` : "No replays found";
    const pg = n => go("/replays", { ...replayState(f), page: n || "" });
    $("#rpager").innerHTML = `<button class="btn" id="pf"${f.page ? "" : " disabled"}>First</button><button class="btn" id="pb"${f.page ? "" : " disabled"}>&lt; Back</button>
      <span>Page</span><input type="text" id="pn" value="${f.page + 1}"${tipAttr("Type a page and press Enter")}><span${capped ? tipAttr("More than 10,000 replays match: the first 10,000 can be paged through. Add a filter to narrow it down.") : ""}>of ${pages}${capped ? "+" : ""}</span>
      <button class="btn" id="px"${f.page + 1 < pages ? "" : " disabled"}>Next &gt;</button><button class="btn" id="pl"${f.page + 1 < pages ? "" : " disabled"}>Last</button>`;
    $("#pf").onclick = () => pg(0); $("#pb").onclick = () => pg(f.page - 1);
    $("#px").onclick = () => pg(f.page + 1); $("#pl").onclick = () => pg(pages - 1);
    $("#pn").addEventListener("keydown", e => { if (e.key === "Enter") pg(Math.max(0, Math.min(pages - 1, (+e.target.value || 1) - 1))); });
  } catch (e) { if (current(tok)) put("#rrows", failHtml(e)); }
}

// A name box that suggests players as it is typed (/api/v2/players?q=): pick one to search that
// account; Enter searches the typed name (any account that used it).
function bindPlayerSuggest(box, onEnter, onPick) {
  let t = 0, seq = 0, pop = null, list = [], at = -1;
  const close = () => { if (pop) { pop.remove(); if (openPop === pop) openPop = null; pop = null; } at = -1; };
  const show = () => {
    close();
    if (!list.length || document.activeElement !== box) return;
    pop = document.createElement("div");
    pop.className = "pop sugg";
    pop.innerHTML = list.map((pl, i) => `<button data-i="${i}" class="${i === at ? "on" : ""}">${avatar(pl.name, 1.7, pl.steamid64)}
      <span class="sn"><span class="ell">${pname(pl.name, pl.steamid64)}</span><span class="faint ell">${Num(pl.replays)} replays${(pl.names || []).length > 1 ? " · also " + esc(pl.names.filter(n => n !== pl.name).slice(0, 2).join(", ")) : ""}</span></span>
      <span class="sc">${Object.entries(pl.characters || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => spr(+c, "ic16")).join("")}</span></button>`).join("");
    document.body.appendChild(pop);
    placePop(pop, box.closest(".fb-who") || box);
    pop.style.minWidth = Math.max(300, (box.closest(".fb-who") || box).offsetWidth) + "px";
    openPop = pop;
    pop.addEventListener("mousedown", e => {
      const b = e.target.closest("[data-i]");
      if (!b) return;
      e.preventDefault();
      const pl = list[+b.dataset.i];
      close();
      onPick(pl);
    });
    steamApply(pop); steamFill(pop);
  };
  box.addEventListener("input", () => {
    clearTimeout(t);
    const v = box.value.trim();
    if (v.length < 2) { list = []; close(); return; }
    t = setTimeout(async () => {
      const mine = ++seq;
      try {
        const d = await api("/api/v2/players" + qs({ q: v, limit: 8 }));
        if (mine !== seq) return;
        steamSeed(d.steam);
        list = d.players || [];
        at = -1;
        show();
      } catch (e) { /* suggestions only */ }
    }, 220);
  });
  box.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!list.length) return;
      e.preventDefault();
      at = (at + (e.key === "ArrowDown" ? 1 : list.length - 1) + 1) % (list.length + 1) - 1;
      if (at < -1) at = list.length - 1;
      if (pop) pop.querySelectorAll("[data-i]").forEach(b => b.classList.toggle("on", +b.dataset.i === at));
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (at >= 0 && list[at]) { const pl = list[at]; close(); onPick(pl); }
    else { close(); onEnter(); }
  });
  box.addEventListener("blur", () => setTimeout(close, 150));
  box.addEventListener("focus", () => { if (list.length) show(); });
}

// "More filters": every other filter, in two columns, edited as a draft; Apply (or Enter) searches.
function openMoreFilters(f, set) {
  if (openPop && openPop.classList.contains("morepop")) { closePops(); return; }
  closePops();
  const left = f.character >= 0 ? charName(f.character) : f.pname || f.name || "the left side";
  const right = f.opponent_character >= 0 ? charName(f.opponent_character) : f.oname || f.opponent_name || "the right side";
  const sel = (id, opts, cur) => `<select id="${id}">${opts.map(([v, t]) => `<option value="${v}"${String(cur) === String(v) ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
  const field = (cap, html, wide) => `<div class="field${wide ? " wide" : ""}"><span class="cap small">${esc(cap)}</span>${html}</div>`;
  const pop = document.createElement("div");
  pop.className = "pop morepop";
  pop.innerHTML = `<div class="mf-grid">
      ${field("WINNER", sel("mfw", [["", "Either side"], ["win", left], ["loss", right]], f.winner))}
      ${field("PLAYED", sel("mfn", [["", "Online or on one PC"], ["1", "Online"], ["0", "On one PC (local versus)"]], f.netplay))}
      ${field(`RANK OF ${left.toUpperCase()}, AT LEAST`, rankPick("mfl1", f.min_level, "Any rank", 100))}
      ${field(`RANK OF ${right.toUpperCase()}, AT LEAST`, rankPick("mfl2", f.opponent_min_level, "Any rank", 100))}
      ${field("PLAYED BETWEEN", `<span class="mf-dates"><input type="date" id="mfd1" value="${esc(f.from)}"><span class="faint">-</span><input type="date" id="mfd2" value="${esc(f.to)}"></span>`)}
      ${field("UPLOADED BETWEEN", `<span class="mf-dates"><input type="date" id="mfu1" value="${esc(f.uploaded_from)}"><span class="faint">-</span><input type="date" id="mfu2" value="${esc(f.uploaded_to)}"></span>`)}
      ${field("STAGE", sel("mfs", [["", "Any stage"], ...Object.entries(GAME.stages).sort((a, b) => a[1].localeCompare(b[1]))], f.stage >= 0 ? f.stage : ""))}
      ${field(`CONTROLS OF ${left.toUpperCase()}`, sel("mfy", [["", "Stylish or Technical"], ["1", "Stylish"], ["0", "Technical"]], f.stylish))}
      ${field("ROUNDS", sel("mfr", [["", "Any"], ...ROUNDS], f.rounds >= 0 ? f.rounds : ""))}
      ${field("ROUND TIMER", sel("mft", [["", "Any"], ...ROUND_TIMES], f.round_time >= 0 ? f.round_time : ""))}
      ${field("UPLOADED BY", `<input type="search" id="mfu" value="${esc(f.recorder)}" placeholder="Anyone (a name)" autocomplete="off">`, true)}
    </div>
    <div class="mf-foot"><button class="btn ghost" id="mfreset">Reset these</button><span class="faint mf-note">Rare rules (custom timer, first to 1) can take a moment.</span>
      <button class="btn primary" id="mfgo">Apply</button></div>`;
  document.body.appendChild(pop);
  const btn = $("#rfb"), r = btn.getBoundingClientRect();
  pop.style.top = (r.bottom + scrollY + 6) + "px";
  pop.style.left = Math.max(8, Math.min(r.right + scrollX - pop.offsetWidth, scrollX + innerWidth - pop.offsetWidth - 8)) + "px";
  openPop = pop;
  btn.classList.add("open");
  const lv = { a: f.min_level, b: f.opponent_min_level };
  const showRank = (id, v) => { const b = $("#" + id); b.dataset.value = v; b.value = v ? rankName(v) : ""; b.style.color = v ? rankColour(v) : ""; };
  bindRankPick("mfl1", v => { lv.a = v; showRank("mfl1", v); });
  bindRankPick("mfl2", v => { lv.b = v; showRank("mfl2", v); });
  const val = id => $("#" + id).value.trim();
  const apply = (extra) => {
    const ok = ["mfd1", "mfd2", "mfu1", "mfu2"].every(id => !val(id) || isDate(val(id)));
    if (!ok) return;
    // Read the panel first: closePops removes it, and every val() after that threw (TypeError on
    // a null element), so no More filters change ever reached the search before 9.0.1.
    const ch = { ...(extra || {}), winner: val("mfw"), netplay: val("mfn"), min_level: lv.a || "", opponent_min_level: lv.b || "", from: val("mfd1"), to: val("mfd2"),
      uploaded_from: val("mfu1"), uploaded_to: val("mfu2"), stage: val("mfs"), stylish: val("mfy"), rounds: val("mfr"), round_time: val("mft"), recorder: val("mfu") };
    closePops();
    set(ch);
  };
  $("#mfgo").addEventListener("click", () => apply());
  pop.applyFilters = apply;
  $("#mfreset").addEventListener("click", () => {
    pop.querySelectorAll("select").forEach(s => { s.value = ""; });
    pop.querySelectorAll('input[type="date"], #mfu').forEach(i => { i.value = ""; });
    lv.a = lv.b = 0; showRank("mfl1", 0); showRank("mfl2", 0);
  });
  pop.addEventListener("keydown", e => { if (e.key === "Enter" && !e.target.classList.contains("rankbox")) { e.preventDefault(); apply(); } });
}

// Match times: datetime_ is UTC once the server knows the recorder's offset (recorder_tz); with it
// NULL it is the recorder's own clock. Rows from before the UTC change (no recorder_tz at all):
// the offset is estimated from the upload time, as the server does.
// A day of the visitor's (YYYY-MM-DD) as the UTC time it starts or ends at, for the API's
// from/to: "played on 1 March" then lists what the rows show as 1 March, wherever the visitor is.
function utcBound(day, end) {
  const [y, m, d] = day.split("-").map(Number);
  const t = end ? new Date(y, m - 1, d, 23, 59, 59) : new Date(y, m - 1, d, 0, 0, 0);
  return t.toISOString().slice(0, 19).replace("T", " ");
}
function matchWhen(r) {
  let t = parseUtc(r.datetime_);
  if (t == null) return { d: "-", t: "", tip: "" };
  let z = r.recorder_tz;
  if (z === undefined) {
    const up = parseUtc(r.upload_datetime_), diff = up == null ? NaN : (t - up) / 60000;
    z = diff >= -12 * 60 - 15 && diff <= 14 * 60 ? Math.ceil(diff / 15) * 15 : null;
    if (z !== null) t -= z * 60000;
  }
  if (z === null) {
    const dt = new Date(t);
    return { d: Day(r.datetime_), t: dt.toISOString().slice(11, 16) + " (their clock)", tip: "The time on the recorder's own clock: their time zone is not known." };
  }
  const dt = new Date(t);
  const zs = "UTC" + (z >= 0 ? "+" : "-") + Math.floor(Math.abs(z) / 60) + (Math.abs(z) % 60 ? ":" + String(Math.abs(z) % 60).padStart(2, "0") : "");
  return { d: dt.getDate() + " " + MONTHS[dt.getMonth()] + " " + dt.getFullYear(),
    t: dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    tip: `Your time. Played at ${new Date(t + z * 60000).toISOString().slice(11, 16)} on the recorder's clock (${zs}).` };
}
// The upload time (always UTC on the server) in the viewer's time.
function uploadWhen(r) {
  const t = parseUtc(r.upload_datetime_);
  if (t == null) return null;
  const dt = new Date(t);
  return { d: dt.getDate() + " " + MONTHS[dt.getMonth()] + " " + dt.getFullYear(), t: dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) };
}
function sideHtml(r, s) {
  const id = String(r["p" + s + "_steamid64"]), name = r["p" + s], c = r["p" + s + "_toon"];
  let lv = r["p" + s + "_level"];
  if (!lv && r["p" + (3 - s) + "_level"]) lv = 1;
  const won = String(r.winner) === String(s - 1);
  const nm = id === "0" || !name ? `<span class="nm">${esc(name || "Offline player")}</span>` : `<a class="nm" href="#/player/${esc(id)}"${tipAttr("Click: their profile")}>${pname(name, id)}</a>`;
  const col = r["p" + s + "_color"], sty = r["p" + s + "_stylish"];
  const sub = `${esc(charName(c))}${lv ? `  -  <span style="color:${rankColour(lv)}">${esc(rankName(lv))}</span>` : ""}${sty ? ` <span class="tag"${tipAttr("Played with Stylish controls")}>Stylish</span>` : ""}`;
  const win = won ? '<span class="win">WIN</span>' : "";
  // the left one is mirrored, so the two face each other
  const art = `<span class="sideart"${tipAttr(charName(c) + (col != null ? ", " + colourName(col) : ""))}>${spr(c, "big" + (s === 1 ? " flip" : ""), col)}</span>`;
  return s === 1
    ? `<div class="side">${art}<div class="who">${nm}<div class="sl">${win ? win + " " : ""}${sub}</div></div></div>`
    : `<div class="side r">${art}<div class="who">${nm}<div class="sl">${sub}${win ? " " + win : ""}</div></div></div>`;
}
// The stage between the two sides, with the music and the rules in its tooltip.
function stageHtml(r, cls) {
  const img = stageImg(r.stage);
  const tip = [r.stage != null ? "Stage: " + stageName(r.stage) : "", r.bgm != null ? "Music: " + musicName(r.bgm) : "",
    r.netplay === 0 ? "Played on one PC (local versus)" : r.netplay === 1 ? "Played online" : "",
    r.rounds_to_win && r.rounds_to_win !== 2 ? `First to ${r.rounds_to_win} rounds` : "",
    r.round_time === 0 ? "No round timer" : r.round_time && r.round_time !== 99 ? `${r.round_time} s rounds` : ""].filter(Boolean).join("\n");
  return `<span class="${cls}"${img ? ` style="background-image:url(${img})"` : ""}${tipAttr(tip)}><span class="vs">VS</span></span>`;
}
// Rounds won by each side and the match length (the replay header), e.g. "2-1 · 2:41".
function roundsText(r, me) {
  // "<winner>:<frames>,..." (a string in the API: see docs/API_V2.md)
  const list = typeof r.rounds === "string" && r.rounds ? r.rounds.split(",").map(x => { const [w, f] = x.split(":"); return { winner: +w, frames: +f }; }) : [];
  r = { ...r, rounds: list };
  if (!r.rounds.length) return { t: "", sc: "", len: "", tip: "" };
  const a = r.rounds.filter(x => x.winner === 1).length, b = r.rounds.filter(x => x.winner === 2).length;
  const secs = Math.round((r.match_frames || 0) / 60), len = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const sc = me === 2 ? `${b}-${a}` : `${a}-${b}`;
  const tip = r.rounds.map((x, i) => `Round ${i + 1}: ${x.winner === 0 ? "draw" : (r["p" + x.winner] || "Offline player") + " won"} (${Math.floor(x.frames / 3600)}:${String(Math.round(x.frames / 60) % 60).padStart(2, "0")})`).join("\n");
  return { t: `${sc} &middot; ${len}`, sc, len, tip: `Rounds ${sc}, ${len} of fighting\n${tip}` };
}
// byUpload: the list is in upload order, so the date shown is the upload's (the tooltip has both).
function replayRow(r, byUpload) {
  const p = matchWhen(r), u = uploadWhen(r);
  const tip = [p.tip ? "Played " + p.d + " " + p.t + ". " + p.tip : "", u ? `Uploaded ${u.d} ${u.t}, your time.` : ""].filter(Boolean).join("\n");
  const w = byUpload && u ? { d: u.d, t: u.t, tip } : { d: p.d, t: p.t, tip };
  const label = `${r.p1 || "Offline player"} (${charName(r.p1_toon)}) vs ${r.p2 || "Offline player"} (${charName(r.p2_toon)})`;
  const rt = roundsText(r, 1);
  return `<div class="rep">
    <div class="match">${sideHtml(r, 1)}<div class="mid">${stageHtml(r, "stg")}${musicHtml(r)}</div>${sideHtml(r, 2)}</div>
    <div class="date"><span${tipAttr(w.tip)}>${esc(w.d)}</span><span class="t"${tipAttr(w.tip)}>${esc(w.t)}</span>${rt.t ? `<span class="meta"${tipAttr(rt.tip)}>${rt.t}${r.netplay === 0 ? ' &middot; <span class="tag">Local</span>' : ""}</span>` : ""}</div>
    <div class="acts">
      <a class="btn primary ib" href="${playUrl(r.filename)}" aria-label="Watch in-game: ${esc(label)}"${tipAttr(WATCH_TIP)}>${EYE}</a>
      <a class="btn ib" href="${downloadUrl(r.filename)}" download aria-label="Download the replay file"${tipAttr(SAVE_TIP)}>${DOWNLOAD}</a>
    </div></div>`;
}

// =============================================================================================
// Router
async function render() {
  const tok = ++renderSeq;
  const { parts, params } = route();
  const tab = parts[0] === "player" ? "players" : (parts[0] || "overview");
  document.querySelectorAll("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === tab));
  $("#modal").hidden = true;
  $("#tip").hidden = true;
  closePops();
  closeMenu();
  try {
    if (!parts.length) await pageOverview();
    else if (parts[0] === "players") await pagePlayers(params);
    else if (parts[0] === "player" && parts[1]) await pagePlayer(parts[1], params);
    else if (parts[0] === "replays") await pageReplays(params);
    else view().innerHTML = '<div class="centre">Nothing here. <a href="#/">Back to the overview</a></div>';
  } catch (e) {
    // only the current render says it failed (a stale one's error is about a page gone by now)
    if (current(tok)) view().innerHTML = failHtml(e);
    else console.warn("stale render", e);
  }
}
window.addEventListener("hashchange", () => { window.scrollTo(0, 0); render(); });
render();
