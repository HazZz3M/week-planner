// Events + settings, persisted in localStorage, with undo/redo and clash detection.
import { uid, localTz, roomKey } from "./util.js";

const KEY = "week-planner/events/v1";
const SKEY = "week-planner/settings/v1";

export const DEFAULT_SETTINGS = {
  startHour: 8,
  endHour: 18,
  weekStartDow: 6,              // Saturday
  workDays: [6, 0, 1, 2, 3, 4], // Sat → Thu (Friday off)
  snapMinutes: 30,
  tz: localTz(),
  organizer: "",
  // Public OAuth Web client (project athar-sheet-sync). Not a secret; origins are locked in Google Cloud.
  clientId: "591310523775-bqs3n1l1m7m5cijinvsurosru4gfs04q.apps.googleusercontent.com",
  calendarId: "primary",
  sendUpdates: "all",
  contacts: [],                 // [{email,name}] remembered from past invites
  theme: "auto",
};

// The original week (28 Nov – 3 Dec 2026) that this board started from.
const SEED = [
  { date: "2026-11-28", title: "plan مع برباوي", type: "planning", start: null, end: null, room: "قاعة ٢" },
  { date: "2026-11-29", title: "منتورينج أبنوب", type: "mentoring", start: 10, end: 14 },
  { date: "2026-11-30", title: "منتورينج أبنوب", type: "mentoring", start: 10, end: 14 },
  { date: "2026-12-01", title: "راوند ٢ · أسيوط كوهورت ٢", details: "التكلفة والتسعير", type: "training", start: 9, end: 13 },
  { date: "2026-12-01", title: "راوند ٣ · كوهورت ٢", details: "التكلفة والتسعير", type: "training", start: 13, end: 17 },
  { date: "2026-12-02", title: "يوم منتورينج راوند ٢", type: "mentoring", start: 9, end: 17 },
  { date: "2026-12-02", title: "تدريب راوند ٣", type: "training", start: 9, end: 13 },
  { date: "2026-12-02", title: "تدريب راوند ٤", type: "training", start: 9, end: 13 },
  { date: "2026-12-03", title: "منتورينج راوند ٣ و ٤", type: "mentoring", start: null, end: null },
  { date: "2026-12-03", title: "plan مع برباوي", type: "planning", start: null, end: null, room: "قاعة ٢" },
];

export const normalize = e => ({
  id: e.id || uid(),
  title: String(e.title || "").trim() || "بدون اسم",
  details: e.details || "",
  room: e.room || "",
  count: e.count ?? null,
  date: e.date,
  start: e.start ?? null,
  end: e.start == null ? null : (e.end ?? e.start + 1),
  type: e.type in { mentoring: 1, training: 1, planning: 1, meeting: 1 } ? e.type : "meeting",
  attendees: Array.isArray(e.attendees) ? e.attendees : [],
  gcalId: e.gcalId || null,
  updatedAt: e.updatedAt || Date.now(),
  syncedAt: e.syncedAt || 0,
  seq: e.seq || 0,
});

const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode: keep in memory */ } };

export const store = {
  events: [],
  settings: { ...DEFAULT_SETTINGS },
  past: [],
  future: [],
  subs: new Set(),

  load() {
    const ev = read(KEY);
    this.events = (Array.isArray(ev) ? ev : SEED).map(normalize);
    this.settings = { ...DEFAULT_SETTINGS, ...(read(SKEY) || {}) };
    if (!this.settings.clientId) this.settings.clientId = DEFAULT_SETTINGS.clientId;
  },
  save() { write(KEY, this.events); this.emit(); },
  saveSettings(patch) { Object.assign(this.settings, patch); write(SKEY, this.settings); this.emit(); },
  on(fn) { this.subs.add(fn); return () => this.subs.delete(fn); },
  emit() { this.subs.forEach(f => f()); },

  snap() { this.past.push(JSON.stringify(this.events)); if (this.past.length > 50) this.past.shift(); this.future = []; },
  undo() { if (!this.past.length) return false; this.future.push(JSON.stringify(this.events)); this.events = JSON.parse(this.past.pop()); this.save(); return true; },
  redo() { if (!this.future.length) return false; this.past.push(JSON.stringify(this.events)); this.events = JSON.parse(this.future.pop()); this.save(); return true; },

  get(id) { return this.events.find(e => e.id === id); },
  add(data, { record = true } = {}) { if (record) this.snap(); const e = normalize(data); this.events.push(e); this.save(); return e; },
  update(id, patch, { record = true, touch = true } = {}) {
    const e = this.get(id); if (!e) return null;
    if (record) this.snap();
    Object.assign(e, patch);
    if (touch) { e.updatedAt = Date.now(); e.seq = (e.seq || 0) + 1; }
    this.save(); return e;
  },
  remove(id) { this.snap(); this.events = this.events.filter(e => e.id !== id); this.save(); },
  replaceAll(list) { this.snap(); this.events = list.map(normalize); this.save(); },
  reset() { this.snap(); this.events = SEED.map(normalize); this.save(); },

  remember(people) {
    const c = this.settings.contacts.slice();
    people.forEach(p => {
      const i = c.findIndex(x => x.email === p.email);
      if (i < 0) c.push({ email: p.email, name: p.name || "" });
      else if (p.name && !c[i].name) c[i] = { ...c[i], name: p.name };
    });
    this.saveSettings({ contacts: c.slice(-300) });
  },
};

export const isDirty = e => !e.gcalId || e.updatedAt > e.syncedAt;

/** Overlaps per day. A clash is any time overlap; flagged harder when the room or a person is shared. */
export function findClashes(events) {
  const set = new Set(), list = [];
  const byDate = new Map();
  events.forEach(e => { if (e.start != null) (byDate.get(e.date) || byDate.set(e.date, []).get(e.date)).push(e); });
  byDate.forEach((items, date) => {
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const x = items[i], y = items[j];
      if (x.start < y.end && y.start < x.end) {
        set.add(x.id); set.add(y.id);
        const sameRoom = !!x.room && roomKey(x.room) === roomKey(y.room);
        const ye = new Set(y.attendees.map(a => a.email));
        const people = x.attendees.filter(a => ye.has(a.email)).map(a => a.email);
        list.push({ date, x, y, sameRoom, people });
      }
    }
  });
  return { set, list };
}
