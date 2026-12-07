// People picker: everyone you've invited before, org members and saved groups, one tap each.
import { store } from "./store.js?v=202612071133";
import { esc, ar, avatar, parsePeople, personLabel } from "./util.js?v=202612071133";

export function createPicker(root, { onChange = () => {}, placeholder = "دوّر بالاسم أو اكتب إيميل جديد" } = {}) {
  let sel = [], q = "", hi = 0, rows = [], fb = {}, naming = false;
  root.innerHTML = `<div class="pk">
    <div class="pk-box"><input type="text" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}" aria-label="المدعوين"></div>
    <div class="pk-list" role="listbox" aria-multiselectable="true"></div>
    <div class="pk-foot"></div></div>`;
  const box = root.querySelector(".pk-box"), input = root.querySelector("input"), list = root.querySelector(".pk-list"), foot = root.querySelector(".pk-foot");
  const me = () => store.me?.email;
  const has = email => sel.some(p => p.email === email);
  const changed = () => { render(); onChange(api.get()); };

  function add(people) {
    let n = 0;
    people.forEach(p => {
      if (!p.email || p.email === me() || has(p.email)) return;
      sel.push({ email: p.email, name: p.name || store.nameOf(p.email) || "", status: "needsAction" }); n++;
    });
    if (n) changed();
    return n;
  }
  const toggle = p => { has(p.email) ? (sel = sel.filter(x => x.email !== p.email)) : add([p]); changed(); };

  function render() {
    // chips
    box.querySelectorAll(".pk-chip").forEach(n => n.remove());
    input.insertAdjacentHTML("beforebegin", sel.map((p, i) => `<span class="pk-chip ${fb[p.email] || ""}" title="${esc(p.email)}">${avatar(p, "xs")}<span class="nm">${esc(personLabel(p))}</span><button type="button" data-rm="${i}" aria-label="شيل ${esc(personLabel(p))}">×</button></span>`).join(""));

    // list
    const needle = q.trim().toLowerCase();
    const match = p => !needle || (p.name || "").toLowerCase().includes(needle) || p.email.includes(needle);
    const people = store.people().filter(p => p.email !== me() && match(p))
      .sort((a, b) => (b.invitedCount || 0) - (a.invitedCount || 0) || (b.lastInvitedAt || 0) - (a.lastInvitedAt || 0) || (b.member - a.member) || personLabel(a).localeCompare(personLabel(b), "ar"));
    const groups = store.groups.filter(g => !g.deleted && (!needle || g.name.toLowerCase().includes(needle)));
    const fresh = parsePeople(q).filter(p => !store.people().some(x => x.email === p.email) && p.email !== me());
    rows = [];
    let html = "";
    if (fresh.length) {
      html += fresh.map(p => { rows.push({ kind: "new", p }); return row(rows.length - 1, `<span class="av" style="--c:var(--accent)">+</span>`, `ضيف ${esc(p.email)}`, "شخص جديد", "", false); }).join("");
    }
    if (groups.length) {
      html += `<h4>مجموعات</h4>` + groups.map(g => {
        const all = g.emails.length && g.emails.every(e => e === me() || has(e));
        rows.push({ kind: "group", g });
        return row(rows.length - 1, `<span class="grpi">${esc(g.name.trim()[0] || "م")}</span>`, esc(g.name), `${ar(g.emails.length)} ${g.emails.length > 2 && g.emails.length < 11 ? "أشخاص" : "شخص"}`, "", all);
      }).join("");
    }
    if (people.length) {
      const shown = needle ? people : people.slice(0, 60);
      html += `<h4><span>${needle ? "النتايج" : "اتدعوا قبل كده وأعضاء المؤسسة"}</span><span>${ar(people.length)}</span></h4>` + shown.map(p => {
        rows.push({ kind: "person", p });
        const meta = p.invitedCount ? `اتدعى ${ar(p.invitedCount)} ${p.invitedCount === 1 ? "مرة" : "مرات"}` : p.member ? "عضو" : "";
        return row(rows.length - 1, avatar(p), esc(p.name || p.email.split("@")[0]), meta, p.email, has(p.email));
      }).join("");
    }
    if (!html) html = `<p class="pk-empty">${needle ? "مفيش حد بالاسم ده. اكتب الإيميل كامل عشان تضيفه." : "لسه مفيش حد. اكتب إيميل ودوس Enter، وبعد كده هيفضل هنا على طول."}</p>`;
    list.innerHTML = html;
    hi = Math.min(hi, rows.length - 1);
    list.querySelector(`[data-i="${hi}"]`)?.classList.add("hi");

    // footer
    if (naming) {
      foot.innerHTML = `<input class="sm" style="flex:1;border-radius:var(--r2)" id="gName" placeholder="اسم المجموعة، مثلاً: كوهورت ٢ أسيوط"><button type="button" class="chip-btn" data-act="gsave">احفظ</button><button type="button" class="link" data-act="gcancel">إلغاء</button>`;
      setTimeout(() => foot.querySelector("#gName")?.focus(), 0);
    } else {
      const same = store.groups.find(g => !g.deleted && g.emails.length === sel.length && g.emails.every(has));
      foot.innerHTML = [
        sel.length ? `<span class="mute">${ar(sel.length)} مختار</span>` : "",
        sel.length >= 2 && !same ? `<button type="button" class="link" data-act="group">احفظهم كمجموعة</button>` : "",
        same ? `<span class="mute">= مجموعة «${esc(same.name)}»</span>` : "",
        sel.length ? `<button type="button" class="link" data-act="clear">امسح الكل</button>` : "",
      ].join("");
    }
  }
  function row(i, lead, name, meta, email, on) {
    return `<button type="button" class="pk-row" role="option" data-i="${i}" aria-selected="${on}">${lead}<span><span class="nm">${name}</span>${email ? `<span class="em">${esc(email)}</span>` : ""}</span><span style="display:flex;gap:8px;align-items:center"><span class="meta">${meta}</span><span class="ck">✓</span></span></button>`;
  }
  function pick(i) {
    const r = rows[i]; if (!r) return;
    if (r.kind === "new") { add([r.p]); q = ""; input.value = ""; render(); }
    else if (r.kind === "person") toggle(r.p);
    else if (r.kind === "group") {
      const all = r.g.emails.every(e => e === me() || has(e));
      if (all) { sel = sel.filter(p => !r.g.emails.includes(p.email)); changed(); }
      else add(r.g.emails.map(email => ({ email })));
    }
  }

  input.addEventListener("input", () => {
    const v = input.value;
    if (/[,;\n،]/.test(v)) { // pasted a list
      const n = add(parsePeople(v));
      if (n) { input.value = ""; q = ""; render(); return; }
    }
    q = v; hi = 0; render();
  });
  input.addEventListener("keydown", k => {
    if (k.key === "ArrowDown") { k.preventDefault(); hi = Math.min(rows.length - 1, hi + 1); render(); list.querySelector(".hi")?.scrollIntoView({ block: "nearest" }); }
    else if (k.key === "ArrowUp") { k.preventDefault(); hi = Math.max(0, hi - 1); render(); list.querySelector(".hi")?.scrollIntoView({ block: "nearest" }); }
    else if (k.key === "Enter") {
      k.preventDefault();
      const typed = parsePeople(input.value);
      if (typed.length) { add(typed); input.value = ""; q = ""; render(); }
      else if (q && rows.length) { pick(hi); input.value = ""; q = ""; render(); }
    } else if (k.key === "Backspace" && !input.value && sel.length) { sel.pop(); changed(); }
  });
  input.addEventListener("paste", () => setTimeout(() => input.dispatchEvent(new Event("input")), 0));
  box.addEventListener("click", e => {
    const x = e.target.closest("[data-rm]");
    if (x) { sel.splice(+x.dataset.rm, 1); changed(); return; }
    input.focus();
  });
  list.addEventListener("mousedown", e => e.preventDefault()); // keep focus in the input
  list.addEventListener("click", e => { const r = e.target.closest("[data-i]"); if (r) { hi = +r.dataset.i; pick(hi); } });
  foot.addEventListener("click", e => {
    const a = e.target.closest("[data-act]")?.dataset.act; if (!a) return;
    if (a === "clear") { sel = []; changed(); }
    if (a === "group") { naming = true; render(); }
    if (a === "gcancel") { naming = false; render(); }
    if (a === "gsave") saveGroup();
  });
  foot.addEventListener("keydown", e => { if (e.target.id === "gName" && e.key === "Enter") { e.preventDefault(); saveGroup(); } if (e.key === "Escape") { naming = false; render(); } });
  function saveGroup() {
    const name = foot.querySelector("#gName")?.value.trim(); if (!name) return;
    store.saveGroup({ name, emails: sel.map(p => p.email) }); naming = false; render();
  }

  const api = {
    get: () => sel.map(p => ({ ...p })),
    set(list) { sel = (list || []).map(p => ({ ...p })); fb = {}; q = ""; input.value = ""; naming = false; render(); },
    focus: () => input.focus(),
    pendingText: () => input.value,
    flush() { const t = parsePeople(input.value); if (t.length) { add(t); input.value = ""; q = ""; render(); } return t.length; },
    markFreeBusy(map) { fb = map || {}; render(); },
    refresh: render,
  };
  render();
  return api;
}
