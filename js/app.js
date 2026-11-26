import {
  $, esc, ar, fmt, fmtP, hm, parseHM, dur, dayName, dateLabel, monthLabel, rangeLabel, addDays, weekStart, todayISO,
  isoRange, dow, fromISO, utcToZoned, validTz, TYPES, parsePeople, personLabel, roomKey, download, DAY_NAMES, uid,
} from "./util.js";
import { store, findClashes, isDirty, normalize } from "./store.js";
import { VIEWS, RENDER } from "./views.js";
import { buildICS, parseICS, googleUrl, outlookUrl } from "./ics.js";
import * as gcal from "./gcal.js";

store.load();
const S = () => store.settings;
const board = $("board");

const ui = {
  view: "timeline",
  focus: todayISO(),
  q: "",
  types: new Set(Object.keys(TYPES)),
  room: "",
  sel: null,
};

/* ---------------- toast ---------------- */
function toast(msg, ms = 3000) { const t = $("toast"); t.textContent = msg; clearTimeout(toast.t); toast.t = setTimeout(() => t.textContent = "", ms); }

/* ---------------- hash routing: #view/2026-11-28 ---------------- */
function readHash() {
  const [v, d] = location.hash.slice(1).split("/");
  if (VIEWS.some(x => x.id === v)) ui.view = v;
  if (/^\d{4}-\d{2}-\d{2}$/.test(d || "")) ui.focus = d;
  return !!v;
}
function writeHash() { const h = `#${ui.view}/${ui.focus}`; if (location.hash !== h) history.replaceState(null, "", h); }
addEventListener("hashchange", () => { readHash(); render(); });

/* ---------------- derived data ---------------- */
function weekDays() { return isoRange(weekStart(ui.focus, S().weekStartDow), 7); }
function visibleDays(all = store.events) {
  const wd = weekDays();
  return wd.filter(d => S().workDays.includes(dow(d)) || all.some(e => e.date === d));
}
function matches(e) {
  if (!ui.types.has(e.type)) return false;
  if (ui.room && roomKey(e.room) !== ui.room) return false;
  if (!ui.q) return true;
  const q = ui.q.toLowerCase();
  return [e.title, e.details, e.room, ...e.attendees.flatMap(a => [a.email, a.name])].some(x => String(x || "").toLowerCase().includes(q));
}

/* ---------------- render ---------------- */
const tabs = $("views");
tabs.innerHTML = VIEWS.map((v, i) => `<button role="tab" data-view="${v.id}" title="${esc(v.hint)} (${i + 1})">${v.name}</button>`).join("");
tabs.addEventListener("click", e => { const b = e.target.closest("[data-view]"); if (b) setView(b.dataset.view); });
function setView(v) { ui.view = v; render(); }

$("typeFilter").innerHTML = Object.entries(TYPES).map(([k, n]) => `<button type="button" class="tchip ${k}" data-type="${k}" aria-pressed="true">${n}</button>`).join("");
$("typeFilter").addEventListener("click", e => {
  const b = e.target.closest("[data-type]"); if (!b) return;
  const k = b.dataset.type;
  ui.types.has(k) ? ui.types.delete(k) : ui.types.add(k);
  if (!ui.types.size) Object.keys(TYPES).forEach(t => ui.types.add(t));
  render();
});
$("q").addEventListener("input", e => { ui.q = e.target.value.trim(); render(); });
$("roomFilter").addEventListener("change", e => { ui.room = e.target.value; render(); });

function titleFor(days) {
  if (ui.view === "day") return [`${dayName(ui.focus)} ${dateLabel(ui.focus)}`, ""];
  if (ui.view === "month") return [monthLabel(ui.focus), ""];
  const wd = weekDays();
  const isThis = wd.includes(todayISO()), isNext = wd.includes(addDays(todayISO(), 7));
  return [(isThis ? "الأسبوع ده" : isNext ? "الأسبوع الجاي" : "الأسبوع") + ": " + rangeLabel(days[0], days[days.length - 1]), ""];
}

function render() {
  const s = S();
  const all = store.events;
  const clashes = findClashes(all);
  const events = all.filter(matches);
  const days = visibleDays(all);
  const ctx = { s, events, all, clashes, days, weekDays: weekDays(), focus: ui.focus, sel: ui.sel, now: utcToZoned(new Date(), s.tz) };

  const [t] = titleFor(days);
  $("title").textContent = t;
  $("subtitle").textContent = VIEWS.find(v => v.id === ui.view).hint + ". أي تعارض في الوقت أو القاعة أو لنفس الشخص هيبان بالأحمر.";
  document.title = t + " · مخطط الأسبوع";
  tabs.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-selected", b.dataset.view === ui.view));
  $("typeFilter").querySelectorAll("[data-type]").forEach(b => b.setAttribute("aria-pressed", ui.types.has(b.dataset.type)));

  const rooms = new Map(); all.forEach(e => e.room && rooms.set(roomKey(e.room), e.room));
  $("roomFilter").innerHTML = `<option value="">كل القاعات</option>` + [...rooms].map(([k, r]) => `<option value="${esc(k)}"${k === ui.room ? " selected" : ""}>${esc(r)}</option>`).join("");
  $("rooms").innerHTML = [...rooms.values()].map(r => `<option value="${esc(r)}">`).join("");
  $("contacts").innerHTML = s.contacts.map(c => `<option value="${esc(c.name ? `${c.name} <${c.email}>` : c.email)}">`).join("");

  board.innerHTML = RENDER[ui.view](ctx);

  // summary + notes describe the visible period (week, or the focused day / month)
  const inPeriod = ui.view === "day" ? [ui.focus] : ui.view === "month" ? null : days;
  const pe = events.filter(e => inPeriod ? inPeriod.includes(e.date) : e.date.slice(0, 7) === ui.focus.slice(0, 7));
  const hrs = pe.filter(e => e.start != null).reduce((a, e) => a + e.end - e.start, 0);
  const cl = clashes.list.filter(c => pe.includes(c.x) || pe.includes(c.y));
  const invitees = new Set(pe.flatMap(e => e.attendees.map(a => a.email)));
  const pending = pe.reduce((n, e) => n + e.attendees.filter(a => (a.status || "needsAction") === "needsAction").length, 0);
  const rms = new Set(pe.map(e => roomKey(e.room)).filter(Boolean));
  $("sum").innerHTML = [
    [dur(0, hrs) || ar(0), "ساعات محددة"], [ar(pe.length), "ميعاد"], [ar(cl.length), "تعارض"],
    [ar(pe.reduce((a, e) => a + (+e.count || 0), 0)), "إجمالي المشاركين"], [ar(rms.size), "قاعات"],
    [ar(invitees.size), "مدعوين"], [ar(pending), "دعوة مستنية رد"],
  ].map(([b, l]) => `<div><b>${b}</b>${l}</div>`).join("");

  const notes = cl.map(c => {
    const why = [c.sameRoom && `في نفس القاعة (${esc(c.x.room)})`, c.people.length && `و${ar(c.people.length)} ${c.people.length > 1 ? "أشخاص مدعوين للاتنين" : "شخص مدعو للاتنين"}`].filter(Boolean).join(" ");
    return `<div class="note"><b>${dayName(c.date)} ${dateLabel(c.date)}:</b> «${esc(c.x.title)}» و«${esc(c.y.title)}» متداخلين من ${fmt(Math.max(c.x.start, c.y.start))} لـ ${fmtP(Math.min(c.x.end, c.y.end))} ${why}</div>`;
  });
  const openByDay = {};
  pe.filter(e => e.start == null).forEach(e => (openByDay[e.date] = openByDay[e.date] || []).push(e));
  Object.entries(openByDay).sort().forEach(([d, o]) => notes.push(`<div class="note warn"><b>${dayName(d)}:</b> ${o.map(e => "«" + esc(e.title) + "»").join(" و")} ${o.length > 1 ? "محتاجين" : "محتاج"} ميعاد محدد</div>`));
  $("notes").innerHTML = notes.join("") || `<div class="note ok">مفيش تعارضات في الفترة دي.</div>`;

  $("undo").disabled = !store.past.length; $("redo").disabled = !store.future.length;
  renderGoogle();
  writeHash();
}
store.on(() => { if (!drag) render(); });

/* ---------------- navigation ---------------- */
function shift(n) {
  if (ui.view === "day") ui.focus = addDays(ui.focus, n);
  else if (ui.view === "month") { const d = fromISO(ui.focus); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); ui.focus = d.toISOString().slice(0, 10); }
  else ui.focus = addDays(ui.focus, 7 * n);
  render();
}
$("prev").onclick = () => shift(-1);
$("next").onclick = () => shift(1);
$("today").onclick = () => { ui.focus = todayISO(); render(); };

/* ---------------- drag & drop (shared by timeline + columns + day) ---------------- */
let drag = null;
const snapH = h => { const q = S().snapMinutes / 60; return Math.round(h / q) * q; };
function hourAt(track, x, y) {
  const r = track.getBoundingClientRect(), { startHour: a, endHour: b } = S();
  return track.dataset.axis === "h" ? a + (r.right - x) / r.width * (b - a) : a + (y - r.top) / r.height * (b - a);
}
let tipEl = null;
function tip(x, y, text) {
  if (!tipEl) { tipEl = document.createElement("div"); tipEl.className = "tip"; document.body.appendChild(tipEl); }
  tipEl.textContent = text; tipEl.style.left = (x + 14) + "px"; tipEl.style.top = (y - 34) + "px";
}
const clearOver = () => board.querySelectorAll(".track.over").forEach(t => t.classList.remove("over"));

board.addEventListener("pointerdown", p => {
  const b = p.target.closest(".track .ev, .chip"); if (!b || p.button > 0) return;
  const e = store.get(b.dataset.id); if (!e) return;
  const track = b.closest(".track");
  drag = { e, b, track, axis: track?.dataset.axis, x0: p.clientX, y0: p.clientY, moved: false, rz: !!p.target.dataset.rz, chip: b.classList.contains("chip"), pid: p.pointerId };
  try { b.setPointerCapture(p.pointerId); } catch { /* ignore */ }
});
addEventListener("pointermove", p => {
  const D = drag; if (!D || p.pointerId !== D.pid) return;
  const dx = p.clientX - D.x0, dy = p.clientY - D.y0;
  if (!D.moved && Math.hypot(dx, dy) < 6) return;
  p.preventDefault();
  const { startHour: A, endHour: B } = S(), span = B - A, q = S().snapMinutes / 60;
  if (!D.moved) {
    D.moved = true; D.b.classList.add("drag");
    if (D.chip) { D.g = document.createElement("div"); D.g.className = "ghost " + D.e.type; D.g.textContent = D.e.title; document.body.appendChild(D.g); }
  }
  clearOver();
  const under = document.elementFromPoint(p.clientX, p.clientY)?.closest(".track");
  if (D.chip) {
    D.g.style.left = (p.clientX - 40) + "px"; D.g.style.top = (p.clientY - 20) + "px";
    if (under) {
      under.classList.add("over");
      const len = D.e.start != null ? Math.min(D.e.end - D.e.start, span) : 2;
      const a = Math.max(A, Math.min(B - len, snapH(hourAt(under, p.clientX, p.clientY) - len / 2)));
      Object.assign(D, { na: a, nb: a + len, nd: under.dataset.date });
      tip(p.clientX, p.clientY, `${dayName(D.nd)} ${fmt(a)} – ${fmtP(a + len)}`);
    } else { D.nd = null; tipEl && (tipEl.textContent = "سيبه على الجدول"); }
    return;
  }
  const r = D.track.getBoundingClientRect();
  const dh = D.axis === "h" ? -dx / r.width * span : dy / r.height * span;
  let a = D.e.start, b = D.e.end, d = D.e.date;
  if (D.rz) b = Math.max(a + q, Math.min(B, snapH(D.e.end + dh)));
  else {
    const len = b - a; a = Math.max(A, Math.min(B - len, snapH(D.e.start + dh))); b = a + len;
    if (under && under.dataset.axis === D.axis) d = under.dataset.date;
  }
  Object.assign(D, { na: a, nb: b, nd: d });
  if (under && d !== D.e.date) under.classList.add("over");
  const p1 = (Math.max(a, A) - A) / span * 100, p2 = (Math.min(b, B) - A) / span * 100, st = D.b.style;
  if (D.axis === "h") { st.right = p1 + "%"; st.width = `calc(${p2 - p1}% - 3px)`; }
  else { st.top = p1 + "%"; st.height = `calc(${p2 - p1}% - 2px)`; }
  if (!D.rz) {
    const tgt = board.querySelector(`.track[data-axis="${D.axis}"][data-date="${d}"]`).getBoundingClientRect();
    st.transform = D.axis === "h" ? `translateY(${tgt.top - r.top}px)` : `translateX(${tgt.left - r.left}px)`;
  }
  tip(p.clientX, p.clientY, `${dayName(d)} ${fmt(a)} – ${fmtP(b)} · ${dur(a, b)}`);
}, { passive: false });
function endDrag(p) {
  const D = drag; if (!D || p.pointerId !== D.pid) return;
  drag = null; clearOver(); D.g?.remove(); tipEl?.remove(); tipEl = null;
  if (!D.moved) { openEditor(D.e.id); return; }
  if (p.type === "pointercancel" || D.nd == null || (D.na === D.e.start && D.nb === D.e.end && D.nd === D.e.date)) { render(); return; }
  store.update(D.e.id, { start: D.na, end: D.nb, date: D.nd });
  toast(`${dayName(D.nd)} ${fmt(D.na)} – ${fmtP(D.nb)} · تقدر تدوس تراجع`);
  autoPush(store.get(D.e.id));
}
addEventListener("pointerup", endDrag);
addEventListener("pointercancel", endDrag);

/* ---------------- clicks inside the board ---------------- */
board.addEventListener("click", ev => {
  const t = ev.target;
  if (t.closest(".track .ev, .chip")) return; // pointer handlers own these
  const o = t.closest("[data-open]"); if (o) return openEditor(o.dataset.open);
  const n = t.closest("[data-new-date]");
  if (n) { const h = n.dataset.newH != null ? +n.dataset.newH : 9; return openEditor(null, { date: n.dataset.newDate, start: h, end: h + 1 }); }
  const g = t.closest("[data-goto]"); if (g) { ui.focus = g.dataset.goto; return setView("day"); }
  const tr = t.closest(".track");
  if (tr) {
    const q = S().snapMinutes / 60;
    const h = Math.max(S().startHour, Math.min(S().endHour - 1, Math.floor(hourAt(tr, ev.clientX, ev.clientY) / q) * q));
    openEditor(null, { date: tr.dataset.date, start: h, end: h + 1 });
  }
});
board.addEventListener("keydown", k => {
  if (k.key !== "Enter" && k.key !== " ") return;
  const b = k.target.closest("[data-id],[data-open]"); if (!b) return;
  k.preventDefault(); openEditor(b.dataset.id || b.dataset.open);
});

/* ---------------- editor ---------------- */
const ed = $("ed");
let edId = null, att = [];
$("fType").innerHTML = Object.entries(TYPES).map(([k, n]) => `<option value="${k}">${n}</option>`).join("");
const syncNo = () => { $("fS").disabled = $("fE").disabled = $("fNo").checked; };
$("fNo").onchange = syncNo;

function renderAtt(fb = {}) {
  $("attBox").querySelectorAll(".att").forEach(n => n.remove());
  const frag = att.map((a, i) => `<span class="att ${fb[a.email] || ""}" title="${esc(a.email)}${a.status ? " · " + a.status : ""}"><span class="rsvp ${esc(a.status || "needsAction")}" style="border:0;background:transparent;padding:0">${esc(a.name ? `${a.name} ‹${a.email}›` : a.email)}</span><button type="button" class="x" data-rm="${i}" aria-label="شيل">×</button></span>`).join("");
  $("fAtt").insertAdjacentHTML("beforebegin", frag);
}
function addPeople(text) {
  const ppl = parsePeople(text);
  ppl.forEach(p => {
    if (att.some(a => a.email === p.email)) return;
    const known = S().contacts.find(c => c.email === p.email);
    att.push({ email: p.email, name: p.name || known?.name || "", status: "needsAction" });
  });
  renderAtt();
  return ppl.length;
}
$("fAtt").addEventListener("keydown", k => {
  if ((k.key === "Enter" || k.key === "," || k.key === "،") && $("fAtt").value.trim()) {
    k.preventDefault();
    if (addPeople($("fAtt").value)) $("fAtt").value = ""; else $("err").textContent = "الإيميل ده مش مظبوط";
  } else if (k.key === "Backspace" && !$("fAtt").value && att.length) { att.pop(); renderAtt(); }
});
$("fAtt").addEventListener("input", () => {
  const v = $("fAtt").value;
  if (/[,;\n،]/.test(v) || (v.includes(">") && parsePeople(v).length)) { if (addPeople(v)) $("fAtt").value = ""; }
  $("err").textContent = "";
});
$("fAtt").addEventListener("blur", () => { if ($("fAtt").value.trim() && addPeople($("fAtt").value)) $("fAtt").value = ""; });
$("attBox").addEventListener("click", e => {
  const x = e.target.closest("[data-rm]"); if (x) { att.splice(+x.dataset.rm, 1); renderAtt(); return; }
  if (e.target === $("attBox")) $("fAtt").focus();
});

function openEditor(id, preset = {}) {
  const e = id ? store.get(id) : null;
  edId = e ? e.id : null; ui.sel = edId;
  const v = e || {
    title: "", details: "", room: "", count: null, date: preset.date || ui.focus, type: "training",
    start: preset.start === undefined ? 9 : preset.start, end: preset.end ?? ((preset.start ?? 9) + 1), attendees: [],
  };
  $("edT").textContent = e ? "تعديل ميعاد" : "ميعاد جديد";
  $("fTitle").value = v.title; $("fSub").value = v.details; $("fRoom").value = v.room;
  $("fN").value = v.count ?? ""; $("fDate").value = v.date; $("fType").value = v.type;
  $("fNo").checked = v.start == null;
  $("fS").value = hm(v.start ?? 9); $("fE").value = hm(v.end ?? 10);
  $("fRep").value = "0"; $("repWrap").hidden = !!e;
  att = v.attendees.map(a => ({ ...a })); $("fAtt").value = ""; renderAtt(); $("fbOut").textContent = "";
  $("delete").hidden = $("dup").hidden = !e;
  $("gDelWrap").hidden = !e?.gcalId; $("gDel").checked = false;
  $("syncHint").textContent = e?.gcalId ? (isDirty(e) ? "الميعاد ده على تقويم جوجل، واتعدل من آخر مزامنة." : "الميعاد ده متزامن مع تقويم جوجل.") : S().clientId ? "" : "عشان تبعت الدعوات من جوجل مباشرة وتشوف ردود المدعوين، حط Google Client ID من الإعدادات ⚙.";
  $("err").textContent = ""; syncNo();
  if (!ed.open) ed.showModal();
  render();
  setTimeout(() => $("fTitle").focus(), 30);
}
function closeEditor() { if (ed.open) ed.close(); }
ed.addEventListener("close", () => { ui.sel = null; edId = null; render(); });
$("cancel").onclick = closeEditor;

/** Reads the form. Returns {error} or an event-shaped object (not yet stored). */
function formEvent() {
  if ($("fAtt").value.trim()) addPeople($("fAtt").value) && ($("fAtt").value = "");
  const title = $("fTitle").value.trim(), no = $("fNo").checked;
  const a = parseHM($("fS").value), b = parseHM($("fE").value), nv = $("fN").value.trim();
  if (!title) return { error: "اكتب اسم الميعاد" };
  if (!$("fDate").value) return { error: "اختار اليوم" };
  if (!no && (a == null || b == null)) return { error: "حدد وقت البداية والنهاية" };
  if (!no && b <= a) return { error: "وقت النهاية لازم يكون بعد البداية" };
  if (nv !== "" && (!(+nv >= 0) || !Number.isInteger(+nv))) return { error: "العدد لازم يكون رقم صحيح" };
  const base = edId ? store.get(edId) : { id: uid() };
  return { ...base, title, details: $("fSub").value.trim(), room: $("fRoom").value.trim(), count: nv === "" ? null : +nv, date: $("fDate").value, type: $("fType").value, start: no ? null : a, end: no ? null : b, attendees: att.map(x => ({ ...x })) };
}

function saveForm() {
  const f = formEvent();
  if (f.error) { $("err").textContent = f.error; return null; }
  store.remember(f.attendees);
  let e;
  if (edId) {
    const { id, ...patch } = f;
    e = store.update(edId, patch);
  } else {
    const rep = +$("fRep").value || 0;
    store.snap();
    e = store.add(f, { record: false });
    for (let k = 1; k < rep; k++) store.add({ ...f, id: undefined, date: addDays(f.date, 7 * k) }, { record: false });
    if (rep > 1) toast(`اتعمل ${ar(rep)} مواعيد، واحد كل أسبوع`);
    edId = e.id;
  }
  return e;
}
$("edForm").addEventListener("submit", x => {
  x.preventDefault();
  const wasOnGoogle = edId && store.get(edId)?.gcalId;
  const e = saveForm(); if (!e) return;
  closeEditor();
  if (!toast.t || !$("toast").textContent) toast("اتحفظ");
  if (wasOnGoogle) autoPush(e);
});
$("delete").onclick = async () => {
  const e = store.get(edId); if (!e) return;
  const alsoGoogle = $("gDel").checked && e.gcalId;
  closeEditor();
  store.remove(e.id);
  toast("اتمسح · تقدر تدوس تراجع");
  if (alsoGoogle) {
    try { await gcal.deleteEvent(e, S()); toast("اتمسح من هنا ومن تقويم جوجل"); }
    catch (err) { toast("اتمسح من هنا بس — جوجل: " + err.message, 6000); }
  }
};
$("dup").onclick = () => {
  const e = store.get(edId); if (!e) return;
  const c = store.add({ ...e, id: undefined, gcalId: null, syncedAt: 0, title: e.title, attendees: e.attendees.map(a => ({ ...a, status: "needsAction" })) });
  toast("اتعملت نسخة"); openEditor(c.id);
};

/* ---- invitations ---- */
const icsName = t => (t.replace(/[\\/:*?"<>|]+/g, " ").trim() || "invite") + ".ics";
$("invG").onclick = () => { const f = formEvent(); if (f.error) return ($("err").textContent = f.error); open(googleUrl(f, S()), "_blank", "noopener"); };
$("invO").onclick = () => { const f = formEvent(); if (f.error) return ($("err").textContent = f.error); open(outlookUrl(f, S()), "_blank", "noopener"); };
$("invIcs").onclick = () => {
  const f = formEvent(); if (f.error) return ($("err").textContent = f.error);
  const org = S().organizer;
  download(icsName(f.title), buildICS([f], { tz: S().tz, organizer: org, method: org && f.attendees.length ? "REQUEST" : "PUBLISH" }), "text/calendar;charset=utf-8");
  toast(org ? "نزل ملف الدعوة — ابعته كمرفق وهيظهر للمدعو فيه موافق / معتذر" : "نزل الملف. لو حطيت إيميلك في الإعدادات، الملف هيبقى دعوة فيها ردود", 6000);
};
$("invMail").onclick = () => {
  const f = formEvent(); if (f.error) return ($("err").textContent = f.error);
  if (!f.attendees.length) return ($("err").textContent = "ضيف إيميل مدعو واحد على الأقل");
  const when = `${dayName(f.date)} ${dateLabel(f.date)}` + (f.start != null ? ` من ${fmtP(f.start)} لـ ${fmtP(f.end)}` : "");
  const body = [`أهلاً،`, ``, `معزوم على: ${f.title}`, f.details && `التفاصيل: ${f.details}`, `الميعاد: ${when}`, f.room && `المكان: ${f.room}`, ``, `ضيفه لتقويمك من هنا:`, googleUrl({ ...f, attendees: [] }, S())].filter(x => x !== false && x !== "").join("\n");
  location.href = `mailto:${f.attendees.map(a => a.email).join(",")}?subject=${encodeURIComponent("دعوة: " + f.title)}&body=${encodeURIComponent(body)}`;
};
$("invApi").onclick = async () => {
  const e = saveForm(); if (!e) return;
  try {
    $("invApi").disabled = true;
    await pushOne(e, { notify: true });
    const n = e.attendees.length;
    toast(n ? `اتحفظ في تقويم جوجل واتبعتت دعوة لـ ${ar(n)} ${n > 1 ? "أشخاص" : "شخص"}` : "اتحفظ في تقويم جوجل", 5000);
    openEditor(e.id);
  } catch (err) { $("err").textContent = gErr(err); }
  finally { $("invApi").disabled = false; }
};
$("fbBtn").onclick = async () => {
  const f = formEvent(); if (f.error) return ($("err").textContent = f.error);
  if (f.start == null) return ($("err").textContent = "حدد وقت الأول عشان نشوف مين فاضي");
  if (!f.attendees.length) return ($("err").textContent = "ضيف مدعوين الأول");
  try {
    $("fbOut").textContent = "بنسأل جوجل…";
    const r = await gcal.freeBusy(f, S());
    renderAtt(r);
    const busy = f.attendees.filter(a => r[a.email] === "busy"), unk = f.attendees.filter(a => !r[a.email] || r[a.email] === "unknown");
    $("fbOut").textContent = [busy.length ? `مشغولين: ${busy.map(personLabel).join("، ")}` : "كل اللي ظاهرين لينا فاضيين", unk.length && `مش ظاهرين (تقويمهم مش متشارك معاك): ${unk.map(personLabel).join("، ")}`].filter(Boolean).join(" · ");
  } catch (err) { $("fbOut").textContent = gErr(err); }
};

/* ---------------- Google Calendar ---------------- */
const gErr = err => err.code === "NO_CLIENT" ? "محتاج Google Client ID — افتح الإعدادات ⚙" : "جوجل: " + err.message;
function renderGoogle() {
  const on = gcal.isConnected(), has = !!S().clientId;
  $("gDot").classList.toggle("on", on);
  $("gText").textContent = on ? `متوصل بتقويم جوجل (${S().calendarId || "primary"})` : has ? "تقويم جوجل جاهز — دوس وصّل" : "تقويم جوجل مش متوصل — محتاج Client ID من الإعدادات";
  $("gConnect").textContent = on ? "افصل" : "وصّل تقويم جوجل";
  $("gPush").disabled = $("gPull").disabled = !has;
  $("invApi").disabled = $("fbBtn").disabled = !has;
}
gcal.onAuth(renderGoogle);
$("gConnect").onclick = async () => {
  if (gcal.isConnected()) { gcal.disconnect(); toast("اتفصل"); return; }
  if (!S().clientId) { openSettings(); $("sCid").focus(); return; }
  try { await gcal.connect(S()); toast("اتوصل بتقويم جوجل"); } catch (err) { toast(gErr(err), 6000); }
};
async function pushOne(e, { notify }) {
  const g = await gcal.pushEvent(e, S(), notify ? S().sendUpdates : "none");
  const statuses = new Map((g.attendees || []).map(a => [a.email.toLowerCase(), a.responseStatus]));
  const now = Date.now();
  store.update(e.id, { gcalId: g.id, syncedAt: now, updatedAt: now, attendees: e.attendees.map(a => ({ ...a, status: statuses.get(a.email) || a.status })) }, { record: false, touch: false });
}
async function autoPush(e) {
  if (!e?.gcalId || !gcal.isConnected()) return;
  try { await pushOne(e, { notify: true }); toast("اتحدث على تقويم جوجل كمان"); } catch (err) { toast(gErr(err), 6000); }
}
$("gPush").onclick = async () => {
  const days = new Set(visibleDays());
  const list = store.events.filter(e => days.has(e.date) && isDirty(e));
  if (!list.length) return toast("كل مواعيد الأسبوع متزامنة");
  const invites = list.reduce((n, e) => n + e.attendees.length, 0);
  const msg = `هنبعت ${ar(list.length)} ميعاد لتقويم جوجل` + (invites && S().sendUpdates !== "none" ? ` وده هيبعت دعوات/تحديثات لـ ${ar(invites)} مدعو.` : ".") + " نكمل؟";
  if (!confirm(msg)) return;
  let ok = 0, fail = 0;
  try { if (!gcal.isConnected()) await gcal.connect(S()); } catch (err) { return toast(gErr(err), 6000); }
  for (const e of list) {
    toast(`بنبعت ${ar(ok + fail + 1)} من ${ar(list.length)}…`, 60000);
    try { await pushOne(e, { notify: true }); ok++; } catch { fail++; }
  }
  toast(`اتبعت ${ar(ok)}` + (fail ? ` · فشل ${ar(fail)}` : ""), 5000);
};
$("gPull").onclick = async () => {
  const wd = weekDays();
  try {
    if (!gcal.isConnected()) await gcal.connect(S());
    toast("بنسحب من جوجل…", 60000);
    const items = await gcal.pullRange(wd[0], addDays(wd[6], 1), S());
    let added = 0, updated = 0;
    store.snap();
    items.forEach(g => {
      const local = store.events.find(e => e.gcalId === g.gcalId) || (g.id && store.get(g.id));
      const { updated: _u, ...data } = g;
      const now = Date.now();
      if (!local) { store.add({ ...data, id: data.id || undefined, updatedAt: now, syncedAt: now }, { record: false }); added++; return; }
      const statuses = new Map(g.attendees.map(a => [a.email, a.status]));
      if (isDirty(local) && local.gcalId) {
        store.update(local.id, { attendees: local.attendees.map(a => ({ ...a, status: statuses.get(a.email) || a.status })) }, { record: false, touch: false });
      } else {
        const { id, ...rest } = data;
        store.update(local.id, { ...rest, updatedAt: now, syncedAt: now }, { record: false, touch: false });
      }
      updated++;
    });
    toast(`من جوجل: ${ar(added)} جديد · ${ar(updated)} اتحدث (ومعاه ردود المدعوين)`, 5000);
  } catch (err) { toast(gErr(err), 6000); }
};

/* ---------------- bulk invite: many people × many events in one go ---------------- */
const bd = $("bulk");
let bAtt = [], bSel = new Set();
$("bType").innerHTML += Object.entries(TYPES).map(([k, n]) => `<option value="${k}">${n} بس</option>`).join("");
const sortDT = (a, b) => a.date.localeCompare(b.date) || (a.start ?? 99) - (b.start ?? 99);
function bulkPool() {
  if ($("bMonth").checked) return store.events.filter(e => e.date.slice(0, 7) === ui.focus.slice(0, 7) && matches(e)).sort(sortDT);
  const days = new Set(ui.view === "day" ? [ui.focus] : visibleDays());
  return store.events.filter(e => days.has(e.date) && matches(e)).sort(sortDT);
}
function renderBulk() {
  $("bAttBox").querySelectorAll(".att").forEach(n => n.remove());
  $("bAtt").insertAdjacentHTML("beforebegin", bAtt.map((a, i) => `<span class="att"><span>${esc(a.name ? `${a.name} ‹${a.email}›` : a.email)}</span><button type="button" class="x" data-brm="${i}" aria-label="شيل">×</button></span>`).join(""));
  const pool = bulkPool();
  bSel = new Set([...bSel].filter(id => pool.some(e => e.id === id)));
  let html = "", last = "";
  pool.forEach(e => {
    if (e.date !== last) { html += `<h4>${dayName(e.date)} ${dateLabel(e.date)}</h4>`; last = e.date; }
    const has = bAtt.length && bAtt.every(a => e.attendees.some(x => x.email === a.email));
    html += `<label class="brow"><input type="checkbox" data-bid="${e.id}"${bSel.has(e.id) ? " checked" : ""}><span><span class="dot-k ${e.type}"></span>${esc(e.title)}${has ? ` <span class="already">· مدعوين بالفعل</span>` : ""}</span><small>${e.start == null ? "مش محدد" : fmt(e.start) + " – " + fmtP(e.end)}</small></label>`;
  });
  $("bList").innerHTML = html || `<p class="empty" style="padding:16px">مفيش مواعيد في الفترة دي${ui.q || ui.room || ui.types.size < 4 ? " (فيه فلتر شغال)" : ""}.</p>`;
  const n = bSel.size, p = bAtt.length;
  $("bCount").textContent = `· ${ar(n)} من ${ar(pool.length)}`;
  const way = bd.querySelector("[name=bWay]:checked").value;
  $("bGo").textContent = { google: `ابعت ${ar(n * p)} دعوة من جوجل`, ics: "نزّل ملف الدعوة", mail: "افتح الإيميل", add: "ضيفهم" }[way];
  $("bGo").disabled = !n || !p;
}
function bAdd(text) {
  const ppl = parsePeople(text);
  ppl.forEach(p => { if (!bAtt.some(a => a.email === p.email)) bAtt.push({ email: p.email, name: p.name || S().contacts.find(c => c.email === p.email)?.name || "" }); });
  if (ppl.length) { $("bAtt").value = ""; $("bErr").textContent = ""; renderBulk(); }
  return ppl.length;
}
function openBulk() {
  bAtt = []; $("bMonth").checked = ui.view === "month"; $("bType").value = "";
  bSel = new Set(bulkPool().map(e => e.id));
  $("bErr").textContent = ""; $("bAtt").value = "";
  renderBulk(); bd.showModal(); setTimeout(() => $("bAtt").focus(), 30);
}
$("bulkBtn").onclick = openBulk;
$("bCancel").onclick = () => bd.close();
$("bAtt").addEventListener("keydown", k => {
  if ((k.key === "Enter" || k.key === "," || k.key === "،") && $("bAtt").value.trim()) { k.preventDefault(); if (!bAdd($("bAtt").value)) $("bErr").textContent = "الإيميل ده مش مظبوط"; }
  else if (k.key === "Backspace" && !$("bAtt").value && bAtt.length) { bAtt.pop(); renderBulk(); }
});
$("bAtt").addEventListener("input", () => { const v = $("bAtt").value; if (/[,;\n،]/.test(v) || (v.includes(">") && parsePeople(v).length)) bAdd(v); });
$("bAtt").addEventListener("blur", () => { if ($("bAtt").value.trim()) bAdd($("bAtt").value); });
$("bAttBox").addEventListener("click", e => { const x = e.target.closest("[data-brm]"); if (x) { bAtt.splice(+x.dataset.brm, 1); renderBulk(); } else if (e.target === $("bAttBox")) $("bAtt").focus(); });
$("bList").addEventListener("change", e => { const c = e.target.closest("[data-bid]"); if (!c) return; c.checked ? bSel.add(c.dataset.bid) : bSel.delete(c.dataset.bid); renderBulk(); });
$("bAll").onclick = () => { bSel = new Set(bulkPool().map(e => e.id)); renderBulk(); };
$("bNone").onclick = () => { bSel.clear(); renderBulk(); };
$("bType").onchange = () => { const t = $("bType").value; if (t) bSel = new Set(bulkPool().filter(e => e.type === t).map(e => e.id)); $("bType").value = ""; renderBulk(); };
$("bMonth").onchange = () => { bSel = new Set(bulkPool().map(e => e.id)); renderBulk(); };
bd.querySelectorAll("[name=bWay]").forEach(r => r.onchange = renderBulk);

$("bulkForm").addEventListener("submit", async x => {
  x.preventDefault();
  if ($("bAtt").value.trim()) bAdd($("bAtt").value);
  const way = bd.querySelector("[name=bWay]:checked").value;
  const list = store.events.filter(e => bSel.has(e.id)).sort(sortDT);
  if (!bAtt.length) return ($("bErr").textContent = "اكتب إيميل مدعو واحد على الأقل");
  if (!list.length) return ($("bErr").textContent = "علّم على ميعاد واحد على الأقل");

  // 1. add the people to every chosen event (one undo step)
  store.snap();
  list.forEach(e => {
    const add = bAtt.filter(a => !e.attendees.some(x => x.email === a.email)).map(a => ({ ...a, status: "needsAction" }));
    if (add.length) store.update(e.id, { attendees: [...e.attendees, ...add] }, { record: false });
  });
  store.remember(bAtt);
  const fresh = list.map(e => store.get(e.id));
  const who = bAtt.length === 1 ? personLabel(bAtt[0]) : `${ar(bAtt.length)} أشخاص`;

  // 2. send
  if (way === "add") { bd.close(); return toast(`اتضاف ${who} لـ ${ar(list.length)} ميعاد · تقدر تدوس تراجع`, 5000); }

  if (way === "ics") {
    const org = S().organizer;
    download(`invites-${fresh[0].date}.ics`, buildICS(fresh, { tz: S().tz, organizer: org, method: org ? "REQUEST" : "PUBLISH", name: "دعوات" }), "text/calendar;charset=utf-8");
    bd.close();
    return toast(`نزل ملف فيه ${ar(list.length)} ميعاد. ابعته لـ ${who} كمرفق` + (org ? "" : " (لو حطيت إيميلك في الإعدادات هيبقى فيه موافق / معتذر)"), 7000);
  }

  if (way === "mail") {
    const lines = fresh.map(e => `• ${dayName(e.date)} ${dateLabel(e.date)} · ${e.start == null ? "الوقت لسه مش محدد" : fmtP(e.start) + " – " + fmtP(e.end)} · ${e.title}${e.room ? " · " + e.room : ""}`);
    const links = fresh.map(e => `${e.title} (${dayName(e.date)}): ${googleUrl({ ...e, attendees: [] }, S())}`);
    const body = ["أهلاً،", "", "معزوم على المواعيد دي:", ...lines, "", "تضيف أي ميعاد لتقويمك من اللينك اللي جنبه:", ...links].join("\n");
    const to = bAtt.map(a => a.email).join(","), subject = encodeURIComponent(`دعوة: ${ar(list.length)} مواعيد`);
    let url = `mailto:${to}?subject=${subject}&body=${encodeURIComponent(body)}`;
    if (url.length > 1900) { // mail apps cut long links: put the full text on the clipboard instead
      try { await navigator.clipboard.writeText(body); } catch { /* ignore */ }
      url = `mailto:${to}?subject=${subject}&body=${encodeURIComponent(["أهلاً،", "", "معزوم على المواعيد دي:", ...lines, "", "(اللينكات اتنسخت، الصقها هنا)"].join("\n"))}`;
      if (url.length > 1900) url = `mailto:${to}?subject=${subject}`;
      toast("الرسالة طويلة، فنسختها كلها. الصقها في الإيميل (Ctrl+V)", 8000);
    }
    bd.close(); location.href = url; return;
  }

  // google: add to each event and let Google e-mail the invitations
  try { if (!gcal.isConnected()) await gcal.connect(S()); }
  catch (err) { $("bErr").textContent = gErr(err) + " · الأشخاص اتضافوا للمواعيد هنا، تقدر تبعت تاني بعد ما توصّل."; return renderBulk(); }
  $("bGo").disabled = true;
  $("bErr").innerHTML = `<span style="color:var(--mute)">بنبعت…</span><div class="prog"><i style="width:0"></i></div>`;
  let ok = 0; const failed = [];
  for (const e of fresh) {
    try { await pushOne(store.get(e.id), { notify: true }); ok++; } catch (err) { failed.push(`${e.title}: ${err.message}`); }
    const bar = $("bErr").querySelector(".prog i"); if (bar) bar.style.width = ((ok + failed.length) / fresh.length * 100) + "%";
  }
  if (failed.length) { $("bErr").textContent = `اتبعت ${ar(ok)} وفشل ${ar(failed.length)}: ${failed.slice(0, 3).join(" · ")}`; $("bGo").disabled = false; return; }
  bd.close();
  toast(`اتبعتت الدعوات لـ ${who} في ${ar(ok)} ميعاد من تقويم جوجل`, 6000);
});

/* ---------------- settings ---------------- */
const sd = $("settings");
$("sDays").innerHTML = [6, 0, 1, 2, 3, 4, 5].map(d => `<label><input type="checkbox" value="${d}">${DAY_NAMES[d]}</label>`).join("");
function openSettings() {
  const s = S();
  $("sStart").value = s.startHour; $("sEnd").value = s.endHour; $("sWeek").value = s.weekStartDow; $("sSnap").value = s.snapMinutes;
  $("sTz").value = s.tz; $("sOrg").value = s.organizer; $("sCid").value = s.clientId; $("sCal").value = s.calendarId; $("sSend").value = s.sendUpdates;
  $("sDays").querySelectorAll("input").forEach(i => i.checked = s.workDays.includes(+i.value));
  sd.showModal();
}
$("settingsBtn").onclick = openSettings;
$("setCancel").onclick = () => sd.close();
$("setForm").addEventListener("submit", x => {
  x.preventDefault();
  const a = +$("sStart").value, b = +$("sEnd").value, tz = $("sTz").value.trim() || "Africa/Cairo";
  if (!(a >= 0 && b <= 24 && b - a >= 2)) return toast("اليوم لازم يكون ساعتين على الأقل، بين ٠ و٢٤");
  if (!validTz(tz)) return toast("المنطقة الزمنية مش معروفة، جرّب Africa/Cairo");
  const days = [...$("sDays").querySelectorAll("input:checked")].map(i => +i.value);
  store.saveSettings({
    startHour: a, endHour: b, weekStartDow: +$("sWeek").value, snapMinutes: +$("sSnap").value, tz,
    organizer: $("sOrg").value.trim(), clientId: $("sCid").value.trim(), calendarId: $("sCal").value.trim() || "primary",
    sendUpdates: $("sSend").value, workDays: days.length ? days : [6, 0, 1, 2, 3, 4],
  });
  sd.close(); toast("اتحفظت الإعدادات");
});
$("wipe").onclick = () => {
  if (!confirm("هيتمسح كل المواعيد من الجهاز ده (تقدر ترجعها بتراجع قبل ما تقفل الصفحة). متأكد؟")) return;
  store.replaceAll([]); sd.close(); toast("اتمسح كله · تقدر تدوس تراجع");
};

/* ---------------- toolbar ---------------- */
$("add").onclick = () => openEditor(null, { date: ui.view === "day" ? ui.focus : visibleDays().find(d => d >= todayISO()) || visibleDays()[0] });
$("undo").onclick = () => toast(store.undo() ? "رجعنا خطوة" : "مفيش حاجة ترجعها");
$("redo").onclick = () => toast(store.redo() ? "رجعناها تاني" : "مفيش حاجة تتعاد");
$("copy").onclick = async () => {
  const days = ui.view === "day" ? [ui.focus] : visibleDays();
  const txt = days.map(d => {
    const l = store.events.filter(e => e.date === d && matches(e)).sort((x, y) => (x.start ?? 99) - (y.start ?? 99));
    return l.length ? `${dayName(d)} ${dateLabel(d)}\n` + l.map(e => "• " + (e.start != null ? fmt(e.start) + " – " + fmt(e.end) + ": " : "(بدون وقت) ") + e.title + (e.details ? " – " + e.details : "") + (e.room ? " – " + e.room : "") + (e.count != null ? " – " + ar(e.count) + " فرد" : "")).join("\n") : "";
  }).filter(Boolean).join("\n\n");
  try { await navigator.clipboard.writeText(txt); toast("اتنسخ، تقدر تلزقه في واتساب"); } catch { toast("النسخ مش متاح هنا"); }
};
const closeMenu = () => document.querySelector(".menu")?.removeAttribute("open");
$("exportIcs").onclick = () => {
  const days = new Set(visibleDays());
  const list = store.events.filter(e => days.has(e.date));
  download(`week-${weekDays()[0]}.ics`, buildICS(list, { tz: S().tz, organizer: S().organizer, name: "مخطط الأسبوع" }), "text/calendar;charset=utf-8");
  closeMenu(); toast(`نزل ${ar(list.length)} ميعاد — افتح الملف أو استورده في جوجل/آوتلوك`);
};
$("exportJson").onclick = () => {
  const { clientId, ...settings } = S();
  download(`week-planner-backup-${todayISO()}.json`, JSON.stringify({ app: "week-planner", version: 1, exportedAt: new Date().toISOString(), settings, events: store.events }, null, 2), "application/json");
  closeMenu();
};
$("resetSeed").onclick = () => { store.reset(); ui.focus = "2026-11-28"; closeMenu(); toast("رجع الجدول الأصلي · تقدر تدوس تراجع"); };
$("print").onclick = () => { closeMenu(); print(); };
$("importFile").onchange = async ev => {
  const file = ev.target.files[0]; ev.target.value = ""; closeMenu();
  if (!file) return;
  try {
    const text = await file.text();
    let incoming;
    if (/\.json$/i.test(file.name) || text.trim().startsWith("{") || text.trim().startsWith("[")) {
      const j = JSON.parse(text);
      incoming = Array.isArray(j) ? j : j.events;
      if (!Array.isArray(incoming)) throw new Error("الملف مش نسخة احتياطية من المخطط");
      if (j.settings) { const { clientId, ...rest } = j.settings; store.saveSettings(rest); }
    } else incoming = parseICS(text, S().tz);
    store.snap();
    let added = 0, updated = 0;
    incoming.forEach(x => {
      const n = normalize(x);
      if (!n.date) return;
      if (x.id && store.get(x.id)) { const { id, ...rest } = n; store.update(x.id, rest, { record: false }); updated++; }
      else { store.add(n, { record: false }); added++; }
    });
    if (incoming[0]?.date) ui.focus = incoming.map(e => e.date).sort()[0];
    render();
    toast(`اتستورد: ${ar(added)} جديد · ${ar(updated)} اتحدث`);
  } catch (err) { toast("مش قادر أقرا الملف: " + err.message, 6000); }
};

/* ---------------- theme ---------------- */
function applyTheme() { const t = S().theme; if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; }
$("theme").onclick = () => { const order = ["auto", "dark", "light"]; store.saveSettings({ theme: order[(order.indexOf(S().theme) + 1) % 3] }); applyTheme(); toast({ auto: "ألوان الجهاز", dark: "غامق", light: "فاتح" }[S().theme]); };

/* ---------------- keyboard ---------------- */
addEventListener("keydown", k => {
  if (ed.open || sd.open || bd.open) return;
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName);
  if ((k.ctrlKey || k.metaKey) && k.key.toLowerCase() === "z") { if (typing) return; k.preventDefault(); k.shiftKey ? $("redo").click() : $("undo").click(); return; }
  if ((k.ctrlKey || k.metaKey) && k.key.toLowerCase() === "y") { if (typing) return; k.preventDefault(); $("redo").click(); return; }
  if (typing || k.ctrlKey || k.metaKey || k.altKey) return;
  if (k.key === "n" || k.key === "N" || k.key === "ى") { k.preventDefault(); $("add").click(); }
  else if (k.key === "t" || k.key === "T" || k.key === "ف") $("today").click();
  else if (k.key === "i" || k.key === "I" || k.key === "ه") { k.preventDefault(); openBulk(); }
  else if (k.key === "ArrowLeft") shift(1);
  else if (k.key === "ArrowRight") shift(-1);
  else if (k.key === "/") { k.preventDefault(); $("q").focus(); }
  else if (/^[1-8]$/.test(k.key)) setView(VIEWS[+k.key - 1].id);
});

/* ---------------- start ---------------- */
applyTheme();
if (!readHash()) {
  // Land on the nearest week that actually has something in it.
  const t = todayISO(), wk = weekStart(t, S().weekStartDow);
  if (!store.events.some(e => e.date >= wk && e.date < addDays(wk, 7))) {
    const next = store.events.map(e => e.date).filter(d => d >= wk).sort()[0];
    if (next) ui.focus = next;
  }
}
render();
setInterval(() => { if (!drag && !ed.open) render(); }, 60_000);
let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (!drag) render(); }, 150); });
