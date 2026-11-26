// Budget planning (accountants plan, bosh admin sees and edits): what to pay, how much and when; reminders before the date.
// Company debts (kompaniya qarzlari): what the school owes to suppliers, landlords, lenders; repayments.
import crypto from "node:crypto";
import { route, need, str, int, isMonth, isDate, curMonth, monthShift, monthEnd, today, addDays, scopeOf, needScope, audit, notify, fail, SECTION_L } from "../http.js";
import { getSettings, SECTIONS } from "../db.js";
import { companyDebts } from "./finance.js";

export const SALARY_CAT = "O‘qituvchilar oyligi";
const secOf = (v) => (SECTIONS.includes(v) ? v : null);
/** Branch for a new record: branch staff — their own; the bosh admin may choose or leave it central. */
function branchOf(ctx) {
  const sc = scopeOf(ctx.user);
  if (sc !== null) { need(sc, "Sizga filial biriktirilmagan", 403); return sc; }
  return int(ctx.body.branch_id) || null;
}
function rowScope(user, row) {
  const sc = scopeOf(user);
  if (sc === null) return;
  if (row.branch_id == null) fail(403, "Bu umumiy (markaziy) yozuv");
  needScope(user, row.branch_id);
}

/** Sends reminders for plans whose date is near (remind_days before) or passed; once a day per plan. */
export async function budgetReminders(sql) {
  const t = today();
  const due = await sql`select p.*, b.name as branch_name from budget_plans p left join branches b on b.id = p.branch_id
    where p.status = 'planned' and p.due_date <= to_char((${t}::date + p.remind_days), 'YYYY-MM-DD') and p.due_date >= ${addDays(t, -10)}
      and (p.reminded_on is null or p.reminded_on < ${t}) order by p.due_date limit 200`;
  if (!due.length) return 0;
  const fmt = (n) => Math.round(Number(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  for (const p of due) {
    const staff = await sql`select id from users where active and not demo and (role = 'owner' or (role = 'accountant' and (${p.branch_id}::int is null or branch_id = ${p.branch_id})))`;
    const left = Math.round((Date.parse(p.due_date) - Date.parse(t)) / 864e5);
    const when = left > 0 ? `${left} kundan keyin (${p.due_date})` : left === 0 ? "bugun" : `${-left} kun o‘tib ketdi (${p.due_date})`;
    await notify(sql, [...staff.map((x) => x.id), p.created_by], { kind: "budget", title: `Byudjet rejasi: ${p.title}`, body: `${fmt(p.amount)} so‘m · ${p.category}${p.branch_name ? " · " + p.branch_name : ""} · to‘lov ${when}`, link: "#budget" });
    await sql`update budget_plans set reminded_on = ${t} where id = ${p.id}`;
  }
  return due.length;
}

const planData = async (ctx, old = null) => {
  const b = ctx.body;
  const cats = (await getSettings(ctx.sql)).expenseCategories || [];
  const category = [SALARY_CAT, ...cats, "Qarz to‘lovi"].includes(b.category) ? b.category : old?.category || cats[cats.length - 1] || "Boshqa";
  const title = str(b.title ?? old?.title, 200); need(title.length >= 3, "Reja nomini yozing (masalan, noyabr oyligi)");
  const amount = int(b.amount ?? old?.amount); need(amount > 0 && amount < 1e12, "Summani kiriting");
  const due = b.due_date ?? old?.due_date; need(isDate(due), "To‘lov sanasini tanlang");
  const remind = Math.max(0, Math.min(30, int(b.remind_days ?? old?.remind_days ?? 3) || 0));
  return { category, title, amount, due_date: due, remind_days: remind, note: str(b.note ?? old?.note, 1000) || null, repeat_monthly: b.repeat_monthly != null ? !!b.repeat_monthly : !!old?.repeat_monthly, section: b.section !== undefined ? secOf(b.section) : old?.section ?? null };
};

route("GET", "/budget", async (ctx) => {
  const { sql, user, query } = ctx;
  await budgetReminders(sql).catch((e) => console.error("budget reminders", e.message));
  const m = isMonth(query.month) ? query.month : curMonth();
  const sc = scopeOf(user);
  need(sc !== 0, "Sizga filial biriktirilmagan", 403);
  const branch = sc !== null ? sc : int(query.branch_id) || null;
  const section = secOf(query.section);
  const plans = await sql`select p.*, b.name as branch_name, u.name as created_by_name, e.name as updated_by_name from budget_plans p left join branches b on b.id = p.branch_id
      left join users u on u.id = p.created_by left join users e on e.id = p.updated_by
    where ((p.due_date between ${m + "-01"} and ${monthEnd(m)}) or (p.status = 'planned' and p.due_date < ${m + "-01"}))
      and (${branch}::int is null or p.branch_id = ${branch}) and (${section}::text is null or p.section = ${section})
    order by p.status = 'planned' desc, p.due_date, p.id`;
  // planned vs actual for the month by category
  const actualExp = await sql`select category, sum(amount)::bigint as v from expenses where month = ${m} and (${branch}::int is null or branch_id = ${branch}) and (${section}::text is null or section = ${section}) group by 1`;
  const [sal] = await sql`select coalesce(sum(amount), 0)::bigint as v from salaries where month = ${m} and (${branch}::int is null or branch_id = ${branch}) and (${section}::text is null or section = ${section})`;
  const cats = {};
  for (const p of plans) if (p.due_date.startsWith(m) && p.status !== "cancelled") { const c = (cats[p.category] = cats[p.category] || { planned: 0, done: 0, actual: 0 }); c.planned += Number(p.amount); if (p.status === "done") c.done += Number(p.amount); }
  for (const e of actualExp) (cats[e.category] = cats[e.category] || { planned: 0, done: 0, actual: 0 }).actual += Number(e.v);
  if (Number(sal.v)) (cats[SALARY_CAT] = cats[SALARY_CAT] || { planned: 0, done: 0, actual: 0 }).actual += Number(sal.v);
  const t = today();
  const upcoming = plans.filter((p) => p.status === "planned" && p.due_date <= addDays(t, 7));
  return { month: m, plans, byCategory: Object.entries(cats).map(([category, v]) => ({ category, ...v })), upcoming: upcoming.length, overdue: plans.filter((p) => p.status === "planned" && p.due_date < t).length };
}, { perm: "budget" });

/** Small list for dashboards: planned payments in the next 7 days and overdue ones. */
route("GET", "/budget/upcoming", async (ctx) => {
  const { sql, user } = ctx;
  await budgetReminders(sql).catch((e) => console.error("budget reminders", e.message));
  const sc = scopeOf(user);
  if (sc === 0) return [];
  return sql`select p.id, p.title, p.category, p.amount, p.due_date, p.branch_id, b.name as branch_name from budget_plans p left join branches b on b.id = p.branch_id
    where p.status = 'planned' and p.due_date <= ${addDays(today(), 7)} and (${sc}::int is null or p.branch_id = ${sc}) order by p.due_date limit 20`;
}, { perm: "budget" });

route("POST", "/budget", async (ctx) => {
  const { sql, user } = ctx;
  const d = await planData(ctx);
  const branch = branchOf(ctx);
  const [p] = await sql`insert into budget_plans ${sql({ ...d, branch_id: branch, created_by: user.id })} returning *`;
  await audit(ctx, "budget.create", "budget", p.id, { title: p.title, amount: p.amount, due: p.due_date }, branch);
  return p;
}, { perm: "budget" });

route("PATCH", "/budget/:id", async (ctx) => {
  const { sql, user, body, params } = ctx;
  const [old] = await sql`select * from budget_plans where id = ${int(params.id)}`;
  need(old, "Reja topilmadi", 404);
  rowScope(user, old);
  const upd = { updated_by: user.id };
  if (body.status && ["planned", "done", "cancelled"].includes(body.status)) {
    upd.status = body.status; upd.done_at = body.status === "done" ? new Date() : null;
  }
  if (["title", "amount", "due_date", "category", "remind_days", "note", "repeat_monthly", "section"].some((k) => body[k] !== undefined)) {
    Object.assign(upd, await planData(ctx, old));
    if (upd.due_date !== old.due_date || upd.remind_days !== old.remind_days) upd.reminded_on = null;
  }
  if (user.role === "owner" && body.branch_id !== undefined) upd.branch_id = int(body.branch_id) || null;
  const [p] = await sql`update budget_plans set ${sql(upd)} where id = ${old.id} returning *`;
  // a monthly plan marked as paid creates next month's plan
  if (upd.status === "done" && old.status !== "done" && old.repeat_monthly) {
    const [y, mo, dd] = old.due_date.split("-").map(Number);
    const next = monthShift(old.due_date.slice(0, 7), 1), last = Number(monthEnd(next).slice(8));
    const nextDate = `${next}-${String(Math.min(dd, last)).padStart(2, "0")}`;
    void y; void mo;
    const [ex] = await sql`select id from budget_plans where title = ${old.title} and due_date = ${nextDate} and coalesce(branch_id, 0) = ${old.branch_id || 0}`;
    if (!ex) await sql`insert into budget_plans (branch_id, section, category, title, amount, due_date, remind_days, note, repeat_monthly, created_by)
      values (${old.branch_id}, ${old.section}, ${old.category}, ${old.title}, ${old.amount}, ${nextDate}, ${old.remind_days}, ${old.note}, true, ${user.id})`;
  }
  await audit(ctx, "budget.update", "budget", p.id, { fields: Object.keys(upd).filter((k) => k !== "updated_by") }, p.branch_id);
  return p;
}, { perm: "budget" });

route("DELETE", "/budget/:id", async (ctx) => {
  const [old] = await ctx.sql`select * from budget_plans where id = ${int(ctx.params.id)}`;
  need(old, "Reja topilmadi", 404);
  rowScope(ctx.user, old);
  await ctx.sql`delete from budget_plans where id = ${old.id}`;
  await audit(ctx, "budget.delete", "budget", old.id, { title: old.title, amount: old.amount }, old.branch_id);
}, { perm: "budget" });

/* ---------- company debts ---------- */
route("GET", "/company-debts", async (ctx) => {
  const { sql, user, query } = ctx;
  const sc = scopeOf(user);
  need(sc !== 0, "Sizga filial biriktirilmagan", 403);
  const branch = sc !== null ? sc : int(query.branch_id) || null;
  const section = secOf(query.section);
  const summary = await companyDebts(sql, { branch, section });
  const closed = await sql`select d.*, b.name as branch_name from company_debts d left join branches b on b.id = d.branch_id
    where d.status = 'closed' and (${branch}::int is null or d.branch_id = ${branch}) and (${section}::text is null or d.section = ${section}) order by d.created_at desc limit 50`;
  return { ...summary, closed };
}, { perm: "budget" });

route("POST", "/company-debts", async (ctx) => {
  const { sql, user, body } = ctx;
  const creditor = str(body.creditor, 200); need(creditor.length >= 2, "Kimga qarz ekanini yozing");
  const amount = int(body.amount); need(amount > 0 && amount < 1e12, "Summani kiriting");
  need(!body.due_date || isDate(body.due_date), "Sana noto‘g‘ri");
  const branch = branchOf(ctx);
  const [d] = await sql`insert into company_debts (branch_id, section, creditor, note, amount, due_date, created_by)
    values (${branch}, ${secOf(body.section)}, ${creditor}, ${str(body.note, 1000) || null}, ${amount}, ${body.due_date || null}, ${user.id}) returning *`;
  await audit(ctx, "cdebt.create", "company_debt", d.id, { creditor, amount }, branch);
  return d;
}, { perm: "budget" });

route("POST", "/company-debts/:id/repay", async (ctx) => {
  const { sql, user, body, params } = ctx;
  const [d] = await sql`select * from company_debts where id = ${int(params.id)}`;
  need(d, "Qarz topilmadi", 404); rowScope(user, d);
  need(d.status === "open", "Bu qarz allaqachon yopilgan");
  const left = Number(d.amount) - Number(d.paid);
  const amount = int(body.amount); need(amount > 0 && amount <= left, `Summa 1 dan ${left} gacha bo‘lsin`);
  const rep = [...(d.repayments || []), { id: crypto.randomUUID().slice(0, 8), amount, date: isDate(body.date) ? body.date : today(), note: str(body.note, 300), by: user.id }];
  const paid = Number(d.paid) + amount;
  const [r] = await sql`update company_debts set paid = ${paid}, repayments = ${sql.json(rep)}, status = ${paid >= Number(d.amount) ? "closed" : "open"} where id = ${d.id} returning *`;
  await audit(ctx, "cdebt.repay", "company_debt", d.id, { amount }, d.branch_id);
  return r;
}, { perm: "budget" });

route("PATCH", "/company-debts/:id", async (ctx) => {
  const { sql, user, body, params } = ctx;
  const [d] = await sql`select * from company_debts where id = ${int(params.id)}`;
  need(d, "Qarz topilmadi", 404); rowScope(user, d);
  const upd = {};
  if (body.creditor != null) { upd.creditor = str(body.creditor, 200); need(upd.creditor.length >= 2, "Kimga qarz ekanini yozing"); }
  if (body.note !== undefined) upd.note = str(body.note, 1000) || null;
  if (body.amount != null) { upd.amount = int(body.amount); need(upd.amount >= Number(d.paid) && upd.amount > 0, "Summa to‘langan qismdan kam bo‘lmasin"); upd.status = Number(d.paid) >= upd.amount ? "closed" : "open"; }
  if (body.due_date !== undefined) { need(!body.due_date || isDate(body.due_date), "Sana noto‘g‘ri"); upd.due_date = body.due_date || null; }
  if (!Object.keys(upd).length) return d;
  const [r] = await sql`update company_debts set ${sql(upd)} where id = ${d.id} returning *`;
  await audit(ctx, "cdebt.update", "company_debt", d.id, { fields: Object.keys(upd) }, d.branch_id);
  return r;
}, { perm: "budget" });

route("DELETE", "/company-debts/:id", async (ctx) => {
  const [d] = await ctx.sql`select * from company_debts where id = ${int(ctx.params.id)}`;
  need(d, "Qarz topilmadi", 404);
  await ctx.sql`delete from company_debts where id = ${d.id}`;
  await audit(ctx, "cdebt.delete", "company_debt", d.id, { creditor: d.creditor, amount: d.amount }, d.branch_id);
}, { roles: ["owner"] });

/* ---------- daily cron: budget reminders (Vercel Cron or system cron on your server) ---------- */
route("GET", "/cron/daily", async ({ sql, req }) => {
  const secret = process.env.CRON_SECRET;
  const got = Buffer.from(String(req.headers.authorization || "")), want = Buffer.from(`Bearer ${secret || ""}`);
  need(secret && secret.length >= 16 && got.length === want.length && crypto.timingSafeEqual(got, want), "Ruxsat yo‘q", 401);
  const reminded = await budgetReminders(sql);
  return { ok: true, reminded };
}, { auth: false });

export { SECTION_L };
