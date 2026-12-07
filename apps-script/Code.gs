/**
 * Week Planner — storage API on top of a Google Sheet.
 *
 * Deploy: Deploy ▸ New deployment ▸ Web app
 *   Execute as: Me      Who has access: Anyone
 * Then put the /exec URL in js/config.js (API_URL).
 *
 * Every tab is a plain table you can read in the Sheet. Rows are never hard-deleted:
 * a deleted event keeps its row with deleted = TRUE, so other devices learn about it.
 *
 * Signing in: anyone can use the planner for themselves. The first time on a device they get a
 * 6-digit code by e-mail (proves the address is theirs); the device then keeps a session token.
 * The organisation is separate: Members.role is "admin" | "member" for people inside it and
 * "personal" for everyone else. People join with the invite code, or an admin sets their role
 * (in Settings, or by typing it in the Members tab).
 *
 * Script Properties (Project Settings ▸ Script properties):
 *   ACCESS_CODE      the organisation's invite code
 *   ALLOWED_DOMAINS  optional, e.g. "athareg.com,gmail.com" — limits which e-mails can sign in at all
 */

// The Sheet that holds the data. A bound script uses its own Sheet; a standalone one
// creates "Week Planner DB" in the owner's Drive on first run and remembers its id
// (Script property SHEET_ID — set it yourself to point at another Sheet).
function book() {
  const own = SpreadsheetApp.getActiveSpreadsheet();
  if (own) return own;
  const p = PropertiesService.getScriptProperties();
  let id = p.getProperty('SHEET_ID');
  if (!id) { id = SpreadsheetApp.create('Week Planner DB — مخطط الأسبوع').getId(); p.setProperty('SHEET_ID', id); }
  return SpreadsheetApp.openById(id);
}

const TABS = {
  Events:   ['id', 'title', 'details', 'room', 'count', 'date', 'start', 'end', 'type', 'owner', 'attendees', 'who', 'gcalId', 'gcalOwner', 'createdAt', 'updatedAt', 'updatedBy', 'deleted', 'serverAt', 'series', 'scope'],
  Members:  ['email', 'name', 'role', 'color', 'createdAt', 'lastSeen', 'updatedAt', 'serverAt'],
  Contacts: ['email', 'name', 'invitedCount', 'lastInvitedAt', 'addedBy', 'updatedAt', 'serverAt'],
  Groups:   ['id', 'name', 'emails', 'owner', 'updatedAt', 'deleted', 'serverAt'],
  Types:    ['key', 'name', 'color', 'order', 'updatedAt', 'deleted', 'serverAt', 'owner'],
  Log:      ['at', 'email', 'action', 'ref', 'detail'],
  Sessions: ['token', 'email', 'createdAt', 'lastSeen'],
};
const KEYS = { Events: 'id', Members: 'email', Contacts: 'email', Groups: 'id', Types: 'key', Sessions: 'token' };
const JSON_COLS = { attendees: 1, emails: 1 };
const NUM_COLS = { order: 1, invitedCount: 1, createdAt: 1, updatedAt: 1, lastInvitedAt: 1, lastSeen: 1, serverAt: 1 };
const BOOL_COLS = { deleted: 1 };

/* ------------------------------------------------------------------ setup */

/** Run once from the editor (or it runs itself on the first request). */
function setup() {
  const ss = book();
  Object.keys(TABS).forEach(name => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const cols = TABS[name];
    const head = sh.getRange(1, 1, 1, cols.length);
    const cur = head.getValues()[0];
    if (cur.join() !== cols.join()) head.setValues([cols]);
    head.setFontWeight('bold').setBackground('#1f2a44').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    // Keep dates, times and ids as plain text so Sheets never reformats them.
    sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), cols.length).setNumberFormat('@');
  });
  const s1 = ss.getSheetByName('Sheet1') || ss.getSheetByName('الورقة1');
  if (s1 && s1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s1);
  Logger.log('Sheet: ' + ss.getUrl());
  return ss.getUrl();
}

/* ------------------------------------------------------------------ http */

function doGet(e) {
  const q = (e && e.parameter) || {};
  if (q.rsvp) return rsvpPage(q);
  if (q.feed) return feedIcs(q);
  return out({ ok: true, app: 'week-planner', serverTime: Date.now() });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'bad_request' }); }
  if (req.action === 'rsvp') { try { return out(rsvpApi(req)); } catch (err) { return out({ ok: false, error: String(err && err.message || err) }); } }
  const email = String(req.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return out({ ok: false, error: 'bad_email' });
  if (!allowed(email)) return out({ ok: false, error: 'not_allowed' });

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    ensureSetup();
    if (req.action === 'otp') return out(sendOtp(email, req));
    if (req.action === 'verify') return out(verifyOtp(email, req));
    if (!checkSession(email, req.token)) return out({ ok: false, error: 'bad_session' });
    switch (req.action) {
      case 'join':     return out(join(email, req));
      case 'hello':    return out(hello(email, req));
      case 'pull':     return out(pull(email, +req.since || 0));
      case 'push':     return out(push(email, req));
      case 'invite':   return out(invite(email, req));
      case 'feed':     return out({ ok: true, url: feedUrl(email, !!req.reset) });
      default:         return out({ ok: false, error: 'unknown_action' });
    }
  } catch (err) {
    return out({ ok: false, error: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function allowed(email) {
  const list = (PropertiesService.getScriptProperties().getProperty('ALLOWED_DOMAINS') || '').trim();
  if (!list) return true;
  const dom = email.split('@')[1];
  return list.split(',').map(s => s.trim().toLowerCase()).filter(Boolean).indexOf(dom) >= 0;
}

const SCHEMA = '5'; // bump when TABS change so the header rows get rewritten
function ensureSetup() {
  const p = PropertiesService.getScriptProperties();
  if (p.getProperty('SETUP_V') === SCHEMA) return;
  setup();
  p.setProperty('SETUP_V', SCHEMA);
}

/* ------------------------------------------------------------------ sign in by e-mail code */

const sha = s => Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s))).replace(/=+$/, '');

function sendOtp(email, req) {
  const cache = CacheService.getScriptCache();
  const sent = +(cache.get('otpn:' + email) || 0);
  if (sent >= 5) return { ok: false, error: 'too_many' };
  const code = ('00000' + Math.floor(Math.random() * 1e6)).slice(-6);
  cache.put('otp:' + email, JSON.stringify({ h: sha(code + email), tries: 0 }), 600);
  cache.put('otpn:' + email, String(sent + 1), 3600);
  const name = String(req.name || '').trim();
  MailApp.sendEmail({
    to: email, name: 'مخطط الأسبوع',
    subject: 'كود الدخول: ' + code,
    body: 'كود الدخول لمخطط الأسبوع: ' + code + '\nالكود شغال ١٠ دقايق. لو مش انت اللي طلبته، تجاهل الرسالة دي.',
    htmlBody: '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#f4f6fa;padding:24px"><div style="max-width:440px;margin:auto;background:#fff;border-radius:16px;overflow:hidden">' +
      '<div style="background:#172033;color:#fff;padding:18px 22px"><div style="font-size:13px;color:#a9b4c8">مخطط الأسبوع</div><div style="font-size:20px;font-weight:bold;margin-top:4px">كود الدخول' + (name ? ' يا ' + h(name) : '') + '</div></div>' +
      '<div style="padding:22px;text-align:center"><div style="font-size:36px;letter-spacing:10px;font-weight:bold;color:#172033;direction:ltr">' + code + '</div>' +
      '<p style="color:#3b4559;font-size:14px;margin:16px 0 0">اكتب الكود ده في الصفحة. شغال لمدة ١٠ دقايق ولمرة واحدة.</p>' +
      '<p style="color:#69748a;font-size:12px;margin:12px 0 0">لو مش انت اللي طلبته، تجاهل الرسالة دي.</p></div></div></div>',
  });
  return { ok: true };
}

function verifyOtp(email, req) {
  const cache = CacheService.getScriptCache();
  const raw = cache.get('otp:' + email);
  if (!raw) return { ok: false, error: 'otp_expired' };
  const o = JSON.parse(raw);
  if (o.tries >= 5) { cache.remove('otp:' + email); return { ok: false, error: 'otp_expired' }; }
  if (sha(String(req.otp || '').trim() + email) !== o.h) { o.tries++; cache.put('otp:' + email, JSON.stringify(o), 600); return { ok: false, error: 'bad_otp' }; }
  cache.remove('otp:' + email);
  const token = Utilities.getUuid() + Utilities.getUuid();
  const now = Date.now();
  writeRows('Sessions', [{ token: sha(token), email: email, createdAt: now, lastSeen: now }], now);
  cache.put('s:' + sha(token), email, 21600);
  const res = hello(email, req);
  res.token = token;
  if (req.invite) Object.assign(res, join(email, { code: req.invite }), { token: token });
  return res;
}

function checkSession(email, token) {
  if (!token) return false;
  const cache = CacheService.getScriptCache(), key = 's:' + sha(token);
  const hit = cache.get(key);
  if (hit) return hit === email;
  const row = readTab('Sessions').rows.find(r => r.token === sha(token));
  if (!row || row.email !== email) return false;
  cache.put(key, email, 21600);
  return true;
}

/** Join the organisation with the invite code. */
function join(email, req) {
  const code = PropertiesService.getScriptProperties().getProperty('ACCESS_CODE') || '';
  if (!code || String(req.code || '').trim() !== code) return { ok: false, error: 'bad_code' };
  const m = readTab('Members').rows.find(r => r.email === email);
  if (m && (m.role === 'admin' || m.role === 'member')) return Object.assign(pull(email, 0), { ok: true, me: clean('Members', m) });
  const now = Date.now();
  const row = Object.assign({}, m || { email: email, name: email.split('@')[0], createdAt: now }, { role: 'member', updatedAt: now, lastSeen: now });
  writeRows('Members', [row], now);
  log(email, 'join-org', email, row.name);
  return Object.assign(pull(email, 0), { ok: true, me: clean('Members', row) });
}

/* ------------------------------------------------------------------ actions */

/** Sign in: create or refresh the member row, return everything. */
function hello(email, req) {
  const now = Date.now();
  const members = readTab('Members');
  const mine = members.rows.find(r => r.email === email);
  const name = String(req.name || '').trim();
  const row = mine
    ? Object.assign({}, mine, { lastSeen: now, name: name || mine.name })
    : { email: email, name: name || email.split('@')[0], role: members.rows.some(r => r.role === 'admin') ? 'personal' : 'admin', color: '', createdAt: now, lastSeen: now };
  row.updatedAt = now;
  writeRows('Members', [row], now);
  if (!mine) log(email, 'join', email, row.name);
  return Object.assign(pull(email, 0), { ok: true, me: clean('Members', row) });
}

/* Permissions
 *  - scope "private": only its owner can see it (never sent to anyone else) or change it.
 *  - scope "org" (or empty, for older rows): everyone sees it; only admins create, change,
 *    delete or send invitations. An invited member may change nothing but their own reply.
 *  - Types: the organisation's list (no owner) is admins only; each person's own list
 *    (owner = them, key "email|…") is theirs alone and never sent to anyone else.
 *  - Members: you can rename yourself; only admins change roles.
 */
function roleOf(email) { const m = readTab('Members').rows.find(r => r.email === email); return m ? (m.role || 'personal') : 'personal'; }
const inOrg = role => role === 'admin' || role === 'member';
const isPrivate = r => r && r.scope === 'private';
const canSee = (r, email) => !isPrivate(r) || r.owner === email;

/** Everything that changed on the server after `since` (server clock) that this person may see. */
function pull(email, since) {
  const role = roleOf(email), org = inOrg(role);
  const res = { ok: true, serverTime: Date.now(), role: role };
  const mine = {
    Events: r => org ? canSee(r, email) : isPrivate(r) && r.owner === email,
    Types: r => r.owner ? r.owner === email : org,
    Members: r => r.email === email || role === 'admin' || (org && inOrg(r.role)),
    Contacts: r => org || r.addedBy === email,
    Groups: r => org || r.owner === email,
  };
  ['Events', 'Members', 'Contacts', 'Groups', 'Types'].forEach(t => {
    res[t.toLowerCase()] = readTab(t).rows
      .filter(r => !since || (+r.serverAt || 0) > since)
      .filter(mine[t])
      .map(r => clean(t, r));
  });
  return res;
}

/** True when `item` differs from `old` only in this person's own reply status. */
function onlyOwnReply(old, item, email) {
  const F = ['title', 'details', 'room', 'count', 'date', 'start', 'end', 'type', 'series', 'owner'];
  const strip = r => JSON.stringify(F.map(c => r[c] == null ? '' : String(r[c])).concat([r.scope === 'private' ? 'p' : 'o', r.deleted === true || String(r.deleted).toUpperCase() === 'TRUE' ? '1' : '0']));
  if (strip(old) !== strip(item)) return false;
  const a = old.attendees || [], b = item.attendees || [];
  if (a.length !== b.length) return false;
  return a.every((x, i) => b[i] && x.email === b[i].email && (x.email === email || (x.status || '') === (b[i].status || '')));
}

/**
 * Upsert batches. Last write wins on `updatedAt` (client clock);
 * when the server copy is newer — or the change isn't allowed — the server copy is sent back
 * so the client puts it back; a new row that isn't allowed comes back in `rejected`.
 */
function push(email, req) {
  const now = Date.now();
  const role = roleOf(email), admin = role === 'admin', org = inOrg(role);
  const res = { ok: true, serverTime: now, accepted: {}, newer: {}, rejected: {} };
  [['Events', req.events], ['Contacts', req.contacts], ['Groups', req.groups], ['Members', req.members], ['Types', req.types]].forEach(([tab, list]) => {
    if (!Array.isArray(list) || !list.length) return;
    const key = KEYS[tab];
    const cur = readTab(tab);
    const byKey = {};
    cur.rows.forEach(r => { byKey[r[key]] = r; });
    const write = [], newer = [], ok = [], rejected = [];
    const refuse = (old, k) => { if (old) newer.push(clean(tab, old)); else rejected.push(k); };
    list.forEach(item => {
      if (!item || !item[key]) return;
      const k = item[key], old = byKey[k];
      if (old && (+old.updatedAt || 0) > (+item.updatedAt || 0)) { if (tab !== 'Events' || canSee(old, email)) newer.push(clean(tab, old)); return; }
      let row = Object.assign({}, old || {}, item);

      if (tab === 'Events') {
        if (old && !canSee(old, email)) return;                       // someone else's private event: not yours to touch
        const wasPrivate = isPrivate(old), nowPrivate = old ? wasPrivate : item.scope === 'private';
        if (old && wasPrivate !== (item.scope === 'private') && !(admin && old.owner === email)) { refuse(old, k); return; }
        if (!org && !nowPrivate) { rejected.push(k); return; }       // outside the organisation: private events only
        if (nowPrivate) {
          if (old && old.owner !== email) { refuse(old, k); return; }
          row.owner = email; row.scope = 'private';
        } else if (!admin) {
          if (old && onlyOwnReply(old, item, email)) {
            row = Object.assign({}, old, { attendees: (old.attendees || []).map(a => a.email === email ? Object.assign({}, a, { status: (item.attendees.find(b => b.email === email) || {}).status || a.status }) : a), updatedAt: item.updatedAt });
          } else { refuse(old, k); return; }
        } else row.scope = 'org';
        if (!old) row.createdAt = row.createdAt || now;
        row.owner = (old && old.owner) || row.owner || email;
        row.updatedBy = email;
        row.who = (row.attendees || []).map(a => (a.name ? a.name + ' <' + a.email + '>' : a.email) + statusMark(a.status)).join(', ');
      }
      if (tab === 'Types') {
        const owner = old ? old.owner : String(item.owner || '').toLowerCase();
        if (owner) {                                                   // someone's own list
          if (owner !== email || String(k).indexOf(email + '|') !== 0) { if (!old) rejected.push(k); return; }
          row.owner = email;
        } else if (!admin) { refuse(old, k); return; }
        else row.owner = '';
      }
      if ((tab === 'Groups' || tab === 'Contacts') && !org && old && (old.owner || old.addedBy) !== email) return;
      if (tab === 'Members') {
        if (String(item.email).toLowerCase() !== email && !admin) return;
        if (!admin) row.role = old ? old.role : 'personal';
        if (['admin', 'member', 'personal'].indexOf(row.role) < 0) row.role = 'personal';
        if (old && old.role === 'admin' && row.role !== 'admin' && !cur.rows.some(r => r.role === 'admin' && r.email !== old.email)) row.role = 'admin'; // keep at least one admin
        row.email = old ? old.email : String(item.email).toLowerCase();
      }
      write.push(row); ok.push(k);
      byKey[k] = row;
    });
    writeRows(tab, write, now, cur);
    res.accepted[tab.toLowerCase()] = ok;
    res.newer[tab.toLowerCase()] = newer;
    res.rejected[tab.toLowerCase()] = rejected;
    if (tab === 'Events' && write.length) log(email, 'events', write.length + '', write.map(r => (r.deleted ? '✕ ' : '') + (isPrivate(r) ? '[خاص] ' : r.title)).slice(0, 5).join(' | '));
  });
  return res;
}

function statusMark(s) { return s === 'accepted' ? ' ✓' : s === 'declined' ? ' ✕' : s === 'tentative' ? ' ?' : ''; }

/* ------------------------------------------------------------------ sheet io */

function readTab(name) {
  const sh = book().getSheetByName(name);
  const cols = TABS[name];
  const n = sh.getLastRow() - 1;
  const values = n > 0 ? sh.getRange(2, 1, n, cols.length).getValues() : [];
  const rows = values.map((v, i) => {
    const r = { _row: i + 2 };
    cols.forEach((c, j) => { r[c] = parseCell(c, v[j]); });
    return r;
  }).filter(r => r[KEYS[name] || cols[0]] !== '');
  return { sh: sh, cols: cols, rows: rows };
}

function writeRows(name, rows, now, cur) {
  if (!rows.length) return;
  cur = cur || readTab(name);
  const cols = cur.cols, sh = cur.sh, key = KEYS[name];
  const at = {};
  cur.rows.forEach(r => { at[r[key]] = r._row; });
  const appends = [];
  rows.forEach(r => {
    r.serverAt = now;
    const line = cols.map(c => toCell(c, r[c]));
    if (at[r[key]]) sh.getRange(at[r[key]], 1, 1, cols.length).setValues([line]);
    else appends.push(line);
  });
  if (appends.length) {
    const start = sh.getLastRow() + 1;
    sh.getRange(start, 1, appends.length, cols.length).setNumberFormat('@').setValues(appends);
  }
}

function parseCell(c, v) {
  if (v === '' || v === null) return JSON_COLS[c] ? [] : BOOL_COLS[c] ? false : NUM_COLS[c] ? 0 : '';
  if (JSON_COLS[c]) { try { return JSON.parse(v); } catch (_) { return []; } }
  if (BOOL_COLS[c]) return v === true || String(v).toUpperCase() === 'TRUE';
  if (NUM_COLS[c]) return +v || 0;
  if (v instanceof Date) return Utilities.formatDate(v, 'UTC', c === 'date' ? 'yyyy-MM-dd' : 'HH:mm');
  return String(v);
}
function toCell(c, v) {
  if (JSON_COLS[c]) return JSON.stringify(v || []);
  if (BOOL_COLS[c]) return v ? 'TRUE' : 'FALSE';
  if (v === null || v === undefined) return '';
  return String(v);
}
function clean(tab, r) {
  const o = {};
  TABS[tab].forEach(c => { o[c] = r[c]; });
  delete o.who;
  return o;
}
function log(email, action, ref, detail) {
  const sh = book().getSheetByName('Log');
  sh.appendRow([new Date().toISOString(), email, action, ref, String(detail || '').slice(0, 300)]);
}


/* ------------------------------------------------------------------ calendar subscription */
// Each person gets a private .ics address (Google Calendar ▸ Other calendars ▸ From URL, iPhone, Outlook).
// It lists what is theirs: their private events, org events they made, and org events they're invited
// to and haven't declined. The key lives in Script Properties; "reset" makes the old address stop working.

function feedKey(email, reset) {
  const p = PropertiesService.getScriptProperties(), k = 'FEED_' + email;
  let v = p.getProperty(k);
  if (!v || reset) { v = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8); p.setProperty(k, v); }
  return v;
}
function feedUrl(email, reset) { return serviceUrl() + '?feed=' + encodeURIComponent(email) + '&k=' + feedKey(email, reset); }

function isMine(r, email) {
  if (r.deleted) return false;
  if (r.scope === 'private') return r.owner === email;
  if (r.owner === email) return true;
  const me = (r.attendees || []).find(a => a.email === email);
  return !!me && me.status !== 'declined';
}

function feedIcs(q) {
  const email = String(q.feed || '').trim().toLowerCase();
  const key = PropertiesService.getScriptProperties().getProperty('FEED_' + email);
  if (!key || q.k !== key) return ContentService.createTextOutput('Not found').setMimeType(ContentService.MimeType.TEXT);
  loadTypes(); loadPersonalTypes(email);
  const from = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  const name = (readTab('Members').rows.find(r => r.email === email) || {}).name || email;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//week-planner//AR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:' + icsEsc('مخطط الأسبوع · ' + name), 'X-WR-TIMEZONE:' + TZ,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  readTab('Events').rows.filter(r => r.date >= from && isMine(r, email)).forEach(r => {
    const d = r.date.replace(/-/g, ''), t = x => { const q = String(x).split(':'); return ('0' + (+q[0] || 0)).slice(-2) + ('0' + (+q[1] || 0)).slice(-2) + '00'; };
    const me = (r.attendees || []).find(a => a.email === email);
    L.push('BEGIN:VEVENT', 'UID:' + r.id + '@week-planner', 'DTSTAMP:' + stamp,
      'LAST-MODIFIED:' + new Date(+r.updatedAt || Date.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''));
    if (r.start && r.end) L.push('DTSTART;TZID=' + TZ + ':' + d + 'T' + t(r.start), 'DTEND;TZID=' + TZ + ':' + d + 'T' + t(r.end));
    else L.push('DTSTART;VALUE=DATE:' + d, 'DTEND;VALUE=DATE:' + new Date(Date.parse(r.date + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10).replace(/-/g, ''));
    L.push('SUMMARY:' + icsEsc(r.title));
    const type = r.scope === 'private' ? (P_TYPE_AR[r.type] || TYPE_AR[r.type]) : TYPE_AR[r.type];
    const desc = [r.details, type && 'النوع: ' + type, r.scope !== 'private' && r.owner !== email && 'من: ' + ((readTab('Members').rows.find(m => m.email === r.owner) || {}).name || r.owner), 'مخطط الأسبوع: ' + APP_URL].filter(Boolean).join('\n');
    L.push('DESCRIPTION:' + icsEsc(desc));
    if (r.room) L.push('LOCATION:' + icsEsc(r.room));
    if (me && me.status === 'tentative') L.push('STATUS:TENTATIVE');
    if (r.start) L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEsc(r.title), 'TRIGGER:-PT30M', 'END:VALARM');
    L.push('END:VEVENT');
  });
  L.push('END:VCALENDAR');
  return ContentService.createTextOutput(L.map(fold).join('\r\n') + '\r\n').setMimeType(ContentService.MimeType.ICAL);
}
const TZ = 'Africa/Cairo';
const icsEsc = s => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Lines of at most 75 bytes (UTF-8), never splitting a character. */
function fold(line) {
  const out = []; let cur = '', n = 0;
  for (const ch of line) {
    const c = ch.codePointAt(0), b = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; n = 0; }
    cur += ch; n += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}
const P_TYPE_AR = {};
function loadPersonalTypes(email) { try { readTab('Types').rows.filter(t => t.owner === email && !t.deleted).forEach(t => { P_TYPE_AR[String(t.key).split('|').pop()] = t.name; }); } catch (_) {} }


/* ------------------------------------------------------------------ e-mail invitations */
// One e-mail per person, one card per event, three reply buttons on each card.
// A button opens rsvpPage(); the page's own script records the reply, so link scanners
// that only fetch the URL never answer for anyone.

const APP_URL = 'https://hazzz3m.github.io/week-planner/';
const DAYS_AR = ['الأحد', 'الاتنين', 'التلات', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const TYPE_AR = { mentoring: 'منتورينج', training: 'تدريب', planning: 'تخطيط', meeting: 'اجتماع' };
const TYPE_COLOR = { mentoring: '#6e56cf', training: '#0284c7', planning: '#64748b', meeting: '#d97706' };
function loadTypes() { try { readTab('Types').rows.filter(t => !t.owner).forEach(t => { TYPE_AR[t.key] = t.name; TYPE_COLOR[t.key] = t.color; }); } catch (_) {} }
const REPLY = { accepted: 'هحضر', tentative: 'يمكن', declined: 'مش هقدر' };

/** Run once from the editor so Google asks for the "send e-mail as you" permission. */
function authorizeMail() { Logger.log('Remaining e-mails today: ' + MailApp.getRemainingDailyQuota()); }

function secret() {
  const p = PropertiesService.getScriptProperties();
  let s = p.getProperty('RSVP_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('RSVP_SECRET', s); }
  return s;
}
function sign(id, email) {
  const raw = Utilities.computeHmacSha256Signature(id + '|' + email, secret());
  return Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '').slice(0, 24);
}
// The public /exec address (Workspace accounts can report a sign-in-only /a/macros/... address otherwise).
const SERVICE_URL = 'https://script.google.com/macros/s/AKfycbz8SqKjKKWz-on2a11-cCteozbc18-7cYIXm1E2v2kgvlDPOe1dddC_CTPQzkm2MLYgYA/exec';
function serviceUrl() { return SERVICE_URL || ScriptApp.getService().getUrl(); }
// Reply buttons open rsvp.html on the planner site, which calls the 'rsvp' action. That page works
// whatever Google accounts the browser is signed in to (script.google.com pages break with several).
function rsvpLink(id, email, status) {
  return APP_URL + 'rsvp.html?r=' + status + '&e=' + encodeURIComponent(id) + '&p=' + encodeURIComponent(email) + '&t=' + sign(id, email);
}
function oldRsvpLink(id, email, status) {
  return serviceUrl() + '?rsvp=' + status + '&e=' + encodeURIComponent(id) + '&p=' + encodeURIComponent(email) + '&t=' + sign(id, email);
}

const arNum = n => String(n).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);
function whenText(ev) {
  const d = new Date(ev.date + 'T00:00:00Z');
  const day = DAYS_AR[d.getUTCDay()] + ' ' + arNum(d.getUTCDate()) + ' ' + MONTHS_AR[d.getUTCMonth()];
  if (!ev.start) return { day: day, time: 'الوقت هيتحدد قريب' };
  const t = hm => { const p = String(hm).split(':'); let h = +p[0]; const m = +p[1]; const ap = h < 12 ? 'ص' : 'م'; h = h % 12 || 12; return arNum(h) + (m ? ':' + arNum(('0' + m).slice(-2)) : '') + ' ' + ap; };
  return { day: day, time: 'من ' + t(ev.start) + ' لـ ' + t(ev.end) };
}
function gcalLink(ev) {
  const z = s => s.replace(/[-:]/g, '');
  const next = new Date(Date.parse(ev.date + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
  const dates = ev.start ? z(ev.date) + 'T' + z(ev.start) + '00/' + z(ev.date) + 'T' + z(ev.end) + '00' : z(ev.date) + '/' + z(next);
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE&ctz=Africa/Cairo&text=' + encodeURIComponent(ev.title) +
    '&dates=' + dates + (ev.room ? '&location=' + encodeURIComponent(ev.room) : '') + (ev.details ? '&details=' + encodeURIComponent(ev.details) : '');
}
const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function invite(email, req) {
  const ids = Array.isArray(req.eventIds) ? req.eventIds : [];
  const people = (Array.isArray(req.people) ? req.people : []).map(p => ({ email: String(p.email || '').trim().toLowerCase(), name: String(p.name || '') })).filter(p => /@/.test(p.email));
  if (!ids.length || !people.length) return { ok: false, error: 'nothing_to_send' };
  if (roleOf(email) !== 'admin') return { ok: false, error: 'not_admin' };
  const events = readTab('Events').rows.filter(r => ids.indexOf(r.id) >= 0 && !r.deleted && !isPrivate(r))
    .sort((a, b) => (a.date + (a.start || '99')).localeCompare(b.date + (b.start || '99')));
  if (!events.length) return { ok: false, error: 'events_not_saved_yet' };
  loadTypes();
  const left = MailApp.getRemainingDailyQuota();
  if (left < people.length) return { ok: false, error: 'mail_quota', left: left };
  const me = readTab('Members').rows.find(r => r.email === email);
  const from = (me && me.name) || email.split('@')[0];
  const note = String(req.note || '').slice(0, 600);
  const sent = [], failed = [];
  people.forEach(p => {
    const mine = events.filter(ev => (ev.attendees || []).some(a => a.email === p.email));
    if (!mine.length) return;
    const subject = mine.length === 1 ? 'دعوة: ' + mine[0].title + ' — ' + whenText(mine[0]).day : 'دعوة من ' + from + ': ' + arNum(mine.length) + ' مواعيد';
    try {
      MailApp.sendEmail({ to: p.email, subject: subject, htmlBody: inviteHtml(p, mine, from, note), body: inviteText(p, mine, from, note), name: from + ' · مخطط الأسبوع', replyTo: email });
      sent.push(p.email);
    } catch (err) { failed.push(p.email + ': ' + err.message); }
  });
  log(email, 'invite', ids.length + ' events', sent.join(', '));
  return { ok: true, sent: sent, failed: failed, left: MailApp.getRemainingDailyQuota() };
}

function inviteText(p, events, from, note) {
  return ['أهلاً ' + (p.name || '') + '،', '', from + ' بيدعوك على:', note ? '\n' + note + '\n' : '']
    .concat(events.map(ev => { const w = whenText(ev); return '• ' + ev.title + ' — ' + w.day + '، ' + w.time + (ev.room ? '، ' + ev.room : '') + '\n  هحضر: ' + rsvpLink(ev.id, p.email, 'accepted') + '\n  مش هقدر: ' + rsvpLink(ev.id, p.email, 'declined'); }))
    .join('\n');
}

function inviteHtml(p, events, from, note) {
  const btn = (href, label, bg, fg, border) =>
    '<a href="' + h(href) + '" style="display:inline-block;padding:11px 20px;margin:4px 0 4px 8px;border-radius:10px;background:' + bg + ';color:' + fg + ';border:1.5px solid ' + border + ';font-weight:bold;font-size:15px;text-decoration:none;font-family:Tahoma,Arial,sans-serif">' + label + '</a>';
  const cards = events.map(ev => {
    const w = whenText(ev), c = TYPE_COLOR[ev.type] || '#172033';
    const rows = [['📅', w.day], ['🕘', w.time], ev.room ? ['📍', ev.room] : null, ev.details ? ['📝', ev.details] : null].filter(Boolean)
      .map(r => '<tr><td style="padding:3px 0 3px 10px;width:22px;font-size:15px;vertical-align:top">' + r[0] + '</td><td style="padding:3px 0;font-size:15px;color:#3b4559">' + h(r[1]) + '</td></tr>').join('');
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;background:#ffffff;border-radius:14px;border:1px solid #e2e6ee;border-right:5px solid ' + c + '">' +
      '<tr><td style="padding:18px 20px 6px"><span style="display:inline-block;font-size:12px;color:' + c + ';background:' + c + '1a;border-radius:999px;padding:2px 10px;font-weight:bold">' + h(TYPE_AR[ev.type] || '') + '</span>' +
      '<div style="font-size:20px;font-weight:bold;color:#172033;margin:8px 0 6px;line-height:1.4">' + h(ev.title) + '</div>' +
      '<table role="presentation" cellpadding="0" cellspacing="0">' + rows + '</table></td></tr>' +
      '<tr><td style="padding:10px 20px 6px">' +
        btn(rsvpLink(ev.id, p.email, 'accepted'), '✓ هحضر', '#15803d', '#ffffff', '#15803d') +
        btn(rsvpLink(ev.id, p.email, 'tentative'), 'يمكن', '#ffffff', '#b45309', '#f2c48d') +
        btn(rsvpLink(ev.id, p.email, 'declined'), '✕ مش هقدر', '#ffffff', '#c2353a', '#f1b3b5') +
      '</td></tr>' +
      '<tr><td style="padding:0 20px 16px"><a href="' + h(gcalLink(ev)) + '" style="font-size:13px;color:#0f766e;text-decoration:none">+ ضيفه لتقويم جوجل</a></td></tr></table>';
  }).join('');
  return '<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;background:#f4f6fa">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6fa;direction:rtl"><tr><td align="center" style="padding:24px 12px">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;font-family:Tahoma,Arial,sans-serif;text-align:right;direction:rtl">' +
    '<tr><td style="background:#172033;border-radius:16px 16px 0 0;padding:22px 24px">' +
      '<div style="font-size:13px;color:#a9b4c8">مخطط الأسبوع</div>' +
      '<div style="font-size:22px;color:#ffffff;font-weight:bold;margin-top:4px">' + h(from) + ' بيدعوك' + (events.length > 1 ? ' على ' + arNum(events.length) + ' مواعيد' : '') + '</div></td></tr>' +
    '<tr><td style="background:#eef1f6;padding:20px 16px 4px;border-radius:0 0 16px 16px">' +
      '<p style="margin:0 4px 14px;font-size:15px;color:#3b4559">أهلاً' + (p.name ? ' ' + h(p.name) : '') + '، دوس على ردّك تحت كل ميعاد، وهيوصل لـ ' + h(from) + ' على طول.</p>' +
      (note ? '<div style="margin:0 4px 16px;padding:12px 14px;background:#ffffff;border-radius:10px;font-size:15px;color:#172033;line-height:1.7">' + h(note).replace(/\n/g, '<br>') + '</div>' : '') +
      cards +
      '<p style="margin:6px 4px 16px;font-size:12px;color:#69748a;line-height:1.7">تقدر تغيّر ردّك في أي وقت من نفس الزراير. ولو عندك سؤال، رد على الإيميل ده وهيوصل لـ ' + h(from) + '.</p>' +
    '</td></tr></table></td></tr></table></body></html>';
}

/** The page a reply button opens. The reply itself is recorded by saveRsvp(), called from the page. */
function rsvpPage(q) {
  const t = HtmlService.createTemplate(RSVP_HTML);
  const ok = q.e && q.p && q.t === sign(q.e, String(q.p).toLowerCase()) && REPLY[q.rsvp];
  let ev = null;
  if (ok) ev = readTab('Events').rows.find(r => r.id === q.e && !r.deleted) || null;
  t.data = JSON.stringify({ ok: !!(ok && ev), e: q.e, p: q.p, t: q.t, status: q.rsvp,
    title: ev ? ev.title : '', when: ev ? whenText(ev) : null, room: ev ? ev.room : '', from: ev ? ((readTab('Members').rows.find(r => r.email === ev.owner) || {}).name || ev.owner) : '',
    links: ok ? { accepted: oldRsvpLink(q.e, String(q.p).toLowerCase(), 'accepted'), tentative: oldRsvpLink(q.e, String(q.p).toLowerCase(), 'tentative'), declined: oldRsvpLink(q.e, String(q.p).toLowerCase(), 'declined') } : {},
    gcal: ev ? gcalLink(ev) : '', app: APP_URL });
  return t.evaluate().setTitle('ردّك على الدعوة').addMetaTag('viewport', 'width=device-width, initial-scale=1').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** The 'rsvp' action used by rsvp.html: no sign-in, the signed link is the proof. Saves `status` if given. */
function rsvpApi(q) {
  const id = String(q.e || ''), email = String(q.p || '').trim().toLowerCase();
  if (!id || !email || q.t !== sign(id, email)) return { ok: false, error: 'bad_link' };
  if (q.status) {
    if (!REPLY[q.status]) return { ok: false, error: 'bad_link' };
    try { saveRsvp(id, email, q.t, q.status); } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  }
  const ev = readTab('Events').rows.find(r => r.id === id && !r.deleted);
  if (!ev) return { ok: false, error: 'الميعاد ده اتلغى أو اتمسح' };
  const me = (ev.attendees || []).find(a => a.email === email);
  if (!me) return { ok: false, error: 'انت مش على قايمة المدعوين للميعاد ده' };
  return { ok: true, title: ev.title, when: whenText(ev), room: ev.room || '', status: me.status || 'needsAction', name: me.name || '',
    from: (readTab('Members').rows.find(r => r.email === ev.owner) || {}).name || ev.owner, gcal: gcalLink(ev) };
}

function saveRsvp(id, email, token, status) {
  email = String(email || '').toLowerCase();
  if (token !== sign(id, email) || !REPLY[status]) throw new Error('اللينك ده مش صالح');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const cur = readTab('Events');
    const ev = cur.rows.find(r => r.id === id && !r.deleted);
    if (!ev) throw new Error('الميعاد ده اتلغى أو اتمسح');
    const list = ev.attendees || [];
    const i = list.findIndex(a => a.email === email);
    if (i < 0) throw new Error('انت مش على قايمة المدعوين للميعاد ده');
    if (list[i].status === status) return { same: true };
    list[i].status = status;
    const now = Date.now();
    const row = Object.assign({}, ev, { attendees: list, updatedAt: now, updatedBy: email });
    row.who = list.map(a => (a.name ? a.name + ' <' + a.email + '>' : a.email) + statusMark(a.status)).join(', ');
    writeRows('Events', [row], now, cur);
    log(email, 'rsvp', id, status + ' · ' + ev.title);
    return { same: false };
  } finally { lock.releaseLock(); }
}

const RSVP_HTML = `<!doctype html><html lang="ar" dir="rtl"><head><base target="_top"><meta charset="utf-8">
<style>
body{margin:0;background:#f4f6fa;font-family:Tahoma,Arial,sans-serif;color:#172033;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box}
.card{background:#fff;border-radius:18px;max-width:440px;width:100%;box-shadow:0 10px 30px -10px rgba(16,24,40,.25);overflow:hidden}
.top{background:#172033;color:#fff;padding:22px 24px}.top small{color:#a9b4c8}
.top h1{margin:6px 0 0;font-size:21px;line-height:1.4}
.body{padding:20px 24px 24px}
.state{font-size:18px;font-weight:bold;margin:0 0 12px;display:flex;gap:10px;align-items:center}
.dot{width:12px;height:12px;border-radius:99px;background:#94a3b8;flex:none}
.accepted .dot{background:#15803d}.tentative .dot{background:#d97706}.declined .dot{background:#c2353a}
.row{color:#3b4559;margin:4px 0;font-size:15px}
.btns{display:flex;gap:8px;flex-wrap:wrap;margin-top:18px}
.btns a{flex:1;text-align:center;padding:11px 8px;border-radius:10px;text-decoration:none;font-weight:bold;border:1.5px solid #e2e6ee;color:#3b4559;font-size:14px}
.btns a.on{background:#172033;color:#fff;border-color:#172033}
.links{margin-top:16px;font-size:13px;display:flex;gap:16px}.links a{color:#0f766e;text-decoration:none}
.err{color:#c2353a}
</style></head><body><div class="card" id="c"></div>
<script>
var D = <?!= data ?>;
var L = {accepted:'هحضر',tentative:'يمكن',declined:'مش هقدر'};
var MSG = {accepted:'تمام، سجّلنا إنك هتحضر',tentative:'سجّلنا إنك يمكن تحضر',declined:'سجّلنا إنك مش هتقدر تحضر'};
function esc(s){return String(s||'').replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function draw(state, msg){
  var c=document.getElementById('c');
  if(!D.ok){c.innerHTML='<div class="top"><small>مخطط الأسبوع</small><h1>اللينك ده مش شغال</h1></div><div class="body"><p class="row">ممكن يكون الميعاد اتلغى، أو اللينك ناقص. اطلب من اللي دعاك يبعتلك الدعوة تاني.</p></div>';return}
  c.innerHTML='<div class="top"><small>دعوة من '+esc(D.from)+'</small><h1>'+esc(D.title)+'</h1></div><div class="body '+state+'">'+
   '<p class="state"><span class="dot"></span><span>'+msg+'</span></p>'+
   '<p class="row">📅 '+esc(D.when.day)+'</p><p class="row">🕘 '+esc(D.when.time)+'</p>'+(D.room?'<p class="row">📍 '+esc(D.room)+'</p>':'')+
   '<div class="btns">'+['accepted','tentative','declined'].map(function(k){return '<a class="'+(k===state?'on':'')+'" href="'+D.links[k]+'">'+L[k]+'</a>'}).join('')+'</div>'+
   '<div class="links"><a href="'+D.gcal+'">+ ضيفه لتقويم جوجل</a><a href="'+D.app+'">افتح المخطط</a></div></div>';
}
if(!D.ok) draw('', '');
else {
  draw('', 'بنسجّل ردّك…');
  google.script.run.withSuccessHandler(function(){ draw(D.status, MSG[D.status]); })
    .withFailureHandler(function(e){ draw('', '<span class="err">'+esc(e.message||e)+'</span>'); })
    .saveRsvp(D.e, D.p, D.t, D.status);
}
</script></body></html>`;
