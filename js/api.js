// Talks to the Apps Script web app that stores everything in the Google Sheet.
// Changes are written locally first, queued, and pushed in the background; other people's
// changes are pulled every PULL_EVERY ms and whenever the tab comes back into view.
import { API_URL, PULL_EVERY } from "./config.js?v=202612071313";
import { store } from "./store.js?v=202612071313";
import { hm, parseHM } from "./util.js?v=202612071313";

export const online = () => !!API_URL;
let status = API_URL ? "idle" : "local";   // local | idle | saving | saved | offline | error
let lastError = "";
const listeners = new Set();
export const onStatus = fn => listeners.add(fn);
const setStatus = (s, err = "") => { status = s; lastError = err; listeners.forEach(f => f(s, err)); };
export const getStatus = () => ({ status, lastError, pending: store.pending() });

// Sheet rows keep times as "09:30" so the Sheet stays readable.
const evToWire = e => ({ ...e, start: e.start == null ? "" : hm(e.start), end: e.end == null ? "" : hm(e.end) });
const evFromWire = r => ({ ...r, start: r.start === "" || r.start == null ? null : parseHM(String(r.start)), end: r.end === "" || r.end == null ? null : parseHM(String(r.end)) });

async function call(action, body = {}) {
  const res = await fetch(API_URL, {
    method: "POST",
    // text/plain keeps this a "simple" request, so the browser skips the CORS preflight Apps Script can't answer.
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ action, email: store.me?.email, name: store.me?.name, token: store.token(), ...body }),
    redirect: "follow",
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const j = await res.json();
  if (!j.ok) throw Object.assign(new Error(j.error || "server"), { code: j.error });
  if (j.serverTime) store.skew = j.serverTime - Date.now();
  return j;
}

function absorb(j) {
  let n = 0;
  if (j.events) n += store.merge("events", j.events.map(evFromWire));
  if (j.members) n += store.merge("members", j.members);
  if (j.contacts) n += store.merge("contacts", j.contacts);
  if (j.groups) n += store.merge("groups", j.groups);
  if (j.types) n += store.merge("types", j.types);
  if (j.role) store.setRole(j.role);
  if (j.serverTime) store.watermark = Math.max(store.watermark, j.serverTime - 2000); // small overlap: never miss a row
  store.persist();
  return n;
}

/** Step 1 of signing in: e-mail me a 6-digit code. */
export async function requestCode(email, name) {
  const j = await call("otp", { email, name });
  return j;
}
/** Step 2: trade the code for a session token kept on this device. Joins the organisation too when an invite code is given. */
export async function verifyCode(email, name, otp, invite) {
  const j = await call("verify", { email, name, otp, invite: invite || undefined });
  store.setToken(j.token);
  store.me = { email, name: j.me?.name || name, role: j.me?.role };
  store.watermark = 0;
  absorb(j);
  setStatus("saved");
  return j.me;
}
/** Join the organisation with its invite code. */
export async function join(code) {
  const j = await call("join", { code });
  store.watermark = 0; absorb(j);
  if (j.me?.role) store.setRole(j.me.role);
  store.emit("remote");
  return j.me;
}

let busy = false, again = false;
export async function sync() {
  if (!API_URL || !store.me) return;
  if (busy) { again = true; return; }
  busy = true;
  try {
    const out = store.takeOutbox();
    const count = out.events.length + out.contacts.length + out.groups.length + out.members.length + out.types.length;
    if (count) {
      setStatus("saving");
      const j = await call("push", { events: out.events.map(evToWire), contacts: out.contacts, groups: out.groups, members: out.members, types: out.types });
      store.acknowledge(out, j.accepted || {});
      // the Sheet had something newer than what we sent: take it
      const nw = j.newer || {};
      if (nw.events?.length) store.merge("events", nw.events.map(evFromWire), { force: true });
      ["contacts", "groups", "members", "types"].forEach(k => nw[k]?.length && store.merge(k, nw[k], { force: true }));
      const rj = j.rejected || {};
      Object.keys(rj).forEach(k => store.dropRejected(k, rj[k]));
      if (nw.events?.length || rj.events?.length) store.emit("refused");
    }
    const p = await call("pull", { since: store.watermark });
    const changed = absorb(p);
    setStatus(store.pending() ? "saving" : "saved");
    if (changed || count) store.emit("remote");
  } catch (e) {
    setStatus(e.code === "bad_session" ? "nosession" : navigator.onLine ? "error" : "offline", e.message);
  } finally {
    busy = false;
    if (again) { again = false; setTimeout(sync, 200); }
  }
}

let pushTimer;
export function start() {
  if (!API_URL) { setStatus("local"); return; }
  store.on(kind => { if (kind === "data" || kind === "people" || kind === "types") { clearTimeout(pushTimer); pushTimer = setTimeout(sync, 700); } });
  setInterval(() => { if (document.visibilityState === "visible") sync(); }, PULL_EVERY);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") sync(); });
  addEventListener("online", sync);
  sync();
}

/** Ask the Sheet to e-mail the invitation (designed e-mail with reply buttons). Pushes pending edits first. */
export async function sendInvites(eventIds, people, note = "") {
  if (!API_URL) throw new Error("الشيت مش متوصل");
  await sync();
  if (Object.keys(store.outbox.events).some(id => eventIds.includes(id))) { await new Promise(r => setTimeout(r, 400)); await sync(); }
  const j = await call("invite", { eventIds, people: people.map(p => ({ email: p.email, name: p.name || "" })), note });
  return j;
}

/** My private calendar-subscription address (.ics). reset = new address, the old one stops working. */
export async function feedLink(reset = false) {
  const j = await call("feed", { reset });
  return j.url;
}
