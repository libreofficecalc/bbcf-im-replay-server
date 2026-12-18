/* The mod's seasonal looks on the website: src/Overlay/Seasonal.cpp drawn with a canvas instead of an
   ImGui draw list, shape for shape (the same colours, sizes, timings and densities), and the palettes
   of src/Overlay/Window/DbTheme.cpp (themes.css).

   Which look: the visitor's choice (the picker in the header, kept in localStorage), by default
   "Follow the season", which uses the mod's own dates:
     Easter            Good Friday - Easter Monday       BBCF anniversary  Apr 24 - 28
     Halloween         Oct 24 - Nov 2                    Christmas         Dec 15 - 26
     New Year          Dec 27 - Jan 15
   "Falling snow and effects" is the mod's SeasonalSnow. Test links: ?theme=<look|off>, ?fx=0|1,
   ?date=YYYY-MM-DD (what "Follow the season" sees), ?greet=<look> (the greeting of that day).

   Cost: one canvas behind the page and one along its top edge, redrawn with requestAnimationFrame
   (so not at all in a hidden tab); with prefers-reduced-motion they are drawn once and stay still.
   Loaded in <head> so the page's colours are right on the first paint. */
(function () {
"use strict";

// ---------------------------------------------------------------------------------------------
// Which look
const LOOKS = ["christmas", "newyear", "easter", "anniversary", "halloween"];
const NAMES = { off: "Off", christmas: "Christmas", newyear: "New Year", easter: "Easter", anniversary: "BBCF anniversary", halloween: "Halloween" };
const SWATCH = { off: "rgb(69,143,245)", christmas: "rgb(204,43,56)", newyear: "rgb(255,205,70)", easter: "rgb(148,112,214)", anniversary: "rgb(219,158,41)", halloween: "rgb(235,117,26)" };
const KEY_MODE = "bbcf.theme", KEY_FX = "bbcf.themeEffects", KEY_GREETED = "bbcf.themeGreeted";
const BBCF_STEAM_YEAR = 2017;   // BBCF came out on Steam on Apr 26, 2017
const STYLE_ALPHA = 0.87;       // the mod's style.Alpha: ImGui::GetColorU32(ImVec4) colours carry it

const load = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const save = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) { /* private window */ } };
const query = new URLSearchParams(location.search);

// Days since 1970-01-01 of a calendar date (days_from_civil), and Easter Sunday (anonymous Gregorian).
function dayNumber(y, m, d) {
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor((y >= 0 ? y : y - 399) / 400), yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}
function easterDay(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = (h + l - 7 * m + 114) % 31 + 1;
  return dayNumber(y, month, day);
}

const now = (() => { const q = /^(\d{4})-(\d{2})-(\d{2})$/.exec(query.get("date") || ""); return q ? new Date(+q[1], q[2] - 1, +q[3], 12) : new Date(); })();
const Y = now.getFullYear(), M = now.getMonth() + 1, D = now.getDate();
const TODAY = dayNumber(Y, M, D), EASTER = easterDay(Y);
const CELEBRATED_YEAR = M === 12 ? Y + 1 : Y;   // the year the New Year look celebrates
const DECEMBER = M === 12;
const ANNIVERSARY_YEARS = Y - BBCF_STEAM_YEAR;

// Seasonal::Init: the anniversary wins the rare years Easter reaches late April.
function dateLook() {
  if (M === 4 && D >= 24 && D <= 28) return "anniversary";
  if (TODAY >= EASTER - 2 && TODAY <= EASTER + 1) return "easter";
  if ((M === 10 && D >= 24) || (M === 11 && D <= 2)) return "halloween";
  if (M === 12 && D >= 15 && D <= 26) return "christmas";
  if ((M === 12 && D >= 27) || (M === 1 && D <= 15)) return "newyear";
  return null;
}
const DATE_LOOK = dateLook();

const validMode = m => m === "auto" || m === "off" || LOOKS.includes(m);
const urlMode = query.get("theme");
let mode = validMode(urlMode) ? urlMode : (validMode(load(KEY_MODE)) ? load(KEY_MODE) : "auto");
let effects = query.has("fx") ? query.get("fx") !== "0" : load(KEY_FX) !== "0";
let look = null;   // the look on screen, null = none (the usual Midnight)

const reducedMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };

function resolve() { return mode === "off" ? null : mode === "auto" ? DATE_LOOK : mode; }

function applyAttributes() {
  look = resolve();
  const html = document.documentElement;
  html.dataset.theme = look || "off";
  html.classList.toggle("th-on", !!look);
}
applyAttributes();

// app.js: DbTheme::RateColour goes through the soft text colour, which the Christmas palette warms.
const SOFT = { off: [168, 181, 201], christmas: [199, 181, 178], newyear: [199, 181, 178] };
window.BBTheme = {
  get look() { return look; },
  get soft() { return SOFT[look || "off"] || SOFT.off; },
};

// ---------------------------------------------------------------------------------------------
// A small integer hash, so every flake, bulb and drift bump has fixed properties without state.
function hash(x) {
  x >>>= 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}
function rng(seed) {   // Rand01 on a state passed by reference
  let s = seed >>> 0;
  const f = () => { s = hash((s + 0x9E3779B9) >>> 0); return (s & 0xFFFFFF) / 0x1000000; };
  f.state = () => s;
  return f;
}
const PI = Math.PI;
const clamp01 = v => Math.max(0, Math.min(1, v));
// Colours: [r, g, b, a(0-1)]. C = IM_COL32, Rgba = Seasonal's Rgba, V4 = GetColorU32(ImVec4) (carries style.Alpha).
const C = (r, g, b, a = 255) => [r, g, b, a / 255];
const Rgba = (r, g, b, a = 1) => [r, g, b, clamp01(a)];
const V4 = (x, y, z, w) => [x * 255, y * 255, z * 255, clamp01(w) * STYLE_ALPHA];
const withAlpha = (c, a) => [c[0], c[1], c[2], c[3] * a];
const css = c => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${c[3].toFixed(3)})`;

// The ImDrawList calls Seasonal.cpp uses, on a canvas context.
function painter(ctx) {
  const fill = c => { ctx.fillStyle = css(c); ctx.fill(); };
  const stroke = (c, th) => { ctx.strokeStyle = css(c); ctx.lineWidth = th; ctx.stroke(); };
  const path = (pts, closed) => { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]); if (closed) ctx.closePath(); };
  return {
    ctx,
    circle(x, y, r, c) { if (r <= 0) return; ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * PI); fill(c); },
    ellipse(x, y, rx, ry, c, rot = 0) { if (rx <= 0 || ry <= 0) return; ctx.beginPath(); ctx.ellipse(x, y, rx, ry, rot, 0, 2 * PI); fill(c); },
    tri(a, b, d, c) { path([a, b, d], true); fill(c); },
    poly(pts, c) { path(pts, true); fill(c); },
    polyline(pts, c, th, closed = false) { path(pts, closed); ctx.lineJoin = "round"; stroke(c, th); },
    line(a, b, c, th = 1) { path([a, b], false); stroke(c, th); },
    bezq(a, k, b, c, th) { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.quadraticCurveTo(k[0], k[1], b[0], b[1]); stroke(c, th); },
    rect(x0, y0, x1, y1, c, r = 0) {
      ctx.beginPath();
      if (r > 0 && ctx.roundRect) ctx.roundRect(x0, y0, x1 - x0, y1 - y0, Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2)); else ctx.rect(x0, y0, x1 - x0, y1 - y0);
      fill(c);
    },
    arcStroke(x, y, r, a0, a1, c, th) { ctx.beginPath(); ctx.arc(x, y, r, a0, a1); stroke(c, th); },
  };
}

// ---------------------------------------------------------------------------------------------
// The pieces (Seasonal.cpp), each at the same size and in the same colours.

function drawStar(d, cx, cy, r, c) {
  const outer = [], inner = [];
  for (let i = 0; i < 5; i++) {
    const ao = -PI / 2 + i * 2 * PI / 5, ai = ao + PI / 5;
    outer.push([cx + Math.cos(ao) * r, cy + Math.sin(ao) * r]);
    inner.push([cx + Math.cos(ai) * r * 0.45, cy + Math.sin(ai) * r * 0.45]);
  }
  d.poly(inner, c);
  for (let i = 0; i < 5; i++) d.tri(outer[i], inner[i], inner[(i + 4) % 5], c);
}

function drawPresent(d, x0, y0, x1, y1, box, ribbon) {
  const w = x1 - x0, h = y1 - y0, rw = Math.max(1, w * 0.16);
  d.rect(x0, y0, x1, y1, box, w * 0.06);
  d.rect(x0, y0, x1, y0 + h * 0.22, Rgba(255, 255, 255, 0.10), w * 0.06);
  d.rect(x0 + (w - rw) * 0.5, y0, x0 + (w + rw) * 0.5, y1, ribbon);
  d.rect(x0, y0 + (h - rw) * 0.45, x1, y0 + (h + rw) * 0.45, ribbon);
  const tx = x0 + w * 0.5, ty = y0;
  d.ellipse(tx - w * 0.15, ty - h * 0.08, w * 0.16, h * 0.10, ribbon, -0.5);
  d.ellipse(tx + w * 0.15, ty - h * 0.08, w * 0.16, h * 0.10, ribbon, 0.5);
  d.circle(tx, ty - h * 0.03, w * 0.07, ribbon);
}

// kHats: per-character head spots on the 160x200 palette thumbnails (x, y fractions; width as a
// fraction of the height; lean back in radians), placed by hand in the mod on 2026-12-10.
const HATS = [
  [0.444, 0.140, 0.125, 0.12], [0.463, 0.090, 0.100, 0.12], [0.463, 0.135, 0.115, 0.12], [0.500, 0.245, 0.090, 0.10],
  [0.562, 0.095, 0.110, 0.10], [0.544, 0.125, 0.090, 0.10], [0.487, 0.145, 0.100, 0.12], [0.094, 0.155, 0.100, 0.20],
  [0.450, 0.180, 0.120, 0.15], [0.475, 0.045, 0.100, 0.08], [0.400, 0.125, 0.110, 0.35], [0.294, 0.130, 0.100, 0.20],
  [0.412, 0.045, 0.100, 0.10], [0.438, 0.060, 0.100, 0.10], [0.319, 0.090, 0.110, 0.15], [0.475, 0.100, 0.110, 0.12],
  [0.487, 0.050, 0.090, 0.10], [0.406, 0.200, 0.100, 0.10], [0.481, 0.060, 0.100, 0.10], [0.362, 0.100, 0.100, 0.15],
  [0.550, 0.100, 0.110, 0.10], [0.362, 0.120, 0.130, 0.15], [0.412, 0.100, 0.090, 0.12], [0.400, 0.090, 0.110, 0.15],
  [0.537, 0.110, 0.110, 0.10], [0.438, 0.060, 0.110, 0.10], [0.494, 0.095, 0.110, 0.12], [0.338, 0.105, 0.110, 0.15],
  [0.412, 0.075, 0.120, 0.12], [0.356, 0.085, 0.055, 0.25], [0.512, 0.125, 0.110, 0.12], [0.450, 0.115, 0.100, 0.12],
  [0.212, 0.350, 0.090, 0.15], [0.463, 0.150, 0.110, 0.12], [0.300, 0.175, 0.100, 0.12], [0.475, 0.140, 0.130, 0.10],
];
// The website's portraits (chars/N.png) are those thumbnails cut to their drawn part: where each cut starts.
const CUT = [
  [33, 6], [29, 6], [45, 0], [25, 6], [11, 6], [3, 12], [44, 6], [3, 27], [6, 10], [37, 6], [7, 7], [9, 6],
  [6, 6], [49, 6], [8, 6], [35, 6], [37, 6], [15, 6], [33, 6], [20, 6], [12, 6], [4, 6], [33, 6], [7, 6],
  [28, 6], [35, 6], [35, 6], [9, 6], [8, 6], [28, 6], [37, 6], [27, 6], [6, 6], [23, 12], [3, 18], [24, 6],
];

// A string along an edge: loops between anchors, something hanging at the top of each loop.
function makeLights(x0, x1, y, seed, s) {
  const segments = Math.max(1, Math.floor((x1 - x0) / (24 * s)));
  return { x0, x1, y, seed, s, rise: 7.5 * s, segments, step: (x1 - x0) / segments };
}
function drawLightWire(d, l, wire) {
  for (let i = 0; i < l.segments; i++) {
    const ax = l.x0 + i * l.step, bx = l.x0 + (i + 1) * l.step;
    d.bezq([ax, l.y], [(ax + bx) * 0.5, l.y - l.rise * 2], [bx, l.y], wire, 1.2 * l.s);
  }
}
const twinkle = (l, i, t) => 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t * 2.3 + (hash(l.seed + i) & 255) * 0.05));
const BULBS_XMAS = [C(235, 60, 60), C(255, 205, 70), C(70, 200, 100), C(90, 160, 255), C(240, 120, 220)];
const BULBS_NY = [C(255, 205, 70), C(245, 245, 255), C(190, 205, 235), C(255, 160, 60), C(120, 175, 255)];
function drawLightBulbs(d, l, newYear, t) {
  const colours = newYear ? BULBS_NY : BULBS_XMAS, s = l.s;
  for (let i = 0; i < l.segments; i++) {
    const tx = l.x0 + (i + 0.5) * l.step, ty = l.y - l.rise;
    const tw = twinkle(l, i, t);
    const col = colours[(i + l.seed) % 5];
    const cx = tx, cy = ty + 2.8 * s;
    d.circle(cx, cy, 5.5 * s, V4(col[0] / 255, col[1] / 255, col[2] / 255, 0.20 * tw));
    d.rect(tx - 1.2 * s, ty - 0.5, tx + 1.2 * s, ty + 1.2 * s, C(60, 60, 60));
    const k = tw, dd = (1 - tw) * 0.2;
    d.ellipse(cx, cy, 2.1 * s, 2.8 * s, V4(col[0] / 255 * k + dd, col[1] / 255 * k + dd, col[2] / 255 * k + dd, 1));
    d.circle(cx - 0.7 * s, cy - 0.9 * s, 0.7 * s, Rgba(255, 255, 255, 0.7 * tw));
  }
}

function drawPumpkin(d, cx, cy, r, glow) {
  const orange = C(235, 120, 25), dark = C(190, 85, 15);
  d.ellipse(cx - r * 0.42, cy, r * 0.62, r * 0.85, dark);
  d.ellipse(cx + r * 0.42, cy, r * 0.62, r * 0.85, dark);
  d.ellipse(cx, cy, r * 0.66, r * 0.92, orange);
  d.rect(cx - r * 0.12, cy - r * 1.15, cx + r * 0.14, cy - r * 0.75, C(90, 110, 40), r * 0.08);
  if (r < 2.5) return;
  const light = V4(1.0, 0.85 * glow + 0.1, 0.25, 1.0);
  d.tri([cx - r * 0.48, cy - r * 0.05], [cx - r * 0.14, cy - r * 0.05], [cx - r * 0.31, cy - r * 0.38], light);
  d.tri([cx + r * 0.14, cy - r * 0.05], [cx + r * 0.48, cy - r * 0.05], [cx + r * 0.31, cy - r * 0.38], light);
  d.poly([[cx - r * 0.50, cy + r * 0.22], [cx - r * 0.25, cy + r * 0.40], [cx, cy + r * 0.26], [cx + r * 0.25, cy + r * 0.40], [cx + r * 0.50, cy + r * 0.22], [cx, cy + r * 0.58]], light);
}
function drawPumpkinBulbs(d, l, t) {
  const s = l.s;
  for (let i = 0; i < l.segments; i++) {
    const tx = l.x0 + (i + 0.5) * l.step, ty = l.y - l.rise, tw = twinkle(l, i, t);
    const cx = tx, cy = ty + 2.6 * s;
    d.circle(cx, cy, 6.0 * s, Rgba(255, 140, 30, 0.22 * tw));
    drawPumpkin(d, cx, cy, 3.0 * s, tw);
  }
}
const FLAGS = [C(250, 200, 60), C(150, 90, 220), C(240, 90, 140), C(80, 170, 240), C(250, 250, 250)];
function drawPennants(d, l, t) {
  const s = l.s;
  for (let i = 0; i < l.segments; i++) {
    const tx = l.x0 + (i + 0.5) * l.step, ty = l.y - l.rise;
    const sway = Math.sin(t * 1.7 + i * 0.9) * 0.8 * s;
    d.tri([tx - 3.4 * s, ty], [tx + 3.4 * s, ty], [tx + sway, ty + 6.5 * s], FLAGS[(i + l.seed) % 5]);
  }
}

function drawRoofSnow(d, x0, x1, y, seed, s) {
  const snow = C(246, 248, 255);
  d.rect(x0, y - 1.5 * s, x1, y + 1.5 * s, snow, 1.5 * s);
  let r = rng(seed);
  for (let x = x0 + 3 * s; x < x1 - 3 * s; x += 7.0 * s) {
    const rad = (2.0 + r() * 2.2) * s;
    d.circle(x + r() * 3 * s, y - 0.5 * s, rad, snow);
  }
  r = rng(seed * 7 + 1);
  for (let x = x0 + 18 * s; x < x1 - 10 * s; x += (30.0 + r() * 40.0) * s) {
    const len = (3.0 + r() * 4.0) * s;
    d.tri([x - 1.6 * s, y + 1.0 * s], [x + 1.6 * s, y + 1.0 * s], [x + 0.3 * s, y + 1.0 * s + len], C(220, 235, 255, 220));
  }
}

function drawEgg(d, cx, cy, rx, ry, colour, band, rot = 0) {
  d.ellipse(cx, cy, rx, ry, colour, rot);
  if (rx < 2.0) return;
  const cs = Math.cos(rot), sn = Math.sin(rot), z = [];
  for (let i = 0; i < 7; i++) {
    const x = -rx * 0.92 + rx * 1.84 * i / 6, y = (i & 1) ? -ry * 0.12 : ry * 0.12;
    z.push([cx + x * cs - y * sn, cy + x * sn + y * cs]);
  }
  d.polyline(z, band, Math.max(1.0, ry * 0.16));
}
const EGGS = [C(250, 175, 200), C(170, 215, 250), C(250, 230, 140), C(180, 235, 180), C(210, 180, 250)];
const eggColour = i => EGGS[i % 5];

const ROOF_PETALS = [C(250, 180, 210), C(255, 255, 255), C(200, 170, 250), C(255, 220, 120)];
function drawRoofGrass(d, x0, x1, y, seed, s) {
  const greens = [C(80, 170, 80), C(120, 200, 100)];
  d.rect(x0, y - 1.5 * s, x1, y + 1.5 * s, C(70, 150, 70), 1.5 * s);
  let r = rng(seed);
  for (let x = x0 + 1 * s; x < x1 - 1 * s; x += 2.6 * s) {
    const h = (2.5 + r() * 4.0) * s, lean = (r() - 0.5) * 2.0 * s;
    d.tri([x - 1.3 * s, y + 0.5 * s], [x + 1.3 * s, y + 0.5 * s], [x + lean, y - h], greens[hash(r.state()) & 1]);
  }
  r = rng(seed * 5 + 3);
  for (let x = x0 + 14 * s; x < x1 - 8 * s; x += (26.0 + r() * 30.0) * s) {
    const cx = x, cy = y - 4.0 * s;
    if ((hash(r.state()) % 4) === 0) {
      drawEgg(d, x, y - 2.5 * s, 2.5 * s, 3.3 * s, eggColour(hash(r.state() + 1)), C(255, 255, 255, 200), 0.2);
      continue;
    }
    const petal = ROOF_PETALS[hash(r.state() + 2) % 4];
    for (let k = 0; k < 5; k++) {
      const a = k * 2 * PI / 5;
      d.circle(cx + Math.cos(a) * 1.7 * s, cy + Math.sin(a) * 1.7 * s, 1.4 * s, petal);
    }
    d.circle(cx, cy, 1.1 * s, C(255, 205, 60));
  }
}

function drawCobweb(d, cx, cy, size, up, right, alpha = 70) {
  const thread = C(230, 230, 240, alpha);
  const sx = right ? 1 : -1, sy = up ? -1 : 1, spokes = 5, ends = [];
  for (let i = 0; i < spokes; i++) {
    const a = (PI / 2) * i / (spokes - 1);
    ends.push([cx + sx * Math.cos(a) * size, cy + sy * Math.sin(a) * size]);
    d.line([cx, cy], ends[i], thread, 1);
  }
  for (let ring = 1; ring <= 3; ring++) {
    const f = ring / 3.6;
    for (let i = 0; i + 1 < spokes; i++) {
      const a = [cx + (ends[i][0] - cx) * f, cy + (ends[i][1] - cy) * f];
      const b = [cx + (ends[i + 1][0] - cx) * f, cy + (ends[i + 1][1] - cy) * f];
      const mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
      d.bezq(a, [mid[0] + (cx - mid[0]) * 0.12, mid[1] + (cy - mid[1]) * 0.12], b, thread, 1);
    }
  }
}

function drawBat(d, cx, cy, s, flap, col) {
  const up = flap * s * 0.9;
  d.poly([[cx - s * 0.2, cy], [cx - s * 1.6, cy - up - s * 0.3], [cx - s * 1.1, cy - up * 0.3 + s * 0.25], [cx - s * 0.6, cy + s * 0.35]], col);
  d.poly([[cx + s * 0.2, cy], [cx + s * 1.6, cy - up - s * 0.3], [cx + s * 1.1, cy - up * 0.3 + s * 0.25], [cx + s * 0.6, cy + s * 0.35]], col);
  d.ellipse(cx, cy, s * 0.32, s * 0.42, col);
  d.tri([cx - s * 0.28, cy - s * 0.25], [cx - s * 0.08, cy - s * 0.3], [cx - s * 0.22, cy - s * 0.62], col);
  d.tri([cx + s * 0.28, cy - s * 0.25], [cx + s * 0.08, cy - s * 0.3], [cx + s * 0.22, cy - s * 0.62], col);
}
function drawBats(d, x0, y0, x1, y1, seed, t, scale, count = 6) {
  const w = x1 - x0, h = y1 - y0;
  if (w < 80 || h < 60) return;
  for (let k = 0; k < count; k++) {
    const period = 7.0 + k * 1.3, tk = t + k * 2.1;
    const n = Math.floor(tk / period), f = (tk % period) / period;
    const r = rng(hash(seed * 97 + n * 13 + k));
    const leftToRight = hash(r.state()) & 1;
    const yb = y0 + h * (0.10 + 0.55 * r());
    const x = leftToRight ? x0 - 20 + (w + 40) * f : x1 + 20 - (w + 40) * f;
    const y = yb + Math.sin(f * 9.0 + k) * 8.0 * scale;
    drawBat(d, x, y, (4.5 + 3.0 * r()) * scale, Math.sin(t * 14.0 + k * 2.0), C(16, 8, 24, 165));
  }
}

function drawSpider(d, cx, cy, s, wiggle) {
  const col = C(18, 10, 22, 235);
  for (let side = -1; side <= 1; side += 2)
    for (let i = 0; i < 4; i++) {
      const a = -0.75 + i * 0.5 + ((i & 1) ? wiggle : -wiggle) * 0.12;
      const knee = [cx + side * s * 1.1 * Math.cos(a), cy + s * 1.1 * Math.sin(a) - s * 0.5];
      const foot = [knee[0] + side * s * 0.55, knee[1] + s * 0.9];
      d.line([cx, cy], knee, col, Math.max(1, s * 0.13));
      d.line(knee, foot, col, Math.max(1, s * 0.11));
    }
  d.circle(cx, cy - s * 0.15, s * 0.55, col);
  d.circle(cx, cy + s * 0.45, s * 0.35, col);
  d.circle(cx - s * 0.13, cy + s * 0.52, s * 0.08, C(255, 60, 40));
  d.circle(cx + s * 0.13, cy + s * 0.52, s * 0.08, C(255, 60, 40));
}
function drawHangingSpider(d, tx, ty, maxDrop, s, seed, time) {
  const t = time + (seed % 97) * 0.37;
  const cycle = (t % 11.0) / 11.0;
  const down = cycle < 0.5 ? 0.25 : 0.25 + 0.75 * Math.sin((cycle - 0.5) * 2 * PI * 0.5);
  const drop = maxDrop * Math.max(0.15, down);
  const bx = tx + Math.sin(t * 1.3) * s * 0.3, by = ty + drop;
  d.line([tx, ty], [bx, by - s * 0.6], C(230, 230, 240, 110), 1);
  drawSpider(d, bx, by, s, Math.sin(t * 7.0));
}

function drawGhost(d, cx, cy, s, alpha, t) {
  cy += Math.sin(t * 2.0) * s * 0.12;
  const body = Rgba(240, 240, 255, 0.85 * alpha);
  d.circle(cx, cy - s * 0.25, s * 0.5, body);
  d.rect(cx - s * 0.5, cy - s * 0.25, cx + s * 0.5, cy + s * 0.45, body);
  for (let i = 0; i < 4; i++) {
    const x = cx - s * 0.5 + s * 0.125 + i * s * 0.25, wave = Math.sin(t * 4.0 + i * 1.6) * s * 0.06;
    d.circle(x, cy + s * 0.45 + wave, s * 0.125, body);
  }
  const eye = Rgba(25, 15, 35, alpha);
  d.ellipse(cx - s * 0.17, cy - s * 0.3, s * 0.08, s * 0.12, eye);
  d.ellipse(cx + s * 0.17, cy - s * 0.3, s * 0.08, s * 0.12, eye);
  d.ellipse(cx, cy - s * 0.02, s * 0.09, s * 0.11, eye);
}

function drawTombstone(d, bx, by, h, lean) {
  const w = h * 0.62, stone = C(118, 112, 128), dark = C(70, 64, 82);
  const cs = Math.cos(lean), sn = Math.sin(lean);
  const at = (x, y) => [bx + x * cs - y * sn, by + x * sn + y * cs];
  const pts = [at(-w * 0.5, 0)];
  for (let i = 0; i <= 10; i++) { const a = PI + PI * i / 10; pts.push(at(Math.cos(a) * w * 0.5, -h + w * 0.5 + Math.sin(a) * w * 0.5)); }
  pts.push(at(w * 0.5, 0));
  d.poly(pts, stone);
  d.polyline(pts, dark, Math.max(1, h * 0.04), true);
  d.line(at(0, -h * 0.72), at(0, -h * 0.30), dark, Math.max(1, h * 0.07));
  d.line(at(-w * 0.18, -h * 0.58), at(w * 0.18, -h * 0.58), dark, Math.max(1, h * 0.07));
}

function drawMoon(d, cx, cy, r) {
  d.circle(cx, cy, r * 1.45, C(255, 245, 200, 22));
  d.circle(cx, cy, r * 1.18, C(255, 245, 200, 40));
  d.circle(cx, cy, r, C(250, 240, 200));
  d.circle(cx - r * 0.30, cy - r * 0.20, r * 0.20, C(225, 212, 170));
  d.circle(cx + r * 0.28, cy + r * 0.30, r * 0.14, C(225, 212, 170));
  d.circle(cx + r * 0.35, cy - r * 0.35, r * 0.09, C(225, 212, 170));
}

function drawFog(d, x0, y0, x1, y1, seed, t) {
  const w = x1 - x0, h = y1 - y0;
  if (w < 80 || h < 60) return;
  const band = Math.min(h * 0.22, 70.0);
  for (let i = 0; i < 9; i++) {
    const r = rng(hash(seed * 131 + i));
    const speed = 6.0 + r() * 8.0;
    const rx = band * (1.2 + r() * 1.4), ry = band * (0.35 + r() * 0.3);
    const x = x0 - rx + ((r() * (w + 2 * rx) + t * speed) % (w + 2 * rx));
    const y = y1 - ry * 0.4 - r() * band * 0.5;
    d.ellipse(x, y, rx, ry, C(170, 150, 200, 16));
  }
}

const FIREWORKS = [C(255, 205, 70), C(255, 90, 90), C(110, 190, 255), C(150, 255, 150), C(255, 140, 230), C(255, 255, 255)];
function drawFireworks(d, x0, y0, x1, y1, seed, t, scale) {
  const w = x1 - x0, h = y1 - y0;
  if (w < 60 || h < 60) return;
  const period = 2.2;
  for (let k = 0; k < 3; k++) {
    const tk = t + k * period / 3.0;
    const n = Math.floor(tk / period), age = (tk % period) / period;
    if (age > 0.75) continue;
    const life = age / 0.75;
    const r = rng(hash(seed * 131 + n * 7 + k));
    const cx = x0 + w * (0.12 + 0.76 * r()), cy = y0 + h * (0.12 + 0.40 * r());
    const radius = (34.0 + 30.0 * r()) * scale * (1 - (1 - life) * (1 - life));
    const col = FIREWORKS[hash(r.state()) % 6];
    const alpha = 0.42 * (1 - life);
    for (let i = 0; i < 20; i++) {
      const a = i * 2 * PI / 20 + r() * 0.2;
      const p = [cx + Math.cos(a) * radius, cy + Math.sin(a) * radius + life * life * 14 * scale];
      d.circle(p[0], p[1], 1.5 * scale, V4(col[0] / 255, col[1] / 255, col[2] / 255, alpha));
      const q = [cx + Math.cos(a) * radius * 0.8, cy + Math.sin(a) * radius * 0.8 + life * life * 12 * scale];
      d.line(q, p, V4(col[0] / 255, col[1] / 255, col[2] / 255, alpha * 0.5), 1.0 * scale);
    }
  }
}

// ---- the centrepieces of the F1 menu's nav column ----
function drawTree(d, bx, by, H, t) {
  const greens = [C(24, 96, 52), C(30, 116, 62), C(38, 136, 72)];
  d.ellipse(bx, by - H * 0.015, H * 0.62, H * 0.05, C(236, 242, 255, 230));
  d.rect(bx - H * 0.055, by - H * 0.16, bx + H * 0.055, by - H * 0.03, C(110, 66, 36));
  const tiers = [[0.58, 0.14, 0.36], [0.77, 0.38, 0.29], [0.93, 0.60, 0.21]];
  tiers.forEach(([apex, base, half], i) => {
    d.tri([bx, by - H * apex], [bx - H * half, by - H * base], [bx + H * half, by - H * base], greens[i]);
    d.line([bx - H * half * 0.92, by - H * base - 0.5], [bx + H * half * 0.92, by - H * base - 0.5], C(240, 245, 255, 200), Math.max(1, H * 0.018));
  });
  const baubles = [[-0.18, 0.22], [0.12, 0.27], [-0.04, 0.45], [0.17, 0.47], [-0.15, 0.50], [0.05, 0.66], [-0.08, 0.70], [0.22, 0.19]];
  const colours = [C(230, 50, 50), C(255, 205, 70), C(90, 160, 255), C(240, 240, 250)];
  baubles.forEach(([x, y], i) => {
    const px = bx + H * x, py = by - H * y, tw = 0.65 + 0.35 * Math.sin(t * 2.0 + i * 1.3), c = colours[i % 4];
    d.circle(px, py, H * 0.045, V4(c[0] / 255, c[1] / 255, c[2] / 255, 0.25 * tw));
    d.circle(px, py, H * 0.026, V4(c[0] / 255, c[1] / 255, c[2] / 255, 0.75 + 0.25 * tw));
  });
  drawStar(d, bx, by - H * 0.93, H * 0.075, C(255, 212, 70));
  drawPresent(d, bx - H * 0.44, by - H * 0.15, bx - H * 0.24, by - H * 0.01, C(200, 40, 48), C(255, 210, 80));
  drawPresent(d, bx + H * 0.16, by - H * 0.11, bx + H * 0.30, by - H * 0.01, C(40, 120, 200), C(245, 245, 250));
  drawPresent(d, bx + H * 0.30, by - H * 0.18, bx + H * 0.48, by - H * 0.01, C(40, 140, 80), C(220, 40, 50));
}

function drawEggBasket(d, bx, by, H) {
  const W = H * 0.95;
  d.ellipse(bx, by - H * 0.02, W * 0.62, H * 0.06, C(90, 170, 90, 230));
  d.arcStroke(bx, by - H * 0.42, W * 0.36, PI, 2 * PI, C(150, 100, 55), Math.max(1.5, H * 0.05));
  const eggs = [[-0.26, 0.47, -0.3], [-0.08, 0.52, 0.1], [0.11, 0.50, -0.1], [0.27, 0.46, 0.35]];
  eggs.forEach(([x, y, rot], i) => drawEgg(d, bx + W * x, by - H * y, H * 0.085, H * 0.11, eggColour(i), C(255, 255, 255, 210), rot));
  d.poly([[bx - W * 0.42, by - H * 0.42], [bx + W * 0.42, by - H * 0.42], [bx + W * 0.32, by - H * 0.05], [bx - W * 0.32, by - H * 0.05]], C(185, 125, 65));
  for (let i = 1; i < 4; i++) {
    const f = i / 4, y = by - H * (0.42 - 0.37 * f), half = W * (0.42 - 0.10 * f);
    d.line([bx - half, y], [bx + half, y], C(140, 90, 45), Math.max(1, H * 0.02));
  }
  d.rect(bx - W * 0.45, by - H * 0.46, bx + W * 0.45, by - H * 0.40, C(160, 105, 55), H * 0.03);
  const r = rng(17);
  for (let x = bx - W * 0.55; x < bx + W * 0.55; x += H * 0.035) {
    const h = H * (0.05 + 0.07 * r());
    d.tri([x - H * 0.015, by], [x + H * 0.015, by], [x + (r() - 0.5) * H * 0.04, by - h], (hash(r.state()) & 1) ? C(80, 170, 80) : C(120, 200, 100));
  }
}

function drawCake(d, bx, by, H, candles, t) {
  const W = H * 0.9;
  d.ellipse(bx, by - H * 0.03, W * 0.58, H * 0.06, C(220, 220, 235, 230));
  d.rect(bx - W * 0.45, by - H * 0.34, bx + W * 0.45, by - H * 0.05, C(150, 95, 200), H * 0.03);
  d.rect(bx - W * 0.30, by - H * 0.58, bx + W * 0.30, by - H * 0.34, C(245, 200, 90), H * 0.03);
  for (let k = 0; k < 2; k++) {
    const half = k ? W * 0.30 : W * 0.45, y = by - H * (k ? 0.58 : 0.34);
    d.rect(bx - half, y - H * 0.01, bx + half, y + H * 0.05, C(255, 250, 250), H * 0.02);
    for (let x = bx - half + H * 0.04; x < bx + half - H * 0.02; x += H * 0.08) d.circle(x, y + H * 0.06, H * 0.025, C(255, 250, 250));
  }
  const sprinkles = [C(255, 90, 120), C(80, 180, 255), C(255, 230, 90)];
  const r = rng(9);
  for (let i = 0; i < 14; i++) {
    const px = bx + (r() - 0.5) * W * 0.8, py = by - H * (0.10 + 0.16 * r());
    d.rect(px, py, px + H * 0.025, py + H * 0.012, sprinkles[i % 3]);
  }
  const n = Math.max(1, Math.min(12, candles));
  for (let i = 0; i < n; i++) {
    const x = bx - W * 0.25 + (n === 1 ? W * 0.25 : W * 0.50 * i / (n - 1));
    const top = by - H * 0.74;
    d.rect(x - H * 0.014, top, x + H * 0.014, by - H * 0.58, (i & 1) ? C(120, 190, 255) : C(255, 140, 180));
    const flick = 1.0 + 0.15 * Math.sin(t * 11.0 + i * 1.7);
    d.circle(x, top - H * 0.035, H * 0.05 * flick, C(255, 200, 80, 60));
    d.ellipse(x, top - H * 0.035, H * 0.018, H * 0.035 * flick, C(255, 210, 90));
  }
}

function drawPumpkinPatch(d, bx, by, H, t) {
  const glow = 0.75 + 0.25 * Math.sin(t * 3.1);
  const mx = bx + H * 0.30, my = by - H * 0.80;
  drawMoon(d, mx, my, H * 0.17);
  drawBat(d, mx - H * 0.08, my - H * 0.02 + Math.sin(t * 1.7) * H * 0.02, H * 0.05, Math.sin(t * 12.0), C(16, 8, 24));
  drawBat(d, mx + H * 0.16, my + H * 0.10 + Math.sin(t * 1.3 + 1) * H * 0.02, H * 0.035, Math.sin(t * 13.0 + 2), C(16, 8, 24));
  drawGhost(d, bx - H * 0.36, by - H * 0.70, H * 0.24, 0.9, t);
  drawTombstone(d, bx - H * 0.46, by - H * 0.03, H * 0.34, -0.12);
  drawTombstone(d, bx + H * 0.50, by - H * 0.03, H * 0.26, 0.15);
  d.ellipse(bx, by - H * 0.02, H * 0.62, H * 0.06, C(70, 45, 30, 230));
  drawPumpkin(d, bx - H * 0.28, by - H * 0.16, H * 0.15, glow);
  drawPumpkin(d, bx + H * 0.30, by - H * 0.13, H * 0.12, 1.0 - glow * 0.3);
  d.circle(bx, by - H * 0.30, H * 0.30, C(255, 140, 30, Math.floor(40 * glow)));
  drawPumpkin(d, bx, by - H * 0.30, H * 0.25, glow);
  const leaves = [C(200, 90, 30), C(170, 60, 25), C(225, 160, 45)];
  const r = rng(23);
  for (let i = 0; i < 7; i++) d.ellipse(bx + (r() - 0.5) * H * 1.1, by - H * 0.02, H * 0.04, H * 0.018, leaves[i % 3], r() * PI);
}

function drawCentrepiece(d, th, bx, by, H, t) {
  if (th === "easter") drawEggBasket(d, bx, by, H);
  else if (th === "anniversary") drawCake(d, bx, by, H, ANNIVERSARY_YEARS, t);
  else if (th === "halloween") drawPumpkinPatch(d, bx, by, H, t);
  else if (th === "christmas" || th === "newyear") drawTree(d, bx, by, H, t);
}

// ---- head pieces ----
function drawSantaHat(d, cx, cy, w, tilt, tipRight = false) {
  const cs = Math.cos(tilt), sn = Math.sin(tilt), side = tipRight ? 1 : -1;
  const P = (x, y) => [cx + side * x * w * cs - y * w * sn, cy + side * x * w * sn + y * w * cs];
  const red = C(206, 28, 40), dark = C(150, 16, 28), white = C(250, 250, 252), shade = C(200, 206, 220);
  const body = [[-0.44, -0.02], [-0.38, -0.36], [-0.22, -0.66], [0.02, -0.84], [0.26, -0.86], [0.46, -0.74], [0.60, -0.52], [0.64, -0.38], [0.54, -0.42], [0.42, -0.50], [0.30, -0.46], [0.34, -0.24], [0.42, -0.02]];
  const fold = [[0.10, -0.80], [0.30, -0.84], [0.50, -0.70], [0.60, -0.52], [0.54, -0.42], [0.42, -0.50], [0.30, -0.46], [0.34, -0.24], [0.42, -0.02], [0.22, -0.02]];
  d.poly(body.map(p => P(p[0], p[1])), red);
  d.poly(fold.map(p => P(p[0], p[1])), dark);
  const n = 12, curve = x => 0.07 * (x / 0.52) * (x / 0.52), band = [];
  for (let k = 0; k <= n; k++) { const x = -0.52 + 1.04 * k / n; band[k] = P(x, -0.10 + curve(x)); band[2 * n + 1 - k] = P(x, 0.09 + curve(x)); }
  d.poly(band, white);
  const lineP = [];
  for (let k = 0; k <= n; k++) { const x = -0.48 + 0.96 * k / n; lineP.push(P(x, 0.07 + curve(x))); }
  d.polyline(lineP, shade, Math.max(1, 0.04 * w));
  let p = P(-0.52, curve(-0.52)); d.circle(p[0], p[1], 0.095 * w, white);
  p = P(0.52, curve(0.52)); d.circle(p[0], p[1], 0.095 * w, white);
  p = P(0.62, -0.36); d.circle(p[0], p[1], 0.14 * w, white);
  p = P(0.66, -0.33); d.circle(p[0], p[1], 0.07 * w, shade);
}
function drawPartyHat(d, cx, cy, w, tilt) {
  const cs = Math.cos(tilt), sn = Math.sin(tilt);
  const P = (x, y) => [cx + x * w * cs - y * w * sn, cy + x * w * sn + y * w * cs];
  const H = 1.35;
  d.poly([P(-0.5, 0), P(0.5, 0), P(0, -H)], C(250, 196, 60));
  const stripes = [C(220, 50, 90), C(70, 140, 240), C(220, 50, 90)];
  for (let i = 0; i < 3; i++) {
    const y0 = -H * (0.18 + 0.26 * i), y1 = y0 - H * 0.10, h0 = 0.5 * (1 + y0 / H), h1 = 0.5 * (1 + y1 / H);
    d.poly([P(-h0, y0), P(h0, y0), P(h1, y1), P(-h1, y1)], stripes[i]);
  }
  for (let i = 0; i <= 5; i++) { const p = P(-0.5 + i * 0.2, 0.02); d.circle(p[0], p[1], 0.11 * w, C(245, 245, 250)); }
  let p = P(0, -H); d.circle(p[0], p[1], 0.16 * w, C(255, 235, 140));
  p = P(0.03, -H + 0.03); d.circle(p[0], p[1], 0.08 * w, C(240, 160, 60));
}
function drawWitchHat(d, cx, cy, w, tilt, tipRight = false) {
  const cs = Math.cos(tilt), sn = Math.sin(tilt), side = tipRight ? 1 : -1;
  const P = (x, y) => [cx + side * x * w * cs - y * w * sn, cy + side * x * w * sn + y * w * cs];
  const hat = C(55, 30, 75), shade = C(38, 20, 52);
  const cone = [[-0.36, -0.04], [-0.26, -0.42], [-0.10, -0.78], [0.06, -0.98], [0.30, -1.08], [0.48, -1.02], [0.30, -0.94], [0.20, -0.80], [0.22, -0.42], [0.36, -0.04]];
  d.poly(cone.map(p => P(p[0], p[1])), hat);
  d.poly([P(0.06, -0.90), P(0.22, -0.80), P(0.36, -0.04), P(0.14, -0.04)], shade);
  d.poly([P(-0.34, -0.10), P(0.34, -0.10), P(0.31, -0.24), P(-0.31, -0.24)], C(235, 125, 30));
  const b = P(0, 0);
  d.ellipse(b[0], b[1], 0.78 * w, 0.13 * w, hat, tilt);
  d.ellipse(b[0], b[1] + 0.03 * w, 0.70 * w, 0.07 * w, shade, tilt);
}
function drawBunnyEars(d, cx, cy, w, tilt, backRight = false) {
  const cs = Math.cos(tilt), sn = Math.sin(tilt), side = backRight ? 1 : -1;
  const P = (x, y) => [cx + side * x * w * cs - y * w * sn, cy + side * x * w * sn + y * w * cs];
  const white = C(248, 248, 252), pink = C(245, 170, 195), band = C(240, 150, 185);
  for (const [ex, lean] of [[-0.17, -0.12], [0.20, 0.42]]) {
    const a = tilt + side * lean, base = P(ex, -0.10);
    const mx = base[0] + Math.sin(a) * 0.52 * w, my = base[1] - Math.cos(a) * 0.52 * w;
    d.ellipse(mx, my, 0.15 * w, 0.52 * w, white, a);
    d.ellipse(mx + Math.sin(a) * 0.04 * w, my - Math.cos(a) * 0.04 * w, 0.07 * w, 0.38 * w, pink, a);
  }
  const arc = [];
  for (let i = 0; i < 9; i++) { const x = -0.46 + 0.92 * i / 8; arc.push(P(x, -0.10 + 0.10 * (x / 0.46) * (x / 0.46))); }
  d.polyline(arc, band, Math.max(1.5, 0.11 * w));
}
// DrawHeadPiece: the look's head piece at a brim centre.
function drawHeadPiece(d, th, cx, cy, width, tilt, backRight) {
  if (th === "easter") drawBunnyEars(d, cx, cy, width, tilt, backRight);
  else if (th === "anniversary") drawPartyHat(d, cx, cy - width * 0.05, width * 0.72, tilt);
  else if (th === "halloween") drawWitchHat(d, cx, cy, width, tilt, backRight);
  else drawSantaHat(d, cx, cy, width, tilt, backRight);
}

// ---------------------------------------------------------------------------------------------
// Seasonal::DrawParticles: snow; petals (Easter); leaves (Halloween); confetti (the anniversary,
// and a quarter of New Year's).
const CONFETTI = [C(255, 205, 70), C(255, 90, 110), C(110, 190, 255), C(150, 240, 150), C(240, 140, 240)];
const PETALS = [C(250, 185, 210), C(255, 255, 255), C(255, 225, 130), C(215, 190, 250)];
const LEAVES = [C(215, 100, 30), C(180, 60, 25), C(230, 165, 45), C(130, 75, 35)];
function drawParticles(d, th, x0, y0, x1, y1, seed, t, scale, density = 1) {
  const w = x1 - x0, h = y1 - y0;
  if (w < 20 || h < 20) return;
  const per = th === "easter" || th === "halloween" ? 9000 : 5200;
  const count = Math.floor(Math.max(4, Math.min(260, w * h / (per * scale * scale) * density)));
  for (let i = 0; i < count; i++) {
    const r = rng(hash(Math.imul(seed, 7919) + i));
    const fx = r(), fy = r(), depth = r();
    const speed = (12.0 + depth * 26.0) * scale * (th === "easter" ? 0.7 : 1.0);
    const sway = (3.0 + r() * 8.0) * scale, phase = r() * 2 * PI;
    const y = ((fy * (h + 10) + t * speed) % (h + 10)) - 5;
    const x = ((fx * w + Math.sin(t * 0.7 + phase) * sway + w) % w + w) % w;
    const px = x0 + x, py = y0 + y, spin = t * (1.5 + depth * 2) + phase;
    if (th === "anniversary" || (th === "newyear" && (hash(r.state()) & 3) === 0)) {
      const half = (1.3 + depth) * scale, cs = Math.cos(spin) * half, sn = Math.sin(spin) * half * 0.6;
      d.poly([[px - cs, py - sn], [px + sn, py - cs], [px + cs, py + sn], [px - sn, py + cs]], withAlpha(CONFETTI[hash(r.state() + 1) % 5], 0.25 + depth * 0.30));
      continue;
    }
    if (th === "easter" || th === "halloween") {
      const c = th === "easter" ? PETALS[hash(r.state() + 1) % 4] : LEAVES[hash(r.state() + 1) % 4];
      const len = (1.8 + depth * 1.6) * scale;
      d.ellipse(px, py, len, len * (0.45 + 0.25 * Math.abs(Math.sin(spin))), withAlpha(c, 0.22 + depth * 0.33), spin);
      continue;
    }
    d.circle(px, py, (0.8 + depth * 1.1) * scale, Rgba(255, 255, 255, 0.12 + depth * 0.26));
  }
}

// Seasonal::WindowBack: everything behind a window's contents, for a window spanning [x0,y0]-[x1,y1].
// `top`: false leaves out the top-right cobweb (the page's top right is under the header).
const LEAF_PILE = [C(190, 85, 30, 140), C(160, 55, 25, 140), C(210, 150, 45, 140)];
function windowBack(d, th, x0, y0, x1, y1, seed, t, scale, fx, opt = {}) {
  if (fx) drawParticles(d, th, x0, y0, x1, y1, seed, t, scale);
  const pad = Math.min(opt.pad == null ? 6 * scale : opt.pad, 6 * scale);
  if (th === "halloween") {
    const web = Math.max(18 * scale, Math.min(38 * scale, (y1 - y0) * 0.25));
    drawCobweb(d, x0, y1, web, true, true, 110);
    drawCobweb(d, x1, y1, web * 0.75, true, false, 110);
    if (opt.topWeb !== false && y1 - y0 > 90 * scale) {
      const tx = opt.topWebX == null ? x1 : opt.topWebX, ty = opt.topWebY == null ? y0 : opt.topWebY;
      drawCobweb(d, tx, ty, web, false, false, 110);
      drawHangingSpider(d, tx - web * 0.45, ty + web * 0.30, Math.min(60 * scale, (y1 - y0) * 0.4), 6 * scale, seed, t);
    }
    if (fx) { drawFog(d, x0, y0, x1, y1, seed, t); drawBats(d, x0, y0, x1, y1, seed, t, scale, 3); }
  }
  if (pad >= 3 && th !== "anniversary") {
    const r = rng(Math.imul(seed, 31) + 5);
    for (let x = x0; x < x1; x += 6 * scale) {
      const rad = Math.min((2.0 + r() * 3.0) * scale, pad), cx = x, cy = y1 - 1;
      if (th === "easter") d.tri([x - 1.5 * scale, cy + 1], [x + 1.5 * scale, cy + 1], [x + (r() - 0.5) * 2 * scale, cy - rad], C(90, 170, 90, 150));
      else if (th === "halloween") d.ellipse(cx, cy, rad, rad * 0.55, LEAF_PILE[hash(r.state()) % 3], r() * PI);
      else d.circle(cx, cy, rad, C(236, 242, 255, 150));
    }
  }
}

// Seasonal::WindowFront: the roof decoration along the top edge and the corner hat.
// cornerX: where the corner hat goes (the page's edge is the screen's, so it sits a little in);
// false: no corner hat (the page: the logo wears it instead, logoHat).
function windowFront(d, th, x0, y0, x1, seed, t, scale, cornerX) {
  const l = makeLights(x0 + 2 * scale, x1 - 2 * scale, y0 - 0.5 * scale, seed, scale);
  const corner = cornerX !== false;
  const cx = cornerX == null || cornerX === false ? x0 + 9 * scale : cornerX, cy = y0 + 1 * scale;
  if (th === "easter") {
    drawRoofGrass(d, x0, x1, y0, seed, scale);
    if (corner) drawBunnyEars(d, cx + 2 * scale, cy, 18 * scale, -0.30);
  } else if (th === "anniversary") {
    drawLightWire(d, l, C(235, 235, 245));
    drawPennants(d, l, t);
    if (corner) drawPartyHat(d, cx, cy, 17 * scale, -0.40);
  } else if (th === "halloween") {
    drawLightWire(d, l, C(40, 25, 50));
    drawPumpkinBulbs(d, l, t);
    if (corner) drawWitchHat(d, cx + 2 * scale, cy, 22 * scale, -0.35);
  } else {
    drawLightWire(d, l, C(28, 70, 40));
    drawRoofSnow(d, x0, x1, y0, seed, scale);
    drawLightBulbs(d, l, th === "newyear", t);
    if (!corner) return;
    if (th === "newyear") drawPartyHat(d, cx, cy, 17 * scale, -0.40);
    else drawSantaHat(d, cx, cy, 24 * scale, -0.40);
  }
}

// The header's BlazBlue Centralfiction logo wears the look's head piece (instead of the page's
// corner, where the mod's windows have it): a big one on the logo's circle, top middle. The spot
// is in the logo picture's own pixels (logo.png, 341 x 192: the circle's top at 170, 0, about
// 65 px round), the same numbers as the mod's ReplayBrowserWindow::DrawHeader.
const LOGO_W = 341, LOGO_BRIM = [171, 17], LOGO_HAT_W = 104, LOGO_TILT = -0.22;
function logoHat(d, th, x, y, k) {
  const bx = x + LOGO_BRIM[0] * k, by = y + LOGO_BRIM[1] * k, w = LOGO_HAT_W * k;
  if (th === "easter") drawBunnyEars(d, bx, by, w * 0.7, LOGO_TILT, true);
  else if (th === "anniversary" || th === "newyear") drawPartyHat(d, bx, by, w * 0.52, LOGO_TILT);
  else if (th === "halloween") drawWitchHat(d, bx, by, w * 1.05, LOGO_TILT, true);
  else drawSantaHat(d, bx, by, w, LOGO_TILT, true);
}

// ---------------------------------------------------------------------------------------------
// On the page
const SCALE = 15 / 13;          // the page's 15 px text against the mod's 13 px font
const SEED = 0x0DB5EED;         // the window id the mod would hash
const ROOF_EDGE = 22;           // where the page's top edge sits, under the lights (css px)
const ROOF_H = 48;
let back = null, roof = null, centre = null, raf = 0, startMs = performance.now();
const dpr = () => Math.min(2, window.devicePixelRatio || 1);
const time = () => reducedMotion.matches ? 1.2 : (performance.now() - startMs) / 1000;

function sizeCanvas(cv, w, h) {
  const k = dpr();
  if (cv.width !== Math.round(w * k) || cv.height !== Math.round(h * k)) { cv.width = Math.round(w * k); cv.height = Math.round(h * k); }
  cv.style.height = h + "px";
  const ctx = cv.getContext("2d");
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return painter(ctx);
}

function frame() {
  raf = 0;
  if (!look) return;
  const t = time();
  const W = document.documentElement.clientWidth, H = window.innerHeight;
  if (back) {
    const d = sizeCanvas(back, W, H);
    // MainWindowBack (the F1 menu): fireworks at New Year and the anniversary, bats at Halloween.
    if (effects && (look === "newyear" || look === "anniversary")) drawFireworks(d, 0, 0, W, H, SEED, t, SCALE);
    else if (effects && look === "halloween") drawBats(d, 0, 0, W, H, SEED + 1, t, SCALE, 6);
    const scrollTop = window.scrollY || 0;
    windowBack(d, look, 0, 0, W, H, SEED, t, SCALE, effects, { topWebY: Math.max(0, ROOF_EDGE - scrollTop), topWeb: scrollTop < 200 });
  }
  if (roof) {
    const d = sizeCanvas(roof, W, ROOF_H);
    windowFront(d, look, 0, ROOF_EDGE, W, SEED, t, SCALE, false);
  }
  if (centre && centre.isConnected && centre.offsetParent) {
    const cw = centre.clientWidth, ch = centre.clientHeight;
    const d = sizeCanvas(centre, cw, ch);
    drawCentreBlock(d, look, cw, ch, t);
  }
  if (!reducedMotion.matches && !document.hidden) raf = requestAnimationFrame(frame);
}
function kick() { if (!raf && look) raf = requestAnimationFrame(frame); }

// NavDecoration: New Year shows the year over the tree, the anniversary how old BBCF is over the cake.
function ordinal(n) {
  const tens = n % 100, ones = n % 10;
  return n + ((tens >= 11 && tens <= 13) ? "th" : ones === 1 ? "st" : ones === 2 ? "nd" : ones === 3 ? "rd" : "th");
}
function drawSign(d, x, w, top, caption, big, colour, after, t) {
  const ctx = d.ctx;
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  ctx.font = "600 13px 'Noto Sans', sans-serif"; ctx.fillStyle = "rgb(255,220,140)";
  ctx.fillText(caption, x + w / 2, top);
  ctx.font = "800 italic 40px 'Noto Sans', sans-serif";
  const tw = 0.85 + 0.15 * Math.sin(t * 2.0);
  ctx.fillStyle = "rgba(40,15,10,.78)"; ctx.fillText(big, x + w / 2 + 2, top + 18 + 2);
  ctx.fillStyle = `rgb(${Math.round(colour[0] * 255)},${Math.round(colour[1] * 255 * tw)},${Math.round(colour[2] * 255)})`;
  ctx.fillText(big, x + w / 2, top + 18);
  if (after) { ctx.font = "600 13px 'Noto Sans', sans-serif"; ctx.fillStyle = "rgb(255,220,140)"; ctx.fillText(after, x + w / 2, top + 72); }
}
function drawCentreBlock(d, th, w, h, t) {
  const hasSign = th === "newyear" || th === "anniversary";
  const H = Math.min(h - 6, 104);
  const bx = hasSign ? w - H * 0.75 : w / 2;
  if (th === "newyear") drawSign(d, 0, w - H * 1.4, h * 0.5 - 40, DECEMBER ? "Almost here:" : "Happy New Year!", String(CELEBRATED_YEAR), [1.0, 0.82, 0.30], "", t);
  else if (th === "anniversary") drawSign(d, 0, w - H * 1.4, h * 0.5 - 46, "Happy", ordinal(ANNIVERSARY_YEARS), [1.0, 0.80, 0.35], "birthday, BBCF!", t);
  drawCentrepiece(d, th, bx, h - 4, H, t);
}

// ---- head pieces on the character art (Seasonal::HatOnSprite) ----
// app.js draws every character picture as <span class="spr" data-c="c"><span class="art"><img></span></span>,
// the .art box exactly the picture's shape (chars/<c>.png and the colour pictures share one cut). The
// head piece is an <i class="th-hat"> laid over that box in percentages of it: on the head at any
// size, in every browser (nothing clips it to the picture), and mirrored with the art (.spr.flip).
const SPRITES = (window.GAME_DATA && window.GAME_DATA.sprites) || [];
const HAT_SS = 6;               // canvas px per sprite px: sharp on the 150 px portraits
const hatCache = new Map();     // "look:c" -> Promise<{url, l, t, w, h}> (percent of the picture)

function hatFor(th, c) {
  const key = th + ":" + c;
  if (hatCache.has(key)) return hatCache.get(key);
  const [W, H] = SPRITES[c], [hx, hy, hw, tilt] = HATS[c], [cx0, cy0] = CUT[c];
  // HatOnSprite on an unmirrored sprite: brim on the thumbnail's spot, the sprites face left so the
  // back of the head is on the right; width a share of the 200 px thumbnail's height.
  const bx = hx * 160 - cx0, by = hy * 200 - cy0, width = hw * 200;
  const room = Math.ceil(width * 2.2);   // every head piece fits in this around its brim
  const cv = document.createElement("canvas");
  cv.width = cv.height = room * 2 * HAT_SS;
  const ctx = cv.getContext("2d");
  ctx.scale(HAT_SS, HAT_SS);
  drawHeadPiece(painter(ctx), th, room, room, width, tilt, true);
  const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
  let x0 = cv.width, y0 = cv.height, x1 = -1, y1 = -1;
  for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) if (px[(y * cv.width + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const crop = document.createElement("canvas");
  crop.width = x1 - x0 + 1; crop.height = y1 - y0 + 1;
  crop.getContext("2d").drawImage(cv, -x0, -y0);
  const box = { l: (bx + x0 / HAT_SS - room) / W * 100, t: (by + y0 / HAT_SS - room) / H * 100,
    w: crop.width / HAT_SS / W * 100, h: crop.height / HAT_SS / H * 100 };
  const p = new Promise(res => crop.toBlob(b => res({ ...box, url: URL.createObjectURL(b) }), "image/png"));
  hatCache.set(key, p);
  return p;
}

// PlaceOnSprite: no head piece when it would come out under 5 px wide, in screen pixels as in the
// mod (so the small list icons stay bare there and here). A sprite with the class "hat" (the
// overview's tables: rivalries, Stylish) always wears one, at least HAT_MIN px wide (the mod's
// HatOnSprite minWidth), grown around its brim so it still sits on the head.
const HAT_MIN = 8;
const hatPx = (c, artH) => HATS[c][2] * 200 / SPRITES[c][1] * artH;
function hatFits(c, artH) {
  return hatPx(c, artH) * (window.devicePixelRatio || 1) >= 5;
}
function dressSprite(el) {
  if (!el) return;
  const c = +el.dataset.c, art = el.querySelector(".art") || el;
  let hat = art.querySelector(":scope > .th-hat");
  const artH = art.clientHeight, force = el.classList.contains("hat");
  if (!look || !(c >= 0 && c < HATS.length) || !SPRITES[c] || (artH && !force && !hatFits(c, artH))) { if (hat) hat.remove(); return; }
  if (!artH) return;   // not laid out yet: the ResizeObserver comes back when it is
  const grow = force ? Math.max(1, HAT_MIN / hatPx(c, artH)) : 1;
  const want = look + ":" + c + ":" + grow.toFixed(2);
  if (hat && hat.dataset.k === want) return;
  if (!hat) { hat = document.createElement("i"); hat.className = "th-hat"; hat.setAttribute("aria-hidden", "true"); art.appendChild(hat); }
  hat.dataset.k = want;
  hatFor(look, c).then(h => {
    if (hat.dataset.k !== want) return;
    let { l, t, w, h: hh } = h;
    if (grow > 1) {   // the brim's spot stays put; the head piece grows around it
      const bx = (HATS[c][0] * 160 - CUT[c][0]) / SPRITES[c][0] * 100, by = (HATS[c][1] * 200 - CUT[c][1]) / SPRITES[c][1] * 100;
      l = bx + (l - bx) * grow; t = by + (t - by) * grow; w *= grow; hh *= grow;
    }
    hat.style.cssText = `left:${l.toFixed(3)}%;top:${t.toFixed(3)}%;width:${w.toFixed(3)}%;height:${hh.toFixed(3)}%;background-image:url(${h.url})`;
  });
}
const sprObserver = "ResizeObserver" in window ? new ResizeObserver(es => es.forEach(e => dressSprite(e.target.closest(".spr")))) : null;
function dressAll(root) {
  const all = [...(root || document).querySelectorAll(".spr[data-c]")];
  if (root && root.matches && root.matches(".spr[data-c]")) all.push(root);
  for (const el of all) {
    if (!el.dataset.thw && sprObserver) { el.dataset.thw = "1"; sprObserver.observe(el.querySelector(".art") || el); }
    dressSprite(el);
  }
}

// ---- the head piece on avatars (HatOnSquare: brim at 36% / 24% of the square, 52% wide) ----
function avatarHat(th) {
  const S = 200, cv = document.createElement("canvas");
  cv.width = S * 2; cv.height = S * 2;
  const ctx = cv.getContext("2d"), off = S * 0.5;
  drawHeadPiece(painter(ctx), th, off + S * 0.36, off + S * 0.24, S * 0.52, -0.35, false);
  const data = ctx.getImageData(0, 0, cv.width, cv.height).data;
  let x0 = cv.width, y0 = cv.height, x1 = 0, y1 = 0;
  for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) if (data[(y * cv.width + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const crop = document.createElement("canvas");
  crop.width = x1 - x0 + 1; crop.height = y1 - y0 + 1;
  crop.getContext("2d").drawImage(cv, -x0, -y0);
  const st = document.documentElement.style;
  st.setProperty("--hat-img", `url(${crop.toDataURL()})`);
  st.setProperty("--hat-l", ((x0 - off) / S * 100).toFixed(2) + "%");
  st.setProperty("--hat-t", ((y0 - off) / S * 100).toFixed(2) + "%");
  st.setProperty("--hat-w", (crop.width / S * 100).toFixed(2) + "%");
  st.setProperty("--hat-h", (crop.height / S * 100).toFixed(2) + "%");
}

// ---------------------------------------------------------------------------------------------
// The picker: Settings' SeasonalThemes (automatic / off / always one look) and SeasonalSnow.
const ICON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3a9 9 0 0 0 0 18c1 0 1.7-.8 1.7-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.4-.7-.4-1.1 0-.9.8-1.7 1.7-1.7h2a5 5 0 0 0 5-5C21.5 6.4 17.3 3 12 3zm-5.5 9a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"/></svg>';
let menuEl = null;
function closePicker() { if (menuEl) { menuEl.remove(); menuEl = null; } }
function openPicker(btn) {
  closePicker();
  const row = (m, label, sw, note) => `<button data-m="${m}" class="${mode === m ? "on" : ""}"><span class="sw" style="background:${sw}"></span>${label}${note ? `<span class="note">${note}</span>` : ""}</button>`;
  const seasonNow = DATE_LOOK ? NAMES[DATE_LOOK] : "none today";
  menuEl = document.createElement("div");
  menuEl.className = "menu th-menu";
  menuEl.innerHTML = `<div class="t">The page's look, like the mod's</div>`
    + row("auto", "Follow the season", DATE_LOOK ? SWATCH[DATE_LOOK] : SWATCH.off, seasonNow)
    + row("off", "Off (the usual look)", SWATCH.off)
    + "<hr>" + LOOKS.map(k => row(k, NAMES[k], SWATCH[k])).join("")
    + `<hr><button data-fx="1" class="${effects ? "on" : ""}"><span class="sw" style="background:rgb(236,242,255)"></span>Falling snow and effects</button>`;
  document.body.appendChild(menuEl);
  const r = btn.getBoundingClientRect();
  menuEl.style.top = (r.bottom + 6) + "px";
  menuEl.style.left = Math.max(8, Math.min(r.right - menuEl.offsetWidth, document.documentElement.clientWidth - menuEl.offsetWidth - 8)) + "px";
  menuEl.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.fx) { effects = !effects; save(KEY_FX, effects ? null : "0"); }
    else { mode = b.dataset.m; save(KEY_MODE, mode === "auto" ? null : mode); }
    closePicker();
    refresh();
  });
}

let logoCanvas = null;
function drawLogo() {
  const img = document.querySelector(".head .brand .logo");
  if (!look || !img || !img.complete || !img.naturalWidth || !img.offsetWidth) { if (logoCanvas) logoCanvas.hidden = true; return; }
  if (!logoCanvas) {
    logoCanvas = document.createElement("canvas");
    logoCanvas.className = "th-logohat";
    logoCanvas.setAttribute("aria-hidden", "true");
    img.parentNode.appendChild(logoCanvas);
  }
  const lw = img.offsetWidth, lh = img.offsetHeight, k = lw / LOGO_W, pad = Math.ceil(lw * 0.35);
  const W = lw + 2 * pad, H = lh + pad;
  logoCanvas.hidden = false;
  logoCanvas.style.left = (img.offsetLeft - pad) + "px";
  logoCanvas.style.top = (img.offsetTop - pad) + "px";
  logoCanvas.style.width = W + "px";
  const d = sizeCanvas(logoCanvas, W, H);
  logoHat(d, look, pad, pad, k);
}

function refresh() {
  applyAttributes();
  if (look) { avatarHat(look); setUp(); } else tearDown();
  drawLogo();
  dressAll();
  if (raf) { cancelAnimationFrame(raf); raf = 0; }
  frame();
}

function setUp() {
  if (!back) { back = document.createElement("canvas"); back.id = "th-back"; back.setAttribute("aria-hidden", "true"); document.body.prepend(back); }
  if (!roof) { roof = document.createElement("canvas"); roof.id = "th-roof"; roof.setAttribute("aria-hidden", "true"); document.body.appendChild(roof); }
  const brand = document.querySelector(".head .brand");
  if (!centre && brand) {
    const box = document.createElement("div");
    box.className = "th-centre";
    centre = document.createElement("canvas");
    centre.setAttribute("aria-hidden", "true");
    box.appendChild(centre);
    brand.after(box);
  }
}
function tearDown() {
  [back, roof].forEach(el => el && el.remove());
  if (centre) centre.parentNode.remove();
  back = roof = centre = null;
}

// ---------------------------------------------------------------------------------------------
// The greeting (Seasonal::DrawGreeting): once, on the day itself, dressed as its own festivity.
const GREET = {
  christmas: { title: "Merry Christmas!", msg: "Thanks for playing with the Improvement Mod this year. Have a good one!", colour: "rgb(255,92,92)" },
  newyear: { title: "Happy New Year!", msg: y => `Welcome to ${y}. See you in the lab!`, colour: "rgb(255,209,82)" },
  easter: { title: "Happy Easter!", msg: "Hope you find all the eggs. See you in the lab!", colour: "rgb(204,173,255)" },
  anniversary: { title: y => `Happy ${ordinal(y - BBCF_STEAM_YEAR)} birthday, BBCF!`, msg: y => `BBCF came out on PC ${y - BBCF_STEAM_YEAR} years ago today. Thanks for keeping it alive!`, colour: "rgb(255,209,82)" },
  halloween: { title: "Happy Halloween!", msg: "Trick or treat! Watch out for what lurks in the lab tonight.", colour: "rgb(255,140,38)" },
};
function greetingToday() {
  const days = [["christmas", dayNumber(Y, 12, 25), Y], ["newyear", dayNumber(Y, 1, 1), Y], ["newyear", dayNumber(Y + 1, 1, 1), Y + 1],
    ["easter", EASTER, Y], ["anniversary", dayNumber(Y, 4, 26), Y], ["halloween", dayNumber(Y, 10, 31), Y]];
  for (const [kind, day, year] of days) {
    if (TODAY === day) return { kind, year, delay: 0 };
    if (TODAY === day - 1) {   // the eve: armed for midnight, so it also comes live
      const mid = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      return { kind, year, delay: mid - now };
    }
  }
  return null;
}
function showGreeting(kind, year) {
  const g = GREET[kind], val = v => typeof v === "function" ? v(year) : v;
  const wrap = document.createElement("div");
  wrap.className = "th-greet";
  wrap.innerHTML = `<div class="box" role="dialog" aria-modal="true"><canvas aria-hidden="true"></canvas><div class="txt">
    <h2 style="color:${g.colour}">${val(g.title)}</h2>${kind === "newyear" ? `<div class="yr">${year}</div>` : ""}
    <div class="msg">${val(g.msg)}</div><button class="btn primary">Thanks!</button></div></div>`;
  document.body.appendChild(wrap);
  const cv = wrap.querySelector("canvas"), box = wrap.querySelector(".box"), txt = wrap.querySelector(".txt");
  let id = 0;
  const draw = () => {
    const w = box.clientWidth, h = box.clientHeight, top = 40, t = time();
    const d = sizeCanvas(cv, w + 80, h + top);
    d.ctx.translate(40, 0);   // room on both sides for the corner hat
    windowBack(d, kind, 0, top, w, top + h, 77, t, SCALE, effects, { pad: 6 });
    if (effects && (kind === "newyear" || kind === "anniversary")) drawFireworks(d, 0, top, w, top + h, 77, t, SCALE);
    else if (effects && kind === "halloween") drawBats(d, 0, top, w, top + h, 77, t, SCALE);
    // the centrepiece in the free space between the title and the message
    const hdr = txt.querySelector(kind === "newyear" ? ".yr" : "h2").getBoundingClientRect(), msg = txt.querySelector(".msg").getBoundingClientRect(), b = box.getBoundingClientRect();
    const space = msg.top - hdr.bottom - 10;
    if (space > 50) drawCentrepiece(d, kind, w / 2, top + (msg.top - b.top) - 10, Math.min(space, 150), t);
    windowFront(d, kind, 0, top, w, 77, t, SCALE);
    id = reducedMotion.matches ? 0 : requestAnimationFrame(draw);
  };
  draw();
  const close = () => { cancelAnimationFrame(id); wrap.remove(); };
  const btn = wrap.querySelector("button");
  btn.addEventListener("click", close);
  setTimeout(() => btn.focus(), 600);   // a moment before a held key can close it
  wrap.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
}
function armGreeting() {
  const forced = query.get("greet");
  if (forced && GREET[forced]) return showGreeting(forced, forced === "newyear" ? CELEBRATED_YEAR : Y);
  if (mode === "off") return;
  const g = greetingToday();
  if (!g) return;
  const key = g.kind + "-" + g.year;
  if (load(KEY_GREETED) === key) return;
  setTimeout(() => {
    if (mode === "off" || load(KEY_GREETED) === key) return;
    save(KEY_GREETED, key);
    showGreeting(g.kind, g.year);
  }, g.delay);
}

// ---------------------------------------------------------------------------------------------
// The dev switcher: every look, any date (what "Follow the season" and the greeting see), the
// effects. Shown with ?dev=1 or when the page is opened from this PC (localhost), never to visitors.
// It works through the test links (?theme=, ?date=, ?fx=, ?greet=), so a reload shows exactly what a
// visitor on that day would see.
const DEV = query.get("dev") === "1" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
function devPanel() {
  let hidden = false; try { hidden = sessionStorage.getItem("bbcf.devHidden") === "1"; } catch (e) { /* private window */ }
  if (!DEV || hidden) return;
  const el = document.createElement("div");
  el.className = "th-dev";
  const iso = `${Y}-${String(M).padStart(2, "0")}-${String(D).padStart(2, "0")}`;
  el.innerHTML = `<b>DEV</b>
    <label>Look <select data-k="theme"><option value="">(the visitor's choice)</option>
      ${["auto", "off", ...LOOKS].map(k => `<option value="${k}"${urlMode === k ? " selected" : ""}>${k === "auto" ? "Follow the season" : NAMES[k]}</option>`).join("")}</select></label>
    <label>Date <input type="date" data-k="date" value="${query.has("date") ? iso : ""}"></label>
    <span class="faint">${query.has("date") ? "" : "today: "}${NAMES[DATE_LOOK] || "no season"}</span>
    <label><input type="checkbox" data-k="fx"${effects ? " checked" : ""}> Effects</label>
    <select data-k="greet"><option value="">Greeting...</option>${LOOKS.map(k => `<option value="${k}">${NAMES[k]}</option>`).join("")}</select>
    <button type="button" data-k="hide" title="Hide (until this tab is closed)">x</button>`;
  document.body.appendChild(el);
  const apply = (k, v) => {
    const u = new URL(location.href);
    if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) u.searchParams.set("dev", "1");
    if (v === "" || v == null) u.searchParams.delete(k); else u.searchParams.set(k, v);
    if (k !== "greet") u.searchParams.delete("greet");
    location.replace(u.toString());
  };
  el.addEventListener("change", e => {
    const k = e.target.dataset.k;
    if (k === "fx") apply("fx", e.target.checked ? "1" : "0");
    else if (k) apply(k, e.target.value);
  });
  el.querySelector('[data-k="hide"]').addEventListener("click", () => { try { sessionStorage.setItem("bbcf.devHidden", "1"); } catch (e) { /* */ } el.remove(); });
}

// ---------------------------------------------------------------------------------------------
function start() {
  const icons = document.querySelector(".head .icons");
  if (icons) {
    const btn = document.createElement("button");
    btn.className = "ibtn th-pick";
    btn.type = "button";
    btn.setAttribute("aria-label", "The page's look");
    btn.setAttribute("data-tip", "The page's look: the mod's seasonal themes");
    btn.innerHTML = ICON;
    btn.addEventListener("click", e => { e.stopPropagation(); menuEl ? closePicker() : openPicker(btn); });
    icons.appendChild(btn);
  }
  document.addEventListener("click", e => { if (menuEl && !menuEl.contains(e.target)) closePicker(); });
  window.addEventListener("keydown", e => { if (e.key === "Escape") closePicker(); });
  window.addEventListener("resize", () => { closePicker(); if (!raf) frame(); });
  window.addEventListener("scroll", () => { if (reducedMotion.matches && look) frame(); }, { passive: true });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) kick(); });
  if (reducedMotion.addEventListener) reducedMotion.addEventListener("change", () => { if (!raf) frame(); });
  new MutationObserver(list => {
    if (!look) return;
    for (const m of list) m.addedNodes.forEach(n => { if (n.nodeType === 1) dressAll(n); });
  }).observe(document.body, { childList: true, subtree: true });
  window.addEventListener("resize", () => { dressAll(); drawLogo(); });   // devicePixelRatio (zoom) moves the 5 px line
  const logo = document.querySelector(".head .brand .logo");
  if (logo && !logo.complete) logo.addEventListener("load", drawLogo);
  refresh();
  armGreeting();
  devPanel();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
