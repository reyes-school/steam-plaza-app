// v10 sections: teachers' payroll (bonus, advance, settlement), budget plans and company debts, permissions,
// kindergarten attendance, teachers' lesson plans.
import {
  S, VIEWS, ACTIONS, SUBMITS, MODALS, render, go, post, patch, put, del, run, busy, data, pending, invalidate, toast, openModal, closeModal, modalHead,
  esc, ic, badge, seg, cardHead, empty, field, fv, fill, ava, tile, fmtDay, fmtDate, fmtWhen, fmtMonth, fmtNum, fmtSum, fmtMln, fmtPhone, sName,
  today, curMonth, addDays, monthShift, wdOf, WD, ROLE_L, SECTION_L, branches, branchName, myScope, scopeBar, user, role, settings, can, periodTimes, hm, effFee, effDaily, linkTo,
} from "./core.js";

const confirmTwice = (key) => { if (S.ui.confirm === key) { S.ui.confirm = null; return true; } S.ui.confirm = key; toast("Tasdiqlash uchun yana bir marta bosing"); return false; };
const monthSel = (key, val, n = 12, ahead = 0) => `<select class="input" style="width:auto" data-f="${key}" aria-label="Oy">${Array.from({ length: n + ahead }, (_, i) => monthShift(curMonth(), ahead - i)).map((m) => `<option value="${m}" ${m === val ? "selected" : ""}>${fmtMonth(m)}</option>`).join("")}</select>`;
const branchQ = (p = "&") => (myScope() === null && S.ui.fb ? `${p}branch_id=${S.ui.fb}` : "");
const num = (v) => Number(String(v ?? "").replace(/\D/g, "")) || 0;

/* ================= payroll ================= */
VIEWS["admin:payroll"] = {
  title: "O‘qituvchilar oyligi", perm: "payroll",
  render() {
    const m = S.ui.prMonth || curMonth();
    const path = `/payroll?month=${m}${branchQ()}`;
    const P = data(path);
    const head = `${scopeBar({ section: false })}<div class="row wrap between" style="gap:8px">${monthSel("prMonth", m, 12, 1)}<span class="small muted">Avans — oylikning ${settings().payroll?.advancePct ?? 40}% (${settings().payroll?.advanceDay ?? 15}-sanada), raschot — keyingi oyning ${settings().payroll?.settleDay ?? 5}-sanasida</span></div>`;
    if (P === undefined) return head + pending(path);
    const T = P.totals;
    const tiles = `<div class="tiles">
      ${tile({ icon: "wallet", label: "Hisoblangan (oylik + bonus)", value: fmtMln(T.accrued), tone: "green" })}
      ${tile({ icon: "receipt", label: "Avans berildi", value: fmtMln(T.advance), tone: "yellow" })}
      ${tile({ icon: "check", label: "Raschot berildi", value: fmtMln(T.settled), tone: "mint" })}
      ${tile({ icon: "card", label: "Raschotga qoldi", value: fmtMln(T.remaining), tone: T.remaining ? "rose" : "sky" })}
      ${m >= curMonth() ? tile({ icon: "clock", label: "Avansga berish kerak", value: fmtMln(T.advanceDue), tone: "lav" }) : ""}
    </div>`;
    const rows = P.rows.map((r) => `<tr><td style="text-align:left"><button type="button" class="row" style="border:0;background:transparent;padding:0;text-align:left;gap:8px" data-a="go" data-r="teacher-${r.id}">${ava(r, 30, "t")}<span class="col" style="gap:0"><b class="small">${esc(r.name)}</b><span class="xs muted">${esc(r.position || "")}${myScope() === null && r.branch_id ? " · " + esc(branchName(r.branch_id)) : ""}</span></span></button></td>
      <td>${fmtNum(r.base)}</td><td class="${r.bonus ? "pos" : ""}">${r.bonus ? "+" + fmtNum(r.bonus) : "—"}${r.penalty ? `<br><span class="neg">−${fmtNum(r.penalty)}</span>` : ""}</td><td><b>${fmtNum(r.accrued)}</b></td>
      <td>${r.advance ? fmtNum(r.advance) : "—"}</td><td>${r.settled ? fmtNum(r.settled) : "—"}</td><td class="${r.remaining > 0 ? "neg" : r.remaining < 0 ? "pos" : ""}"><b>${fmtNum(r.remaining)}</b></td>
      <td>${m >= curMonth() && r.advanceDue ? `<span class="xs">${fmtNum(r.advanceDue)}</span>` : "—"}</td>
      <td style="white-space:nowrap"><button type="button" class="btn sec sm" data-a="pr-pay" data-v="${r.id}" data-k="advance" title="Avans berish">Avans</button> <button type="button" class="btn sm" data-a="pr-pay" data-v="${r.id}" data-k="salary" ${r.remaining <= 0 ? "disabled" : ""} title="Raschot qilish">Raschot</button> <button type="button" class="btn ghost sm" data-a="pr-adj" data-v="${r.id}" title="Bonus yoki jarima">${ic("plus", 14)} Bonus</button></td></tr>`).join("");
    const adj = P.adjustments.length ? `<section class="card">${cardHead("Bonus va jarimalar — " + fmtMonth(m))}<div class="list">${P.adjustments.map((a) => `<div class="row"><span class="avatar" style="background:${a.kind === "bonus" ? "var(--accent-soft)" : "var(--bad-soft)"};color:${a.kind === "bonus" ? "var(--accent-ink)" : "var(--bad)"}">${ic(a.kind === "bonus" ? "star" : "close", 16)}</span><div class="col grow"><b class="small">${esc(a.teacher_name)}</b><span class="xs muted">${a.kind === "bonus" ? "Bonus" : "Jarima"} · ${esc(a.note || "")} · ${fmtDay(a.created_at)}</span></div><b class="${a.kind === "bonus" ? "pos" : "neg"} num">${a.kind === "bonus" ? "+" : "−"}${fmtNum(a.amount)}</b><button type="button" class="iconbtn" style="width:32px;height:32px;border:0" data-a="pr-adj-del" data-v="${a.id}" aria-label="O‘chirish">${ic("trash", 14)}</button></div>`).join("")}</div></section>` : "";
    const pays = P.payments.length ? `<section class="card">${cardHead("Shu oy uchun to‘lovlar")}<div class="list">${P.payments.map((x) => { const t = P.rows.find((r) => r.id === x.teacher_id); return `<div class="row"><div class="col grow"><b class="small">${esc(t?.name || "")}</b><span class="xs muted">${x.kind === "advance" ? "Avans" : "Raschot"} · ${fmtDay(x.paid_at)}${x.note ? " · " + esc(x.note) : ""}</span></div><b class="num neg">−${fmtNum(x.amount)}</b></div>`; }).join("")}</div></section>` : "";
    return `${head}${tiles}<section class="card"><div class="card-head"><h2>${fmtMonth(m)} — har bir o‘qituvchi</h2><span class="xs muted">Qoldiq = hisoblangan − avans − raschot</span></div>
      <div class="table-wrap"><table class="tbl"><thead><tr><th style="text-align:left">O‘qituvchi</th><th>Oylik</th><th>Bonus</th><th>Hisoblangan</th><th>Avans</th><th>Raschot</th><th>Qoldiq</th><th>Keyingi avans</th><th></th></tr></thead>
      <tbody>${rows || `<tr><td colspan="9">${empty("O‘qituvchilar yo‘q")}</td></tr>`}<tr class="total"><td style="text-align:left">Jami</td><td>${fmtNum(T.base)}</td><td>${fmtNum(T.bonus - T.penalty)}</td><td>${fmtNum(T.accrued)}</td><td>${fmtNum(T.advance)}</td><td>${fmtNum(T.settled)}</td><td>${fmtNum(T.remaining)}</td><td>${m >= curMonth() ? fmtNum(T.advanceDue) : "—"}</td><td></td></tr></tbody></table></div></section>${adj}${pays}`;
  },
};
ACTIONS["change:prMonth"] = (el) => { S.ui.prMonth = el.value; };
const prRow = (id) => data(`/payroll?month=${S.ui.prMonth || curMonth()}${branchQ()}`)?.rows?.find((r) => r.id === Number(id));
ACTIONS["pr-pay"] = (el) => { const r = prRow(el.dataset.v); if (!r) return; S.f.prAmt = String(el.dataset.k === "advance" ? r.advanceDue || r.advanceTarget : Math.max(0, r.remaining)); S.f.prNote = ""; S.files["priv:pr"] = []; openModal({ type: "pr-pay", id: r.id, extra: el.dataset.k }); };
MODALS["pr-pay"] = (m) => {
  const r = prRow(m.id) || {}, adv = m.extra === "advance", mon = S.ui.prMonth || curMonth();
  return `${modalHead(adv ? "Avans berish" : "Raschot qilish", `${esc(r.name || "")} · ${fmtMonth(mon)}`)}
    <div class="kv"><div><span>Hisoblangan</span><b>${fmtSum(r.accrued)}</b></div><div><span>Avans berilgan</span><b>${fmtSum(r.advance)}</b></div><div><span>Raschot berilgan</span><b>${fmtSum(r.settled)}</b></div><div><span>Qoldiq</span><b>${fmtSum(r.remaining)}</b></div></div>
    <form class="stack" style="gap:12px" data-submit="pr-pay" data-v="${m.id}" data-k="${m.extra}">
      ${field("prAmt", "Summa (so‘m)", { mode: "numeric", required: true, hint: adv ? `Tavsiya: oylikning ${settings().payroll?.advancePct ?? 40}% — ${fmtSum(r.advanceTarget)}` : "Qolgan raschot" })}
      ${field("prNote", "Izoh (ixtiyoriy)")}
      <span class="xs muted">To‘lov kirim-chiqimga “${adv ? "Avans" : "O‘qituvchi oyligi"}” bo‘lib yoziladi.</span>
      <button type="submit" class="btn" ${busy("prp") ? "disabled" : ""}>${adv ? "Avansni berish" : "Raschotni berish"}</button></form>`;
};
SUBMITS["pr-pay"] = async (form) => {
  await run("prp", () => post("/payroll/pay", { teacher_id: Number(form.dataset.v), kind: form.dataset.k, month: S.ui.prMonth || curMonth(), amount: num(fv("prAmt")), note: fv("prNote") }), { ok: form.dataset.k === "advance" ? "Avans berildi" : "Raschot qilindi", invalidate: ["/payroll", "/finance", "/dashboard", "/reports", "/teachers/"] });
  closeModal();
};
ACTIONS["pr-adj"] = (el) => { S.f.paKind = "bonus"; S.f.paAmt = ""; S.f.paNote = ""; openModal({ type: "pr-adj", id: Number(el.dataset.v) }); };
MODALS["pr-adj"] = (m) => {
  const r = prRow(m.id) || {};
  return `${modalHead("Bonus yoki jarima", `${esc(r.name || "")} · ${fmtMonth(S.ui.prMonth || curMonth())}`)}
    <form class="stack" style="gap:12px" data-submit="pr-adj" data-v="${m.id}">
      ${field("paKind", "Turi", { options: [["bonus", "Bonus (mukofot) — oylikka qo‘shiladi"], ["penalty", "Jarima (ushlab qolish) — oylikdan ayriladi"]], blank: false })}
      ${field("paAmt", "Summa (so‘m)", { mode: "numeric", required: true })}${field("paNote", "Sababi", { required: true, ph: "Masalan, ochiq dars uchun / olimpiada g‘olibi uchun" })}
      <button type="submit" class="btn" ${busy("pra") ? "disabled" : ""}>Saqlash</button></form>`;
};
SUBMITS["pr-adj"] = async (form) => {
  await run("pra", () => post("/payroll/adjust", { teacher_id: Number(form.dataset.v), month: S.ui.prMonth || curMonth(), kind: fv("paKind", "bonus"), amount: num(fv("paAmt")), note: fv("paNote") }), { ok: "Saqlandi", invalidate: ["/payroll", "/teachers/"] });
  closeModal();
};
ACTIONS["pr-adj-del"] = async (el) => { if (!confirmTwice("pad" + el.dataset.v)) return; await run("pra", () => del("/payroll/adjust/" + el.dataset.v), { ok: "O‘chirildi", invalidate: ["/payroll", "/teachers/"] }); };

/* ================= budget plans & company debts ================= */
const PST = { planned: ["Rejada", "gold"], done: ["To‘landi", "green"], cancelled: ["Bekor qilingan", ""] };
VIEWS["admin:budget"] = {
  title: "Byudjet va qarzlar", perm: "budget",
  actions: () => (S.ui.bdTab === "debts" ? `<button type="button" class="btn" data-a="cd-new">${ic("plus", 18)} Qarz qo‘shish</button>` : `<button type="button" class="btn" data-a="bp-new">${ic("plus", 18)} Reja qo‘shish</button>`),
  render() {
    const tab = S.ui.bdTab || "plan";
    return `${scopeBar({ section: true })}${seg("bdTab", tab, [["plan", "Byudjet rejasi"], ["debts", "Kompaniya qarzlari"]])}${tab === "debts" ? debtsTab() : planTab()}`;
  },
};
function planTab() {
  const m = S.ui.bdMonth || curMonth();
  const path = `/budget?month=${m}${branchQ()}${S.ui.fs ? "&section=" + S.ui.fs : ""}`;
  const B = data(path);
  const nav = `<div class="row wrap between" style="gap:8px">${monthSel("bdMonth", m, 6, 6)}<span class="small muted">Buxgalterlar oldindan rejalaydi, tizim to‘lov sanasidan oldin eslatadi. Bosh admin ko‘radi va tahrirlaydi.</span></div>`;
  if (B === undefined) return nav + pending(path);
  const t = today();
  const planned = B.plans.filter((p) => p.status !== "cancelled" && p.due_date.startsWith(m)).reduce((a, p) => a + Number(p.amount), 0);
  const done = B.plans.filter((p) => p.status === "done" && p.due_date.startsWith(m)).reduce((a, p) => a + Number(p.amount), 0);
  const alert = B.overdue || B.upcoming ? `<div class="doc-row" style="background:var(--warn-soft);color:var(--warn)">${ic("bell", 18)}<span class="small grow"><b>${B.overdue ? `${B.overdue} ta to‘lov muddati o‘tib ketgan` : ""}${B.overdue && B.upcoming ? ", " : ""}${B.upcoming && B.upcoming !== B.overdue ? `7 kun ichida ${B.upcoming - B.overdue} ta to‘lov kutilmoqda` : ""}</b></span></div>` : "";
  const list = B.plans.map((p) => {
    const late = p.status === "planned" && p.due_date < t, soon = p.status === "planned" && !late && p.due_date <= addDays(t, p.remind_days);
    return `<div class="row wrap" style="${p.status === "cancelled" ? "opacity:.55" : ""}"><span class="avatar" style="background:${late ? "var(--bad-soft)" : soon ? "var(--warn-soft)" : "var(--surface-2)"};color:${late ? "var(--bad)" : soon ? "var(--warn)" : "var(--muted)"}">${ic(p.category.includes("oylig") ? "user" : "receipt", 17)}</span>
      <div class="col grow" style="min-width:180px"><b>${esc(p.title)}</b><span class="small muted">${esc(p.category)}${SECTION_L[p.section] ? " · " + SECTION_L[p.section] : ""}${myScope() === null ? " · " + esc(p.branch_name || "markaziy") : ""} · to‘lov sanasi: <b style="color:${late ? "var(--bad)" : "inherit"}">${fmtDate(p.due_date)}</b>${p.repeat_monthly ? " · har oy" : ""}</span>${p.note ? `<span class="xs muted">${esc(p.note)}</span>` : ""}<span class="xs muted">${esc(p.created_by_name || "")}${p.updated_by_name && p.updated_by_name !== p.created_by_name ? ` · tahrir: ${esc(p.updated_by_name)}` : ""}</span></div>
      <b class="num">${fmtNum(p.amount)}</b>${badge(late ? "Muddati o‘tgan" : PST[p.status][0], late ? "red" : PST[p.status][1])}
      ${p.status === "planned" ? `<button type="button" class="btn sm" data-a="bp-st" data-v="${p.id}" data-k="done">${ic("check", 14)} To‘landi</button>` : `<button type="button" class="btn ghost sm" data-a="bp-st" data-v="${p.id}" data-k="planned">Qaytarish</button>`}
      <button type="button" class="btn sec sm" data-a="bp-edit" data-v="${p.id}">${ic("edit", 14)}</button>${p.status === "planned" ? `<button type="button" class="btn ghost sm" data-a="bp-st" data-v="${p.id}" data-k="cancelled">Bekor</button>` : ""}<button type="button" class="iconbtn" style="width:32px;height:32px;border:0" data-a="bp-del" data-v="${p.id}" aria-label="O‘chirish">${ic("trash", 14)}</button></div>`;
  }).join("");
  const cats = B.byCategory.filter((c) => c.planned || c.actual);
  return `${nav}${alert}<div class="tiles">${tile({ icon: "target", label: `Rejalashtirilgan · ${fmtMonth(m)}`, value: fmtMln(planned), tone: "lav" })}${tile({ icon: "check", label: "Reja bo‘yicha to‘landi", value: fmtMln(done), tone: "green" })}${tile({ icon: "clock", label: "Rejada qoldi", value: fmtMln(planned - done), tone: "yellow" })}</div>
    <section class="card">${cardHead("To‘lovlar rejasi")}<div class="list">${list || empty("Bu oyga reja kiritilmagan. “Reja qo‘shish” tugmasini bosing.")}</div></section>
    ${cats.length ? `<section class="card">${cardHead("Reja va haqiqiy chiqim — turlar bo‘yicha")}<div class="table-wrap"><table class="tbl"><thead><tr><th style="text-align:left">Turi</th><th>Reja</th><th>Haqiqiy chiqim</th><th>Farq</th></tr></thead><tbody>${cats.map((c) => `<tr><td style="text-align:left">${esc(c.category)}</td><td>${fmtNum(c.planned)}</td><td>${fmtNum(c.actual)}</td><td class="${c.actual > c.planned ? "neg" : "pos"}">${c.planned ? (c.actual > c.planned ? "+" : "") + fmtNum(c.actual - c.planned) : "—"}</td></tr>`).join("")}<tr class="total"><td style="text-align:left">Jami</td><td>${fmtNum(cats.reduce((a, c) => a + c.planned, 0))}</td><td>${fmtNum(cats.reduce((a, c) => a + c.actual, 0))}</td><td></td></tr></tbody></table></div></section>` : ""}`;
}
ACTIONS["change:bdMonth"] = (el) => { S.ui.bdMonth = el.value; };
const BP = ["bpTitle", "bpCat", "bpAmt", "bpDate", "bpRem", "bpNote", "bpRep", "bpSec", "bpBr"];
const bpCats = () => ["O‘qituvchilar oyligi", ...(settings().expenseCategories || []), "Qarz to‘lovi"];
ACTIONS["bp-new"] = () => { for (const k of BP) S.f[k] = ""; fill({ bpCat: bpCats()[0], bpDate: addDays(today(), 7), bpRem: "3", bpBr: S.ui.fb || "", bpSec: S.ui.fs || "" }); openModal({ type: "bp-edit" }); };
ACTIONS["bp-edit"] = (el) => {
  const p = data(`/budget?month=${S.ui.bdMonth || curMonth()}${branchQ()}${S.ui.fs ? "&section=" + S.ui.fs : ""}`)?.plans?.find((x) => x.id === Number(el.dataset.v)); if (!p) return;
  fill({ bpTitle: p.title, bpCat: p.category, bpAmt: p.amount, bpDate: p.due_date, bpRem: p.remind_days, bpNote: p.note, bpRep: p.repeat_monthly ? "1" : "", bpSec: p.section || "", bpBr: p.branch_id || "" });
  openModal({ type: "bp-edit", id: p.id });
};
MODALS["bp-edit"] = (m) => `${modalHead(m.id ? "Rejani tahrirlash" : "Yangi to‘lov rejasi", "Masalan, oylik, ijara, kommunal, soliq")}
  <form class="stack" style="gap:12px" data-submit="bp-edit" data-v="${m.id || ""}">
    ${field("bpTitle", "Nomi", { required: true, ph: "Masalan, dekabr avansi / ijara haqi" })}
    <div class="row wrap" style="align-items:flex-start">${field("bpCat", "Turi", { options: bpCats().map((c) => [c, c]), blank: false })}${field("bpAmt", "Summa (so‘m)", { mode: "numeric", required: true })}</div>
    <div class="row wrap" style="align-items:flex-start">${field("bpDate", "To‘lov sanasi", { type: "date", required: true })}${field("bpRem", "Necha kun oldin eslatsin", { mode: "numeric" })}</div>
    <div class="row wrap" style="align-items:flex-start">${myScope() === null ? field("bpBr", "Filial", { options: [["", "Markaziy (filialsiz)"], ...branches().map((b) => [String(b.id), b.name])], blank: false }) : ""}${field("bpSec", "Bo‘lim", { options: [["", "Umumiy"], ["school", "Maktab"], ["kindergarten", "Bog‘cha"]], blank: false })}</div>
    <label class="row small" style="gap:8px"><input type="checkbox" data-f="bpRep" ${fv("bpRep") ? "checked" : ""}> Har oy takrorlansin (to‘langanda keyingi oyga avtomatik qo‘shiladi)</label>
    ${field("bpNote", "Izoh", { area: true, rows: 2 })}
    <button type="submit" class="btn" ${busy("bp") ? "disabled" : ""}>Saqlash</button></form>`;
SUBMITS["bp-edit"] = async (form) => {
  const body = { title: fv("bpTitle"), category: fv("bpCat"), amount: num(fv("bpAmt")), due_date: fv("bpDate"), remind_days: Number(fv("bpRem", "3")) || 0, note: fv("bpNote"), repeat_monthly: !!fv("bpRep"), section: fv("bpSec") || null, branch_id: Number(fv("bpBr")) || null };
  await run("bp", () => (form.dataset.v ? patch("/budget/" + form.dataset.v, body) : post("/budget", body)), { ok: "Reja saqlandi", invalidate: ["/budget"] });
  if (!form.dataset.v) S.ui.bdMonth = body.due_date.slice(0, 7);
  closeModal();
};
ACTIONS["bp-st"] = async (el) => { await run("bps", () => patch("/budget/" + el.dataset.v, { status: el.dataset.k }), { ok: el.dataset.k === "done" ? "To‘landi deb belgilandi" : "Saqlandi", invalidate: ["/budget"] }); };
ACTIONS["bp-del"] = async (el) => { if (!confirmTwice("bpd" + el.dataset.v)) return; await run("bps", () => del("/budget/" + el.dataset.v), { ok: "O‘chirildi", invalidate: ["/budget"] }); };

function debtsTab() {
  const path = `/company-debts?x=1${branchQ()}${S.ui.fs ? "&section=" + S.ui.fs : ""}`;
  const D = data(path);
  if (D === undefined) return pending(path);
  const t = today();
  return `<div class="tiles">${tile({ icon: "card", label: "Kompaniya qarzlari — jami", value: fmtMln(D.total), tone: D.total ? "rose" : "sky" })}${tile({ icon: "receipt", label: "Yetkazib beruvchi va boshqalarga", value: fmtMln(D.credit), tone: "yellow" })}${tile({ icon: "user", label: "To‘lanmagan oyliklar", value: fmtMln(D.unpaid), tone: "lav", route: "payroll" })}</div>
    <section class="card">${cardHead("Kimga qarzmiz")}<div class="list">${D.creditors.map((d) => { const left = Number(d.amount) - Number(d.paid), late = d.due_date && d.due_date < t; return `<div class="row wrap"><div class="col grow" style="min-width:180px"><b>${esc(d.creditor)}</b><span class="small muted">${esc(d.note || "")}${myScope() === null ? " · " + esc(d.branch_name || "markaziy") : ""}${d.due_date ? ` · muddat: <b style="color:${late ? "var(--bad)" : "inherit"}">${fmtDate(d.due_date)}</b>` : ""}</span>${d.repayments?.length ? `<span class="xs muted">To‘lovlar: ${d.repayments.map((r) => `${fmtDay(r.date)} — ${fmtNum(r.amount)}`).join(", ")}</span>` : ""}</div>
      <div class="col" style="align-items:flex-end;gap:0"><b class="neg num">${fmtNum(left)}</b><span class="xs muted">${fmtNum(d.paid)} / ${fmtNum(d.amount)} to‘langan</span></div>
      <button type="button" class="btn sm" data-a="cd-pay" data-v="${d.id}">To‘lash</button><button type="button" class="btn sec sm" data-a="cd-edit" data-v="${d.id}">${ic("edit", 14)}</button></div>`; }).join("") || empty("Ochiq qarzlar yo‘q")}</div></section>
    ${D.salaries.length ? `<section class="card">${cardHead("O‘qituvchilarga to‘lanmagan oyliklar", linkTo("Oyliklar →", "payroll"))}<div class="list">${D.salaries.map((x) => `<div class="row"><div class="col grow"><b class="small">${esc(x.name)}</b><span class="xs muted">${fmtMonth(x.month)} raschoti</span></div><b class="neg num">${fmtNum(x.remaining)}</b></div>`).join("")}</div></section>` : ""}
    ${D.closed.length ? `<section class="card">${cardHead("Yopilgan qarzlar")}<div class="list">${D.closed.map((d) => `<div class="row" style="opacity:.7"><div class="col grow"><b class="small">${esc(d.creditor)}</b><span class="xs muted">${esc(d.note || "")} · ${fmtDay(d.created_at)}</span></div><span class="num">${fmtNum(d.amount)}</span>${badge("Yopildi", "green")}</div>`).join("")}</div></section>` : ""}`;
}
ACTIONS["cd-new"] = () => { fill({ cdCred: "", cdAmt: "", cdDate: "", cdNote: "", cdBr: S.ui.fb || "", cdSec: S.ui.fs || "" }); openModal({ type: "cd-edit" }); };
ACTIONS["cd-edit"] = (el) => {
  const d = data(`/company-debts?x=1${branchQ()}${S.ui.fs ? "&section=" + S.ui.fs : ""}`)?.creditors?.find((x) => x.id === Number(el.dataset.v)); if (!d) return;
  fill({ cdCred: d.creditor, cdAmt: d.amount, cdDate: d.due_date, cdNote: d.note }); openModal({ type: "cd-edit", id: d.id });
};
MODALS["cd-edit"] = (m) => `${modalHead(m.id ? "Qarzni tahrirlash" : "Kompaniya qarzi", "Yetkazib beruvchi, ijara, kredit va boshqalar")}
  <form class="stack" style="gap:12px" data-submit="cd-edit" data-v="${m.id || ""}">
    ${field("cdCred", "Kimga (kreditor)", { required: true, ph: "Masalan, “Mebel Servis” MChJ" })}
    <div class="row wrap" style="align-items:flex-start">${field("cdAmt", "Qarz summasi (so‘m)", { mode: "numeric", required: true })}${field("cdDate", "To‘lash muddati", { type: "date" })}</div>
    ${m.id ? "" : `<div class="row wrap" style="align-items:flex-start">${myScope() === null ? field("cdBr", "Filial", { options: [["", "Markaziy (filialsiz)"], ...branches().map((b) => [String(b.id), b.name])], blank: false }) : ""}${field("cdSec", "Bo‘lim", { options: [["", "Umumiy"], ["school", "Maktab"], ["kindergarten", "Bog‘cha"]], blank: false })}</div>`}
    ${field("cdNote", "Nima uchun", { area: true, rows: 2 })}
    <button type="submit" class="btn" ${busy("cd") ? "disabled" : ""}>Saqlash</button>${m.id && role() === "owner" ? `<button type="button" class="btn sec" style="color:var(--bad)" data-a="cd-del" data-v="${m.id}">O‘chirish</button>` : ""}</form>`;
SUBMITS["cd-edit"] = async (form) => {
  const body = { creditor: fv("cdCred"), amount: num(fv("cdAmt")), due_date: fv("cdDate") || null, note: fv("cdNote") };
  if (!form.dataset.v) Object.assign(body, { branch_id: Number(fv("cdBr")) || null, section: fv("cdSec") || null });
  await run("cd", () => (form.dataset.v ? patch("/company-debts/" + form.dataset.v, body) : post("/company-debts", body)), { ok: "Saqlandi", invalidate: ["/company-debts", "/reports"] });
  closeModal();
};
ACTIONS["cd-del"] = async (el) => { if (!confirmTwice("cdd" + el.dataset.v)) return; await run("cd", () => del("/company-debts/" + el.dataset.v), { ok: "O‘chirildi", invalidate: ["/company-debts", "/reports"] }); closeModal(); };
ACTIONS["cd-pay"] = (el) => { fill({ cpAmt: "", cpDate: today(), cpNote: "" }); openModal({ type: "cd-pay", id: Number(el.dataset.v) }); };
MODALS["cd-pay"] = (m) => {
  const d = data(`/company-debts?x=1${branchQ()}${S.ui.fs ? "&section=" + S.ui.fs : ""}`)?.creditors?.find((x) => x.id === m.id) || {};
  const left = Number(d.amount || 0) - Number(d.paid || 0);
  return `${modalHead("Qarzni to‘lash", `${esc(d.creditor || "")} · qoldiq ${fmtSum(left)}`)}
    <form class="stack" style="gap:12px" data-submit="cd-pay" data-v="${m.id}">
      <div class="row wrap" style="align-items:flex-start">${field("cpAmt", "To‘langan summa (so‘m)", { mode: "numeric", required: true, def: String(left) })}${field("cpDate", "Sana", { type: "date" })}</div>
      ${field("cpNote", "Izoh (ixtiyoriy)")}
      <span class="xs muted">Qarz to‘lovi xarajat emas (xarajat avval yozilgan bo‘ladi). Agar bu to‘lov yangi xarajat bo‘lsa, “Kirim-chiqim”ga ham kiriting.</span>
      <button type="submit" class="btn" ${busy("cp") ? "disabled" : ""}>To‘lovni saqlash</button></form>`;
};
SUBMITS["cd-pay"] = async (form) => {
  await run("cp", () => post(`/company-debts/${form.dataset.v}/repay`, { amount: num(fv("cpAmt")), date: fv("cpDate", today()), note: fv("cpNote") }), { ok: "To‘lov saqlandi", invalidate: ["/company-debts", "/reports"] });
  closeModal();
};

/* ================= permissions (bosh admin) ================= */
export function permissionsPanel() {
  const P = data("/permissions");
  if (P === undefined) return pending("/permissions");
  const r = S.ui.pmRole || "manager";
  const q = fv("pmq").toLowerCase();
  const users = P.users.filter((u) => u.role === r && (!q || u.name.toLowerCase().includes(q) || u.phone.includes(q.replace(/\s/g, ""))));
  const perms = P.perms.filter((p) => p.roles[r] !== undefined);
  const counts = Object.fromEntries(["manager", "accountant", "teacher"].map((k) => [k, P.users.filter((u) => u.role === k).length]));
  const card = (u) => {
    const changed = Object.keys(u.perms || {}).length;
    return `<section class="card" style="gap:10px;${u.active ? "" : "opacity:.6"}"><div class="row wrap">${ava(u, 40, "t")}<div class="col grow"><b>${esc(u.name)}</b><span class="small muted">${ROLE_L[u.role]}${u.branch_name ? " · " + esc(u.branch_name) : u.role !== "teacher" ? " · barcha filiallar" : ""} · ${fmtPhone(u.phone)}${u.active ? "" : " · faol emas"}</span></div>${changed ? `<span class="badge gold">${changed} ta o‘zgartirilgan</span><button type="button" class="btn ghost sm" data-a="pm-reset" data-v="${u.id}">Standartga qaytarish</button>` : `<span class="badge">Standart ruxsatlar</span>`}</div>
      <div class="perm-grid">${perms.map((p) => { const on = !!u.effective[p.key], custom = u.perms && typeof u.perms[p.key] === "boolean"; return `<button type="button" class="perm ${on ? "on" : ""}" data-a="pm-toggle" data-v="${u.id}" data-k="${p.key}" data-on="${on ? 1 : 0}" aria-pressed="${on}"><span class="sw"><i></i></span><span class="col" style="gap:0;min-width:0"><span class="small">${esc(p.label)}</span>${custom ? `<span class="xs" style="color:var(--gold-ink)">o‘zgartirilgan (standart: ${p.roles[u.role] ? "bor" : "yo‘q"})</span>` : ""}</span></button>`; }).join("")}</div></section>`;
  };
  return `<section class="card" style="background:var(--surface-2)"><span class="small">${ic("shield", 15)} Har bir xodim uchun qaysi bo‘limlar ochiq ekanini shu yerda belgilaysiz: moliya, hisobot, sinflar va boshqa funksiyalar. O‘zgarish darhol kuchga kiradi (xodim sahifani yangilaganda menyu ham o‘zgaradi). Bosh adminning ruxsatlari cheklanmaydi.</span></section>
    <div class="row wrap" style="gap:10px">${seg("pmRole", r, [["manager", `Menejerlar (${counts.manager})`], ["accountant", `Buxgalterlar (${counts.accountant})`], ["teacher", `O‘qituvchilar (${counts.teacher})`]])}<div class="field" style="flex:1 1 220px"><input class="input" id="pmq" data-f="pmq" data-live="1" placeholder="Ism yoki telefon" value="${esc(fv("pmq"))}" aria-label="Qidirish"></div></div>
    ${users.length ? `<div class="grid" style="--min:420px">${users.map(card).join("")}</div>` : `<section class="card">${empty("Bu rolda foydalanuvchilar yo‘q")}</section>`}`;
}
ACTIONS["pm-toggle"] = async (el) => {
  const P = data("/permissions"); const u = P?.users.find((x) => x.id === Number(el.dataset.v)); if (!u) return;
  const k = el.dataset.k, val = el.dataset.on !== "1";
  // optimistic: switch at once, then save
  u.effective[k] = val; const def = P.perms.find((p) => p.key === k)?.roles[u.role]; u.perms = { ...(u.perms || {}) }; if (val === def) delete u.perms[k]; else u.perms[k] = val;
  render();
  try { const r = await put("/permissions/" + u.id, { perm: k, value: val }); u.perms = r.perms; u.effective = r.effective; render(); }
  catch (e) { toast(e.message); invalidate("/permissions"); }
};
ACTIONS["pm-reset"] = async (el) => { if (!confirmTwice("pmr" + el.dataset.v)) return; await run("pmr", () => del("/permissions/" + el.dataset.v), { ok: "Standart ruxsatlar tiklandi", invalidate: ["/permissions"] }); };

/* ================= kindergarten attendance ================= */
const kgView = {
  title: "Bog‘cha davomati", perm: "kg",
  render() {
    const groups = data("/kg/groups");
    if (groups === undefined) return pending("/kg/groups");
    if (!groups.length) return `<section class="card">${empty(role() === "teacher" ? "Sizga bog‘cha guruhi biriktirilmagan" : "Bog‘cha guruhlari yo‘q")}</section>`;
    const gid = groups.some((g) => String(g.id) === String(S.ui.kgG)) ? Number(S.ui.kgG) : groups[0].id;
    const tab = S.ui.kgTab || "day";
    const head = `<div class="row wrap" style="gap:10px"><select class="input" style="width:auto" data-f="kgG" aria-label="Guruh">${groups.map((g) => `<option value="${g.id}" ${g.id === gid ? "selected" : ""}>${esc(g.name)}${myScope() === null && role() !== "teacher" ? " · " + esc(branchName(g.branch_id)) : ""} (${g.present_today}/${g.size})</option>`).join("")}</select>${seg("kgTab", tab, [["day", "Kunlik davomat"], ["month", "Oylik hisob"]])}</div>`;
    return head + (tab === "month" ? kgMonth(gid) : kgDay(gid));
  },
};
VIEWS["admin:kg"] = kgView;
VIEWS["teacher:kg"] = kgView;
ACTIONS["change:kgG"] = (el) => { S.ui.kgG = el.value; };
ACTIONS["change:kgDate"] = (el) => { S.ui.kgDate = el.value; render(); };
ACTIONS["change:kgMonth"] = (el) => { S.ui.kgMonth = el.value; };
function kgDay(gid) {
  const d = S.ui.kgDate || today();
  const path = `/kg/attendance?class_id=${gid}&date=${d}`;
  const A = data(path);
  const nav = `<div class="row wrap" style="gap:8px;align-items:center"><button type="button" class="iconbtn" data-a="set" data-k="kgDate" data-v="${addDays(d, -1)}" aria-label="Oldingi kun">${ic("back", 18)}</button><input class="input" type="date" style="width:auto" data-f="kgDate" value="${d}" max="${today()}"><button type="button" class="iconbtn" data-a="set" data-k="kgDate" data-v="${addDays(d, 1) > today() ? today() : addDays(d, 1)}" aria-label="Keyingi kun">${ic("chevron", 18)}</button><b>${WD[wdOf(d)]}</b></div>`;
  if (A === undefined) return nav + pending(path);
  const came = A.students.filter((s) => s.present === true).length, missed = A.students.filter((s) => s.present === false).length;
  return `${nav}<section class="card"><div class="row wrap between"><span class="small"><b class="pos">${came} keldi</b> · <b class="neg">${missed} kelmadi</b> · ${A.students.length - came - missed} belgilanmagan</span>${A.editable ? `<button type="button" class="btn sm" data-a="kg-all" data-v="${gid}">${ic("check", 15)} Hammasi keldi</button>` : ""}</div>
    <div class="list">${A.students.map((s) => `<div class="mark-row"><div class="row grow" style="min-width:170px">${ava(s, 38)}<span class="col" style="gap:0"><b class="small">${esc(sName(s))}</b><span class="xs muted">${s.billing === "daily" ? `kunlik ${fmtNum(s.fee)} · bu oy ${s.month_days} kun = ${fmtNum(s.month_due)}` : `oylik ${fmtNum(s.fee)} · bu oy ${s.month_days} kun keldi`}</span>${s.excused ? `<span class="xs" style="color:var(--info)">${ic("bell", 11)} Ota-ona xabar bergan: ${esc(s.excused).slice(0, 40)}</span>` : ""}</span></div>
      <div class="tog" role="group" aria-label="Davomat"><button type="button" class="p" data-a="kg-mark" data-g="${gid}" data-s="${s.id}" data-v="1" aria-pressed="${s.present === true}" ${A.editable ? "" : "disabled"}>Keldi</button><button type="button" class="a" data-a="kg-mark" data-g="${gid}" data-s="${s.id}" data-v="0" aria-pressed="${s.present === false}" ${A.editable ? "" : "disabled"}>Kelmadi</button></div></div>`).join("") || empty("Guruhda bolalar yo‘q")}</div></section>`;
}
ACTIONS["kg-mark"] = async (el) => {
  const gid = el.dataset.g, d = S.ui.kgDate || today(), path = `/kg/attendance?class_id=${gid}&date=${d}`;
  const A = data(path); if (!A) return;
  const s = A.students.find((x) => x.id === Number(el.dataset.s)); if (!s) return;
  const want = el.dataset.v === "1", value = s.present === want ? null : want;
  const before = s.present; s.present = value;
  if (s.billing === "daily") { s.month_days += (value === true ? 1 : 0) - (before === true ? 1 : 0); s.month_due = s.month_days * s.fee; }
  render();
  try { await put("/kg/attendance", { class_id: Number(gid), date: d, marks: [{ student_id: s.id, present: value }] }); invalidate("/kg/groups", "/kg/month", "/finance/debts"); }
  catch (e) { toast(e.message); invalidate(path); }
};
ACTIONS["kg-all"] = async (el) => {
  const gid = el.dataset.v, d = S.ui.kgDate || today(), path = `/kg/attendance?class_id=${gid}&date=${d}`;
  const A = data(path); if (!A) return;
  const todo = A.students.filter((s) => s.present == null && !s.excused);
  for (const s of todo) { s.present = true; if (s.billing === "daily") { s.month_days++; s.month_due = s.month_days * s.fee; } }
  render(); toast("Hammasi “keldi” deb belgilandi");
  try { if (todo.length) await put("/kg/attendance", { class_id: Number(gid), date: d, only_empty: true, marks: todo.map((s) => ({ student_id: s.id, present: true })) }); invalidate("/kg/groups", "/kg/month", "/finance/debts"); }
  catch (e) { toast(e.message); invalidate(path); }
};
function kgMonth(gid) {
  const m = S.ui.kgMonth || curMonth();
  const path = `/kg/month?class_id=${gid}&month=${m}`;
  const M = data(path);
  const head = `<div class="row wrap" style="gap:8px">${monthSel("kgMonth", m, 12)}</div>`;
  if (M === undefined) return head + pending(path);
  const tot = M.rows.reduce((a, r) => a + r.due, 0), paid = M.rows.reduce((a, r) => a + r.paid, 0);
  const finance = role() !== "teacher";
  return `${head}<section class="card"><div class="table-wrap"><table class="tbl"><thead><tr><th style="text-align:left">Bola</th><th>To‘lov turi</th><th>Kelgan kunlar</th>${finance ? "<th>Narx</th><th>Shu oy uchun</th><th>To‘langan</th>" : ""}</tr></thead><tbody>
    ${M.rows.map((r) => `<tr><td style="text-align:left"><button type="button" class="linkbtn" data-a="go" data-r="student-${r.id}">${esc(`${r.last_name} ${r.first_name}`)}</button></td><td>${r.billing === "daily" ? "Kunlik" : "Oylik"}</td><td title="${esc(r.days.map((d) => fmtDay(d)).join(", "))}"><b>${r.days.length}</b></td>${finance ? `<td>${fmtNum(r.fee)}${r.billing === "daily" ? "/kun" : ""}</td><td><b>${fmtNum(r.due)}</b></td><td class="${r.paid >= r.due ? "pos" : "neg"}">${fmtNum(r.paid)}</td>` : ""}</tr>`).join("")}
    ${finance ? `<tr class="total"><td style="text-align:left">Jami</td><td></td><td>${M.rows.reduce((a, r) => a + r.days.length, 0)}</td><td></td><td>${fmtNum(tot)}</td><td>${fmtNum(paid)}</td></tr>` : ""}</tbody></table></div>
    <span class="xs muted">Kunlik to‘lovda summa = kelgan kunlar × bir kunlik narx (chegirma hisobga olingan). Oylikda — belgilangan oylik summa.</span></section>`;
}

/* ================= lesson plans (teacher) ================= */
VIEWS["teacher:plans"] = {
  title: "Dars rejalari", perm: "plans",
  render() {
    const pairs = data("/plans/pairs");
    if (pairs === undefined) return pending("/plans/pairs");
    if (!pairs.length) return `<section class="card">${empty("Dars jadvalida sizga darslar biriktirilmagan")}</section>`;
    const key = pairs.some((p) => `${p.class_id}:${p.subject_id}` === S.ui.plPair) ? S.ui.plPair : `${pairs[0].class_id}:${pairs[0].subject_id}`;
    const [cls, sub] = key.split(":").map(Number);
    const path = `/plans?class_id=${cls}&subject_id=${sub}`;
    const L = data(path);
    const head = `<section class="card" style="background:var(--surface-2)"><span class="small">${ic("list", 15)} Mavzularni oldindan kiriting — har biriga dars jadvalidan keyingi dars sanasi o‘zi qo‘yiladi. Darsni boshlaganda mavzu avtomatik chiqadi: <b>Yangi dars</b> bo‘lsa reja davom etadi, <b>Takrorlash</b> bo‘lsa qolgan mavzular sanasi keyingi darslarga suriladi.</span></section>
      <div class="pills">${pairs.map((p) => `<button type="button" class="pill" data-a="set" data-k="plPair" data-v="${p.class_id}:${p.subject_id}" aria-pressed="${key === `${p.class_id}:${p.subject_id}`}">${esc(p.class_name)} · ${esc(p.subject)} <span class="muted">${p.done}/${p.done + p.planned}</span></button>`).join("")}</div>`;
    if (L === undefined) return head + pending(path);
    const times = periodTimes(settings().bell);
    const next = L.items.find((x) => x.status === "planned");
    const items = L.items.map((x, i) => {
      const tm = x.period ? times.find((t) => t.period === x.period) : null, done = x.status === "done";
      return `<div class="row" style="${done ? "opacity:.6" : ""}${x === next ? ";background:var(--accent-soft);border-radius:12px;padding:8px" : ""}"><span class="avatar" style="background:${done ? "var(--accent-soft)" : "var(--surface-2)"};color:${done ? "var(--accent-ink)" : "var(--muted)"}">${done ? ic("check", 16) : i + 1}</span>
        <div class="col grow" style="min-width:0">${S.ui.plEdit === x.id ? `<form class="row" style="gap:6px" data-submit="pl-save" data-v="${x.id}"><input class="input" id="plTopic" data-f="plTopic" value="${esc(fv("plTopic"))}"><button type="submit" class="btn sm">Saqlash</button></form>` : `<b class="small">${esc(x.topic)}</b>`}
        <span class="xs muted">${done ? `O‘tildi: ${fmtDay(x.held_on)}` : x.date ? `${WD[wdOf(x.date)]}, ${fmtDay(x.date)}${tm ? " · " + x.period + "-soat " + hm(tm.start) : ""}` : "Sana yo‘q (jadvalda dars topilmadi)"}${x === next ? " · <b>navbatdagi mavzu</b>" : ""}</span></div>
        ${done ? `<button type="button" class="btn ghost sm" data-a="pl-reopen" data-v="${x.id}" title="O‘tilmagan deb belgilash">Qaytarish</button>` : `<button type="button" class="iconbtn" style="width:32px;height:32px" data-a="pl-move" data-v="${x.id}" data-k="up" aria-label="Yuqoriga">${ic("up", 15)}</button><button type="button" class="iconbtn" style="width:32px;height:32px" data-a="pl-move" data-v="${x.id}" data-k="down" aria-label="Pastga">${ic("down", 15)}</button><button type="button" class="iconbtn" style="width:32px;height:32px" data-a="pl-edit" data-v="${x.id}" aria-label="Tahrirlash">${ic("edit", 14)}</button><button type="button" class="iconbtn" style="width:32px;height:32px" data-a="pl-del" data-v="${x.id}" aria-label="O‘chirish">${ic("trash", 14)}</button>`}</div>`;
    }).join("");
    return `${head}<section class="card">${cardHead(`Mavzular (${L.items.length})`)}<div class="list">${items || empty("Hali mavzu kiritilmagan")}</div></section>
      <section class="card"><form class="stack" style="gap:10px" data-submit="pl-add" data-v="${key}">${field("plNew", "Yangi mavzular — har bir qatorda bitta", { area: true, rows: 5, ph: "Kasrlarni qo‘shish\nKasrlarni ayirish\nAralash sonlar" })}<button type="submit" class="btn sm" style="align-self:flex-start" ${busy("pl") ? "disabled" : ""}>${ic("plus", 15)} Rejaga qo‘shish</button></form></section>
      ${L.other.length ? `<section class="card">${cardHead("Rejadan tashqari o‘tilgan darslar (takrorlash va boshqalar)")}<div class="list">${L.other.slice(0, 10).map((l) => `<div class="row"><div class="col grow"><b class="small">${esc(l.topic || "—")}</b><span class="xs muted">${fmtDay(l.date)}, ${l.period}-soat</span></div></div>`).join("")}</div></section>` : ""}`;
  },
};
const plPath = () => { const pairs = data("/plans/pairs") || []; const key = pairs.some((p) => `${p.class_id}:${p.subject_id}` === S.ui.plPair) ? S.ui.plPair : pairs[0] ? `${pairs[0].class_id}:${pairs[0].subject_id}` : ""; const [c, s] = key.split(":"); return `/plans?class_id=${c}&subject_id=${s}`; };
SUBMITS["pl-add"] = async (form) => {
  const [c, s] = form.dataset.v.split(":").map(Number);
  S.ui.plPair = form.dataset.v;
  await run("pl", () => post("/plans", { class_id: c, subject_id: s, topics: fv("plNew") }), { ok: "Mavzular rejaga qo‘shildi", invalidate: ["/plans", "/lessons"] });
  S.f.plNew = ""; render();
};
ACTIONS["pl-edit"] = (el) => { const x = data(plPath())?.items?.find((i) => i.id === Number(el.dataset.v)); S.ui.plEdit = Number(el.dataset.v); S.f.plTopic = x?.topic || ""; render(); };
SUBMITS["pl-save"] = async (form) => { await run("pls", () => patch("/plans/" + form.dataset.v, { topic: fv("plTopic") }), { invalidate: ["/plans", "/lessons"] }); S.ui.plEdit = null; render(); };
ACTIONS["pl-move"] = async (el) => { await run("plm", () => post(`/plans/${el.dataset.v}/move`, { dir: el.dataset.k }), { invalidate: ["/plans", "/lessons"] }); };
ACTIONS["pl-del"] = async (el) => { if (!confirmTwice("pld" + el.dataset.v)) return; await run("plm", () => del("/plans/" + el.dataset.v), { ok: "O‘chirildi", invalidate: ["/plans", "/lessons"] }); };
ACTIONS["pl-reopen"] = async (el) => { await run("plm", () => post(`/plans/${el.dataset.v}/reopen`, {}), { ok: "Mavzu yana rejaga qaytarildi", invalidate: ["/plans", "/lessons"] }); };

/* ================= helpers for other modules ================= */
export const xlsxBtn = (path, name, label = "Excel") => `<button type="button" class="btn sec sm" data-a="pdf" data-v="${esc(path)}" data-n="${esc(name)}" ${busy("dl:" + path) ? "disabled" : ""}>${busy("dl:" + path) ? '<span class="spin" style="width:14px;height:14px"></span>' : ic("excel", 16)} ${esc(label)}</button>`;
export { effFee, effDaily };
