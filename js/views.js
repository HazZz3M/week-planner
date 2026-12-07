// Calendar views. Each one renders from the same ctx, so scope, filters and clashes stay in step.
import { esc, ar, fmt, fmtP, dur, dayName, dateLabel, addDays, weekStart, fromISO, dow, DAY_NAMES, MONTHS, TYPES, TYPE_COLOR, typeName, typeColor, personLabel, roomKey, avatar } from "./util.js?v=202612071226";

export const VIEWS = [
  { id: "week", name: "أسبوع" },
  { id: "day", name: "يوم" },
  { id: "month", name: "شهر" },
  { id: "agenda", name: "قائمة" },
  { id: "insights", name: "تحليل" },
];
export { TYPE_COLOR };
const STATUS = { accepted: "موافق", declined: "معتذر", tentative: "يمكن", needsAction: "مستني رد" };

const sortT = (a, b) => (a.start ?? 99) - (b.start ?? 99) || a.title.localeCompare(b.title, "ar");
export const timeTxt = e => e.start == null ? "الوقت مش محدد" : `${fmt(e.start)} – ${fmtP(e.end)}`;
export const rsvp = a => `<span class="rs ${esc(a.status || "needsAction")}" title="${esc(a.email)} · ${STATUS[a.status] || STATUS.needsAction}">${avatar(a)}${esc(personLabel(a))}</span>`;

function lanes(items) {
  const out = [];
  items.slice().sort((x, y) => x.start - y.start || y.end - x.end).forEach(e => {
    let l = 0; while (out[l] && out[l].some(o => o.start < e.end && e.start < o.end)) l++;
    (out[l] = out[l] || []).push(e); e._l = l;
  });
  items.forEach(e => { let span = 1; for (let l = e._l + 1; l < out.length; l++) { if (out[l].some(o => o.start < e.end && e.start < o.end)) break; span++; } e._span = span; });
  return Math.max(out.length, 1);
}
function avs(e, ctx) {
  const ppl = e.attendees.length ? e.attendees : ctx.scope === "org" && e.owner ? [{ email: e.owner, name: ctx.nameOf(e.owner) }] : [];
  if (!ppl.length) return "";
  return `<span class="avs">${ppl.slice(0, 4).map(a => avatar(a)).join("")}${ppl.length > 4 ? `<span class="more">+${ar(ppl.length - 4)}</span>` : ""}</span>`;
}
const cls = (e, ctx) => {
  const mine = e.owner !== ctx.me && e.attendees.find(a => a.email === ctx.me);
  return `${e.type}${ctx.clashes.set.has(e.id) ? " clash" : ""}${ctx.sel === e.id ? " sel" : ""}${mine ? ` inv rs-${mine.status || "needsAction"}` : ""}${e.scope === "private" ? " priv" : ""}`;
};
export const pill = (e, ctx, extra = "") => `<button type="button" class="pill ${cls(e, ctx)}" style="--c:${typeColor(e.type, e.scope)}" data-id="${e.id}" ${extra} title="${esc(e.title)} · ${timeTxt(e)}">${e.start != null ? `<span>${fmt(e.start)}</span>` : ""}<span style="overflow:hidden;text-overflow:ellipsis">${esc(e.title)}</span></button>`;

/* ---------------- week & day ---------------- */
export function week(ctx, days = ctx.days) {
  const { startHour: S, endHour: E } = ctx.s, span = E - S, H = ctx.hourH;
  const n = days.length, min = n === 1 ? "280px" : "118px";
  let html = `<div class="wk" style="--n:${n};--min:${min}">`;
  html += `<div class="corner"></div>` + days.map(d => {
    const hot = ctx.clashes.list.filter(c => c.date === d && (ctx.inView(c.x) || ctx.inView(c.y))).length;
    return `<div class="dh${d === ctx.today ? " today" : ""}${ctx.s.workDays.includes(dow(d)) ? "" : " off"}" data-goto="${d}" title="افتح اليوم"><span class="dn">${dayName(d)}</span><span class="dd">${ar(fromISO(d).getUTCDate())}</span><span class="hot">${hot ? ar(hot) + " تعارض" : ""}</span></div>`;
  }).join("");
  html += `<div class="allday-l">من غير<br>وقت</div>` + days.map(d => {
    const list = ctx.events.filter(e => e.date === d && (e.start == null || e.end <= S || e.start >= E)).sort(sortT);
    return `<div class="allday" data-date="${d}">${list.map(e => pill(e, ctx)).join("")}</div>`;
  }).join("");
  html += `<div class="gut" style="height:${span * H}px">${Array.from({ length: span }, (_, i) => i ? `<span style="top:${i * H}px">${fmtP(S + i)}</span>` : "").join("")}</div>`;
  html += days.map(d => {
    const timed = ctx.events.filter(e => e.date === d && e.start != null && e.end > S && e.start < E);
    const L = lanes(timed);
    const blocks = timed.map(e => {
      const a = Math.max(S, e.start), b = Math.min(E, e.end), h = (b - a) * H - 2, w = 100 / L;
      const style = `--c:${typeColor(e.type, e.scope)};top:${(a - S) * H}px;height:${h}px;inset-inline-start:calc(${e._l * w}% + 2px);width:calc(${e._span * w}% - 5px)`;
      return `<div role="button" tabindex="0" class="ev ${cls(e, ctx)}${h < 40 ? " short" : ""}" data-id="${e.id}" style="${style}"><b>${esc(e.title)}</b><span class="t">${timeTxt(e)}</span>${e.room ? `<span class="r">${esc(e.room)}</span>` : ""}${h >= 70 ? avs(e, ctx) : ""}<span class="rz" data-rz="1" aria-hidden="true"></span></div>`;
    }).join("");
    const now = d === ctx.today && ctx.nowH >= S && ctx.nowH <= E ? `<div class="now" style="top:${(ctx.nowH - S) * H}px"></div>` : "";
    return `<div class="col${ctx.s.workDays.includes(dow(d)) ? "" : " off"}" data-date="${d}" style="height:${span * H}px">${now}${blocks}</div>`;
  }).join("");
  return html + `</div>`;
}
export const day = ctx => week(ctx, [ctx.focus]);

/* ---------------- month ---------------- */
export function month(ctx) {
  const a = fromISO(ctx.focus), m = a.getUTCMonth();
  const first = `${a.getUTCFullYear()}-${String(m + 1).padStart(2, "0")}-01`;
  const start = weekStart(first, ctx.s.weekStartDow);
  let html = `<div class="month">` + Array.from({ length: 7 }, (_, i) => `<div class="mh">${DAY_NAMES[(ctx.s.weekStartDow + i) % 7]}</div>`).join("");
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i === 35 && fromISO(d).getUTCMonth() !== m) break;
    const list = ctx.events.filter(e => e.date === d).sort(sortT);
    html += `<div class="mc${fromISO(d).getUTCMonth() !== m ? " out" : ""}${d === ctx.today ? " today" : ""}" data-goto="${d}"><span class="mn">${ar(fromISO(d).getUTCDate())}</span>${list.slice(0, 3).map(e => pill(e, ctx, 'data-open="1"')).join("")}${list.length > 3 ? `<span class="more">+${ar(list.length - 3)} كمان</span>` : ""}</div>`;
  }
  return html + `</div>`;
}

/* ---------------- agenda ---------------- */
export function agenda(ctx) {
  let html = `<div class="agenda">`, any = false;
  for (let i = 0; i < 14; i++) {
    const d = addDays(ctx.weekDays[0], i);
    const list = ctx.events.filter(e => e.date === d).sort(sortT);
    if (!list.length && (!ctx.s.workDays.includes(dow(d)) || d < ctx.today)) continue;
    any = any || list.length > 0;
    const f = fromISO(d);
    html += `<div class="ag-day${d === ctx.today ? " today" : ""}"><div class="ag-d" data-goto="${d}"><b>${ar(f.getUTCDate())}</b><span>${dayName(d)}<br>${MONTHS[f.getUTCMonth()]}</span></div><div class="ag-list">`;
    if (!list.length) html += `<div class="ag-empty">فاضي <button class="link" data-new-date="${d}">ضيف ميعاد</button></div>`;
    list.forEach(e => {
      const meta = [typeName(e.type, e.scope), e.room && esc(e.room), e.count != null && ar(e.count) + " فرد", ctx.scope === "org" && e.owner && "ضافه " + esc(ctx.nameOf(e.owner) || e.owner.split("@")[0])].filter(Boolean).join("، ");
      html += `<div class="ag ${cls(e, ctx)}" style="--c:${typeColor(e.type, e.scope)}" data-id="${e.id}" data-open="1" role="button" tabindex="0">
        <span class="tm">${e.start == null ? "مش محدد" : `${fmt(e.start)} – ${fmtP(e.end)}`}</span><span class="ag-bar"></span>
        <span><span class="ttl">${esc(e.title)}</span>${e.details ? ` <span class="sub">— ${esc(e.details)}</span>` : ""}<span class="sub" style="display:block">${meta}</span>
        ${e.attendees.length ? `<span class="ppl">${e.attendees.map(rsvp).join("")}</span>` : ""}</span><span class="rsv"></span></div>`;
    });
    html += `</div></div>`;
  }
  if (!any) html += `<div class="empty-state"><b>مفيش مواعيد في الأسبوعين دول</b><span>${ctx.scope === "mine" ? "جدولك فاضي. جرّب «المؤسسة» عشان تشوف مواعيد الكل، أو ضيف ميعاد." : "دوس «ميعاد جديد» عشان تبدأ."}</span></div>`;
  return html + `</div>`;
}

/* ---------------- insights ---------------- */
export function insights(ctx) {
  const sub = ctx.sub || "rooms";
  const evs = ctx.events.filter(e => ctx.days.includes(e.date));
  const hrs = evs.filter(e => e.start != null).reduce((s, e) => s + e.end - e.start, 0);
  const cl = ctx.clashes.list.filter(c => ctx.days.includes(c.date) && (ctx.inView(c.x) || ctx.inView(c.y)));
  const invitees = new Set(evs.flatMap(e => e.attendees.map(a => a.email)));
  const pending = evs.reduce((n, e) => n + e.attendees.filter(a => (a.status || "needsAction") === "needsAction").length, 0);
  const untimed = evs.filter(e => e.start == null).length;
  let html = `<div class="ins"><div class="stats">
    <div class="stat"><b>${ar(evs.length)}</b><span>ميعاد</span></div>
    <div class="stat"><b>${dur(0, hrs) || ar(0)}</b><span>ساعات محجوزة</span></div>
    <div class="stat${cl.length ? " bad" : ""}"><b>${ar(cl.length)}</b><span>تعارض</span></div>
    <div class="stat"><b>${ar(untimed)}</b><span>من غير وقت</span></div>
    <div class="stat"><b>${ar(invitees.size)}</b><span>مدعوين</span></div>
    <div class="stat"><b>${ar(pending)}</b><span>مستنيين رد</span></div></div>
    <div class="ins-h"><div class="seg" id="insSeg">${[["rooms", "القاعات"], ["people", "الأشخاص"], ["heat", "الزحمة"]].map(([k, n]) => `<button data-sub="${k}" aria-selected="${sub === k}">${n}</button>`).join("")}</div></div>`;
  html += sub === "rooms" ? rooms(ctx, evs) : sub === "people" ? people(ctx, evs) : heat(ctx);
  if (cl.length) html += `<div class="clist"><h3 style="font-size:15px;margin:8px 0 0">التعارضات</h3>` + cl.map(c => {
    const why = [c.sameRoom && `في نفس القاعة (${esc(c.x.room)})`, c.people.length && `${ar(c.people.length)} مدعو في الاتنين`].filter(Boolean).join("، ");
    return `<div class="citem" data-id="${c.x.id}" data-open="1"><b>${dayName(c.date)} ${dateLabel(c.date)}:</b> «${esc(c.x.title)}» و«${esc(c.y.title)}» متداخلين من ${fmt(Math.max(c.x.start, c.y.start))} لـ ${fmtP(Math.min(c.x.end, c.y.end))}${why ? "، " + why : ""}</div>`;
  }).join("") + `</div>`;
  return html + `</div>`;
}
const head = ctx => `<tr><th></th>${ctx.days.map(d => `<th>${dayName(d)}<br><small>${dateLabel(d)}</small></th>`).join("")}</tr>`;
const overlap = list => list.some((x, i) => list.some((y, j) => i !== j && x.start != null && y.start != null && x.start < y.end && y.start < x.end));
function rooms(ctx, evs) {
  const map = new Map(); evs.forEach(e => { const k = roomKey(e.room); if (!map.has(k)) map.set(k, e.room); });
  const keys = [...map.keys()].sort((a, b) => (a === "") - (b === "") || a.localeCompare(b, "ar"));
  if (!keys.length) return `<div class="empty-state"><span>مفيش مواعيد في الأسبوع ده.</span></div>`;
  return `<div class="tbl-wrap"><table class="tbl"><thead>${head(ctx)}</thead><tbody>${keys.map(k => {
    const mine = evs.filter(e => roomKey(e.room) === k);
    const hrs = mine.filter(e => e.start != null).reduce((s, e) => s + e.end - e.start, 0);
    return `<tr><th>${k ? esc(map.get(k)) : `<span class="mute">من غير مكان</span>`}<small>${ar(mine.length)} ميعاد${hrs ? "، " + dur(0, hrs) : ""}</small></th>${ctx.days.map(d => {
      const l = mine.filter(e => e.date === d).sort(sortT);
      return `<td class="${k && overlap(l) ? "hot" : ""}">${l.map(e => pill(e, ctx, 'data-open="1"')).join("")}</td>`;
    }).join("")}</tr>`;
  }).join("")}</tbody></table></div>`;
}
function people(ctx, evs) {
  const ppl = new Map();
  evs.forEach(e => {
    if (e.owner && !ppl.has(e.owner)) ppl.set(e.owner, { email: e.owner, name: ctx.nameOf(e.owner) });
    e.attendees.forEach(a => { if (!ppl.has(a.email)) ppl.set(a.email, { ...a, name: a.name || ctx.nameOf(a.email) }); });
  });
  if (!ppl.size) return `<div class="empty-state"><span>لسه مفيش حد على مواعيد الأسبوع ده.</span></div>`;
  return `<div class="tbl-wrap"><table class="tbl"><thead>${head(ctx)}</thead><tbody>${[...ppl.values()].sort((a, b) => personLabel(a).localeCompare(personLabel(b), "ar")).map(p => {
    const mine = evs.filter(e => e.owner === p.email || e.attendees.some(a => a.email === p.email));
    const hrs = mine.filter(e => e.start != null).reduce((s, e) => s + e.end - e.start, 0);
    const waiting = mine.filter(e => (e.attendees.find(a => a.email === p.email)?.status) === "needsAction").length;
    return `<tr><th><div class="who-cell">${avatar(p)}<span>${esc(personLabel(p))}<small>${dur(0, hrs) || "—"}${waiting ? `، ${ar(waiting)} مستني رده` : ""}</small></span></div></th>${ctx.days.map(d => {
      const l = mine.filter(e => e.date === d).sort(sortT);
      return `<td class="${overlap(l) ? "hot" : ""}">${l.map(e => pill(e, ctx, 'data-open="1"')).join("")}</td>`;
    }).join("")}</tr>`;
  }).join("")}</tbody></table></div>`;
}
function heat(ctx) {
  const { startHour: S, endHour: E } = ctx.s, slots = (E - S) * 2;
  let html = `<div class="tbl-wrap"><div class="heat" style="grid-template-columns:76px repeat(${slots},minmax(12px,1fr))"><div></div>`;
  for (let h = S; h < E; h++) html += `<div class="hl" style="grid-column:span 2">${fmt(h)}</div>`;
  ctx.days.forEach(d => {
    html += `<div class="hd">${dayName(d)}</div>`;
    const list = ctx.events.filter(e => e.date === d && e.start != null);
    for (let i = 0; i < slots; i++) {
      const a = S + i / 2, here = list.filter(e => e.start < a + .5 && a < e.end);
      html += `<div class="hc${here.length > 1 ? " hot" : ""}" data-n="${Math.min(here.length, 3)}" data-new-date="${d}" data-new-h="${a}" title="${dayName(d)} ${fmtP(a)}: ${esc(here.map(e => e.title).join("، ") || "فاضي")}">${here.length ? ar(here.length) : ""}</div>`;
    }
  });
  return html + `</div></div><p class="mute" style="font-size:13px">كل خانة نص ساعة. دوس على خانة فاضية عشان تحجزها.</p>`;
}

/* ---------------- side panel bits ---------------- */
export function mini(ctx, monthIso) {
  const a = fromISO(monthIso), m = a.getUTCMonth();
  const first = `${a.getUTCFullYear()}-${String(m + 1).padStart(2, "0")}-01`;
  const start = weekStart(first, ctx.s.weekStartDow);
  const has = new Set(ctx.events.map(e => e.date)), wk = new Set(ctx.weekDays);
  let g = Array.from({ length: 7 }, (_, i) => `<span>${"حنثرخجس"[(ctx.s.weekStartDow + i) % 7]}</span>`).join("");
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i === 35 && fromISO(d).getUTCMonth() !== m) break;
    const c = [fromISO(d).getUTCMonth() !== m && "out", d === ctx.today && "today", has.has(d) && "has", wk.has(d) && "wk", d === ctx.weekDays[0] && "ws", d === ctx.weekDays[6] && "we"].filter(Boolean).join(" ");
    g += `<button type="button" class="${c}" data-mini="${d}">${ar(fromISO(d).getUTCDate())}</button>`;
  }
  return `<div class="mini-h"><button class="icon" data-mini-nav="-1" aria-label="الشهر اللي فات">›</button><b>${MONTHS[m]} ${ar(a.getUTCFullYear())}</b><button class="icon" data-mini-nav="1" aria-label="الشهر الجاي">‹</button></div><div class="mini-g">${g}</div>`;
}
export function upNext(ctx) {
  const now = ctx.today, h = ctx.nowH;
  const list = ctx.events.filter(e => e.date > now || (e.date === now && (e.start == null || e.end > h))).sort((a, b) => a.date.localeCompare(b.date) || sortT(a, b)).slice(0, 4);
  if (!list.length) return `<p class="empty-s">مفيش حاجة جاية.</p>`;
  return list.map(e => `<div class="up" data-id="${e.id}" data-open="1" style="--c:${typeColor(e.type, e.scope)}"><i></i><span><b>${esc(e.title)}</b><small>${e.date === now ? "النهارده" : e.date === addDays(now, 1) ? "بكره" : dayName(e.date) + " " + dateLabel(e.date)}${e.start != null ? "، " + fmtP(e.start) : ""}</small></span></div>`).join("");
}
