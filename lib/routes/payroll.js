// Teacher payroll: monthly salary + bonuses − penalties = accrued; paid as an advance (avans) and a final settlement (raschot).
import { route, need, str, int, isMonth, curMonth, monthShift, scopeOf, needScope, audit, can, fail } from "../http.js";
import { getSettings } from "../db.js";

/**
 * One month for every teacher: base salary (from the profile), bonuses, penalties, advances and settlements paid.
 * remaining = accrued − paid. `started` = something was recorded for the teacher in that month (used for company debts).
 */
export async function payrollMonth(sql, month, { branch = null, teacherId = null, onlyActive = false } = {}) {
  const st = (await getSettings(sql)).payroll || { advancePct: 40 };
  const teachers = await sql`select u.id, u.name, u.photo, u.branch_id, u.active, u.profile->>'gender' as gender, coalesce((u.profile->>'salary')::bigint, 0) as base, u.profile->>'position' as position
    from users u where u.role = 'teacher' and (${teacherId}::int is null or u.id = ${teacherId})
      and (${branch}::int is null or u.branch_id = ${branch} or u.branch_id is null) order by u.name`;
  const pay = await sql`select teacher_id, kind, sum(amount)::bigint as v, count(*)::int as n, max(paid_at) as last from salaries where month = ${month}
    and (${branch}::int is null or branch_id = ${branch} or branch_id is null) group by 1, 2`;
  const adj = await sql`select teacher_id, kind, sum(amount)::bigint as v from salary_adjustments where month = ${month} group by 1, 2`;
  const get = (list, id, kind) => Number(list.find((x) => x.teacher_id === id && x.kind === kind)?.v || 0);
  const rows = [];
  for (const t of teachers) {
    const base = Number(t.base) || 0, bonus = get(adj, t.id, "bonus"), penalty = get(adj, t.id, "penalty");
    const advance = get(pay, t.id, "advance"), settled = get(pay, t.id, "salary");
    const started = advance + settled + bonus + penalty > 0;
    // a month counts as owed only when it was run through payroll (advance, bonus or penalty), so old one-off salary records never look unpaid
    const tracked = advance + bonus + penalty > 0;
    if (!t.active && !started) continue;
    if (onlyActive && !t.active && !started) continue;
    const accrued = Math.max(0, base + bonus - penalty), paid = advance + settled;
    const advanceTarget = Math.round((base * (st.advancePct ?? 40)) / 100);
    rows.push({ id: t.id, name: t.name, photo: t.photo, gender: t.gender, branch_id: t.branch_id, active: t.active, position: t.position,
      base, bonus, penalty, accrued, advance, settled, paid, remaining: accrued - paid, started, tracked,
      advanceTarget, advanceDue: Math.max(0, advanceTarget - advance), lastPaid: pay.filter((x) => x.teacher_id === t.id).map((x) => x.last).sort().pop() || null });
  }
  const tot = (k) => rows.reduce((a, r) => a + r[k], 0);
  return { month, settings: st, rows, totals: { base: tot("base"), bonus: tot("bonus"), penalty: tot("penalty"), accrued: tot("accrued"), advance: tot("advance"), settled: tot("settled"), paid: tot("paid"), remaining: rows.reduce((a, r) => a + Math.max(0, r.remaining), 0), advanceDue: tot("advanceDue") } };
}

route("GET", "/payroll", async (ctx) => {
  const { sql, query, user } = ctx;
  const month = isMonth(query.month) ? query.month : curMonth();
  const sc = scopeOf(user);
  need(sc !== 0, "Sizga filial biriktirilmagan", 403);
  const branch = sc !== null ? sc : int(query.branch_id) || null;
  const out = await payrollMonth(sql, month, { branch });
  out.adjustments = await sql`select a.*, u.name as teacher_name from salary_adjustments a join users u on u.id = a.teacher_id where a.month = ${month} order by a.created_at desc`;
  out.payments = await sql`select x.id, x.teacher_id, x.kind, x.amount, x.note, x.paid_at, x.receipt from salaries x where x.month = ${month} and (${branch}::int is null or x.branch_id = ${branch} or x.branch_id is null) order by x.paid_at desc`;
  return out;
}, { perm: "payroll" });

/** History of one teacher: last 12 months (the teacher sees their own). */
route("GET", "/payroll/teacher/:id", async (ctx) => {
  const { sql, user, params } = ctx;
  const tid = int(params.id);
  if (user.id !== tid && !can(user, "payroll") && !can(user, "finance")) fail(403, "Ruxsat yo‘q");
  const out = [];
  for (let i = 0; i < 12; i++) { const m = monthShift(curMonth(), -i); const P = await payrollMonth(sql, m, { teacherId: tid }); if (P.rows[0]) out.push(P.rows[0] && { ...P.rows[0], month: m }); }
  const adjustments = await sql`select id, month, kind, amount, note, created_at from salary_adjustments where teacher_id = ${tid} order by month desc, created_at desc limit 60`;
  return { months: out, adjustments };
});

async function teacherRow(sql, user, id) {
  const [t] = await sql`select id, name, branch_id from users where id = ${int(id)} and role = 'teacher'`;
  need(t, "O‘qituvchini tanlang");
  const sc = scopeOf(user);
  if (sc !== null && t.branch_id != null) needScope(user, t.branch_id);
  return t;
}

/** Bonus (mukofot) or penalty (jarima) for a month: changes what is owed, not cash. */
route("POST", "/payroll/adjust", async (ctx) => {
  const { sql, user, body } = ctx;
  const t = await teacherRow(sql, user, body.teacher_id);
  need(isMonth(body.month), "Oyni tanlang");
  const amount = int(body.amount); need(amount > 0 && amount < 1e10, "Summani kiriting");
  const kind = body.kind === "penalty" ? "penalty" : "bonus";
  const note = str(body.note, 300); need(note.length >= 3, kind === "bonus" ? "Bonus sababini yozing" : "Jarima sababini yozing");
  const sc = scopeOf(user);
  const [a] = await sql`insert into salary_adjustments (teacher_id, month, kind, amount, note, branch_id, created_by) values (${t.id}, ${body.month}, ${kind}, ${amount}, ${note}, ${sc !== null ? sc : t.branch_id}, ${user.id}) returning *`;
  await audit(ctx, "payroll." + kind, "user", t.id, { amount, month: body.month }, a.branch_id);
  return a;
}, { perm: "payroll" });
route("DELETE", "/payroll/adjust/:id", async (ctx) => {
  const { sql, user, params } = ctx;
  const [a] = await sql`select * from salary_adjustments where id = ${int(params.id)}`;
  need(a, "Topilmadi", 404);
  if (a.branch_id != null) needScope(user, a.branch_id);
  await sql`delete from salary_adjustments where id = ${a.id}`;
  await audit(ctx, "payroll.adjust.delete", "user", a.teacher_id, { amount: a.amount, kind: a.kind, month: a.month }, a.branch_id);
}, { perm: "payroll" });

/** Pay an advance or the settlement (raschot) from the payroll page: a salary payment (cash out). */
route("POST", "/payroll/pay", async (ctx) => {
  const { sql, user, body } = ctx;
  const t = await teacherRow(sql, user, body.teacher_id);
  need(isMonth(body.month), "Oyni tanlang");
  const amount = int(body.amount); need(amount > 0 && amount < 1e10, "Summani kiriting");
  const kind = body.kind === "advance" ? "advance" : "salary";
  const sc = scopeOf(user);
  const branch = sc !== null ? sc : int(body.branch_id) || t.branch_id || null;
  const receipt = body.receipt && typeof body.receipt === "object" && /^[0-9a-f-]{36}$/.test(body.receipt.id || "") ? sql.json({ id: body.receipt.id, name: str(body.receipt.name, 160), type: str(body.receipt.type, 120), size: int(body.receipt.size) || 0 }) : null;
  const [x] = await sql`insert into salaries (teacher_id, month, amount, kind, note, receipt, created_by, branch_id)
    values (${t.id}, ${body.month}, ${amount}, ${kind}, ${str(body.note, 300) || (kind === "advance" ? "Avans" : "Raschot")}, ${receipt}, ${user.id}, ${branch}) returning *`;
  await audit(ctx, "salary.create", "salary", x.id, { teacher_id: t.id, amount, kind, month: body.month }, branch);
  return x;
}, { perm: "payroll" });
