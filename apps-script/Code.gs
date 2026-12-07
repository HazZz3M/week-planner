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
 * Script Properties (Project Settings ▸ Script properties):
 *   ACCESS_CODE      the code people type once when they sign in. Without it nobody can read or write.
 *   ALLOWED_DOMAINS  optional, e.g. "athareg.com,gmail.com" — limits which e-mails can sign in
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
  Events:   ['id', 'title', 'details', 'room', 'count', 'date', 'start', 'end', 'type', 'owner', 'attendees', 'who', 'gcalId', 'gcalOwner', 'createdAt', 'updatedAt', 'updatedBy', 'deleted', 'serverAt'],
  Members:  ['email', 'name', 'role', 'color', 'createdAt', 'lastSeen', 'updatedAt', 'serverAt'],
  Contacts: ['email', 'name', 'invitedCount', 'lastInvitedAt', 'addedBy', 'updatedAt', 'serverAt'],
  Groups:   ['id', 'name', 'emails', 'owner', 'updatedAt', 'deleted', 'serverAt'],
  Log:      ['at', 'email', 'action', 'ref', 'detail'],
};
const KEYS = { Events: 'id', Members: 'email', Contacts: 'email', Groups: 'id' };
const JSON_COLS = { attendees: 1, emails: 1 };
const NUM_COLS = { invitedCount: 1, createdAt: 1, updatedAt: 1, lastInvitedAt: 1, lastSeen: 1, serverAt: 1 };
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

function doGet() {
  return out({ ok: true, app: 'week-planner', serverTime: Date.now() });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'bad_request' }); }
  const email = String(req.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return out({ ok: false, error: 'bad_email' });
  if (!allowed(email)) return out({ ok: false, error: 'not_allowed' });
  const code = PropertiesService.getScriptProperties().getProperty('ACCESS_CODE') || '';
  if (!code || String(req.code || '').trim() !== code) return out({ ok: false, error: 'bad_code' });

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    ensureSetup();
    switch (req.action) {
      case 'hello':    return out(hello(email, req));
      case 'pull':     return out(pull(email, +req.since || 0));
      case 'push':     return out(push(email, req));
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

function ensureSetup() {
  const p = PropertiesService.getScriptProperties();
  if (p.getProperty('SETUP_V') === '1') return;
  setup();
  p.setProperty('SETUP_V', '1');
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
    : { email: email, name: name || email.split('@')[0], role: members.rows.length ? 'member' : 'admin', color: '', createdAt: now, lastSeen: now };
  row.updatedAt = now;
  writeRows('Members', [row], now);
  if (!mine) log(email, 'join', email, row.name);
  return Object.assign({ ok: true, me: clean('Members', row) }, pull(email, 0));
}

/** Everything that changed on the server after `since` (server clock). */
function pull(email, since) {
  const res = { ok: true, serverTime: Date.now() };
  ['Events', 'Members', 'Contacts', 'Groups'].forEach(t => {
    res[t.toLowerCase()] = readTab(t).rows.filter(r => !since || (+r.serverAt || 0) > since).map(r => clean(t, r));
  });
  return res;
}

/**
 * Upsert batches. Last write wins on `updatedAt` (client clock);
 * when the server copy is newer it is sent back so the client can adopt it.
 */
function push(email, req) {
  const now = Date.now();
  const res = { ok: true, serverTime: now, accepted: {}, newer: {} };
  [['Events', req.events], ['Contacts', req.contacts], ['Groups', req.groups], ['Members', req.members]].forEach(([tab, list]) => {
    if (!Array.isArray(list) || !list.length) return;
    const key = KEYS[tab];
    const cur = readTab(tab);
    const byKey = {};
    cur.rows.forEach(r => { byKey[r[key]] = r; });
    const write = [], newer = [], ok = [];
    list.forEach(item => {
      if (!item || !item[key]) return;
      if (tab === 'Members' && String(item.email).toLowerCase() !== email) return; // you can only edit yourself
      const old = byKey[item[key]];
      if (old && (+old.updatedAt || 0) > (+item.updatedAt || 0)) { newer.push(clean(tab, old)); return; }
      const row = Object.assign({}, old || {}, item);
      if (tab === 'Events') {
        if (!old) row.createdAt = row.createdAt || now;
        row.owner = (old && old.owner) || row.owner || email;
        row.updatedBy = email;
        row.who = (row.attendees || []).map(a => (a.name ? a.name + ' <' + a.email + '>' : a.email) + statusMark(a.status)).join(', ');
      }
      write.push(row); ok.push(item[key]);
      byKey[item[key]] = row;
    });
    writeRows(tab, write, now, cur);
    res.accepted[tab.toLowerCase()] = ok;
    res.newer[tab.toLowerCase()] = newer;
    if (tab === 'Events' && write.length) log(email, 'events', write.length + '', write.map(r => (r.deleted ? '✕ ' : '') + r.title).slice(0, 5).join(' | '));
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
