// Every point of view renders from the same context, so filters, clashes and edits stay in step.
import { esc, ar, fmt, fmtP, dur, dayName, dateLabel, addDays, weekStart, fromISO, dow, DAY_NAMES, TYPES, personLabel, roomKey } from "./util.js";
import { isDirty } from "./store.js";

export const VIEWS = [
  { id: "timeline", name: "الخط الزمني", hint: "الأيام صفوف والساعات بالعرض — اسحب عشان تغيّر الوقت أو اليوم" },
  { id: "columns", name: "أعمدة الأسبوع", hint: "زي تقويم جوجل: الأيام أعمدة والساعات لتحت — اسحب أو دوس على مكان فاضي" },
  { id: "day", name: "يوم واحد", hint: "يوم واحد بالتفصيل — دوس على مكان فاضي عشان تضيف ميعاد" },
  { id: "month", name: "الشهر", hint: "الشهر كله — دوس على أي يوم عشان تفتحه" },
  { id: "agenda", name: "القائمة", hint: "كل المواعيد بالترتيب، مع ردود المدعوين وحالة المزامنة" },
  { id: "rooms", name: "القاعات", hint: "مين في أنهي قاعة كل يوم — التعارض في نفس القاعة بالأحمر" },
  { id: "people", name: "الأشخاص", hint: "جدول كل مدعو، وردّه على كل دعوة، ولو محجوز في ميعادين في نفس الوقت" },
  { id: "heat", name: "الزحمة", hint: "كل خانة نص ساعة، واللون بيغمق كل ما المواعيد المتداخلة تزيد" },
];

const sortT = (a, b) => (a.start ?? 99) - (b.start ?? 99) || a.title.localeCompare(b.title, "ar");
const timeTxt = e => e.start == null ? "مش محدد" : fmt(e.start) + " – " + fmtP(e.end);
const meta = e => [e.room && esc(e.room), e.count != null && ar(e.count) + " فرد", e.attendees.length && ar(e.attendees.length) + " مدعو"].filter(Boolean).join(" · ");
const rsvp = a => `<span class="rsvp ${esc(a.status || "needsAction")}" title="${esc(a.email)}">${esc(personLabel(a))}</span>`;

function lanes(items) {
  const out = [];
  items.slice().sort((x, y) => x.start - y.start || y.end - x.end).forEach(e => {
    let l = 0; while (out[l] && out[l].some(o => o.start < e.end && e.start < o.end)) l++;
    (out[l] = out[l] || []).push(e); e._l = l;
  });
  return Math.max(out.length, 1);
}
function split(ctx, date) {
  const S = ctx.s.startHour, E = ctx.s.endHour;
  const all = ctx.events.filter(e => e.date === date);
  const timed = all.filter(e => e.start != null && e.end > S && e.start < E);
  const open = all.filter(e => !timed.includes(e));
  return { timed, open };
}
const chip = (e, ctx) => `<button type="button" class="chip ${e.type}" data-id="${e.id}" title="${esc(e.title)}">${esc(e.title)}${e.start != null ? " · " + timeTxt(e) : ""}${meta(e) ? " · " + meta(e) : ""}</button>`;

function nowMarker(ctx, date, axis) {
  if (date !== ctx.now.date) return "";
  const { startHour: S, endHour: E } = ctx.s, h = ctx.now.h;
  if (h < S || h > E) return "";
  const p = (h - S) / (E - S) * 100;
  return `<div class="now" style="${axis === "h" ? "right" : "top"}:${p}%"></div>`;
}

function block(e, ctx, axis, L) {
  const { startHour: S, endHour: E } = ctx.s, span = E - S;
  const a = Math.max(S, e.start), b = Math.min(E, e.end);
  const p1 = (a - S) / span * 100, p2 = (b - S) / span * 100;
  const cls = `ev ${e.type}${ctx.clashes.set.has(e.id) ? " clash" : ""}${ctx.sel === e.id ? " sel" : ""}`;
  const body = `<strong>${esc(e.title)}</strong><em>${timeTxt(e)}${e.details ? " · " + esc(e.details) : ""}</em><em>${meta(e) || "&nbsp;"}</em>`;
  const style = axis === "h"
    ? `right:${p1}%;width:calc(${p2 - p1}% - 3px);top:${6 + e._l * 52}px;height:48px`
    : `top:${p1}%;height:calc(${p2 - p1}% - 2px);right:calc(${e._l * 100 / L}% + 1px);width:calc(${100 / L}% - 3px)`;
  return `<div role="button" tabindex="0" class="${cls}" data-id="${e.id}" style="${style}" title="${esc(e.title)} · ${timeTxt(e)}">${body}<span class="rz" data-rz="1" aria-hidden="true"></span></div>`;
}

/* ---------- 1. timeline: days as rows ---------- */
export function timeline(ctx) {
  const { startHour: S, endHour: E } = ctx.s, span = E - S;
  const hrs = Array.from({ length: span + 1 }, (_, i) => S + i);
  const narrow = innerWidth <= 640;
  const ticks = hrs.filter((h, i) => !narrow || i % 2 === 0).map(h => `<span style="right:${(h - S) / span * 100}%">${fmt(h)}</span>`).join("");
  const grid = hrs.map(h => `<b style="right:${(h - S) / span * 100}%"></b>`).join("");
  let html = `<div class="axis"><div></div><div class="ticks">${ticks}</div></div>`;
  ctx.days.forEach(date => {
    const { timed, open } = split(ctx, date);
    const L = lanes(timed), hot = timed.some(e => ctx.clashes.set.has(e.id));
    const hours = timed.reduce((s, e) => s + (e.end - e.start), 0);
    const th = timed.length ? L * 52 + 10 : 44;
    html += `<div class="row"><div class="day${hot ? " hot" : ""}${date === ctx.now.date ? " today" : ""}" data-goto="${date}" title="افتح اليوم">${dayName(date)}<small>${dateLabel(date)}${hours ? " · " + dur(0, hours) : ""}</small></div>
      <div><div class="track" data-axis="h" data-date="${date}" style="height:${th}px"><div class="grid">${grid}</div>${nowMarker(ctx, date, "h")}${timed.map(e => block(e, ctx, "h", L)).join("")}</div>
      ${open.length ? `<div class="chips"><span class="lbl">بدون وقت:</span>${open.map(e => chip(e, ctx)).join("")}</div>` : ""}</div></div>`;
  });
  return html;
}

/* ---------- 2 & 3. columns: days as columns (week or single day) ---------- */
export function columns(ctx, days = ctx.days) {
  const { startHour: S, endHour: E } = ctx.s, span = E - S;
  const H = span * 44, min = days.length === 1 ? "260px" : "112px";
  const hrs = Array.from({ length: span + 1 }, (_, i) => S + i);
  const lines = hrs.map(h => `<i style="top:${(h - S) / span * 100}%"></i>` + (h < E ? `<i class="half" style="top:${(h + .5 - S) / span * 100}%"></i>` : "")).join("");
  const cells = days.map(date => {
    const { timed, open } = split(ctx, date);
    const L = lanes(timed), hot = timed.some(e => ctx.clashes.set.has(e.id));
    return {
      head: `<div class="colhead${hot ? " hot" : ""}${date === ctx.now.date ? " today" : ""}" data-goto="${date}">${dayName(date)}<small>${dateLabel(date)}</small></div>`,
      chips: `<div class="chips cc">${open.map(e => chip(e, ctx)).join("")}</div>`,
      track: `<div class="track cc" data-axis="v" data-date="${date}" style="height:${H}px"><div class="grid">${lines}</div>${nowMarker(ctx, date, "v")}${timed.map(e => block(e, ctx, "v", L)).join("")}</div>`,
    };
  });
  const gut = `<div class="gut" style="height:${H}px">${hrs.map(h => `<span style="top:${(h - S) / span * 100}%">${fmtP(h)}</span>`).join("")}</div>`;
  return `<div class="cols" style="grid-template-columns:58px repeat(${days.length},minmax(${min},1fr));min-width:calc(58px + ${days.length} * ${min})">
    <div></div>${cells.map(c => c.head).join("")}
    <div class="lbl" style="font-size:11px;align-self:center">بدون وقت</div>${cells.map(c => c.chips).join("")}
    ${gut}${cells.map(c => c.track).join("")}</div>`;
}
export const day = ctx => columns(ctx, [ctx.focus]);

/* ---------- 4. month ---------- */
export function month(ctx) {
  const a = fromISO(ctx.focus); const first = `${a.getUTCFullYear()}-${String(a.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const start = weekStart(first, ctx.s.weekStartDow), m = a.getUTCMonth();
  const heads = Array.from({ length: 7 }, (_, i) => `<div class="mh">${DAY_NAMES[(ctx.s.weekStartDow + i) % 7]}</div>`).join("");
  let cells = "";
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i === 35 && fromISO(d).getUTCMonth() !== m) break;
    const list = ctx.events.filter(e => e.date === d).sort(sortT);
    const out = fromISO(d).getUTCMonth() !== m, off = !ctx.s.workDays.includes(dow(d));
    cells += `<div class="mcell${out ? " out" : ""}${off ? " off" : ""}${d === ctx.now.date ? " today" : ""}" data-goto="${d}">
      <span class="mnum">${ar(fromISO(d).getUTCDate())}</span>
      ${list.slice(0, 3).map(e => `<button type="button" class="mev ${e.type}${ctx.clashes.set.has(e.id) ? " clash" : ""}" data-open="${e.id}" title="${esc(e.title)} · ${timeTxt(e)}">${e.start != null ? fmt(e.start) + " " : ""}${esc(e.title)}</button>`).join("")}
      ${list.length > 3 ? `<span class="more">+${ar(list.length - 3)} كمان</span>` : ""}</div>`;
  }
  return `<div class="month">${heads}${cells}</div>`;
}

/* ---------- 5. agenda ---------- */
export function agenda(ctx) {
  const syncOn = !!ctx.s.clientId;
  let html = "", any = false;
  ctx.weekDays.forEach(date => {
    const list = ctx.events.filter(e => e.date === date).sort(sortT);
    if (!list.length && !ctx.s.workDays.includes(dow(date))) return;
    any = any || list.length > 0;
    const hrs = list.filter(e => e.start != null).reduce((s, e) => s + e.end - e.start, 0);
    html += `<h3>${dayName(date)} <small>${dateLabel(date)}${hrs ? " · " + dur(0, hrs) : ""}</small></h3>`;
    if (!list.length) html += `<div class="arow" style="cursor:default;color:var(--mute)" data-new-date="${date}"><span class="t">—</span><span>فاضي · دوس تضيف ميعاد</span></div>`;
    list.forEach(e => {
      const sync = e.gcalId ? (isDirty(e) ? `<span class="badge warn">متعدّل بعد المزامنة</span>` : `<span class="badge ok">على جوجل</span>`) : syncOn ? `<span class="badge">مش على جوجل</span>` : "";
      html += `<div class="arow${ctx.clashes.set.has(e.id) ? " clash" : ""}" data-open="${e.id}" role="button" tabindex="0">
        <span class="t">${timeTxt(e)}${e.start != null ? `<br><small>${dur(e.start, e.end)}</small>` : ""}</span>
        <span><span class="n"><span class="dot-k ${e.type}"></span>${esc(e.title)}</span>${e.details ? ` <span class="m">· ${esc(e.details)}</span>` : ""}
          <span class="m" style="display:block">${[TYPES[e.type], e.room && esc(e.room), e.count != null && ar(e.count) + " فرد"].filter(Boolean).join(" · ")}</span>
          ${e.attendees.length ? `<span class="who" style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">${e.attendees.map(rsvp).join("")}</span>` : ""}</span>
        <span class="r" style="display:grid;gap:4px;justify-items:end">${ctx.clashes.set.has(e.id) ? `<span class="badge" style="color:var(--brick);border-color:var(--brick)">تعارض</span>` : ""}${sync}</span></div>`;
    });
  });
  return any || html ? html.replace(/^/, `<div class="agenda">`) + "</div>" : `<p class="empty">مفيش مواعيد في الأسبوع ده.</p>`;
}

/* ---------- 6. rooms ---------- */
export function rooms(ctx) {
  const evs = ctx.events.filter(e => ctx.days.includes(e.date));
  const map = new Map();
  evs.forEach(e => { const k = roomKey(e.room); if (!map.has(k)) map.set(k, e.room || ""); });
  const keys = [...map.keys()].sort((a, b) => (a === "") - (b === "") || a.localeCompare(b, "ar"));
  if (!keys.length) return `<p class="empty">مفيش مواعيد في الأسبوع ده.</p>`;
  const head = `<tr><th>القاعة</th>${ctx.days.map(d => `<th>${dayName(d)}<br><small>${dateLabel(d)}</small></th>`).join("")}</tr>`;
  const rows = keys.map(k => {
    const mine = evs.filter(e => roomKey(e.room) === k);
    const hrs = mine.filter(e => e.start != null).reduce((s, e) => s + e.end - e.start, 0);
    const tds = ctx.days.map(d => {
      const list = mine.filter(e => e.date === d).sort(sortT);
      const hot = k !== "" && list.some((x, i) => list.some((y, j) => i !== j && x.start != null && y.start != null && x.start < y.end && y.start < x.end));
      return `<td class="${hot ? "hot" : ""}">${list.map(e => `<button type="button" class="cell-ev ${e.type}${ctx.clashes.set.has(e.id) ? " clash" : ""}" data-open="${e.id}">${esc(e.title)}<small>${timeTxt(e)}</small></button>`).join("")}</td>`;
    }).join("");
    return `<tr><th>${k === "" ? "<span style='color:var(--mute)'>من غير قاعة</span>" : esc(map.get(k))}<small>${hrs ? dur(0, hrs) + " حجز" : ""} · ${ar(mine.length)} ميعاد</small></th>${tds}</tr>`;
  }).join("");
  return `<table class="matrix"><thead>${head}</thead><tbody>${rows}</tbody></table>`;
}

/* ---------- 7. people ---------- */
export function people(ctx) {
  const evs = ctx.events.filter(e => ctx.days.includes(e.date));
  const ppl = new Map();
  evs.forEach(e => e.attendees.forEach(a => { if (!ppl.has(a.email)) ppl.set(a.email, { ...a, name: a.name || ctx.s.contacts.find(c => c.email === a.email)?.name || "" }); }));
  if (!ppl.size) return `<p class="empty">لسه مفيش مدعوين في الأسبوع ده. افتح أي ميعاد وضيف إيميلات المدعوين، وهتلاقي هنا جدول كل واحد وردّه على الدعوة.</p>`;
  const head = `<tr><th>الشخص</th>${ctx.days.map(d => `<th>${dayName(d)}<br><small>${dateLabel(d)}</small></th>`).join("")}</tr>`;
  const rows = [...ppl.values()].sort((a, b) => personLabel(a).localeCompare(personLabel(b), "ar")).map(p => {
    const mine = evs.filter(e => e.attendees.some(a => a.email === p.email));
    const hrs = mine.filter(e => e.start != null).reduce((s, e) => s + e.end - e.start, 0);
    const pending = mine.filter(e => (e.attendees.find(a => a.email === p.email).status || "needsAction") === "needsAction").length;
    const tds = ctx.days.map(d => {
      const list = mine.filter(e => e.date === d).sort(sortT);
      const hot = list.some((x, i) => list.some((y, j) => i !== j && x.start != null && y.start != null && x.start < y.end && y.start < x.end));
      return `<td class="${hot ? "hot" : ""}">${list.map(e => { const st = e.attendees.find(a => a.email === p.email).status || "needsAction"; return `<button type="button" class="cell-ev ${e.type}" data-open="${e.id}">${esc(e.title)}<small>${timeTxt(e)} · <span class="rsvp ${st}" style="background:transparent;border:0;padding:0">${{ accepted: "موافق", declined: "معتذر", tentative: "يمكن", needsAction: "مستني رد" }[st] || st}</span></small></button>`; }).join("")}</td>`;
    }).join("");
    return `<tr><th><span dir="auto">${esc(personLabel(p))}</span><small dir="ltr" style="text-align:right">${esc(p.email)}</small><small>${hrs ? dur(0, hrs) : "—"}${pending ? " · " + ar(pending) + " مستني رد" : ""}</small></th>${tds}</tr>`;
  }).join("");
  return `<table class="matrix"><thead>${head}</thead><tbody>${rows}</tbody></table>`;
}

/* ---------- 8. heat ---------- */
export function heat(ctx) {
  const { startHour: S, endHour: E } = ctx.s, slots = (E - S) * 2;
  let html = `<div class="heat" style="grid-template-columns:70px repeat(${slots},minmax(14px,1fr))"><div></div>`;
  for (let h = S; h < E; h++) html += `<div class="hl" style="grid-column:span 2">${fmt(h)}</div>`;
  let peak = { n: 0 };
  ctx.days.forEach(date => {
    html += `<div class="hd">${dayName(date)}</div>`;
    const list = ctx.events.filter(e => e.date === date && e.start != null);
    for (let i = 0; i < slots; i++) {
      const a = S + i / 2, b = a + .5;
      const here = list.filter(e => e.start < b && a < e.end);
      if (here.length > peak.n) peak = { n: here.length, date, a };
      const t = here.length ? here.map(e => e.title).join("، ") : "فاضي";
      html += `<div class="hc${here.length > 1 ? " hot" : ""}" data-n="${Math.min(here.length, 3)}" data-new-date="${date}" data-new-h="${a}" title="${dayName(date)} ${fmtP(a)}: ${esc(t)}">${here.length ? ar(here.length) : ""}</div>`;
    }
  });
  html += `</div>`;
  const note = peak.n > 1 ? `أزحم وقت: ${dayName(peak.date)} الساعة ${fmtP(peak.a)} فيه ${ar(peak.n)} مواعيد في نفس الوقت.` : peak.n ? "مفيش وقت فيه أكتر من ميعاد في نفس اللحظة." : "مفيش مواعيد محددة الوقت.";
  return html + `<p class="heatnote">${note} دوس على أي خانة فاضية عشان تحجزها.</p>`;
}

export const RENDER = { timeline, columns, day, month, agenda, rooms, people, heat };
