// Lesson plans (dars rejalari): the teacher enters topics in advance; each topic gets the date of an upcoming lesson from the
// weekly schedule. Starting a lesson shows the planned topic; "Takrorlash" keeps it and moves the remaining topics to later dates.
// Kindergarten attendance (bog‘cha davomati): daily marks, used for daily billing.
import { route, need, str, int, isDate, isMonth, today, addDays, weekday, curMonth, monthEnd, scopeOf, needScope, can, fail, audit, STAFF } from "../http.js";
import { teacherClassIds } from "./core.js";
import { effFee, effDaily } from "./finance.js";

/** Upcoming lesson slots (date, period) of a class+subject taught by the teacher, starting today (unless today's lesson was already held). */
async function upcomingSlots(sql, tid, cls, sub, n) {
  const tpl = await sql`select weekday, period from schedule where class_id = ${cls} and subject_id = ${sub} and teacher_id = ${tid} order by weekday, period`;
  if (!tpl.length || !n) return [];
  const t = today();
  const held = new Set((await sql`select date, period from lessons where class_id = ${cls} and date >= ${t} and status <> 'planned'`).map((r) => `${r.date}|${r.period}`));
  const out = [];
  for (let d = t, i = 0; out.length < n && i < 400; d = addDays(d, 1), i++) {
    const wd = weekday(d);
    for (const s of tpl) if (s.weekday === wd && !held.has(`${d}|${s.period}`)) { out.push({ date: d, period: s.period }); if (out.length >= n) break; }
  }
  return out;
}
/** Gives every topic that is not done yet the date of the next free lesson, in order. */
export async function reflowPlans(sql, tid, cls, sub) {
  const items = await sql`select id from lesson_plans where teacher_id = ${tid} and class_id = ${cls} and subject_id = ${sub} and status = 'planned' order by seq, id`;
  if (!items.length) return;
  const slots = await upcomingSlots(sql, tid, cls, sub, items.length);
  const rows = items.map((it, i) => ({ id: it.id, date: slots[i]?.date || null, period: slots[i]?.period || null }));
  for (const r of rows) await sql`update lesson_plans set date = ${r.date}, period = ${r.period} where id = ${r.id}`;
}

/** Class+subject pairs the teacher teaches (from the weekly schedule). */
async function pairsOf(sql, tid) {
  return sql`select distinct sc.class_id, c.name as class_name, sc.subject_id, sb.name as subject,
      (select count(*)::int from lesson_plans p where p.teacher_id = ${tid} and p.class_id = sc.class_id and p.subject_id = sc.subject_id and p.status = 'planned') as planned,
      (select count(*)::int from lesson_plans p where p.teacher_id = ${tid} and p.class_id = sc.class_id and p.subject_id = sc.subject_id and p.status = 'done') as done
    from schedule sc join classes c on c.id = sc.class_id join subjects sb on sb.id = sc.subject_id where sc.teacher_id = ${tid} order by c.name, sb.name`;
}
/** Teacher of the plan: the teacher themself, or (for administration) the teacher given in ?teacher_id. */
async function planTeacher(ctx, tidIn) {
  const { user, sql } = ctx;
  if (user.role === "teacher") { need(can(user, "plans"), "Dars rejalari uchun ruxsatingiz o‘chirilgan", 403); return user.id; }
  need(STAFF.includes(user.role), "Ruxsat yo‘q", 403);
  const tid = int(tidIn); need(tid, "O‘qituvchini tanlang");
  const [t] = await sql`select id, branch_id from users where id = ${tid} and role = 'teacher'`; need(t, "O‘qituvchi topilmadi");
  return tid;
}
async function checkPair(sql, tid, cls, sub) {
  const [p] = await sql`select 1 from schedule where teacher_id = ${tid} and class_id = ${cls} and subject_id = ${sub} limit 1`;
  need(p, "Bu sinfda bu fandan dars jadvalda yo‘q");
}

route("GET", "/plans/pairs", async (ctx) => pairsOf(ctx.sql, await planTeacher(ctx, ctx.query.teacher_id)));

route("GET", "/plans", async (ctx) => {
  const { sql, query } = ctx;
  const tid = await planTeacher(ctx, query.teacher_id);
  const cls = int(query.class_id), sub = int(query.subject_id);
  need(cls && sub, "Sinf va fanni tanlang");
  const items = await sql`select p.id, p.seq, p.topic, p.date, p.period, p.status, p.lesson_id, l.date as held_on, l.topic as held_topic
    from lesson_plans p left join lessons l on l.id = p.lesson_id where p.teacher_id = ${tid} and p.class_id = ${cls} and p.subject_id = ${sub} order by p.seq, p.id`;
  const repeats = await sql`select l.id, l.date, l.period, l.topic from lessons l where l.class_id = ${cls} and l.subject_id = ${sub} and l.teacher_id = ${tid} and l.status <> 'planned'
    and not exists (select 1 from lesson_plans p where p.lesson_id = l.id) order by l.date desc limit 30`;
  return { items, other: repeats };
});

/** Topic for the lesson about to start: the first topic not done yet, and the last topic taught (for a repetition). */
route("GET", "/plans/slot", async (ctx) => {
  const { sql, user, query } = ctx;
  need(user.role === "teacher" || STAFF.includes(user.role), "Ruxsat yo‘q", 403);
  const cls = int(query.class_id), p = int(query.period), date = isDate(query.date) ? query.date : today();
  const [sc] = await sql`select subject_id, teacher_id from schedule where class_id = ${cls} and weekday = ${weekday(date)} and period = ${p}`;
  const [ex] = await sql`select subject_id, teacher_id from lessons where date = ${date} and class_id = ${cls} and period = ${p}`;
  const sub = ex?.subject_id || sc?.subject_id, tid = ex?.teacher_id || sc?.teacher_id;
  if (!sub || !tid) return { plan: null, last: null };
  if (user.role === "teacher" && tid !== user.id) return { plan: null, last: null };
  const [plan] = await sql`select id, topic, date, period, seq from lesson_plans where teacher_id = ${tid} and class_id = ${cls} and subject_id = ${sub} and status = 'planned' order by seq, id limit 1`;
  const [last] = await sql`select topic, date from lessons where class_id = ${cls} and subject_id = ${sub} and status <> 'planned' and topic is not null and (date < ${date} or (date = ${date} and period < ${p})) order by date desc, period desc limit 1`;
  const [{ left }] = await sql`select count(*)::int as left from lesson_plans where teacher_id = ${tid} and class_id = ${cls} and subject_id = ${sub} and status = 'planned'`;
  return { plan: plan || null, last: last || null, left, subject_id: sub };
});

/** Adds topics (one per line) to the end of the plan. */
route("POST", "/plans", async (ctx) => {
  const { sql, body } = ctx;
  const tid = await planTeacher(ctx, body.teacher_id);
  const cls = int(body.class_id), sub = int(body.subject_id);
  await checkPair(sql, tid, cls, sub);
  const topics = (Array.isArray(body.topics) ? body.topics : String(body.topics || "").split("\n")).map((x) => str(x, 300).replace(/^\s*\d+[.)]\s*/, "")).filter((x) => x.length >= 2).slice(0, 200);
  need(topics.length, "Kamida bitta mavzu yozing");
  const [{ mx }] = await sql`select coalesce(max(seq), 0)::int as mx from lesson_plans where teacher_id = ${tid} and class_id = ${cls} and subject_id = ${sub}`;
  const rows = topics.map((topic, i) => ({ teacher_id: tid, class_id: cls, subject_id: sub, seq: mx + i + 1, topic }));
  await sql`insert into lesson_plans ${sql(rows, "teacher_id", "class_id", "subject_id", "seq", "topic")}`;
  await reflowPlans(sql, tid, cls, sub);
  return { ok: true, added: rows.length };
});

async function planItem(ctx, id) {
  const [p] = await ctx.sql`select * from lesson_plans where id = ${int(id)}`;
  need(p, "Mavzu topilmadi", 404);
  if (ctx.user.role === "teacher") { need(p.teacher_id === ctx.user.id && can(ctx.user, "plans"), "Ruxsat yo‘q", 403); }
  else need(STAFF.includes(ctx.user.role), "Ruxsat yo‘q", 403);
  return p;
}
route("PATCH", "/plans/:id", async (ctx) => {
  const p = await planItem(ctx, ctx.params.id);
  const topic = str(ctx.body.topic, 300); need(topic.length >= 2, "Mavzuni yozing");
  await ctx.sql`update lesson_plans set topic = ${topic} where id = ${p.id}`;
  return { ok: true };
});
route("POST", "/plans/:id/move", async (ctx) => {
  const { sql, body } = ctx;
  const p = await planItem(ctx, ctx.params.id);
  need(p.status === "planned", "O‘tilgan mavzuni ko‘chirib bo‘lmaydi");
  const up = body.dir === "up";
  const [other] = up
    ? await sql`select id, seq from lesson_plans where teacher_id = ${p.teacher_id} and class_id = ${p.class_id} and subject_id = ${p.subject_id} and status = 'planned' and (seq < ${p.seq} or (seq = ${p.seq} and id < ${p.id})) order by seq desc, id desc limit 1`
    : await sql`select id, seq from lesson_plans where teacher_id = ${p.teacher_id} and class_id = ${p.class_id} and subject_id = ${p.subject_id} and status = 'planned' and (seq > ${p.seq} or (seq = ${p.seq} and id > ${p.id})) order by seq, id limit 1`;
  if (!other) return { ok: true };
  await sql`update lesson_plans set seq = ${other.seq} where id = ${p.id}`;
  await sql`update lesson_plans set seq = ${p.seq} where id = ${other.id}`;
  if (other.seq === p.seq) await sql`update lesson_plans set seq = seq + ${up ? 1 : -1} where id = ${other.id}`;
  await reflowPlans(sql, p.teacher_id, p.class_id, p.subject_id);
  return { ok: true };
});
route("DELETE", "/plans/:id", async (ctx) => {
  const p = await planItem(ctx, ctx.params.id);
  await ctx.sql`delete from lesson_plans where id = ${p.id}`;
  await reflowPlans(ctx.sql, p.teacher_id, p.class_id, p.subject_id);
});
/** Marks a topic as not taught yet again (e.g. a lesson was used by mistake). */
route("POST", "/plans/:id/reopen", async (ctx) => {
  const p = await planItem(ctx, ctx.params.id);
  await ctx.sql`update lesson_plans set status = 'planned', lesson_id = null where id = ${p.id}`;
  await reflowPlans(ctx.sql, p.teacher_id, p.class_id, p.subject_id);
  return { ok: true };
});

/* ---------- kindergarten attendance ---------- */
async function kgGroup(ctx, id) {
  const { sql, user } = ctx;
  const [c] = await sql`select * from classes where id = ${int(id)}`;
  need(c, "Guruh topilmadi", 404);
  need(c.section === "kindergarten", "Bu bog‘cha guruhi emas");
  need(can(user, "kg"), "Bog‘cha davomati uchun ruxsatingiz yo‘q", 403);
  if (user.role === "teacher") need((await teacherClassIds(sql, user.id)).includes(c.id), "Bu guruh sizga biriktirilmagan", 403);
  else needScope(user, c.branch_id);
  return c;
}
route("GET", "/kg/groups", async (ctx) => {
  const { sql, user } = ctx;
  if (!can(user, "kg")) return [];
  const sc = scopeOf(user);
  const mine = user.role === "teacher" ? await teacherClassIds(sql, user.id) : null;
  return sql`select c.id, c.name, c.branch_id, u.name as leader_name, (select count(*)::int from students s where s.class_id = c.id and s.status = 'active') as size,
      (select count(*)::int from kg_attendance k join students s on s.id = k.student_id where s.class_id = c.id and k.date = ${today()} and k.present) as present_today
    from classes c left join users u on u.id = c.leader_id where c.section = 'kindergarten' and (${sc}::int is null or c.branch_id = ${sc})
      and (${mine === null} or c.id = any(${mine || []}::int[])) order by c.branch_id, c.name`;
});
route("GET", "/kg/attendance", async (ctx) => {
  const { sql, query } = ctx;
  const c = await kgGroup(ctx, query.class_id);
  const date = isDate(query.date) ? query.date : today();
  const m = date.slice(0, 7);
  const students = await sql`select s.id, s.first_name, s.last_name, s.gender, s.photo, s.billing, s.daily_fee, s.monthly_fee, s.discount_pct, s.discount_sum, k.present,
      (select count(*)::int from kg_attendance x where x.student_id = s.id and x.present and x.date between ${m + "-01"} and ${monthEnd(m)}) as month_days
    from students s left join kg_attendance k on k.student_id = s.id and k.date = ${date}
    where s.class_id = ${c.id} and s.status = 'active' order by s.last_name, s.first_name`;
  const abs = await sql`select student_id, reason from absences where student_id = any(${students.map((x) => x.id)}::int[]) and ${date} between date_from and date_to`;
  for (const s of students) {
    const a = abs.find((x) => x.student_id === s.id); if (a) s.excused = a.reason;
    s.fee = s.billing === "daily" ? effDaily(s) : effFee(s);
    s.month_due = s.billing === "daily" ? s.month_days * s.fee : s.fee;
  }
  return { group: { id: c.id, name: c.name }, date, students, editable: date <= today() && date >= addDays(today(), -31) };
});
route("PUT", "/kg/attendance", async (ctx) => {
  const { sql, user, body } = ctx;
  const c = await kgGroup(ctx, body.class_id);
  const date = isDate(body.date) ? body.date : today();
  need(date <= today() && date >= addDays(today(), -31), "Faqat bugun va o‘tgan 31 kun uchun belgilash mumkin");
  const inGroup = (await sql`select id from students where class_id = ${c.id} and status = 'active'`).map((r) => r.id);
  const marks = (Array.isArray(body.marks) ? body.marks : []).map((m) => ({ student_id: int(m.student_id), present: m.present })).filter((m) => inGroup.includes(m.student_id));
  need(marks.length, "O‘quvchi tanlanmagan");
  const clear = marks.filter((m) => m.present === null).map((m) => m.student_id);
  const set = marks.filter((m) => m.present !== null).map((m) => ({ date, student_id: m.student_id, present: !!m.present, marked_by: user.id }));
  if (clear.length) await sql`delete from kg_attendance where date = ${date} and student_id = any(${clear}::int[])`;
  if (set.length) {
    if (body.only_empty) await sql`insert into kg_attendance ${sql(set, "date", "student_id", "present", "marked_by")} on conflict (date, student_id) do nothing`;
    else await sql`insert into kg_attendance ${sql(set, "date", "student_id", "present", "marked_by")} on conflict (date, student_id) do update set present = excluded.present, marked_by = excluded.marked_by, at = now()`;
  }
  if (date < today()) await audit(ctx, "kg.attendance", "class", c.id, { date, n: marks.length }, c.branch_id);
  return { ok: true };
});
/** Month sheet of a group: days each child came and what the month costs (daily or monthly billing). */
route("GET", "/kg/month", async (ctx) => {
  const { sql, query } = ctx;
  const c = await kgGroup(ctx, query.class_id);
  const m = isMonth(query.month) ? query.month : curMonth();
  const rows = await sql`select s.id, s.first_name, s.last_name, s.billing, s.daily_fee, s.monthly_fee, s.discount_pct, s.discount_sum,
      coalesce((select array_agg(k.date order by k.date) from kg_attendance k where k.student_id = s.id and k.present and k.date between ${m + "-01"} and ${monthEnd(m)}), '{}') as days,
      coalesce((select sum(amount + discount) from payments p where p.student_id = s.id and p.month = ${m}), 0)::bigint as paid
    from students s where s.class_id = ${c.id} and s.status = 'active' order by s.last_name, s.first_name`;
  for (const r of rows) { r.fee = r.billing === "daily" ? effDaily(r) : effFee(r); r.due = r.billing === "daily" ? r.days.length * r.fee : r.fee; r.paid = Number(r.paid); }
  return { group: { id: c.id, name: c.name }, month: m, rows };
});

export { fail };
