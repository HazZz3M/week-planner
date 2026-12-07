// iCalendar (RFC 5545) export/import + one-click links for Google Calendar and Outlook.
import { zonedToUtc, utcToZoned, addDays, pad, TYPES, typeName } from "./util.js?v=202612071207";

const PRODID = "-//week-planner//AR";
const icsEsc = s => String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const icsUnesc = s => s.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
const utcStamp = d => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const dateStamp = iso => iso.replace(/-/g, "");

/** Fold to 75 octets per line (UTF-8 aware, so Arabic text doesn't break mid-character). */
function fold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = []; let cur = "", n = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ""; n = 0; }
    cur += ch; n += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export function describe(e) {
  return [e.details, TYPES[e.type] && "النوع: " + typeName(e.type), e.count != null && "العدد: " + e.count].filter(Boolean).join("\n");
}

function vevent(e, { tz, organizer, method }) {
  const L = ["BEGIN:VEVENT", `UID:${e.id}@week-planner`, `DTSTAMP:${utcStamp(new Date())}`, `SEQUENCE:${e.seq || 0}`];
  if (e.start == null) {
    L.push(`DTSTART;VALUE=DATE:${dateStamp(e.date)}`, `DTEND;VALUE=DATE:${dateStamp(addDays(e.date, 1))}`);
  } else {
    L.push(`DTSTART:${utcStamp(zonedToUtc(e.date, e.start, tz))}`, `DTEND:${utcStamp(zonedToUtc(e.date, e.end, tz))}`);
  }
  L.push(`SUMMARY:${icsEsc(e.title)}`);
  const d = describe(e); if (d) L.push(`DESCRIPTION:${icsEsc(d)}`);
  if (e.room) L.push(`LOCATION:${icsEsc(e.room)}`);
  L.push(`CATEGORIES:${icsEsc(TYPES[e.type] || e.type)}`);
  if (organizer) L.push(`ORGANIZER:mailto:${organizer}`);
  e.attendees.forEach(a => L.push(`ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=${(a.status || "needs-action").toUpperCase().replace("NEEDSACTION", "NEEDS-ACTION")};RSVP=TRUE${a.name ? `;CN="${a.name.replace(/"/g, "")}"` : ""}:mailto:${a.email}`));
  if (method === "REQUEST") L.push("STATUS:CONFIRMED");
  L.push("END:VEVENT");
  return L;
}

/** method "PUBLISH" = a calendar file; "REQUEST" = an invitation mail clients show with Accept/Decline. */
export function buildICS(events, { tz, organizer = "", method = "PUBLISH", name = "" } = {}) {
  const L = ["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:${PRODID}`, "CALSCALE:GREGORIAN", `METHOD:${method}`];
  if (name) L.push(`X-WR-CALNAME:${icsEsc(name)}`);
  L.push(`X-WR-TIMEZONE:${tz}`);
  events.forEach(e => L.push(...vevent(e, { tz, organizer, method })));
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}

/* ---------- import ---------- */
function parseDT(value, params, tz) {
  if (/VALUE=DATE(?!-)/i.test(params) || /^\d{8}$/.test(value)) {
    return { date: `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`, h: null };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(value);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`, h = +m[4] + +m[5] / 60;
  if (m[7]) return utcToZoned(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0))), tz);
  const tzid = /TZID=("?)([^;:"]+)\1/i.exec(params);
  if (tzid && tzid[2] !== tz) {
    try { return utcToZoned(zonedToUtc(iso, h, tzid[2]), tz); } catch { /* unknown TZID: treat as local */ }
  }
  return { date: iso, h };
}

export function parseICS(text, tz) {
  const lines = text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
  const out = []; let cur = null;
  for (const raw of lines) {
    if (raw === "BEGIN:VEVENT") { cur = { attendees: [] }; continue; }
    if (raw === "END:VEVENT") { if (cur && cur.date) out.push(cur); cur = null; continue; }
    if (!cur) continue;
    const i = raw.indexOf(":"); if (i < 0) continue;
    const head = raw.slice(0, i), value = raw.slice(i + 1);
    const [name, ...rest] = head.split(";"); const params = rest.join(";");
    switch (name.toUpperCase()) {
      case "UID": cur.uid = value; break;
      case "SUMMARY": cur.title = icsUnesc(value); break;
      case "DESCRIPTION": cur.details = icsUnesc(value).split("\n")[0]; break;
      case "LOCATION": cur.room = icsUnesc(value); break;
      case "DTSTART": { const d = parseDT(value, params, tz); if (d) { cur.date = d.date; cur.start = d.h; } break; }
      case "DTEND": { const d = parseDT(value, params, tz); if (d) cur.end = d.h; break; }
      case "CATEGORIES": {
        const v = icsUnesc(value);
        const k = Object.keys(TYPES).find(k => TYPES[k] === v || k === v.toLowerCase());
        if (k) cur.type = k; break;
      }
      case "ATTENDEE": {
        const email = value.replace(/^mailto:/i, "").toLowerCase();
        const cn = /CN="?([^";:]+)"?/i.exec(params);
        const ps = /PARTSTAT=([A-Z-]+)/i.exec(params);
        const st = ps ? ps[1].toLowerCase() : "needs-action";
        cur.attendees.push({ email, name: cn ? cn[1] : "", status: st === "needs-action" ? "needsAction" : st });
        break;
      }
    }
  }
  return out.map(e => {
    if (e.start != null && (e.end == null || e.end <= e.start)) e.end = e.start + 1;
    if (e.start == null) e.end = null;
    if (e.uid && /@week-planner$/.test(e.uid)) e.id = e.uid.replace(/@week-planner$/, "");
    delete e.uid;
    return e;
  });
}

/* ---------- links ---------- */
const local = (iso, h) => `${dateStamp(iso)}T${pad(Math.floor(h))}${pad(Math.round((h % 1) * 60))}00`;

export function googleUrl(e, { tz }) {
  const p = new URLSearchParams({ action: "TEMPLATE", text: e.title });
  p.set("dates", e.start == null ? `${dateStamp(e.date)}/${dateStamp(addDays(e.date, 1))}` : `${local(e.date, e.start)}/${local(e.date, e.end)}`);
  p.set("ctz", tz);
  const d = describe(e); if (d) p.set("details", d);
  if (e.room) p.set("location", e.room);
  if (e.attendees.length) p.set("add", e.attendees.map(a => a.email).join(","));
  return "https://calendar.google.com/calendar/render?" + p.toString();
}

export function outlookUrl(e, { tz }) {
  const p = new URLSearchParams({ path: "/calendar/action/compose", rru: "addevent", subject: e.title });
  if (e.start == null) { p.set("startdt", e.date); p.set("enddt", addDays(e.date, 1)); p.set("allday", "true"); }
  else { p.set("startdt", zonedToUtc(e.date, e.start, tz).toISOString()); p.set("enddt", zonedToUtc(e.date, e.end, tz).toISOString()); }
  const d = describe(e); if (d) p.set("body", d);
  if (e.room) p.set("location", e.room);
  if (e.attendees.length) p.set("to", e.attendees.map(a => a.email).join(","));
  return "https://outlook.office.com/calendar/0/deeplink/compose?" + p.toString();
}
