// Google Calendar via Google Identity Services (token model) + Calendar REST API v3.
// Runs fully in the browser: no server, no secret. Needs an OAuth "Web application" Client ID
// whose Authorized JavaScript origins include the page origin (see README).
import { utcToZoned, addDays, zonedToUtc, hm } from "./util.js?v=202612071313";
import { describe } from "./ics.js?v=202612071313";

const SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.freebusy",
].join(" ");
const API = "https://www.googleapis.com/calendar/v3";
const COLORS = { mentoring: "3", training: "10", planning: "8", meeting: "5" }; // grape, basil, graphite, banana

let token = null, expires = 0, client = null, clientFor = "";
const listeners = new Set();
export const onAuth = fn => listeners.add(fn);
const notify = () => listeners.forEach(f => f(isConnected()));
export const isConnected = () => !!token && Date.now() < expires;

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client"; s.async = true;
    s.onload = () => res(); s.onerror = () => rej(new Error("تعذّر تحميل مكتبة جوجل — اتأكد من الإنترنت"));
    document.head.appendChild(s);
  });
}

export async function connect(settings, { silent = false } = {}) {
  if (!settings.clientId) throw Object.assign(new Error("محتاج Google Client ID من الإعدادات"), { code: "NO_CLIENT" });
  await loadGis();
  return new Promise((resolve, reject) => {
    if (!client || clientFor !== settings.clientId) {
      clientFor = settings.clientId;
      client = google.accounts.oauth2.initTokenClient({ client_id: settings.clientId, scope: SCOPES, callback: () => {} });
    }
    client.callback = r => {
      if (r.error) return reject(new Error(r.error_description || r.error));
      token = r.access_token; expires = Date.now() + (r.expires_in - 60) * 1000; notify(); resolve(token);
    };
    client.error_callback = err => reject(new Error(err?.message || err?.type || "اتلغى تسجيل الدخول"));
    client.requestAccessToken({ prompt: silent || token ? "" : "consent" });
  });
}

export function disconnect() {
  if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
  token = null; expires = 0; notify();
}

async function api(settings, path, { method = "GET", body, query } = {}) {
  if (!isConnected()) await connect(settings, { silent: true });
  const qs = query ? "?" + new URLSearchParams(query).toString() : "";
  const res = await fetch(API + path + qs, {
    method,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) { token = null; notify(); }
  if (res.status === 204) return null;
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(j.error?.message || "Google API " + res.status), { status: res.status });
  return j;
}
const cal = s => encodeURIComponent(s.calendarId || "primary");

export function toGoogle(e, s) {
  const body = {
    summary: e.title,
    description: describe(e),
    location: e.room || undefined,
    colorId: COLORS[e.type],
    attendees: e.attendees.map(a => ({ email: a.email, displayName: a.name || undefined })),
    extendedProperties: { private: { plannerId: e.id, plannerType: e.type, plannerCount: e.count == null ? "" : String(e.count), plannerDetails: e.details || "" } },
    guestsCanSeeOtherGuests: true,
  };
  if (e.start == null) { body.start = { date: e.date }; body.end = { date: addDays(e.date, 1) }; }
  else {
    body.start = { dateTime: `${e.date}T${hm(e.start)}:00`, timeZone: s.tz };
    body.end = { dateTime: `${e.date}T${hm(e.end)}:00`, timeZone: s.tz };
  }
  return body;
}

export function fromGoogle(g, s) {
  const p = g.extendedProperties?.private || {};
  let date, start = null, end = null;
  if (g.start?.date) date = g.start.date;
  else {
    const a = utcToZoned(new Date(g.start.dateTime), s.tz), b = utcToZoned(new Date(g.end.dateTime), s.tz);
    date = a.date; start = a.h; end = b.date === a.date ? b.h : 24;
  }
  const type = p.plannerType || Object.entries(COLORS).find(([, c]) => c === g.colorId)?.[0] || "meeting";
  return {
    id: p.plannerId || undefined,
    gcalId: g.id,
    title: g.summary || "(بدون عنوان)",
    details: p.plannerDetails ?? (g.description || "").split("\n")[0],
    room: g.location || "",
    count: p.plannerCount ? +p.plannerCount : null,
    type, date, start, end,
    attendees: (g.attendees || []).filter(a => !a.self && !a.resource).map(a => ({ email: a.email.toLowerCase(), name: a.displayName || "", status: a.responseStatus || "needsAction" })),
    updated: Date.parse(g.updated) || Date.now(),
  };
}

/** Create or update; Google e-mails the attendees according to sendUpdates. */
export async function pushEvent(e, s, sendUpdates = s.sendUpdates) {
  const body = toGoogle(e, s);
  const query = { sendUpdates };
  if (e.gcalId) {
    try { return await api(s, `/calendars/${cal(s)}/events/${encodeURIComponent(e.gcalId)}`, { method: "PATCH", body, query }); }
    catch (err) { if (err.status !== 404 && err.status !== 410) throw err; }
  }
  return api(s, `/calendars/${cal(s)}/events`, { method: "POST", body, query });
}

export async function deleteEvent(e, s) {
  if (!e.gcalId) return;
  try { await api(s, `/calendars/${cal(s)}/events/${encodeURIComponent(e.gcalId)}`, { method: "DELETE", query: { sendUpdates: s.sendUpdates } }); }
  catch (err) { if (err.status !== 404 && err.status !== 410) throw err; }
}

/** All events between two local dates (inclusive start, exclusive end), recurring ones expanded. */
export async function pullRange(fromIso, toIso, s) {
  const items = []; let pageToken;
  do {
    const r = await api(s, `/calendars/${cal(s)}/events`, {
      query: {
        timeMin: zonedToUtc(fromIso, 0, s.tz).toISOString(),
        timeMax: zonedToUtc(toIso, 0, s.tz).toISOString(),
        singleEvents: "true", orderBy: "startTime", maxResults: "250", ...(pageToken ? { pageToken } : {}),
      },
    });
    items.push(...(r.items || []).filter(g => g.status !== "cancelled"));
    pageToken = r.nextPageToken;
  } while (pageToken);
  return items.map(g => fromGoogle(g, s));
}

/** Which attendees are busy during the event. Only calendars shared with you (or in your Workspace) answer. */
export async function freeBusy(e, s) {
  const r = await api(s, "/freeBusy", {
    method: "POST",
    body: {
      timeMin: zonedToUtc(e.date, e.start, s.tz).toISOString(),
      timeMax: zonedToUtc(e.date, e.end, s.tz).toISOString(),
      timeZone: s.tz,
      items: e.attendees.map(a => ({ id: a.email })),
    },
  });
  const out = {};
  Object.entries(r.calendars || {}).forEach(([email, v]) => {
    out[email.toLowerCase()] = v.errors?.length ? "unknown" : (v.busy || []).length ? "busy" : "free";
  });
  return out;
}

/* ---------- personal copies (auto-sync, see gsync.js) ---------- */
/** My planner copies between two local dates: [{gid, plannerId, sig}]. */
export async function listCopies(fromIso, toIso, s) {
  const out = []; let pageToken;
  do {
    const r = await api(s, `/calendars/${cal(s)}/events`, {
      query: {
        timeMin: zonedToUtc(fromIso, 0, s.tz).toISOString(), timeMax: zonedToUtc(toIso, 0, s.tz).toISOString(),
        singleEvents: "true", maxResults: "2500", fields: "nextPageToken,items(id,status,extendedProperties)",
        ...(pageToken ? { pageToken } : {}),
      },
    });
    (r.items || []).forEach(g => {
      const p = g.extendedProperties?.private;
      if (g.status !== "cancelled" && p?.plannerCopy) out.push({ gid: g.id, plannerId: p.plannerCopy, sig: p.plannerSig || "" });
    });
    pageToken = r.nextPageToken;
  } while (pageToken);
  return out;
}
export async function saveCopy(body, gid, s) {
  const query = { sendUpdates: "none" };
  if (gid) {
    try { return await api(s, `/calendars/${cal(s)}/events/${encodeURIComponent(gid)}`, { method: "PUT", body, query }); }
    catch (err) { if (err.status !== 404 && err.status !== 410) throw err; }
  }
  return api(s, `/calendars/${cal(s)}/events`, { method: "POST", body, query });
}
export async function removeCopy(gid, s) {
  try { await api(s, `/calendars/${cal(s)}/events/${encodeURIComponent(gid)}`, { method: "DELETE", query: { sendUpdates: "none" } }); }
  catch (err) { if (err.status !== 404 && err.status !== 410) throw err; }
}
