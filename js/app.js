import {
  $, esc, ar, fmt, fmtP, hm, parseHM, dur, dayName, dateLabel, monthLabel, rangeLabel, addDays, weekStart, todayISO,
  isoRange, dow, fromISO, utcToZoned, validTz, uid, TYPES, TYPE_PALETTE, typeName, typeColor, typeKeys, parsePeople, personLabel, roomKey, download, DAY_NAMES, MONTHS, isEmail, avatar, debounce,
} from "./util.js?v=202612071313";
import { store, findClashes, normalizeEvent, TYPE_KEYS } from "./store.js?v=202612071313";
import { VIEWS, week, day, month, agenda, insights, mini, upNext, timeTxt, rsvp, TYPE_COLOR } from "./views.js?v=202612071313";
import { buildICS, parseICS, googleUrl, outlookUrl } from "./ics.js?v=202612071313";
import * as gcal from "./gcal.js?v=202612071313";
import * as gsync from "./gsync.js?v=202612071313";
import * as api from "./api.js?v=202612071313";
import { createPicker } from "./picker.js?v=202612071313";
import { API_URL, GOOGLE_CLIENT_ID, SHEET_URL } from "./config.js?v=202612071313";

const S = () => store.settings;
const G = () => ({ ...S(), clientId: GOOGLE_CLIENT_ID });
const board = $("board"), main = $("main");
const RENDER = { week, day, month, agenda, insights };
const ui = { view: "week", focus: todayISO(), q: "", hiddenTypes: new Set(), people: new Set(), sel: null, sub: "rooms", miniMonth: null };
const isMobile = () => matchMedia("(max-width:900px)").matches;

/* ====================================================================== snackbar */
function snack(msg, { action, ms = 4000 } = {}) {
  const box = $("snack");
  const el = document.createElement("div");
  el.className = "sn";
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ""}`;
  if (action) el.querySelector("button").onclick = () => { el.remove(); action.fn(); };
  box.querySelectorAll(".sn").forEach((n, i, all) => { if (all.length > 2) all[0].remove(); });
  box.appendChild(el);
  setTimeout(() => el.remove(), ms);
}
const undoAction = { label: "تراجع", fn: () => { store.undo() ? snack("رجعنا خطوة") : snack("مفيش حاجة ترجعها"); } };

/* ====================================================================== theme */
function applyTheme() { const t = S().theme; if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; }

/* ====================================================================== sign in */
// Step 1: e-mail (+ name, + optional invite code) → we e-mail a 6-digit code. Step 2: type it → this device stays signed in.
let loginStep = 1;
function setStep(n) {
  loginStep = n;
  $("lStep1").hidden = n !== 1; $("lStep2").hidden = n !== 2;
  $("lGo").textContent = !api.online() ? "ادخل" : n === 1 ? "ابعتلي كود الدخول" : "ادخل";
  $("lErr").textContent = "";
  setTimeout(() => (n === 1 ? $("lEmail") : $("lOtp")).focus(), 50);
}
function showLogin(msg) {
  $("app").hidden = true; $("login").hidden = false;
  const old = store.events.filter(e => !e.owner).length;
  $("lNote").textContent = old ? `لقينا ${ar(old)} ميعاد محفوظين على الجهاز ده. هيتنقلوا لحسابك ويتحفظوا.` : "";
  $("lEmail").value = store.me?.email || $("lEmail").value || ""; $("lName").value = store.me?.name || $("lName").value || "";
  $("lInviteWrap").hidden = !api.online();
  if (store.code()) { $("lCode").value = store.code(); $("lInviteWrap").open = true; } // kept from the old sign-in
  setStep(1);
  if (msg) $("lErr").textContent = msg;
}
const loginBusy = (on, label) => { $("lGo").disabled = on; if (label) $("lGo").textContent = label; };
async function sendLoginCode() {
  const email = $("lEmail").value.trim().toLowerCase(), name = $("lName").value.trim();
  if (!isEmail(email)) { $("lErr").textContent = "اكتب الإيميل كامل، زي name@example.com"; $("lEmail").focus(); return; }
  loginBusy(true, "بنبعت الكود…");
  try {
    await api.requestCode(email, name);
    $("lTo").textContent = email; $("lOtp").value = ""; setStep(2);
  } catch (err) {
    loginBusy(false, "ابعتلي كود الدخول");
    $("lErr").textContent = { not_allowed: "الإيميل ده مش مسموح بيه هنا.", too_many: "طلبت كودات كتير. استنى ساعة وجرّب تاني." }[err.code] || "مقدرناش نبعت الكود. اتأكد من النت وجرّب تاني.";
    return;
  }
  loginBusy(false);
}
$("lBack").onclick = () => setStep(1);
$("lResend").onclick = () => { setStep(1); sendLoginCode(); };
$("lOtp").addEventListener("input", () => { $("lOtp").value = $("lOtp").value.replace(/[^\d٠-٩]/g, "").replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).slice(0, 6); if ($("lOtp").value.length === 6) $("loginForm").requestSubmit(); });
$("loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  $("lErr").textContent = "";
  const email = $("lEmail").value.trim().toLowerCase(), name = $("lName").value.trim(), invite = $("lCode").value.trim();
  if (!api.online()) { // no shared storage configured: this device only
    if (!isEmail(email)) { $("lErr").textContent = "اكتب الإيميل كامل"; return; }
    store.setMe({ email, name: name || email.split("@")[0], role: "admin" }); startApp(); return;
  }
  if (loginStep === 1) return sendLoginCode();
  const otp = $("lOtp").value.trim();
  if (otp.length !== 6) { $("lErr").textContent = "الكود ٦ أرقام"; return; }
  loginBusy(true, "بنفتحلك جدولك…");
  try {
    const me = await api.verifyCode(email, name, otp, invite);
    store.setCode("");
    store.setMe({ email, name: me?.name || name || email.split("@")[0], role: me?.role || "personal" });
    loginBusy(false);
    if (invite && !store.inOrg()) snack("كود الدعوة مش صح، فدخلت بحسابك الشخصي. تقدر تنضم بعدين من الإعدادات.", { ms: 7000 });
    startApp();
  } catch (err) {
    loginBusy(false, "ادخل");
    $("lErr").textContent = { bad_otp: "الكود مش صح. بص على آخر إيميل وصلك.", otp_expired: "الكود خلص وقته. دوس «ابعت الكود تاني»." }[err.code] || "مقدرناش نكمل الدخول. جرّب تاني.";
    $("lOtp").select();
  }
});

/* ====================================================================== shell */
let started = false;
function startApp() {
  if (api.online() && !store.token()) { showLogin("أمّنا الدخول: محتاجين نتأكد من إيميلك مرة واحدة على الجهاز ده. مواعيدك محفوظة ومش هتضيع."); return; }
  if (!store.inOrg() && S().scope !== "mine") store.saveSettings({ scope: "mine" });
  $("login").hidden = true; $("app").hidden = false;
  if (!started) { started = true; api.start(); if (S().gAuto) setTimeout(() => gsync.syncNow(S()), 4000); setInterval(() => { if (!drag && !popOpen()) render(); }, 60_000); }
  else api.sync();
  if (store.migratedCount) { snack(`نقلنا ${ar(store.migratedCount)} ميعاد كانوا على الجهاز ده لحسابك`, { ms: 6000 }); store.migratedCount = 0; }
  render();
  requestAnimationFrame(scrollToMorning);
}
function scrollToMorning() {
  if (!["week", "day"].includes(ui.view)) return;
  const h = utcToZoned(new Date(), S().tz).h, target = Math.max(S().startHour, Math.min(h - 1, S().endHour - 4));
  main.scrollTop = (target - S().startHour) * hourH();
}
const hourH = () => (isMobile() ? 48 : 52);

/* ---- views tabs ---- */
$("views").innerHTML = VIEWS.map((v, i) => `<button role="tab" data-view="${v.id}" title="${v.name} (${i + 1})">${v.name}</button>`).join("");
$("views").addEventListener("click", e => { const b = e.target.closest("[data-view]"); if (b) setView(b.dataset.view); });
function setView(v) { ui.view = v; closePop(); render(); requestAnimationFrame(scrollToMorning); }
document.querySelector(".scope").addEventListener("click", e => {
  const b = e.target.closest("[data-scope]"); if (!b) return;
  store.saveSettings({ scope: b.dataset.scope }); ui.people.clear(); render();
});

/* ---- hash: #week/2026-12-07 ---- */
function readHash() {
  const [v, d] = location.hash.slice(1).split("/");
  if (VIEWS.some(x => x.id === v)) ui.view = v;
  if (/^\d{4}-\d{2}-\d{2}$/.test(d || "")) ui.focus = d;
}
const writeHash = () => { const h = `#${ui.view}/${ui.focus}`; if (location.hash !== h) history.replaceState(null, "", h); };
addEventListener("hashchange", () => { readHash(); render(); });

/* ====================================================================== data for the views */
const weekDays = () => isoRange(weekStart(ui.focus, S().weekStartDow), 7);
// Mine = what I added + what I'm invited to; the sub-filter splits the two.
const ownedByMe = e => e.owner === store.me?.email;
const invitedMe = e => !ownedByMe(e) && e.attendees.some(a => a.email === store.me?.email);
const myStatus = e => e.attendees.find(a => a.email === store.me?.email)?.status || "needsAction";
const admin = () => store.isAdmin();
const newScope = () => admin() && S().scope === "org" ? "org" : "private";
function scoped() {
  const all = store.live();
  if (S().scope !== "mine") return all.filter(e => e.scope !== "private");
  const f = S().mineFilter || "all";
  return all.filter(e => f === "owned" ? ownedByMe(e) : f === "invited" ? invitedMe(e) : ownedByMe(e) || invitedMe(e));
}
function matches(e) {
  if (ui.hiddenTypes.has(e.type)) return false;
  if (ui.people.size && !(ui.people.has(e.owner) || e.attendees.some(a => ui.people.has(a.email)))) return false;
  if (!ui.q) return true;
  const q = ui.q.toLowerCase();
  return [e.title, e.details, e.room, store.nameOf(e.owner), e.owner, ...e.attendees.flatMap(a => [a.email, a.name])].some(x => String(x || "").toLowerCase().includes(q));
}
function buildCtx() {
  const base = scoped(), events = base.filter(matches), wd = weekDays();
  const days = wd.filter(d => S().workDays.includes(dow(d)) || events.some(e => e.date === d));
  const now = utcToZoned(new Date(), S().tz);
  const inView = new Set(events.map(e => e.id));
  return {
    s: S(), scope: S().scope, events, base, weekDays: wd, days, focus: ui.focus, today: now.date, nowH: now.h, sel: ui.sel, sub: ui.sub,
    clashes: findClashes(base), inView: e => inView.has(e.id), nameOf: em => store.nameOf(em), hourH: hourH(), me: store.me.email,
  };
}

/* ====================================================================== render */
let lastCtx = null;
function render() {
  if (!store.me) return;
  const ctx = lastCtx = buildCtx();
  // header
  const wd = ctx.weekDays;
  $("title").textContent = ui.view === "day" ? `${dayName(ui.focus)} ${dateLabel(ui.focus)}` : ui.view === "month" ? monthLabel(ui.focus) : rangeLabel(ctx.days[0] || wd[0], ctx.days[ctx.days.length - 1] || wd[6]);
  document.title = (S().scope === "mine" ? "جدولي" : "المؤسسة") + " · " + $("title").textContent;
  document.querySelectorAll(".scope [data-scope]").forEach(b => b.setAttribute("aria-selected", b.dataset.scope === S().scope));
  document.querySelector(".scope").hidden = !store.inOrg() || !api.online();
  $("views").querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-selected", b.dataset.view === ui.view));
  $("meBtn").innerHTML = avatar(store.me, "lg");
  renderSync();

  // board
  const sx = main.scrollLeft, sy = main.scrollTop;
  board.innerHTML = RENDER[ui.view](ctx);
  main.scrollLeft = sx; main.scrollTop = sy;

  // side
  ui.miniMonth = ui.miniMonth || ui.focus;
  $("mini").innerHTML = mini(ctx, ui.miniMonth);
  $("upNext").innerHTML = upNext({ ...ctx, events: ctx.base });
  const counts = {}, look = {};
  const listScope = S().scope === "mine" ? "private" : "org";
  ctx.base.filter(e => wd.includes(e.date)).forEach(e => { counts[e.type] = (counts[e.type] || 0) + 1; look[e.type] = look[e.type] || e.scope; });
  const own = typeKeys(listScope), keys = [...own, ...Object.keys(counts).filter(k => !own.includes(k))];
  $("typeFilter").innerHTML = keys.map(k => { const sc = look[k] || listScope; return `<button type="button" class="tf" data-type="${esc(k)}" aria-pressed="${!ui.hiddenTypes.has(k)}" style="--c:${typeColor(k, sc)}"><i>${ui.hiddenTypes.has(k) ? "" : "✓"}</i>${esc(typeName(k, sc))}<span class="n">${counts[k] ? ar(counts[k]) : ""}</span></button>`; }).join("") +
    (listScope === "private" || admin() ? `<button type="button" class="link" id="editTypes" style="justify-self:start">${listScope === "private" ? "عدّل أنواعي" : "عدّل أنواع المؤسسة"}</button>` : "");
  renderPeopleFilter(ctx);
  const cl = ctx.clashes.list.filter(c => wd.includes(c.date));
  $("alertBlk").innerHTML = cl.length ? `<div class="alert"><b>${ar(cl.length)} ${cl.length === 1 ? "تعارض" : "تعارضات"} الأسبوع ده</b><span>${esc(cl[0].x.title)} و${esc(cl[0].y.title)}، ${dayName(cl[0].date)}</span><button class="link" id="seeClash">شوفهم</button></div>` : "";
  $("undo").disabled = !store.past.length;
  $("bulkBtn").hidden = !admin();

  // banner
  const b = [];
  if (!api.online()) b.push(`<div class="banner warn"><span>المواعيد دي محفوظة على الجهاز ده بس لحد ما الشيت يتربط.</span></div>`);
  if (api.online() && !store.inOrg() && !ui.joinHidden) b.push(`<div class="banner"><span>انت بتستخدم التقويم لنفسك. معاك كود دعوة لمؤسسة؟</span><input id="bJoin" class="sm" dir="ltr" placeholder="كود الدعوة" style="width:150px;border-radius:999px"><button class="btn" data-join>انضم</button><span class="sp"></span><button class="link" data-joinhide>مش دلوقتي</button></div>`);
  if (S().scope === "mine" && store.inOrg()) {
    const live = store.live(), inWeek = e => wd.includes(e.date), f = S().mineFilter || "all";
    const n = { owned: live.filter(e => inWeek(e) && ownedByMe(e)).length, invited: live.filter(e => inWeek(e) && invitedMe(e)).length };
    n.all = n.owned + n.invited;
    const waiting = live.filter(e => invitedMe(e) && myStatus(e) === "needsAction" && e.date >= ctx.today);
    const empty = !ctx.events.length ? (f === "owned" ? "مفيش مواعيد انت ضفتها الأسبوع ده." : f === "invited" ? "محدش دعاك على حاجة الأسبوع ده." : "مفيش مواعيد ليك الأسبوع ده.") : "";
    b.push(`<div class="minebar"><div class="seg sm" role="tablist" aria-label="أنهي مواعيد">${[["all", "كله"], ["owned", "اللي ضفته"], ["invited", "اتدعيت عليه"]].map(([k, t]) => `<button role="tab" data-mine="${k}" aria-selected="${f === k}">${t}<span class="n">${ar(n[k])}</span></button>`).join("")}</div>
      ${waiting.length ? `<button class="link" data-waiting="${waiting[0].id}">${ar(waiting.length)} ${waiting.length === 1 ? "دعوة مستنية" : "دعوات مستنية"} ردّك</button>` : ""}
      ${empty ? `<span class="mute">${empty}</span>${f !== "all" ? "" : `<button class="link" data-scope-go="org">شوف المؤسسة</button>`}` : ""}</div>`);
  }
  $("banner").innerHTML = b.join("");
  writeHash();
}
function renderPeopleFilter(ctx) {
  const org = S().scope === "org";
  $("peopleBlk").hidden = !org;
  if (!org) return;
  const wd = new Set(ctx.weekDays), tally = new Map();
  ctx.base.filter(e => wd.has(e.date)).forEach(e => [e.owner, ...e.attendees.map(a => a.email)].filter(Boolean).forEach(m => tally.set(m, (tally.get(m) || 0) + 1)));
  store.members.forEach(m => { if (!tally.has(m.email)) tally.set(m.email, 0); });
  const list = [...tally.entries()].sort((a, b) => b[1] - a[1] || store.nameOf(a[0]).localeCompare(store.nameOf(b[0]), "ar"));
  $("peopleFilter").innerHTML = list.map(([email, n]) => {
    const p = { email, name: store.nameOf(email) };
    return `<button type="button" class="pf${email === store.me.email ? " me-row" : ""}" data-person="${esc(email)}" aria-pressed="${ui.people.has(email)}" title="${esc(email)}">${avatar(p, "xs")}<span class="nm">${esc(personLabel(p))}</span><span class="n">${n ? ar(n) : ""}</span></button>`;
  }).join("") || `<p class="empty-s">لسه مفيش حد.</p>`;
  $("peopleAll").hidden = !ui.people.size;
}
function renderSync() {
  const { status, lastError } = api.getStatus(), pending = store.pending();
  const t = { local: "على الجهاز ده بس", idle: "", saving: "", saved: "", offline: `مفيش نت${pending ? `، ${ar(pending)} مستني` : ""}`, error: "الحفظ وقف، دوس تعيد", nosession: "" }[status];
  const tip = { idle: "متوصل بالشيت", saving: "بيحفظ…", saved: "كله متحفظ في الشيت" }[status] || t;
  $("sync").dataset.s = status; $("syncText").textContent = t; $("sync").title = lastError ? `${tip} (${lastError})` : tip;
  $("sync").setAttribute("aria-label", tip);
}
api.onStatus(s => {
  if (s === "nosession" && store.me) { const me = store.me; store.signOut(); store.me = null; $("lEmail").value = me.email; $("lName").value = me.name || ""; showLogin("محتاجين نتأكد من إيميلك تاني على الجهاز ده."); return; }
  renderSync();
});
store.on(kind => {
  if (kind === "me") return;
  if (kind === "refused") snack("التعديل ده مش متاح ليك: مواعيد المؤسسة الأدمن بس اللي يعدّلها. رجّعناه زي ما كان.", { ms: 6000 });
  if (!drag) render(); if (kind === "remote" || kind === "refused") refreshOpenPop();
});

/* ====================================================================== navigation */
function shift(n) {
  if (ui.view === "day") ui.focus = addDays(ui.focus, n);
  else if (ui.view === "month") { const d = fromISO(ui.focus); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); ui.focus = d.toISOString().slice(0, 10); }
  else ui.focus = addDays(ui.focus, 7 * n);
  ui.miniMonth = ui.focus; closePop(); render();
}
$("prev").onclick = () => shift(-1);
$("next").onclick = () => shift(1);
$("today").onclick = () => { ui.focus = todayISO(); ui.miniMonth = ui.focus; render(); scrollToMorning(); };
$("q").addEventListener("input", debounce(e => { ui.q = e.target.value.trim(); render(); }, 120));

/* ---- side panel ---- */
$("side").addEventListener("click", e => {
  const t = e.target;
  const nav = t.closest("[data-mini-nav]");
  if (nav) { const d = fromISO(ui.miniMonth); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + +nav.dataset.miniNav); ui.miniMonth = d.toISOString().slice(0, 10); render(); return; }
  const m = t.closest("[data-mini]"); if (m) { ui.focus = m.dataset.mini; if (ui.view === "month" || ui.view === "insights" || ui.view === "agenda") ui.view = "week"; closeSide(); render(); return; }
  const ty = t.closest("[data-type]");
  if (ty) { const k = ty.dataset.type; ui.hiddenTypes.has(k) ? ui.hiddenTypes.delete(k) : ui.hiddenTypes.add(k); render(); return; }
  if (t.id === "editTypes") { closeSide(); openSettings(S().scope === "mine" ? "ptypes" : "types"); return; }
  const p = t.closest("[data-person]");
  if (p) { const k = p.dataset.person; ui.people.has(k) ? ui.people.delete(k) : ui.people.add(k); render(); return; }
  if (t.id === "peopleAll") { ui.people.clear(); render(); return; }
  if (t.id === "seeClash") { ui.view = "insights"; closeSide(); render(); return; }
  const o = t.closest("[data-open]"); if (o) { closeSide(); openDetails(o.dataset.id, o); }
});
$("sideBtn").onclick = () => { $("side").classList.add("open"); showScrim(closeSide); };
function closeSide() { $("side").classList.remove("open"); hideScrim(); }
$("banner").addEventListener("click", e => {
  const b = e.target.closest("[data-scope-go]"); if (b) { store.saveSettings({ scope: b.dataset.scopeGo }); render(); return; }
  const m = e.target.closest("[data-mine]"); if (m) { store.saveSettings({ mineFilter: m.dataset.mine }); render(); return; }
  if (e.target.closest("[data-joinhide]")) { ui.joinHidden = true; render(); return; }
  if (e.target.closest("[data-join]")) return joinOrg($("bJoin").value);
  const w = e.target.closest("[data-waiting]");
  if (w) { const ev = store.get(w.dataset.waiting); if (!ev) return; ui.focus = ev.date; render(); const el = board.querySelector(`[data-id="${ev.id}"]`); el?.scrollIntoView({ block: "center" }); openDetails(ev.id, el || w); }
});
$("sync").onclick = () => { if (api.online()) { api.sync(); snack(api.getStatus().lastError ? "بنحاول تاني…" : "بنجيب آخر التحديثات…", { ms: 1800 }); } else snack("الشيت لسه مش مربوط. المواعيد محفوظة على الجهاز ده."); };

async function joinOrg(code) {
  code = String(code || "").trim(); if (!code) { snack("اكتب كود الدعوة"); return; }
  try {
    const me = await api.join(code);
    store.setRole(me?.role || "member");
    closeDrawer("settings");
    snack("أهلاً بيك في المؤسسة! بقيت تشوف جدول المؤسسة.", { ms: 5000 });
    render();
  } catch (err) { snack(err.code === "bad_code" ? "الكود ده مش صح. اتأكد منه مع الأدمن." : "مقدرناش ننضم دلوقتي، جرّب تاني."); }
}

/* ====================================================================== scrim + popover */
let scrimFn = null, scrimAt = 0;
function showScrim(fn, clear = false) { scrimFn = fn; scrimAt = Date.now(); $("scrim").hidden = false; $("scrim").classList.toggle("clear", clear && !isMobile()); }
function hideScrim() { $("scrim").hidden = true; scrimFn = null; }
$("scrim").onclick = () => { if (Date.now() - scrimAt > 400) scrimFn?.(); }; // the tap that opened it also lands here
const popOpen = () => !$("pop").hidden;
let popState = null;
function showPop(html, anchor, state) {
  const pop = $("pop");
  pop.innerHTML = html; pop.hidden = false; popState = state;
  showScrim(closePop, true);
  if (!isMobile()) {
    const r = anchor?.getBoundingClientRect?.() || anchor || { left: innerWidth / 2, right: innerWidth / 2, top: 120, bottom: 120, width: 0 };
    const w = pop.offsetWidth, h = pop.offsetHeight, gap = 10;
    let x = r.left - w - gap; // RTL: prefer the left side of the anchor
    if (x < 8) x = r.right + gap;
    if (x + w > innerWidth - 8) x = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    let y = Math.max(8, Math.min(innerHeight - h - 8, r.top));
    pop.style.left = x + "px"; pop.style.top = y + "px";
  } else { pop.style.left = ""; pop.style.top = ""; }
}
function closePop() { $("pop").hidden = true; popState = null; ui.sel = null; hideScrim(); document.querySelectorAll(".selbox").forEach(n => n.remove()); }
function refreshOpenPop() { if (popState?.kind === "details") { const e = store.get(popState.id); if (!e || e.deleted) closePop(); else openDetails(e.id, popState.anchor, true); } }

/* ---- quick create ---- */
function quickCreate(preset, anchor) {
  const sc = newScope(), keys = typeKeys(sc);
  const p = { date: preset.date, start: preset.start ?? null, end: preset.end ?? (preset.start != null ? preset.start + 1 : null), type: keys.includes(preset.type) ? preset.type : keys[0] };
  const when = `${dayName(p.date)} ${dateLabel(p.date)}${p.start != null ? "، " + fmt(p.start) + " – " + fmtP(p.end) : ""}`;
  showPop(`<form class="qc" id="qcForm"><button type="button" class="icon x" data-close aria-label="اقفل">✕</button>
    <input class="big" id="qcTitle" placeholder="اسم الميعاد" autocomplete="off" aria-label="اسم الميعاد">
    <p class="when">${when}</p>
    <p class="scope-note">${newScope() === "private" ? "🔒 ميعاد خاص بيك، محدش هيشوفه غيرك" : "للمؤسسة كلها"}</p>
    <div class="tags" role="radiogroup">${keys.map(k => `<button type="button" role="radio" class="tag" style="--c:${typeColor(k, sc)}" data-qtype="${esc(k)}" aria-checked="${k === p.type}">${esc(typeName(k, sc))}</button>`).join("")}</div>
    <div class="pop-acts" style="border:0;padding-top:4px"><button class="btn pri" type="submit">احفظ</button><button class="btn" type="button" data-more>تفاصيل ومدعوين</button></div></form>`, anchor, { kind: "quick", preset: p });
  const f = $("qcForm");
  setTimeout(() => $("qcTitle").focus(), 20);
  f.addEventListener("click", e => {
    const t = e.target.closest("[data-qtype]"); if (t) { p.type = t.dataset.qtype; f.querySelectorAll("[data-qtype]").forEach(b => b.setAttribute("aria-checked", b === t)); }
    if (e.target.closest("[data-close]")) closePop();
    if (e.target.closest("[data-more]")) { const title = $("qcTitle").value.trim(); closePop(); openEditor(null, { ...p, title, scope: newScope() }); }
  });
  f.addEventListener("submit", e => {
    e.preventDefault();
    const title = $("qcTitle").value.trim(); if (!title) { $("qcTitle").focus(); return; }
    const ev = store.add({ ...p, title, scope: newScope() }); closePop();
    snack(`اتضاف «${title}»`, ev.scope === "org" ? { action: { label: "ادعي ناس", fn: () => openInvite({ ids: [ev.id] }) } } : { action: undoAction });
  });
}

/* ---- event details ---- */
function openDetails(id, anchor, keep = false) {
  const e = store.get(id); if (!e) return;
  if (anchor?.getBoundingClientRect) anchor = anchor.getBoundingClientRect(); // the element is replaced by render()
  ui.sel = id; if (!keep) render();
  const owner = { email: e.owner, name: store.nameOf(e.owner) };
  const canSend = !e.gcalOwner || e.gcalOwner === store.me.email;
  const st = { accepted: "موافق", declined: "معتذر", tentative: "يمكن", needsAction: "مستني رد" };
  const clash = (lastCtx?.clashes.list || []).filter(c => c.x.id === id || c.y.id === id).map(c => (c.x.id === id ? c.y : c.x).title);
  showPop(`<button type="button" class="icon x" data-close aria-label="اقفل">✕</button>
    <div class="pop-top" style="--c:${typeColor(e.type, e.scope)}"><i></i><div><h3>${esc(e.title)}</h3><span class="mute" style="font-size:14px">${dayName(e.date)} ${dateLabel(e.date)}، ${timeTxt(e)}</span></div></div>
    <div class="pop-rows">
      ${e.room || e.count != null ? `<div class="pop-row"><span>⌂</span><span>${[esc(e.room), e.count != null && ar(e.count) + " فرد"].filter(Boolean).join("، ")}</span></div>` : ""}
      ${e.details ? `<div class="pop-row"><span>≡</span><span>${esc(e.details)}</span></div>` : ""}
      <div class="pop-row"><span>◆</span><span>${esc(typeName(e.type, e.scope))}${e.owner ? `، ضافه ${e.owner === store.me.email ? "انت" : esc(personLabel(owner))}` : ""}</span></div>
      ${invitedMe(e) ? `<div class="pop-row"><span>✉</span><span>دعاك ${esc(store.nameOf(e.owner) || e.owner)}</span></div>` : ""}
      ${clash.length ? `<div class="pop-row" style="color:var(--clash)"><span>!</span><span>متداخل مع ${clash.map(t => "«" + esc(t) + "»").join(" و")}</span></div>` : ""}
      ${e.attendees.length ? `<div class="pop-row"><span>☺</span><div class="pop-ppl">${e.attendees.map(x => ({ ...x, name: x.name || store.nameOf(x.email) })).map(a => `<div class="p">${avatar(a, "xs")}<span>${esc(personLabel(a))}</span><small class="${a.status}">${st[a.status] || st.needsAction}</small></div>`).join("")}</div></div>` : ""}
      ${e.series ? `<div class="pop-row"><span>↻</span><span class="mute">بيتكرر (${ar(store.live().filter(x => x.series === e.series).length)} مواعيد)</span></div>` : ""}
      ${e.scope === "private" ? `<div class="pop-row"><span>🔒</span><span class="mute">خاص بيك، محدش يشوفه غيرك</span></div>` : ""}
      ${e.gcalId ? `<div class="pop-row"><span>✓</span><span class="mute">على تقويم جوجل${e.gcalOwner && e.gcalOwner !== store.me.email ? " بتاع " + esc(store.nameOf(e.gcalOwner) || e.gcalOwner) : ""}</span></div>` : ""}
    </div>
    ${invitedMe(e) ? `<div class="reply"><span>ردّك:</span>${[["accepted", "هحضر"], ["tentative", "يمكن"], ["declined", "مش هقدر"]].map(([k, t]) => `<button type="button" class="chip-btn" data-rsvp="${k}" aria-pressed="${myStatus(e) === k}">${t}</button>`).join("")}</div>` : ""}
    <div class="pop-acts">${store.canEdit(e) ? `
      ${e.scope === "org" ? `<button class="btn pri" data-act="invite">${e.attendees.length ? "المدعوين" : "ادعي ناس"}</button>` : ""}
      <button class="btn${e.scope === "org" ? "" : " pri"}" data-act="edit">تعديل</button>
      <button class="btn" data-act="dup">نسخة</button>
      <button class="btn ghost danger" data-act="del">امسح</button>` : `
      <button class="btn" data-act="dup">انسخه لجدولي</button>
      <span class="mute" style="font-size:12px;align-self:center">مواعيد المؤسسة بيعدّلها الأدمن بس.</span>`}
    </div>
    ${canSend ? "" : `<p class="mute" style="font-size:12px;margin:8px 0 0">الدعوات بتاعته اتبعتت من تقويم ${esc(store.nameOf(e.gcalOwner) || e.gcalOwner)}، فهو اللي يقدر يبعت تحديث من جوجل.</p>`}`, anchor, { kind: "details", id, anchor });
  $("pop").onclick = ev => {
    if (ev.target.closest("[data-close]")) return closePop();
    const r = ev.target.closest("[data-rsvp]");
    if (r) {
      const cur = store.get(id);
      store.update(id, { attendees: cur.attendees.map(x => x.email === store.me.email ? { ...x, status: r.dataset.rsvp } : x) });
      snack({ accepted: "اتسجّل إنك هتحضر", tentative: "اتسجّل «يمكن»", declined: "اتسجّل إنك مش هتقدر تحضر" }[r.dataset.rsvp], { action: undoAction });
      return openDetails(id, popState?.anchor, true);
    }
    const a = ev.target.closest("[data-act]")?.dataset.act; if (!a) return;
    if (a === "edit" && store.canEdit(e)) { closePop(); openEditor(id); }
    if (a === "invite" && admin()) { closePop(); openInvite({ ids: [id], people: e.attendees }); }
    if (a === "dup") {
      const keepOrg = admin() && e.scope === "org";
      const c = store.add({ ...e, id: undefined, series: "", gcalId: "", gcalOwner: "", owner: store.me.email, scope: keepOrg ? "org" : "private", attendees: keepOrg ? e.attendees.map(x => ({ ...x, status: "needsAction" })) : [] });
      closePop(); snack(keepOrg ? "اتعملت نسخة" : "اتنسخ في جدولك (خاص بيك)", { action: { label: "عدّلها", fn: () => openEditor(c.id) } });
    }
    if (!store.canEdit(e) && ["del", "del1", "delnext", "delall"].includes(a)) return;
    if (a === "del") {
      const rest = e.series ? store.live().filter(x => x.series === e.series && x.id !== e.id) : [];
      if (!rest.length) return removeEvent(e);
      const later = rest.filter(x => x.date > e.date).length;
      $("pop").querySelector(".pop-acts").innerHTML = `<span class="mute" style="width:100%;font-size:13px">الميعاد ده جزء من تكرار (${ar(rest.length + 1)} مواعيد).</span>
        <button class="btn danger" data-act="del1">امسح ده بس</button>${later ? `<button class="btn danger" data-act="delnext">ده و${ar(later)} بعده</button>` : ""}<button class="btn danger" data-act="delall">الكل</button><button class="btn ghost" data-act="cancel">إلغاء</button>`;
    }
    if (a === "del1") removeEvent(e);
    if (a === "delnext" || a === "delall") {
      const list = store.live().filter(x => x.series === e.series && (a === "delall" || x.date >= e.date));
      closePop(); store.snap(); list.forEach(x => store.remove(x.id, { record: false }));
      snack(`اتمسحوا ${ar(list.length)} مواعيد`, { action: undoAction, ms: 6000 });
    }
    if (a === "cancel") openDetails(id, popState?.anchor, true);
  };
}
async function removeEvent(e) {
  closePop(); closeDrawer("drawer");
  store.remove(e.id);
  snack(`اتمسح «${e.title}»`, { action: undoAction, ms: 6000 });
  if (e.gcalId && e.gcalOwner === store.me.email && gcal.isConnected()) {
    try { await gcal.deleteEvent(e, G()); } catch { /* local delete already done */ }
  }
}

/* ====================================================================== board interactions */
let drag = null, tipEl = null;
const snapH = h => { const q = S().snapMinutes / 60; return Math.round(h / q) * q; };
const floorH = h => { const q = S().snapMinutes / 60; return Math.floor(h / q) * q; };
const hourAtY = (col, y) => S().startHour + (y - col.getBoundingClientRect().top) / hourH();
function tip(x, y, text) {
  if (!tipEl) { tipEl = document.createElement("div"); tipEl.className = "tip"; document.body.appendChild(tipEl); }
  tipEl.textContent = text; tipEl.style.left = Math.min(innerWidth - 160, x + 14) + "px"; tipEl.style.top = (y - 36) + "px";
}
const clearOver = () => board.querySelectorAll(".col.over").forEach(c => c.classList.remove("over"));

board.addEventListener("pointerdown", p => {
  if (p.button > 0) return;
  const evEl = p.target.closest(".col .ev, .allday .pill");
  const col = p.target.closest(".col");
  if (evEl) {
    const e = store.get(evEl.dataset.id); if (!e) return;
    drag = { mode: !store.canEdit(e) ? "view" : evEl.classList.contains("pill") ? "pill" : p.target.dataset.rz ? "resize" : "move", e, el: evEl, col, x0: p.clientX, y0: p.clientY, pid: p.pointerId, moved: false };
    try { evEl.setPointerCapture(p.pointerId); } catch { /* ignore */ }
  } else if (col && p.pointerType === "mouse") {
    const h = floorH(hourAtY(col, p.clientY));
    drag = { mode: "create", col, a: h, b: h + S().snapMinutes / 60, x0: p.clientX, y0: p.clientY, pid: p.pointerId, moved: false };
  }
});
addEventListener("pointermove", p => {
  const D = drag; if (!D || p.pointerId !== D.pid) return;
  const dx = p.clientX - D.x0, dy = p.clientY - D.y0;
  if (D.mode === "view") return; // read-only: a click opens it, dragging does nothing
  if (!D.moved && Math.hypot(dx, dy) < 6) return;
  p.preventDefault();
  const { startHour: A, endHour: B } = S(), H = hourH(), q = S().snapMinutes / 60;
  if (!D.moved) {
    D.moved = true;
    if (D.mode === "pill") { D.g = D.el.cloneNode(true); D.g.classList.add("dragghost"); document.body.appendChild(D.g); D.el.style.opacity = ".4"; }
    else if (D.mode !== "create") D.el.classList.add("drag");
  }
  if (D.mode === "create") {
    const h = hourAtY(D.col, p.clientY), a = Math.min(D.a, floorH(h)), b = Math.max(D.a + q, Math.ceil(h / q) * q);
    D.na = Math.max(A, a); D.nb = Math.min(B, b);
    let box = D.col.querySelector(".selbox"); if (!box) { box = document.createElement("div"); box.className = "selbox"; D.col.appendChild(box); }
    box.style.top = (D.na - A) * H + "px"; box.style.height = (D.nb - D.na) * H + "px"; box.textContent = `${fmt(D.na)} – ${fmtP(D.nb)}`;
    return;
  }
  clearOver();
  const under = document.elementFromPoint(p.clientX, p.clientY)?.closest(".col");
  if (D.mode === "pill") {
    D.g.style.left = (p.clientX - 90) + "px"; D.g.style.top = (p.clientY - 14) + "px";
    if (under) {
      under.classList.add("over");
      const len = D.e.start != null ? Math.min(D.e.end - D.e.start, B - A) : 1;
      const a = Math.max(A, Math.min(B - len, snapH(hourAtY(under, p.clientY) - len / 2)));
      Object.assign(D, { na: a, nb: a + len, nd: under.dataset.date });
      tip(p.clientX, p.clientY, `${dayName(D.nd)} ${fmt(a)} – ${fmtP(a + len)}`);
    } else { D.nd = null; tipEl?.remove(); tipEl = null; }
    return;
  }
  const dh = dy / H;
  let a = D.e.start, b = D.e.end, d = D.e.date;
  if (D.mode === "resize") b = Math.max(a + q, Math.min(B, snapH(D.e.end + dh)));
  else { const len = b - a; a = Math.max(A, Math.min(B - len, snapH(D.e.start + dh))); b = a + len; if (under) d = under.dataset.date; }
  Object.assign(D, { na: a, nb: b, nd: d });
  const st = D.el.style;
  st.top = (Math.max(a, A) - A) * H + "px"; st.height = (Math.min(b, B) - Math.max(a, A)) * H - 2 + "px";
  if (D.mode === "move") {
    const tgt = board.querySelector(`.col[data-date="${d}"]`).getBoundingClientRect(), ref = D.col.getBoundingClientRect();
    st.transform = `translateX(${tgt.left - ref.left}px)`;
    if (d !== D.e.date) under?.classList.add("over");
  }
  tip(p.clientX, p.clientY, `${dayName(d)} ${fmt(a)} – ${fmtP(b)}، ${dur(a, b)}`);
}, { passive: false });
function endDrag(p) {
  const D = drag; if (!D || p.pointerId !== D.pid) return;
  drag = null; clearOver(); D.g?.remove(); tipEl?.remove(); tipEl = null;
  if (D.mode === "create") {
    if (p.type === "pointercancel") { render(); return; }
    const a = D.moved ? D.na : D.a, b = D.moved ? D.nb : D.a + 1;
    const box = D.col.querySelector(".selbox") || (() => { const x = document.createElement("div"); x.className = "selbox"; D.col.appendChild(x); return x; })();
    box.style.top = (a - S().startHour) * hourH() + "px"; box.style.height = (Math.min(b, S().endHour) - a) * hourH() + "px"; box.textContent = `${fmt(a)} – ${fmtP(b)}`;
    quickCreate({ date: D.col.dataset.date, start: a, end: Math.min(b, S().endHour) }, box);
    return;
  }
  if (!D.moved) { D.el.style.opacity = ""; openDetails(D.e.id, D.el); return; }
  if (p.type === "pointercancel" || D.nd == null || (D.na === D.e.start && D.nb === D.e.end && D.nd === D.e.date)) { render(); return; }
  store.update(D.e.id, { start: D.na, end: D.nb, date: D.nd });
  snack(`${dayName(D.nd)} ${fmt(D.na)} – ${fmtP(D.nb)}`, { action: undoAction });
  autoPushGoogle(store.get(D.e.id));
}
addEventListener("pointerup", endDrag);
addEventListener("pointercancel", endDrag);

board.addEventListener("click", ev => {
  const t = ev.target;
  if (t.closest(".col .ev, .allday .pill")) return; // pointer handlers own these
  if (t.closest("#insSeg")) { const s = t.closest("[data-sub]"); if (s) { ui.sub = s.dataset.sub; render(); } return; }
  const o = t.closest("[data-open]"); if (o) { ev.stopPropagation(); return openDetails(o.dataset.id, o); }
  const n = t.closest("[data-new-date]");
  if (n) { const h = n.dataset.newH != null ? +n.dataset.newH : null; return quickCreate({ date: n.dataset.newDate, start: h, end: h != null ? h + 1 : null }, n); }
  const g = t.closest("[data-goto]"); if (g) { ui.focus = g.dataset.goto; return setView("day"); }
  const col = t.closest(".col");
  if (col && !drag && ev.pointerType !== "mouse") { // touch / pen tap on an empty slot
    const h = Math.max(S().startHour, Math.min(S().endHour - 1, floorH(hourAtY(col, ev.clientY))));
    quickCreate({ date: col.dataset.date, start: h, end: h + 1 }, col);
  }
  const ad = t.closest(".allday"); if (ad && t === ad) quickCreate({ date: ad.dataset.date, start: null }, ad);
});
board.addEventListener("keydown", k => {
  if (k.key !== "Enter" && k.key !== " ") return;
  const b = k.target.closest("[data-id]"); if (!b) return;
  k.preventDefault(); openDetails(b.dataset.id, b);
});

/* ====================================================================== drawers */
function openDrawer(id) { ["drawer", "invite", "settings"].forEach(d => { if (d !== id) $(d).hidden = true; }); closePop(); $(id).hidden = false; showScrim(() => closeDrawer(id)); }
function closeDrawer(id) { if ($(id).hidden) return; $(id).hidden = true; hideScrim(); if (id === "drawer") { ui.sel = null; render(); } }
addEventListener("keydown", k => {
  if (k.key !== "Escape") return;
  if (popOpen()) return closePop();
  ["drawer", "invite", "settings"].forEach(closeDrawer);
  closeSide(); $("meMenu").hidden = true;
});

/* ---- editor ---- */
let edId = null;
const fPicker = createPicker($("fPeople"));
let fType = TYPE_KEYS[0], addingType = false;
const drawTypePick = () => {
  const keys = typeKeys(fScope);
  $("fType").innerHTML = [...keys, ...(fType && !keys.includes(fType) ? [fType] : [])].map(k => `<button type="button" role="radio" class="tag" style="--c:${typeColor(k, fScope)}" data-ftype="${esc(k)}" aria-checked="${k === fType}">${esc(typeName(k, fScope))}</button>`).join("") +
    (addingType ? `<span class="newtype"><input id="ntName" class="sm" placeholder="اسم النوع، مثلاً: زيارة ميدانية"><button type="button" class="chip-btn" data-ntsave>ضيف</button><button type="button" class="link" data-ntcancel>إلغاء</button></span>` : `<button type="button" class="chip-btn" data-newtype>+ نوع جديد</button>`);
  if (addingType) setTimeout(() => $("ntName")?.focus(), 0);
};
function addTypeFromEditor() {
  const name = $("ntName")?.value.trim(); if (!name) return;
  const list = store.typeList(fScope), key = "t-" + uid().slice(0, 8);
  store.saveTypes([...list, { key, name, color: TYPE_PALETTE[list.length % TYPE_PALETTE.length] }], fScope);
  addingType = false; setType(key); snack(fScope === "private" ? `اتضاف «${name}» لأنواعك الخاصة` : `اتضاف نوع «${name}» للمؤسسة كلها`);
}
$("fType").onclick = e => {
  const b = e.target.closest("[data-ftype]"); if (b) return setType(b.dataset.ftype);
  if (e.target.closest("[data-newtype]")) { addingType = true; drawTypePick(); }
  if (e.target.closest("[data-ntcancel]")) { addingType = false; drawTypePick(); }
  if (e.target.closest("[data-ntsave]")) addTypeFromEditor();
};
$("fType").addEventListener("keydown", e => { if (e.target.id === "ntName" && e.key === "Enter") { e.preventDefault(); addTypeFromEditor(); } });
const setType = k => { fType = k; drawTypePick(); };
const syncNo = () => { $("fS").disabled = $("fE").disabled = $("fNo").checked; };
$("fNo").onchange = syncNo;
$("fS").addEventListener("change", () => { const a = parseHM($("fS").value), b = parseHM($("fE").value); if (a != null && (b == null || b <= a)) $("fE").value = hm(Math.min(23.75, a + 1)); });

/* ---- repeat on chosen weekdays ---- */
$("fRepDays").innerHTML = [6, 0, 1, 2, 3, 4, 5].map(d => `<label><input type="checkbox" value="${d}">${DAY_NAMES[d]}</label>`).join("");
function recurDates() {
  const start = $("fDate").value, until = $("fRepUntil").value, every = +$("fRepEvery").value || 1;
  const days = new Set([...$("fRepDays").querySelectorAll("input:checked")].map(i => +i.value));
  if (!start || !until || until < start || !days.size) return [];
  const ws = weekStart(start, S().weekStartDow), out = [];
  for (let d = start, n = 0; d <= until && n < 400; d = addDays(d, 1), n++) {
    const wk = Math.floor((fromISO(d) - fromISO(ws)) / 864e5 / 7);
    if (days.has(dow(d)) && wk % every === 0) out.push(d);
  }
  return out;
}
function syncRep() {
  $("repBox").hidden = !$("fRepOn").checked;
  if (!$("fRepOn").checked) return;
  const list = recurDates();
  $("fRepInfo").textContent = !list.length ? "اختار يوم واحد على الأقل، وتاريخ نهاية بعد البداية." :
    list.length > 120 ? `ده كتير (${ar(list.length)} ميعاد). قرّب تاريخ النهاية.` :
    `هيتعمل ${ar(list.length)} ميعاد: من ${dayName(list[0])} ${dateLabel(list[0])} لحد ${dayName(list[list.length - 1])} ${dateLabel(list[list.length - 1])}.`;
}
$("fRepOn").onchange = () => {
  if ($("fRepOn").checked && !$("fRepDays").querySelector("input:checked")) { const d = dow($("fDate").value || ui.focus); $("fRepDays").querySelector(`input[value="${d}"]`).checked = true; }
  if (!$("fRepUntil").value) $("fRepUntil").value = addDays($("fDate").value || ui.focus, 27);
  syncRep();
};
["fRepDays", "fRepEvery", "fRepUntil"].forEach(id => $(id).addEventListener("change", syncRep));
$("fDate").addEventListener("change", syncRep);

let fScope = "private";
$("fScopeWrap").addEventListener("click", e => {
  const b = e.target.closest("[data-fscope]"); if (!b) return;
  fScope = b.dataset.fscope;
  if (!typeKeys(fScope).includes(fType)) fType = typeKeys(fScope)[0];
  drawTypePick();
  $("fScopeWrap").querySelectorAll("[data-fscope]").forEach(x => x.setAttribute("aria-pressed", x === b));
  $("fPeopleGrp").hidden = fScope === "private"; $("saveInvite").hidden = fScope === "private"; $("privNote").hidden = fScope !== "private";
  $("dTitle").textContent = fScope === "private" ? "ميعاد خاص بيك" : "ميعاد للمؤسسة";
});
function openEditor(id, preset = {}) {
  const e = id ? store.get(id) : null;
  edId = e?.id || null;
  const v = e || { title: preset.title || "", details: "", room: "", count: null, date: preset.date || ui.focus, type: typeKeys(fScope).includes(preset.type) ? preset.type : typeKeys(fScope)[0], start: preset.start === undefined ? 9 : preset.start, end: preset.end ?? ((preset.start ?? 9) + 1), attendees: preset.attendees || [] };
  if (e && !store.canEdit(e)) { openDetails(e.id); return; }
  fScope = e ? e.scope : (preset.scope || newScope());
  $("dTitle").textContent = e ? "تعديل الميعاد" : fScope === "private" ? "ميعاد خاص بيك" : "ميعاد للمؤسسة";
  $("fScopeWrap").hidden = !admin() || !!e;
  $("fScopeWrap").querySelectorAll("[data-fscope]").forEach(b => b.setAttribute("aria-pressed", b.dataset.fscope === fScope));
  $("fPeopleGrp").hidden = fScope === "private";
  $("saveInvite").hidden = fScope === "private" || !admin();
  $("privNote").hidden = fScope !== "private";
  $("fTitle").value = v.title; $("fSub").value = v.details; $("fRoom").value = v.room; $("fN").value = v.count ?? "";
  $("fDate").value = v.date; setType(v.type);
  $("fNo").checked = v.start == null; $("fS").value = hm(v.start ?? 9); $("fE").value = hm(v.end ?? 10); syncNo();
  $("repWrap").hidden = !!e; $("fRepOn").checked = false; $("fRepUntil").value = ""; $("fRepEvery").value = "1";
  $("fRepDays").querySelectorAll("input").forEach(i => i.checked = false); syncRep();
  fPicker.set(v.attendees);
  $("delete").hidden = !e; $("err").textContent = "";
  $("rooms").innerHTML = [...new Map(store.live().filter(x => x.room).map(x => [roomKey(x.room), x.room])).values()].map(r => `<option value="${esc(r)}">`).join("");
  ui.sel = edId; openDrawer("drawer");
  setTimeout(() => (v.title ? $("fRoom") : $("fTitle")).focus(), 40);
}
$("dClose").onclick = () => closeDrawer("drawer");
function readForm() {
  fPicker.flush();
  const title = $("fTitle").value.trim(), no = $("fNo").checked, a = parseHM($("fS").value), b = parseHM($("fE").value), nv = $("fN").value.trim();
  if (!title) return { error: "اكتب اسم الميعاد", focus: "fTitle" };
  if (!$("fDate").value) return { error: "اختار اليوم", focus: "fDate" };
  if (!no && (a == null || b == null)) return { error: "حدد وقت البداية والنهاية", focus: "fS" };
  if (!no && b <= a) return { error: "وقت النهاية لازم يكون بعد البداية", focus: "fE" };
  if (nv !== "" && (!(+nv >= 0) || !Number.isInteger(+nv))) return { error: "العدد لازم يكون رقم صحيح", focus: "fN" };
  return { title, details: $("fSub").value.trim(), room: $("fRoom").value.trim(), count: nv === "" ? null : +nv, date: $("fDate").value, type: fType, start: no ? null : a, end: no ? null : b, attendees: fScope === "private" ? [] : fPicker.get(), scope: fScope };
}
function saveForm() {
  const f = readForm();
  if (f.error) { $("err").textContent = f.error; $(f.focus)?.focus(); return null; }
  const before = edId ? store.get(edId).attendees.map(a => a.email) : [];
  const added = f.attendees.filter(a => !before.includes(a.email));
  if (added.length) store.invited(added);
  let e;
  if (edId) e = store.update(edId, f);
  else if ($("fRepOn").checked) {
    const dates = recurDates();
    if (!dates.length) { $("err").textContent = "اختار أيام التكرار وتاريخ النهاية"; return null; }
    if (dates.length > 120) { $("err").textContent = "التكرار ده كتير أوي، قرّب تاريخ النهاية"; return null; }
    const series = uid();
    store.snap();
    dates.forEach((d, i) => { const x = store.add({ ...f, date: d, series }, { record: false }); if (i === 0) e = x; });
    snack(`اتعملوا ${ar(dates.length)} مواعيد`, { action: undoAction });
    return { e, added, repeated: true };
  } else e = store.add(f);
  return { e, added };
}
$("edForm").addEventListener("submit", ev => {
  ev.preventDefault();
  const wasGoogle = edId && store.get(edId)?.gcalId;
  const r = saveForm(); if (!r) return;
  closeDrawer("drawer");
  if (!r.repeated) snack(edId ? "اتحفظ" : `اتضاف «${r.e.title}»`, { action: undoAction });
  if (wasGoogle) autoPushGoogle(r.e);
});
$("saveInvite").onclick = () => {
  const r = saveForm(); if (!r) return;
  closeDrawer("drawer");
  openInvite({ ids: [r.e.id], people: r.e.attendees });
};
$("delete").onclick = () => { const e = store.get(edId); if (e) removeEvent(e); };

/* ---- invite (one event or many) ---- */
const iPicker = createPicker($("iPeople"), { onChange: () => renderInvite() });
let iSel = new Set();
const drawITypes = () => { $("iType").innerHTML = `<option value="">حسب النوع…</option>` + TYPE_KEYS.map(k => `<option value="${esc(k)}">${esc(typeName(k))} بس</option>`).join(""); };
function invitePool() {
  const r = $("iRange").value, base = store.live().filter(e => e.scope === "org" && (S().scope === "mine" ? store.isMine(e) : true));
  if (r === "month") return base.filter(e => e.date.slice(0, 7) === ui.focus.slice(0, 7));
  const from = r === "next" ? addDays(weekDays()[0], 7) : weekDays()[0];
  return base.filter(e => e.date >= from && e.date < addDays(from, 7));
}
function openInvite({ ids = [], people = [] } = {}) {
  if (!admin()) { snack("الدعوات على مواعيد المؤسسة للأدمن بس."); return; }
  iPicker.set(people); drawITypes();
  const first = ids.length ? store.get(ids[0]) : null;
  $("iRange").value = first && first.date.slice(0, 7) !== weekDays()[0].slice(0, 7) && !weekDays().includes(first.date) ? "month" : "week";
  if (first && !weekDays().includes(first.date) && $("iRange").value !== "month") $("iRange").value = "month";
  iSel = new Set(ids.length ? ids : invitePool().map(e => e.id));
  $("iTitle").textContent = ids.length === 1 ? `ادعي ناس على «${first.title}»` : "دعوة جماعية";
  $("iErr").textContent = "";
  $("iWays").querySelector(api.online() ? '[value="planner"]' : '[value="google"]').checked = true;
  $("iWays").querySelector('[value="planner"]').closest("label").hidden = !api.online();
  $("iNote").value = "";
  openDrawer("invite"); renderInvite();
  setTimeout(() => iPicker.focus(), 40);
}
function renderInvite() {
  const pool = invitePool().sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? 99) - (b.start ?? 99));
  iSel.forEach(id => { if (!pool.some(e => e.id === id) && !store.get(id)) iSel.delete(id); });
  const extra = [...iSel].map(id => store.get(id)).filter(e => e && !pool.includes(e)); // keep a preselected event even outside the range
  const list = [...extra, ...pool];
  const ppl = iPicker.get();
  let html = "", last = "";
  list.forEach(e => {
    if (e.date !== last) { html += `<h4>${dayName(e.date)} ${dateLabel(e.date)}</h4>`; last = e.date; }
    const all = ppl.length && ppl.every(p => e.attendees.some(a => a.email === p.email));
    html += `<label class="erow" style="--c:${typeColor(e.type)}"><input type="checkbox" data-iid="${e.id}" ${iSel.has(e.id) ? "checked" : ""}><i></i><span>${esc(e.title)}${all ? ` <span class="already">مدعوين بالفعل</span>` : ""}</span><small>${e.start == null ? "مش محدد" : fmt(e.start) + " – " + fmtP(e.end)}</small></label>`;
  });
  $("iList").innerHTML = html || `<p class="pk-empty">مفيش مواعيد في الفترة دي.</p>`;
  $("iCount").textContent = `${ar(iSel.size)} من ${ar(list.length)}`;
  const way = $("iWays").querySelector("input:checked").value, n = iSel.size * ppl.length;
  $("iGo").textContent = { planner: ppl.length ? `ابعت الإيميل لـ ${ar(ppl.length)}` : "ابعت", google: n ? `ابعت ${ar(n)} دعوة` : "ابعت", mail: "افتح الإيميل", ics: "نزّل الملف", add: "ضيفهم" }[way];
  $("iNoteWrap").hidden = way !== "planner";
  $("iGo").disabled = !iSel.size || !ppl.length;
}
$("iList").addEventListener("change", e => { const c = e.target.closest("[data-iid]"); if (!c) return; c.checked ? iSel.add(c.dataset.iid) : iSel.delete(c.dataset.iid); renderInvite(); });
$("iAll").onclick = () => { invitePool().forEach(e => iSel.add(e.id)); renderInvite(); };
$("iNone").onclick = () => { iSel.clear(); renderInvite(); };
$("iType").onchange = () => { const t = $("iType").value; if (t) iSel = new Set(invitePool().filter(e => e.type === t).map(e => e.id)); $("iType").value = ""; renderInvite(); };
$("iRange").onchange = () => { iSel = new Set(invitePool().map(e => e.id)); renderInvite(); };
$("iWays").onchange = renderInvite;
$("iClose").onclick = $("iCancel").onclick = () => closeDrawer("invite");
$("invForm").addEventListener("submit", async x => {
  x.preventDefault();
  iPicker.flush();
  const ppl = iPicker.get(), way = $("iWays").querySelector("input:checked").value;
  const list = [...iSel].map(id => store.get(id)).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? 99) - (b.start ?? 99));
  if (!ppl.length) return ($("iErr").textContent = "اختار شخص واحد على الأقل");
  if (!list.length) return ($("iErr").textContent = "علّم على ميعاد واحد على الأقل");
  // 1. put the people on every event (one undo step), remember them for next time
  store.snap();
  list.forEach(e => {
    const add = ppl.filter(p => !e.attendees.some(a => a.email === p.email)).map(p => ({ email: p.email, name: p.name, status: "needsAction" }));
    if (add.length) store.update(e.id, { attendees: [...e.attendees, ...add] }, { record: false });
  });
  store.invited(ppl);
  const fresh = list.map(e => store.get(e.id));
  const who = ppl.length === 1 ? personLabel(ppl[0]) : `${ar(ppl.length)} أشخاص`;

  if (way === "add") { closeDrawer("invite"); return snack(`اتضاف ${who} على ${ar(list.length)} ميعاد`, { action: undoAction }); }
  if (way === "planner") {
    $("iGo").disabled = true; $("iErr").innerHTML = `<span class="mute">بنبعت الإيميلات…</span>`;
    try {
      const r = await api.sendInvites(fresh.map(e => e.id), ppl, $("iNote").value.trim());
      if (r.failed?.length) { $("iErr").textContent = `اتبعت لـ ${ar(r.sent.length)}، ومتبعتش لـ: ${r.failed.join("، ")}`; $("iGo").disabled = false; return; }
      closeDrawer("invite");
      return snack(`اتبعتت الدعوة لـ ${who}. ردودهم هتظهر على المواعيد أول ما يدوسوا.`, { ms: 6000 });
    } catch (err) {
      $("iGo").disabled = false;
      $("iErr").textContent = { mail_quota: "خلصت حصة الإيميلات النهارده (جوجل بتسمح بعدد محدود في اليوم). جرّب بكره أو ابعت من تقويم جوجل.", events_not_saved_yet: "المواعيد لسه بتتحفظ في الشيت، استنى ثانية وجرّب تاني." }[err.code] || ("مقدرناش نبعت: " + err.message + ". الناس اتضافوا على المواعيد، وتقدر تجرب تاني.");
      return;
    }
  }
  if (way === "ics") {
    const org = S().organizer || store.me.email;
    download(`invites-${fresh[0].date}.ics`, buildICS(fresh, { tz: S().tz, organizer: org, method: "REQUEST", name: "دعوات" }), "text/calendar;charset=utf-8");
    closeDrawer("invite"); return snack(`نزل ملف فيه ${ar(list.length)} ميعاد، ابعته لـ ${who} كمرفق`, { ms: 6000 });
  }
  if (way === "mail") {
    const lines = fresh.map(e => `• ${dayName(e.date)} ${dateLabel(e.date)}، ${e.start == null ? "الوقت لسه مش محدد" : fmtP(e.start) + " – " + fmtP(e.end)}: ${e.title}${e.room ? " (" + e.room + ")" : ""}`);
    const links = fresh.map(e => `${e.title}: ${googleUrl({ ...e, attendees: [] }, S())}`);
    const body = ["أهلاً،", "", "معزوم على:", ...lines, "", "تضيف أي ميعاد لتقويمك من هنا:", ...links].join("\n");
    const to = ppl.map(p => p.email).join(","), subject = encodeURIComponent(list.length === 1 ? `دعوة: ${fresh[0].title}` : `دعوة: ${ar(list.length)} مواعيد`);
    let url = `mailto:${to}?subject=${subject}&body=${encodeURIComponent(body)}`;
    if (url.length > 1900) {
      try { await navigator.clipboard.writeText(body); } catch { /* ignore */ }
      url = `mailto:${to}?subject=${subject}&body=${encodeURIComponent(["أهلاً،", "", "معزوم على:", ...lines, "", "(الصق اللينكات هنا)"].join("\n"))}`;
      if (url.length > 1900) url = `mailto:${to}?subject=${subject}`;
      snack("الرسالة طويلة، فنسختها كلها. الصقها في الإيميل.", { ms: 7000 });
    }
    closeDrawer("invite"); location.href = url; return;
  }
  // google
  try { if (!gcal.isConnected()) await gcal.connect(G()); }
  catch (err) { $("iErr").textContent = gErr(err) + ". الناس اتضافوا على المواعيد هنا، وتقدر تبعت بعد ما توصّل جوجل."; return; }
  $("iGo").disabled = true;
  $("iErr").innerHTML = `<span class="mute">بنبعت…</span><div class="prog"><i style="width:0"></i></div>`;
  let ok = 0; const failed = [];
  for (const e of fresh) {
    if (e.gcalOwner && e.gcalOwner !== store.me.email) { failed.push(`«${e.title}» بتاع تقويم ${store.nameOf(e.gcalOwner) || e.gcalOwner}`); continue; }
    try { await pushGoogle(store.get(e.id), true); ok++; } catch (err) { failed.push(`«${e.title}»: ${err.message}`); }
    const bar = $("iErr").querySelector(".prog i"); if (bar) bar.style.width = ((ok + failed.length) / fresh.length * 100) + "%";
  }
  if (failed.length) { $("iErr").textContent = `اتبعت ${ar(ok)}، ومتبعتش ${ar(failed.length)}: ${failed.slice(0, 3).join("، ")}`; $("iGo").disabled = false; return; }
  closeDrawer("invite");
  snack(`جوجل بعت الدعوات لـ ${who} على ${ar(ok)} ميعاد`, { ms: 6000 });
});

/* ====================================================================== Google Calendar */
const gErr = err => "جوجل: " + (err.message || err);
async function pushGoogle(e, notify) {
  const g = await gcal.pushEvent(e, G(), notify ? S().sendUpdates : "none");
  const statuses = new Map((g.attendees || []).map(a => [a.email.toLowerCase(), a.responseStatus]));
  store.update(e.id, { gcalId: g.id, gcalOwner: store.me.email, attendees: e.attendees.map(a => ({ ...a, status: statuses.get(a.email) || a.status })) }, { record: false });
}
async function autoPushGoogle(e) {
  if (!e?.gcalId || e.gcalOwner !== store.me.email || !gcal.isConnected()) return;
  try { await pushGoogle(e, true); } catch (err) { snack(gErr(err), { ms: 6000 }); }
}
function renderGoogle() {
  const on = gcal.isConnected();
  $("gDot").classList.toggle("on", on);
  $("gText").textContent = on ? "متوصل بتقويمك" : "مش متوصل";
  $("gConnect").textContent = on ? "افصل" : "وصّل تقويم جوجل";
  $("gPull").disabled = !on;
}
gcal.onAuth(renderGoogle);
$("gConnect").onclick = async () => {
  if (gcal.isConnected()) { gcal.disconnect(); return; }
  try { await gcal.connect(G()); snack("اتوصل بتقويم جوجل"); } catch (err) { snack(gErr(err), { ms: 6000 }); }
};
$("gPull").onclick = async () => {
  const wd = weekDays();
  try {
    const items = await gcal.pullRange(addDays(wd[0], -7), addDays(wd[6], 28), G());
    let n = 0;
    items.forEach(g => {
      const local = store.events.find(e => e.gcalId === g.gcalId) || (g.id && store.get(g.id)); if (!local) return;
      const st = new Map(g.attendees.map(a => [a.email, a.status]));
      const next = local.attendees.map(a => ({ ...a, status: st.get(a.email) || a.status }));
      if (JSON.stringify(next) !== JSON.stringify(local.attendees)) { store.update(local.id, { attendees: next }, { record: false }); n++; }
    });
    snack(n ? `اتحدثت الردود على ${ar(n)} ميعاد` : "مفيش ردود جديدة");
  } catch (err) { snack(gErr(err), { ms: 6000 }); }
};

/* ====================================================================== my events in my calendar */
// 1) A private .ics address any calendar app can subscribe to (refreshes on Google's schedule).
// 2) Auto-sync: while the planner is open, a copy of each of my events goes to my Google Calendar with a reminder.
const FEED_NOTE = "اللينك ده سرّي: أي حد معاه يقدر يشوف جدولك. لو اتنشر، اعمل لينك جديد والقديم هيبطّل.";
let feedUrl = "", feedArm = false;
const feedErr = err => err.code === "bad_session" ? "سجّل دخول تاني" : (err.message === "Failed to fetch" ? "النت فاصل" : err.message);
async function getFeed(reset = false) { if (!feedUrl || reset) feedUrl = await api.feedLink(reset); return feedUrl; }
function showFeed(u, msg) {
  $("fMsg").innerHTML = `${esc(msg)}<input class="feedurl" readonly dir="ltr" value="${esc(u)}" aria-label="لينك الاشتراك">`;
  const i = $("fMsg").querySelector("input"); i.onfocus = () => i.select();
}
$("fGoogle").onclick = async () => {
  const w = window.open("about:blank", "_blank"); // opened inside the click so it isn't blocked
  try {
    const u = await getFeed();
    const g = "https://calendar.google.com/calendar/r?cid=" + encodeURIComponent(u.replace(/^https:/, "webcal:"));
    if (w) w.location.href = g; else location.href = g;
    showFeed(u, "في الصفحة اللي اتفتحت دوس «إضافة». لو جوجل ماقبلوش، انسخ اللينك ده وضيفه من «تقاويم أخرى ← من عنوان URL»:");
  } catch (err) { w?.close(); snack("مقدرناش نجيب اللينك: " + feedErr(err), { ms: 6000 }); }
};
$("fCopy").onclick = async () => {
  try {
    const u = await getFeed();
    let copied = false; try { await navigator.clipboard.writeText(u); copied = true; } catch {}
    showFeed(u, copied ? "اتنسخ. الصقه في التقويم (جوجل: «تقاويم أخرى ← من عنوان URL»، الآيفون: الإعدادات ← التقويم ← الحسابات ← إضافة تقويم مشترك):" : "انسخ اللينك ده:");
    if (copied) snack("اتنسخ اللينك");
  } catch (err) { snack("مقدرناش نجيب اللينك: " + feedErr(err), { ms: 6000 }); }
};
$("fReset").onclick = async () => {
  if (!feedArm) { feedArm = true; $("fReset").textContent = "متأكد؟ القديم هيبطّل"; setTimeout(() => { feedArm = false; $("fReset").textContent = "لينك جديد"; }, 5000); return; }
  feedArm = false; $("fReset").textContent = "لينك جديد";
  try { const u = await getFeed(true); showFeed(u, "ده اللينك الجديد، والقديم بطّل. شيل الاشتراك القديم من تقويمك وضيف ده:"); }
  catch (err) { snack("مقدرناش نعمل لينك جديد: " + feedErr(err), { ms: 6000 }); }
};

const clock = ms => new Date(ms).toLocaleTimeString("ar-EG", { hour: "numeric", minute: "2-digit" });
function renderMyCal(st = gsync.getState()) {
  const s = S(), dot = $("gsDot"), txt = $("gsText"), btn = $("gsNow");
  $("gAuto").checked = !!s.gAuto; $("gRemind").value = String(s.gRemind ?? 30); $("gRemind").disabled = !s.gAuto;
  dot.className = "dot"; btn.hidden = true; btn.textContent = "وصّل وكمّل";
  if (!s.gAuto) { txt.textContent = "مقفول"; return; }
  if (!gcal.isConnected() || st.error === "need_auth") { dot.classList.add("warn"); txt.textContent = "واقف لحد ما توصّل جوجل"; btn.hidden = false; return; }
  if (st.error) { dot.classList.add("bad"); txt.textContent = "جوجل: " + st.error; btn.hidden = false; btn.textContent = "جرّب تاني"; return; }
  dot.classList.add("on"); txt.textContent = st.at ? `${ar(st.count)} ميعاد في تقويمك · آخر تحديث ${clock(st.at)}` : "بيسجّل…";
}
let nagAt = 0;
gsync.onState(st => {
  renderMyCal(st);
  if (S().gAuto && st.error === "need_auth" && Date.now() - nagAt > 30 * 60e3) {
    nagAt = Date.now();
    snack("تسجيل مواعيدك في تقويم جوجل واقف", { ms: 12000, action: { label: "وصّل", fn: resumeSync } });
  }
});
async function resumeSync() {
  try { await gcal.connect(G(), { silent: true }); gsync.syncNow(S()); }
  catch (err) { snack(gErr(err), { ms: 6000 }); }
}
$("gsNow").onclick = resumeSync;
$("gAuto").onchange = async () => {
  if ($("gAuto").checked) {
    try { if (!gcal.isConnected()) await gcal.connect(G()); }
    catch (err) { $("gAuto").checked = false; snack(gErr(err), { ms: 6000 }); return; }
    store.saveSettings({ gAuto: true }); renderMyCal(); gsync.syncNow(S());
    snack("هنسجّل مواعيدك في تقويم جوجل");
  } else {
    store.saveSettings({ gAuto: false }); renderMyCal();
    if (gcal.isConnected()) snack("بطّلنا التسجيل. المواعيد اللي اتسجّلت لسه في تقويمك.", { ms: 9000, action: { label: "امسحها من تقويمي", fn: async () => {
      try { const n = await gsync.removeAll(S()); snack(`اتمسح ${ar(n)} ميعاد من تقويمك`); } catch (err) { snack(gErr(err), { ms: 6000 }); }
    } } });
  }
};
$("gRemind").onchange = () => { store.saveSettings({ gRemind: +$("gRemind").value }); gsync.schedule(S(), 300); };
gcal.onAuth(on => { renderMyCal(); if (on) gsync.schedule(S(), 300); });
store.on(kind => { if (kind !== "settings" && kind !== "me") gsync.schedule(S()); });

/* ====================================================================== settings + account */
$("sStart").innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${fmtP(h)}</option>`).join("");
$("sEnd").innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h + 1}">${fmtP(h + 1 === 24 ? 0 : h + 1)}</option>`).join("");
$("sDays").innerHTML = [6, 0, 1, 2, 3, 4, 5].map(d => `<label><input type="checkbox" value="${d}">${DAY_NAMES[d]}</label>`).join("");
// Two editors with the same shape: the organisation's list (admins) and my own list (everyone).
const tEd = { org: { draft: [], list: "sTypes" }, private: { draft: [], list: "sPTypes" } };
function drawTypesEditor(sc) {
  const ed = tEd[sc], used = {};
  store.live().filter(e => (sc === "private") === (e.scope === "private")).forEach(e => used[e.type] = (used[e.type] || 0) + 1);
  $(ed.list).innerHTML = ed.draft.map((t, i) => `<div class="trow"><button type="button" class="sw" data-tcolor="${i}" style="--c:${t.color}" aria-label="غيّر اللون"></button><input data-tname="${i}" value="${esc(t.name)}" aria-label="اسم النوع"><span class="n">${used[t.key] ? ar(used[t.key]) + " ميعاد" : ""}</span><button type="button" class="icon" data-tdel="${i}" aria-label="امسح النوع" ${ed.draft.length < 2 ? "disabled" : ""}>✕</button></div>`).join("");
}
["org", "private"].forEach(sc => {
  const ed = tEd[sc], el = $(ed.list);
  el.addEventListener("click", e => {
    const c = e.target.closest("[data-tcolor]");
    if (c) { const t = ed.draft[+c.dataset.tcolor]; t.color = TYPE_PALETTE[(TYPE_PALETTE.indexOf(t.color) + 1) % TYPE_PALETTE.length]; drawTypesEditor(sc); }
    const d = e.target.closest("[data-tdel]"); if (d) { ed.draft.splice(+d.dataset.tdel, 1); drawTypesEditor(sc); }
  });
  el.addEventListener("input", e => { const n = e.target.closest("[data-tname]"); if (n) ed.draft[+n.dataset.tname].name = n.value; });
  $(sc === "org" ? "sAddType" : "sAddPType").onclick = () => {
    ed.draft.push({ key: "t-" + uid().slice(0, 8), name: "", color: TYPE_PALETTE[ed.draft.length % TYPE_PALETTE.length] });
    drawTypesEditor(sc); el.querySelector(`[data-tname="${ed.draft.length - 1}"]`)?.focus();
  };
});
function saveTypeEditors() {
  ["org", "private"].forEach(sc => {
    if (sc === "org" && !admin()) return;
    const list = tEd[sc].draft.filter(t => t.name.trim());
    const cur = store.typeList(sc).map(t => [t.key, t.name, t.color].join("|")).join(",");
    if (list.length && list.map(t => [t.key, t.name.trim(), t.color].join("|")).join(",") !== cur) store.saveTypes(list, sc);
  });
}
function openSettings(section) {
  const s = S();
  ["org", "private"].forEach(sc => { tEd[sc].draft = store.typeList(sc).map(t => ({ key: t.key, name: t.name, color: t.color })); drawTypesEditor(sc); });
  $("sTypesGrp").hidden = !admin();
  drawMembers();
  if (section) setTimeout(() => $(section === "ptypes" ? "sPTypesGrp" : "sTypesGrp").scrollIntoView({ block: "start" }), 50);
  $("sWho").innerHTML = `${avatar(store.me, "lg")}<span><b>${esc(store.me.name || "")}</b><small>${esc(store.me.email)}</small></span><span style="flex:1"></span><button type="button" class="btn" id="switchAcc">غيّر الحساب</button>`;
  $("sName").value = store.me.name || "";
  $("sStart").value = s.startHour; $("sEnd").value = s.endHour; $("sWeek").value = s.weekStartDow; $("sSnap").value = s.snapMinutes; $("sTz").value = s.tz; $("sSend").value = s.sendUpdates;
  $("sDays").querySelectorAll("input").forEach(i => i.checked = s.workDays.includes(+i.value));
  $("themeSeg").querySelectorAll("[data-theme]").forEach(b => b.setAttribute("aria-pressed", b.dataset.theme === s.theme));
  $("sData").textContent = api.online() ? `كل المواعيد والمدعوين متخزنين في شيت جوجل، ونسخة على الجهاز عشان يفتح بسرعة ويشتغل من غير نت. ${store.pending() ? ar(store.pending()) + " تعديل مستني يترفع." : "كله مترفع."}` : "الشيت لسه مش مربوط، فالمواعيد محفوظة على الجهاز ده بس.";
  $("sSheet").hidden = !SHEET_URL || !admin(); $("sSheet").href = admin() ? SHEET_URL : "#";
  $("sMyCal").hidden = !api.online(); $("fMsg").innerHTML = FEED_NOTE; feedArm = false; $("fReset").textContent = "لينك جديد";
  renderGoogle(); renderMyCal(); openDrawer("settings");
}
$("sClose").onclick = $("sCancel").onclick = () => closeDrawer("settings");
let roleDraft = {};
function drawMembers() {
  roleDraft = {};
  const me = store.me.email;
  $("sRole").textContent = admin() ? "انت أدمن: تقدر تعمل وتعدّل مواعيد المؤسسة وتبعت دعوات." : store.inOrg() ? "انت عضو: بتشوف مواعيد المؤسسة وترد على دعواتك، وتعمل مواعيدك الخاصة في «جدولي». مواعيد المؤسسة بيعدّلها الأدمن بس." : api.online() ? "انت بتستخدم التقويم لنفسك. مواعيدك وأنواعك محدش يشوفها غيرك." : "";
  $("sJoinGrp").hidden = store.inOrg() || !api.online();
  $("sMembers").hidden = $("sMembersLbl").hidden = !admin();
  if (!admin()) return;
  $("sMembers").innerHTML = store.members.slice().sort((a, b) => (b.role === "admin") - (a.role === "admin") || (a.name || a.email).localeCompare(b.name || b.email, "ar")).map(m => `
    <div class="mrow">${avatar(m, "xs")}<span class="nm">${esc(m.name || m.email)}${m.email === me ? ' <span class="mute">(انت)</span>' : ""}<small>${esc(m.email)}</small></span>
      <select data-role="${esc(m.email)}" class="sm" aria-label="صلاحية ${esc(m.name || m.email)}"><option value="personal"${m.role !== "admin" && m.role !== "member" ? " selected" : ""}>مش في المؤسسة</option><option value="member"${m.role === "member" ? " selected" : ""}>عضو</option><option value="admin"${m.role === "admin" ? " selected" : ""}>أدمن</option></select></div>`).join("");
}
$("sJoinGo").onclick = () => joinOrg($("sJoinCode").value);
$("sMembers").addEventListener("change", e => { const s = e.target.closest("[data-role]"); if (s) roleDraft[s.dataset.role] = s.value; });
$("themeSeg").onclick = e => { const b = e.target.closest("[data-theme]"); if (!b) return; store.saveSettings({ theme: b.dataset.theme }); applyTheme(); $("themeSeg").querySelectorAll("[data-theme]").forEach(x => x.setAttribute("aria-pressed", x === b)); };
$("setForm").addEventListener("submit", x => {
  x.preventDefault();
  const a = +$("sStart").value, b = +$("sEnd").value, tz = $("sTz").value.trim() || "Africa/Cairo";
  if (b - a < 2) return snack("اليوم لازم يكون ساعتين على الأقل");
  if (!validTz(tz)) return snack("المنطقة الزمنية مش معروفة، جرّب Africa/Cairo");
  const days = [...$("sDays").querySelectorAll("input:checked")].map(i => +i.value);
  store.saveSettings({ startHour: a, endHour: b, weekStartDow: +$("sWeek").value, snapMinutes: +$("sSnap").value, tz, sendUpdates: $("sSend").value, workDays: days.length ? days : [6, 0, 1, 2, 3, 4] });
  const nm = $("sName").value.trim(); if (nm && nm !== store.me.name) store.renameMe(nm);
  Object.entries(roleDraft).forEach(([email, role]) => {
    const m = store.members.find(x => x.email === email); if (!m || m.role === role) return;
    if (role !== "admin" && !store.members.some(x => x.email !== email && x.role === "admin")) { snack("لازم يفضل أدمن واحد على الأقل"); return; }
    m.role = role; m.updatedAt = store.now(); store.outbox.members[email] = 1;
    if (email === store.me.email) store.setRole(role);
  });
  store.persist(); if (Object.keys(roleDraft).length) store.emit("people");
  saveTypeEditors();
  closeDrawer("settings"); snack("اتحفظت الإعدادات"); render();
});
$("settings").addEventListener("click", e => { if (e.target.id === "switchAcc") switchAccount(); });
function switchAccount() {
  closeDrawer("settings"); $("meMenu").hidden = true;
  if (store.pending() && api.online()) api.sync();
  store.signOut(); showLogin();
}
$("meBtn").onclick = e => {
  const m = $("meMenu");
  if (!m.hidden) { m.hidden = true; return; }
  m.innerHTML = `<div class="mhead">${avatar(store.me, "lg")}<span><b>${esc(store.me.name || "")}</b><small>${esc(store.me.email)}</small></span></div>
    <button data-m="settings">الإعدادات</button>${SHEET_URL && admin() ? `<button data-m="sheet">افتح الشيت</button>` : ""}${admin() ? `<button data-m="bulk">دعوة جماعية</button>` : ""}<button data-m="switch">غيّر الحساب</button>`;
  m.hidden = false;
  const r = e.currentTarget.getBoundingClientRect();
  m.style.top = (r.bottom + 6) + "px"; m.style.left = Math.max(8, r.left) + "px";
};
$("meMenu").onclick = e => {
  const a = e.target.closest("[data-m]")?.dataset.m; if (!a) return;
  $("meMenu").hidden = true;
  if (a === "settings") openSettings();
  if (a === "sheet" && admin()) open(SHEET_URL, "_blank", "noopener");
  if (a === "bulk") openInvite();
  if (a === "switch") switchAccount();
};
document.addEventListener("click", e => { if (!$("meMenu").hidden && !e.target.closest("#meMenu,#meBtn")) $("meMenu").hidden = true; });

/* ---- data: export / import ---- */
$("exportIcs").onclick = () => {
  const wd = new Set(weekDays()), list = scoped().filter(e => wd.has(e.date));
  download(`week-${weekDays()[0]}.ics`, buildICS(list, { tz: S().tz, organizer: store.me.email, name: "مخطط الأسبوع" }), "text/calendar;charset=utf-8");
  snack(`نزل ${ar(list.length)} ميعاد`);
};
$("exportJson").onclick = () => download(`week-planner-backup-${todayISO()}.json`, JSON.stringify({ app: "week-planner", version: 2, exportedAt: new Date().toISOString(), events: store.events, contacts: store.contacts, groups: store.groups }, null, 2), "application/json");
$("importFile").onchange = async ev => {
  const file = ev.target.files[0]; ev.target.value = ""; if (!file) return;
  try {
    const text = await file.text();
    let incoming;
    if (/\.json$/i.test(file.name) || /^\s*[[{]/.test(text)) { const j = JSON.parse(text); incoming = Array.isArray(j) ? j : j.events; (j.contacts || []).forEach(c => store.upsertContact(c, { invited: false, quiet: true })); }
    else incoming = parseICS(text, S().tz);
    if (!Array.isArray(incoming)) throw new Error("الملف مش نسخة احتياطية من المخطط");
    store.snap(); let n = 0;
    incoming.forEach(x => { const e = normalizeEvent(x); if (!e.date) return; if (store.get(e.id)) store.update(e.id, e, { record: false }); else store.add({ ...e, owner: e.owner || store.me.email }, { record: false }); n++; });
    closeDrawer("settings"); snack(`اتستورد ${ar(n)} ميعاد`, { action: undoAction });
  } catch (err) { snack("مش قادرين نقرا الملف: " + err.message, { ms: 6000 }); }
};

/* ====================================================================== toolbar + keys */
$("add").onclick = $("fab").onclick = () => openEditor(null, { date: ui.view === "day" ? ui.focus : (weekDays().find(d => d >= todayISO() && S().workDays.includes(dow(d))) || weekDays()[0]) });
$("bulkBtn").onclick = () => { closeSide(); openInvite(); };
$("undo").onclick = () => snack(store.undo() ? "رجعنا خطوة" : "مفيش حاجة ترجعها");
$("copy").onclick = async () => {
  const days = ui.view === "day" ? [ui.focus] : weekDays();
  const txt = days.map(d => {
    const l = scoped().filter(e => e.date === d && matches(e)).sort((x, y) => (x.start ?? 99) - (y.start ?? 99));
    return l.length ? `${dayName(d)} ${dateLabel(d)}\n` + l.map(e => "• " + (e.start != null ? fmt(e.start) + " – " + fmt(e.end) + ": " : "(من غير وقت) ") + e.title + (e.room ? " – " + e.room : "")).join("\n") : "";
  }).filter(Boolean).join("\n\n");
  try { await navigator.clipboard.writeText(txt || "مفيش مواعيد"); snack("اتنسخ، تقدر تلزقه في واتساب"); } catch { snack("النسخ مش متاح هنا"); }
};
addEventListener("keydown", k => {
  if (!store.me || !$("drawer").hidden || !$("invite").hidden || !$("settings").hidden || popOpen()) return;
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName);
  if ((k.ctrlKey || k.metaKey) && k.key.toLowerCase() === "z" && !typing) { k.preventDefault(); k.shiftKey ? store.redo() : $("undo").click(); return; }
  if (typing || k.ctrlKey || k.metaKey || k.altKey) return;
  const key = k.key.toLowerCase();
  if (key === "n" || key === "ى") { k.preventDefault(); $("add").click(); }
  else if (key === "t" || key === "ف") $("today").click();
  else if (key === "m" || key === "ة") { store.saveSettings({ scope: S().scope === "mine" ? "org" : "mine" }); render(); }
  else if (key === "i" || key === "ه") { k.preventDefault(); openInvite(); }
  else if (k.key === "ArrowLeft") shift(1);
  else if (k.key === "ArrowRight") shift(-1);
  else if (k.key === "/") { k.preventDefault(); $("q").focus(); }
  else if (/^[1-5]$/.test(k.key)) setView(VIEWS[+k.key - 1].id);
});
let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (!drag) render(); }, 150); });

/* ====================================================================== boot */
store.load();
applyTheme();
readHash();
if (isMobile() && !location.hash) ui.view = "day";
if (store.me) startApp(); else showLogin();
