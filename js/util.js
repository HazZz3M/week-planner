// Small helpers shared by every module: DOM, Arabic digits, dates, time zones.

export const $ = id => document.getElementById(id);
export const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const ar = n => String(n).replace(/\d/g, d => "٠١٢٣٤٥٦٧٨٩"[d]);
export const pad = n => String(n).padStart(2, "0");
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/* ---------- event types: an org-wide list kept in the Sheet; these are the starting four ---------- */
export const DEFAULT_TYPES = [
  { key: "mentoring", name: "منتورينج", color: "#6e56cf", order: 1 },
  { key: "training", name: "تدريب", color: "#0284c7", order: 2 },
  { key: "planning", name: "تخطيط", color: "#64748b", order: 3 },
  { key: "meeting", name: "اجتماع", color: "#d97706", order: 4 },
];
export const TYPE_PALETTE = ["#6e56cf", "#0284c7", "#0f766e", "#15803d", "#65a30d", "#d97706", "#c2410c", "#be123c", "#a21caf", "#64748b"];
// Live, shared objects: setTypes() refills them in place so every module sees the change.
export const TYPES = {}, TYPE_COLOR = {}, TYPE_KEYS = [];
const KNOWN = {}; // removed types keep their name and colour on old events
export function setTypes(list, all = []) {
  all.forEach(t => { KNOWN[t.key] = t; });
  Object.keys(TYPES).forEach(k => delete TYPES[k]); Object.keys(TYPE_COLOR).forEach(k => delete TYPE_COLOR[k]); TYPE_KEYS.length = 0;
  (list && list.length ? list : DEFAULT_TYPES).slice().sort((a, b) => (+a.order || 0) - (+b.order || 0)).forEach(t => { TYPES[t.key] = t.name; TYPE_COLOR[t.key] = t.color || "#64748b"; TYPE_KEYS.push(t.key); });
}
setTypes(DEFAULT_TYPES);
// Each person's own list for their private events, separate from the organisation's.
export const P_TYPES = {}, P_COLOR = {}, P_KEYS = [];
export function setPersonalTypes(list) {
  Object.keys(P_TYPES).forEach(k => delete P_TYPES[k]); Object.keys(P_COLOR).forEach(k => delete P_COLOR[k]); P_KEYS.length = 0;
  (list && list.length ? list : DEFAULT_TYPES).slice().sort((a, b) => (+a.order || 0) - (+b.order || 0)).forEach(t => { P_TYPES[t.key] = t.name; P_COLOR[t.key] = t.color || "#64748b"; P_KEYS.push(t.key); });
}
setPersonalTypes(DEFAULT_TYPES);
export const typeKeys = scope => scope === "private" ? P_KEYS : TYPE_KEYS;
export const typeName = (k, scope) => (scope === "private" ? P_TYPES[k] : TYPES[k]) || TYPES[k] || P_TYPES[k] || KNOWN[k]?.name || "من غير نوع";
export const typeColor = (k, scope) => (scope === "private" ? P_COLOR[k] : TYPE_COLOR[k]) || TYPE_COLOR[k] || P_COLOR[k] || KNOWN[k]?.color || "#94a3b8";

/* ---------- hours (stored as decimal hours, e.g. 9.5 = 9:30) ---------- */
const split = h => { let H = Math.floor(h), M = Math.round((h - H) * 60); if (M === 60) { H++; M = 0; } return [H, M]; };
export const fmt = h => { const [H, M] = split(h); const h12 = H > 12 ? H - 12 : H === 0 ? 12 : H; return ar(h12) + (M ? ":" + ar(pad(M)) : ""); };
export const fmtP = h => fmt(h) + (h < 12 ? " ص" : " م");
export const hm = h => { const [H, M] = split(h); return pad(H) + ":" + pad(M); };
export const parseHM = s => { const m = /^(\d{1,2}):(\d{2})/.exec(s || ""); return m ? +m[1] + +m[2] / 60 : null; };
export const dur = (a, b) => { const m = Math.round((b - a) * 60); const H = Math.floor(m / 60), M = m % 60; return (H ? ar(H) + " س" : "") + (H && M ? " " : "") + (M ? ar(M) + " د" : ""); };

/* ---------- calendar dates as ISO strings "YYYY-MM-DD" (UTC math, no DST surprises) ---------- */
export const fromISO = s => new Date(s + "T00:00:00Z");
export const toISO = d => d.toISOString().slice(0, 10);
export const addDays = (iso, n) => toISO(new Date(fromISO(iso).getTime() + n * 864e5));
export const dow = iso => fromISO(iso).getUTCDay();
export const weekStart = (iso, startDow = 6) => addDays(iso, -((dow(iso) - startDow + 7) % 7));
export const todayISO = () => { const n = new Date(); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`; };
export const isoRange = (from, n) => Array.from({ length: n }, (_, i) => addDays(from, i));

export const DAY_NAMES = ["الأحد", "الاتنين", "التلات", "الأربعاء", "الخميس", "الجمعة", "السبت"];
export const MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
export const dayName = iso => DAY_NAMES[dow(iso)];
export const dateLabel = iso => { const d = fromISO(iso); return ar(d.getUTCDate()) + " " + MONTHS[d.getUTCMonth()]; };
export const monthLabel = iso => { const d = fromISO(iso); return MONTHS[d.getUTCMonth()] + " " + ar(d.getUTCFullYear()); };
export const rangeLabel = (a, b) => {
  const A = fromISO(a), B = fromISO(b);
  if (A.getUTCMonth() === B.getUTCMonth()) return ar(A.getUTCDate()) + " – " + dateLabel(b);
  return dateLabel(a) + " – " + dateLabel(b);
};

/* ---------- time zones (no library: Intl does the work) ---------- */
const fmtCache = new Map();
function partsIn(ms, tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    fmtCache.set(tz, f);
  }
  return Object.fromEntries(f.formatToParts(new Date(ms)).map(p => [p.type, p.value]));
}
export function tzOffsetMs(ms, tz) {
  const p = partsIn(ms, tz);
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUTC - Math.floor(ms / 1000) * 1000;
}
/** Local wall-clock (date + decimal hour) in `tz` → real instant. */
export function zonedToUtc(iso, h, tz) {
  const [y, m, d] = iso.split("-").map(Number);
  const [H, M] = split(h);
  const guess = Date.UTC(y, m - 1, d, H, M);
  const off1 = tzOffsetMs(guess, tz);
  let utc = guess - off1;
  const off2 = tzOffsetMs(utc, tz);
  if (off2 !== off1) utc = guess - off2;
  return new Date(utc);
}
/** Real instant → wall-clock date + decimal hour in `tz`. */
export function utcToZoned(date, tz) {
  const ms = date.getTime();
  const z = new Date(ms + tzOffsetMs(ms, tz));
  return { date: z.toISOString().slice(0, 10), h: z.getUTCHours() + z.getUTCMinutes() / 60 };
}
export const validTz = tz => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } };
export const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Africa/Cairo"; } catch { return "Africa/Cairo"; } };

/* ---------- people ---------- */
export const isEmail = s => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s);
/** "Name <a@b.c>, x@y.z" → [{name,email}] */
export function parsePeople(text) {
  return String(text || "").split(/[,;\n،]+/).map(s => s.trim()).filter(Boolean).map(s => {
    const m = /^(.*?)\s*<([^>]+)>$/.exec(s);
    const email = (m ? m[2] : s).trim().toLowerCase();
    const name = m ? m[1].replace(/^["']|["']$/g, "").trim() : "";
    return isEmail(email) ? { email, name } : null;
  }).filter(Boolean);
}
export const personLabel = a => a.name || a.email.split("@")[0];
export const roomKey = r => String(r || "").trim().replace(/[٠-٩]/g, c => "٠١٢٣٤٥٦٧٨٩".indexOf(c)).replace(/\s+/g, " ").toLowerCase();

export function download(name, text, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- people look ---------- */
const PCOLORS = ["#5b4bdb", "#0e8f7e", "#c2410c", "#0369a1", "#a21caf", "#4d7c0f", "#b45309", "#be123c", "#0f766e", "#6d28d9"];
export function colorFor(email) { let h = 0; for (const c of String(email || "")) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PCOLORS[h % PCOLORS.length]; }
export function initials(p) {
  const n = (p?.name || "").trim();
  if (n) { const w = n.split(/\s+/); return (w[0][0] + (w[1]?.[0] || "")).toUpperCase(); }
  return (p?.email || "?")[0].toUpperCase();
}
export const avatar = (p, cls = "") => `<span class="av ${cls}" style="--c:${colorFor(p.email)}" title="${esc(p.name ? p.name + " · " + p.email : p.email)}">${esc(initials(p))}</span>`;
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
