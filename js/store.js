// All app data lives here: a local cache (so the page opens instantly and works offline)
// plus an outbox of changes waiting to reach the shared Google Sheet.
import { uid, localTz, roomKey, TYPE_KEYS, DEFAULT_TYPES, setTypes, setPersonalTypes } from "./util.js?v=202612071313";

const K = { token: "wp2/token", code: "wp2/code", cache: "wp2/cache", outbox: "wp2/outbox", me: "wp2/me", settings: "wp2/settings", migrated: "wp2/migrated-v1" };
const OLD = { events: "week-planner/events/v1", settings: "week-planner/settings/v1" };

export const DEFAULT_SETTINGS = {
  startHour: 8, endHour: 18,
  weekStartDow: 6, workDays: [6, 0, 1, 2, 3, 4],
  snapMinutes: 30, tz: localTz(),
  organizer: "", calendarId: "primary", sendUpdates: "all", gAuto: false, gRemind: 30,
  theme: "auto", view: "week", scope: "mine",
};
export { TYPE_KEYS };

// The first week the planner shipped with. Matching rows get fixed ids so
// several devices uploading the same starter week don't create duplicates.
const SEED = [
  ["2026-11-28", "plan مع برباوي", "planning", null, null, "قاعة ٢", ""],
  ["2026-11-29", "منتورينج أبنوب", "mentoring", 10, 14, "", ""],
  ["2026-11-30", "منتورينج أبنوب", "mentoring", 10, 14, "", ""],
  ["2026-12-01", "راوند ٢ · أسيوط كوهورت ٢", "training", 9, 13, "", "التكلفة والتسعير"],
  ["2026-12-01", "راوند ٣ · كوهورت ٢", "training", 13, 17, "", "التكلفة والتسعير"],
  ["2026-12-02", "يوم منتورينج راوند ٢", "mentoring", 9, 17, "", ""],
  ["2026-12-02", "تدريب راوند ٣", "training", 9, 13, "", ""],
  ["2026-12-02", "تدريب راوند ٤", "training", 9, 13, "", ""],
  ["2026-12-03", "منتورينج راوند ٣ و ٤", "mentoring", null, null, "", ""],
  ["2026-12-03", "plan مع برباوي", "planning", null, null, "قاعة ٢", ""],
];

const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const lower = s => String(s || "").trim().toLowerCase();

export function normalizeEvent(e) {
  const start = e.start === "" || e.start == null ? null : +e.start;
  return {
    id: String(e.id || uid()),
    title: String(e.title || "").trim() || "بدون اسم",
    details: e.details || "",
    room: e.room || "",
    count: e.count === "" || e.count == null ? null : +e.count,
    date: e.date,
    start,
    end: start == null ? null : (e.end === "" || e.end == null ? start + 1 : +e.end),
    type: String(e.type || "") || TYPE_KEYS[0] || "meeting",
    series: e.series || "",
    scope: e.scope === "private" ? "private" : "org",
    owner: lower(e.owner),
    attendees: (Array.isArray(e.attendees) ? e.attendees : []).map(a => ({ email: lower(a.email), name: a.name || "", status: a.status || "needsAction" })).filter(a => a.email),
    gcalId: e.gcalId || "", gcalOwner: lower(e.gcalOwner),
    createdAt: +e.createdAt || Date.now(), updatedAt: +e.updatedAt || Date.now(), updatedBy: lower(e.updatedBy),
    deleted: !!e.deleted,
  };
}

export const store = {
  me: null,
  settings: { ...DEFAULT_SETTINGS },
  events: [], members: [], contacts: [], groups: [], types: [],
  watermark: 0,
  outbox: { events: {}, contacts: {}, groups: {}, members: {}, types: {} },
  past: [], future: [],
  subs: new Set(),
  migratedCount: 0,
  skew: 0,                      // server clock − device clock, so a wrong device clock can't lose edits
  now() { return Date.now() + this.skew; },

  /* ---------- lifecycle ---------- */
  load() {
    this.me = read(K.me);
    this.settings = { ...DEFAULT_SETTINGS, ...(read(K.settings) || {}) };
    const c = read(K.cache) || {};
    this.events = (c.events || []).map(normalizeEvent);
    this.members = c.members || []; this.contacts = c.contacts || []; this.groups = c.groups || []; this.types = c.types || [];
    this.applyTypes();
    this.watermark = c.watermark || 0;
    this.outbox = { events: {}, contacts: {}, groups: {}, members: {}, types: {}, ...(read(K.outbox) || {}) };
    this.migrateV1();
  },
  persist() {
    write(K.cache, { events: this.events, members: this.members, contacts: this.contacts, groups: this.groups, types: this.types, watermark: this.watermark });
    write(K.outbox, this.outbox);
  },
  on(fn) { this.subs.add(fn); return () => this.subs.delete(fn); },
  emit(kind = "data") { this.subs.forEach(f => f(kind)); },
  saveSettings(patch) { Object.assign(this.settings, patch); write(K.settings, this.settings); this.emit("settings"); },
  pending() { return Object.values(this.outbox).reduce((n, o) => n + Object.keys(o).length, 0); },

  /** The old single-device version kept everything in localStorage. Bring it in once; the old keys stay as a backup. */
  migrateV1() {
    const done = read(K.migrated), old = read(OLD.events), oldS = read(OLD.settings);
    const sig = JSON.stringify(old || []);
    if (done && done.sig === sig) return;
    if (!done && oldS) {
      const keep = ["startHour", "endHour", "weekStartDow", "workDays", "snapMinutes", "tz", "organizer", "calendarId", "sendUpdates", "theme"];
      const s = {}; keep.forEach(k => { if (oldS[k] !== undefined) s[k] = oldS[k]; });
      this.settings = { ...this.settings, ...s }; write(K.settings, this.settings);
      (oldS.contacts || []).forEach(p => this.upsertContact({ email: p.email, name: p.name }, { invited: false, quiet: true }));
    }
    // first time: take everything. Later (the old page was still open and kept editing): take only what changed there.
    const before = new Map((done?.items || []).map(x => [x.id, JSON.stringify(x)]));
    let n = 0;
    (Array.isArray(old) ? old : []).forEach(o => {
      if (done && before.get(o.id) === JSON.stringify(o)) return;
      const e = normalizeEvent({ ...o, owner: this.me?.email || "" });
      const si = SEED.findIndex(s => s[0] === e.date && s[1] === e.title && s[2] === e.type && s[3] === e.start && s[4] === e.end && s[5] === (e.room || "") && s[6] === (e.details || ""));
      if (si >= 0 && !e.attendees.length) e.id = `seed-${si + 1}`;
      const i = this.events.findIndex(x => x.id === e.id);
      if (i >= 0 && !done) return;
      e.updatedAt = Date.now(); this.outbox.events[e.id] = 1; n++;
      if (i >= 0) this.events[i] = { ...this.events[i], ...e, owner: this.events[i].owner || e.owner }; else this.events.push(e);
    });
    this.migratedCount = n;
    write(K.migrated, { at: Date.now(), sig, items: Array.isArray(old) ? old : [] });
    this.persist();
  },

  /* ---------- who am I ---------- */
  code() { return read(K.code) || ""; },
  setCode(c) { write(K.code, String(c || "").trim()); },
  token() { return read(K.token) || ""; },
  setToken(t) { if (t) write(K.token, t); else try { localStorage.removeItem(K.token); } catch { /* ignore */ } },
  inOrg() { return this.me?.role === "admin" || this.me?.role === "member"; },
  setMe(me) {
    this.me = { email: lower(me.email), name: me.name || "", role: me.role || "member" };
    write(K.me, this.me);
    // events that came from this device before anyone signed in become mine
    this.events.forEach(e => { if (!e.owner) { e.owner = this.me.email; e.updatedAt = Date.now(); this.outbox.events[e.id] = 1; } });
    this.persist(); this.emit("me");
  },
  signOut() {
    this.me = null;
    try { localStorage.removeItem(K.me); localStorage.removeItem(K.token); } catch { /* ignore */ }
    this.emit("me");
  },
  /** Switching account: drop the cached copy of the shared data (unsent changes are kept). */
  resetCacheForNewAccount() {
    this.watermark = 0; this.persist();
  },

  /* ---------- reading ---------- */
  get(id) { return this.events.find(e => e.id === id); },
  live() { return this.events.filter(e => !e.deleted); },
  isMine(e) { const me = this.me?.email; return !!me && (e.owner === me || e.attendees.some(a => a.email === me)); },
  isAdmin() { return this.me?.role === "admin"; },
  /** Private events: only their owner. Organisation events: admins only. */
  canEdit(e) { return e.scope === "private" ? e.owner === this.me?.email : this.isAdmin(); },
  setRole(role) { if (this.me && role && this.me.role !== role) { this.me.role = role; write(K.me, this.me); this.emit("role"); } },
  /** The Sheet refused something new (not allowed): drop the local copy. */
  dropRejected(kind, keys) {
    if (!keys?.length) return;
    const key = kind === "contacts" || kind === "members" ? "email" : kind === "types" ? "key" : "id";
    this[kind] = this[kind].filter(x => !keys.includes(x[key]));
    keys.forEach(k => delete this.outbox[kind][k]);
    if (kind === "types") this.applyTypes();
    this.persist();
  },
  member(email) { return this.members.find(m => m.email === email); },
  /** One directory of everyone: members of the org + anyone ever invited. */
  people() {
    const map = new Map();
    this.members.forEach(m => map.set(m.email, { email: m.email, name: m.name, member: true, invitedCount: 0, lastInvitedAt: 0 }));
    this.contacts.forEach(c => {
      const p = map.get(c.email) || { email: c.email, name: "", member: false };
      map.set(c.email, { ...p, name: p.name || c.name || "", invitedCount: +c.invitedCount || 0, lastInvitedAt: +c.lastInvitedAt || 0 });
    });
    return [...map.values()];
  },
  nameOf(email) { const p = this.member(email) || this.contacts.find(c => c.email === email); return p?.name || ""; },

  /* ---------- writing (always local first, then queued for the Sheet) ---------- */
  snap() { this.past.push(JSON.stringify(this.events)); if (this.past.length > 60) this.past.shift(); this.future = []; },
  stamp(e) { e.updatedAt = Math.max(this.now(), (e.updatedAt || 0) + 1); e.updatedBy = this.me?.email || ""; this.outbox.events[e.id] = 1; return e; },
  add(data, { record = true } = {}) {
    if (record) this.snap();
    const e = normalizeEvent({ ...data, id: data.id || uid(), owner: data.owner || this.me?.email || "", createdAt: Date.now() });
    this.events.push(this.stamp(e)); this.persist(); this.emit(); return e;
  },
  update(id, patch, { record = true } = {}) {
    const i = this.events.findIndex(e => e.id === id); if (i < 0) return null;
    if (record) this.snap();
    const e = normalizeEvent({ ...this.events[i], ...patch });
    this.events[i] = this.stamp(e); this.persist(); this.emit(); return e;
  },
  remove(id, opts) { return this.update(id, { deleted: true }, opts); },
  restoreFrom(json) {
    const target = JSON.parse(json).map(normalizeEvent), byId = new Map(target.map(e => [e.id, e]));
    this.events.forEach(e => { if (!byId.has(e.id) && !e.deleted) { e.deleted = true; this.stamp(e); } });
    target.forEach(t => {
      const cur = this.get(t.id);
      if (!cur) { this.events.push(this.stamp(t)); return; }
      const { updatedAt: _a, updatedBy: _b, ...x } = cur, { updatedAt: _c, updatedBy: _d, ...y } = t;
      if (JSON.stringify(x) !== JSON.stringify(y)) { Object.assign(cur, t); this.stamp(cur); }
    });
    this.persist(); this.emit();
  },
  undo() { if (!this.past.length) return false; this.future.push(JSON.stringify(this.events)); this.restoreFrom(this.past.pop()); return true; },
  redo() { if (!this.future.length) return false; this.past.push(JSON.stringify(this.events)); this.restoreFrom(this.future.pop()); return true; },

  upsertContact(p, { invited = true, quiet = false } = {}) {
    const email = lower(p.email); if (!email) return;
    const i = this.contacts.findIndex(c => c.email === email);
    const prev = i >= 0 ? this.contacts[i] : { email, name: "", invitedCount: 0, lastInvitedAt: 0, addedBy: this.me?.email || "" };
    const next = { ...prev, name: p.name || prev.name, updatedAt: Math.max(this.now(), (+prev.updatedAt || 0) + 1) };
    if (invited) { next.invitedCount = (+prev.invitedCount || 0) + 1; next.lastInvitedAt = this.now(); }
    if (i >= 0) this.contacts[i] = next; else this.contacts.push(next);
    this.outbox.contacts[email] = 1;
    if (!quiet) { this.persist(); this.emit("people"); }
  },
  invited(people) { people.forEach(p => this.upsertContact(p, { invited: true, quiet: true })); this.persist(); this.emit("people"); },
  saveGroup(g) {
    const grp = { id: g.id || uid(), name: g.name.trim(), emails: [...new Set(g.emails.map(lower))], owner: g.owner || this.me?.email || "", updatedAt: this.now(), deleted: false };
    const i = this.groups.findIndex(x => x.id === grp.id);
    if (i >= 0) this.groups[i] = grp; else this.groups.push(grp);
    this.outbox.groups[grp.id] = 1; this.persist(); this.emit("people"); return grp;
  },
  deleteGroup(id) { const g = this.groups.find(x => x.id === id); if (!g) return; g.deleted = true; g.updatedAt = this.now(); this.outbox.groups[id] = 1; this.persist(); this.emit("people"); },
  /** Types: two lists. The organisation's (rows with no owner, admins edit) and each person's own
   *  for their private events (rows owned by them, stored as "email|key", never sent to anyone else).
   *  Until a list is edited it starts as the four defaults. */
  typeRows(scope) { const me = this.me?.email || ""; return this.types.filter(t => scope === "private" ? t.owner === me && me : !t.owner); },
  typeList(scope = "org") {
    const live = this.typeRows(scope).filter(t => !t.deleted).map(t => ({ ...t, key: scope === "private" ? String(t.key).split("|").pop() : t.key }));
    return live.length ? live.sort((a, b) => (+a.order || 0) - (+b.order || 0)) : DEFAULT_TYPES.map(t => ({ ...t }));
  },
  applyTypes() { setTypes(this.typeList("org"), [...DEFAULT_TYPES, ...this.typeRows("org")]); setPersonalTypes(this.typeList("private")); },
  saveTypes(list, scope = "org") {
    const now = this.now(), me = this.me?.email || "", priv = scope === "private";
    const full = k => priv ? `${me}|${k}` : k;
    const rows = this.typeRows(scope);
    const base = rows.length ? rows : DEFAULT_TYPES.map(t => ({ ...t, key: full(t.key), owner: priv ? me : "", updatedAt: 0, deleted: false }));
    const keep = new Set(list.map(t => full(t.key)));
    const next = base.map(t => keep.has(t.key) || t.deleted ? t : { ...t, deleted: true, updatedAt: now });
    list.forEach((t, i) => {
      const key = full(t.key), j = next.findIndex(x => x.key === key);
      const row = { key, name: t.name.trim(), color: t.color, order: i + 1, deleted: false, owner: priv ? me : "" };
      if (j < 0) next.push({ ...row, updatedAt: now });
      else if (["name", "color", "order", "deleted"].some(k => String(next[j][k]) !== String(row[k]))) next[j] = { ...next[j], ...row, updatedAt: now };
    });
    next.forEach(t => { const old = this.types.find(x => x.key === t.key); if (!old || old.updatedAt !== t.updatedAt) this.outbox.types[t.key] = 1; });
    this.types = [...this.types.filter(t => !next.some(n => n.key === t.key)), ...next];
    this.applyTypes(); this.persist(); this.emit("types");
  },
  renameMe(name) {
    if (!this.me) return;
    this.me.name = name; write(K.me, this.me);
    const m = this.member(this.me.email) || { email: this.me.email, role: this.me.role };
    m.name = name; m.updatedAt = this.now();
    if (!this.member(this.me.email)) this.members.push(m);
    this.outbox.members[this.me.email] = 1; this.persist(); this.emit("people");
  },

  /* ---------- sync plumbing (used by api.js) ---------- */
  takeOutbox() {
    const pick = (list, key, ids) => list.filter(x => ids[x[key]]);
    return {
      events: pick(this.events, "id", this.outbox.events),
      contacts: pick(this.contacts, "email", this.outbox.contacts),
      groups: pick(this.groups, "id", this.outbox.groups),
      members: pick(this.members, "email", this.outbox.members),
      types: pick(this.types, "key", this.outbox.types),
    };
  },
  /** Clear only what was sent and hasn't changed again since. */
  acknowledge(sent, accepted) {
    const clear = (kind, key) => {
      const ok = new Set(accepted[kind] || []);
      (sent[kind] || []).forEach(x => {
        if (!ok.has(x[key])) return;
        const cur = (this[kind] || []).find(y => y[key] === x[key]);
        if (!cur || (cur.updatedAt || 0) <= (x.updatedAt || 0)) delete this.outbox[kind][x[key]];
      });
    };
    clear("events", "id"); clear("contacts", "email"); clear("groups", "id"); clear("members", "email"); clear("types", "key");
    this.persist();
  },
  /** Take rows from the Sheet unless we hold a newer unsent copy. */
  merge(kind, rows, { force = false } = {}) {
    const key = kind === "contacts" || kind === "members" ? "email" : kind === "types" ? "key" : "id";
    let changed = 0;
    rows.forEach(r => {
      const row = kind === "events" ? normalizeEvent(r) : { ...r };
      const i = this[kind].findIndex(x => x[key] === row[key]);
      const pendingLocal = this.outbox[kind][row[key]];
      if (i < 0) { this[kind].push(row); changed++; return; }
      if (pendingLocal && !force && (this[kind][i].updatedAt || 0) > (row.updatedAt || 0)) return;
      if (JSON.stringify(this[kind][i]) !== JSON.stringify(row)) { this[kind][i] = row; changed++; }
      if (force || (this[kind][i].updatedAt || 0) <= (row.updatedAt || 0)) delete this.outbox[kind][row[key]];
    });
    if (kind === "types" && changed) this.applyTypes();
    return changed;
  },
};

/** Overlaps per day: time clashes, flagged harder when a room or a person is shared. */
export function findClashes(events) {
  const set = new Set(), list = [], byDate = new Map();
  events.forEach(e => { if (!e.deleted && e.start != null) (byDate.get(e.date) || byDate.set(e.date, []).get(e.date)).push(e); });
  byDate.forEach((items, date) => {
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const x = items[i], y = items[j];
      if (x.start < y.end && y.start < x.end) {
        set.add(x.id); set.add(y.id);
        const sameRoom = !!x.room && roomKey(x.room) === roomKey(y.room);
        const ye = new Set(y.attendees.map(a => a.email));
        list.push({ date, x, y, sameRoom, people: x.attendees.filter(a => ye.has(a.email)).map(a => a.email) });
      }
    }
  });
  return { set, list };
}
