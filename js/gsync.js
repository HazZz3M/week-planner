// Keeps a copy of "my" events in my own Google Calendar, with a reminder, while the planner is open.
// Copies carry extendedProperties.private.plannerCopy = event id, so any device can find, update and
// remove them (no local bookkeeping). Copies have no guests, so Google never e-mails anyone.
// Events that already live in Google (gcalId: sent as Google invitations) are skipped to avoid doubles.
import * as gcal from "./gcal.js?v=202612071313";
import { store } from "./store.js?v=202612071313";
import { addDays, todayISO, hm, typeName } from "./util.js?v=202612071313";

const APP_URL = "https://hazzz3m.github.io/week-planner/";
const BACK = 14, AHEAD = 180; // days around today that are kept in sync

let running = false, again = false, timer = null;
const state = { at: 0, count: 0, error: "", pending: 0 };
const listeners = new Set();
export const onState = fn => listeners.add(fn);
export const getState = () => ({ ...state });
const tell = () => listeners.forEach(f => f(getState()));

/** Owned private events, org events I made, and org events I'm invited to and didn't decline. */
export function isMine(e, email) {
  if (!e || e.deleted || !email) return false;
  if (e.scope === "private") return e.owner === email;
  if (e.owner === email) return true;
  const me = (e.attendees || []).find(a => a.email === email);
  return !!me && me.status !== "declined";
}

function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0; return h.toString(36); }

export function copyBody(e, s) {
  const remind = s.gRemind ?? 30;
  const from = e.scope !== "private" && e.owner !== store.me?.email ? (store.nameOf?.(e.owner) || e.owner) : "";
  const body = {
    summary: e.title,
    description: [e.details, typeName(e.type, e.scope) && "النوع: " + typeName(e.type, e.scope), from && "من: " + from, "مخطط الأسبوع: " + APP_URL].filter(Boolean).join("\n"),
    location: e.room || "",
    reminders: { useDefault: false, overrides: remind > 0 && e.start != null ? [{ method: "popup", minutes: remind }] : [] },
  };
  if (e.start == null) { body.start = { date: e.date }; body.end = { date: addDays(e.date, 1) }; }
  else { body.start = { dateTime: `${e.date}T${hm(e.start)}:00`, timeZone: s.tz }; body.end = { dateTime: `${e.date}T${hm(e.end)}:00`, timeZone: s.tz }; }
  const sig = hash(JSON.stringify(body));
  body.extendedProperties = { private: { plannerCopy: e.id, plannerSig: sig } };
  return { body, sig };
}

function wanted(s) {
  const email = store.me?.email, from = addDays(todayISO(), -BACK), to = addDays(todayISO(), AHEAD);
  return store.events.filter(e => isMine(e, email) && !e.gcalId && e.date >= from && e.date <= to);
}

/** One full pass: list my copies in Google, then create / update / remove what differs. */
export async function syncNow(s) {
  if (!s.gAuto || !store.me) return;
  if (!gcal.isConnected()) { state.pending = wanted(s).length ? 1 : 0; state.error = "need_auth"; tell(); return; }
  if (running) { again = true; return; }
  running = true; state.error = ""; tell();
  try {
    const from = addDays(todayISO(), -BACK - 1), to = addDays(todayISO(), AHEAD + 2);
    const have = await gcal.listCopies(from, to, s);           // [{gid, plannerId, sig}]
    const byId = new Map(); const extra = [];
    have.forEach(c => { if (byId.has(c.plannerId)) extra.push(c.gid); else byId.set(c.plannerId, c); });
    const want = wanted(s); const keep = new Set();
    for (const e of want) {
      keep.add(e.id);
      const { body, sig } = copyBody(e, s); const cur = byId.get(e.id);
      if (cur && cur.sig === sig) continue;
      await gcal.saveCopy(body, cur?.gid, s);
    }
    for (const [id, c] of byId) if (!keep.has(id)) await gcal.removeCopy(c.gid, s);
    for (const gid of extra) await gcal.removeCopy(gid, s);
    state.at = Date.now(); state.count = want.length; state.pending = 0;
  } catch (err) {
    state.error = err.status === 401 || /token|auth/i.test(err.message) ? "need_auth" : (err.message || String(err));
  } finally {
    running = false; tell();
    if (again) { again = false; schedule(s, 500); }
  }
}

export function schedule(s, ms = 2500) {
  if (!s.gAuto) return;
  clearTimeout(timer); timer = setTimeout(() => syncNow(s), ms);
}

/** Turning auto-sync off removes the copies it made. */
export async function removeAll(s) {
  if (!gcal.isConnected()) return 0;
  const have = await gcal.listCopies(addDays(todayISO(), -BACK - 1), addDays(todayISO(), AHEAD + 2), s);
  for (const c of have) await gcal.removeCopy(c.gid, s);
  state.count = 0; state.at = 0; tell();
  return have.length;
}
