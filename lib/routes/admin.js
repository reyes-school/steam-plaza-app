// Owner tools: load/clear demo data, data retention cleanup (Vercel Cron or system cron on your server).
import crypto from "node:crypto";
import { route, fail, need, today, addDays, weekday, curMonth, monthShift, demoAllowed, audit } from "../http.js";
import { hashPassword } from "../auth.js";
import { sealProfile } from "../crypto.js";
import { resealAll } from "../reseal.js";

route("POST", "/admin/demo", async (ctx) => {
  const { sql, body } = ctx;
  await audit(ctx, "demo." + (body.action === "clear" ? "clear" : "load"));
  if (body.action === "clear") return clearDemo(sql);
  need(demoAllowed(), "Production rejimida demo ma’lumotlarni yuklash o‘chirilgan (ALLOW_DEMO=1 bilan yoqiladi)", 403);
  const [{ n }] = await sql`select count(*)::int as n from users where demo`;
  need(n === 0, "Demo ma’lumotlar allaqachon yuklangan");
  return loadDemo(sql);
}, { roles: ["owner"] });

async function clearDemo(sql) {
  await sql.begin(async (tx) => {
    const sids = (await tx`select id from students where demo`).map((r) => r.id);
    const tids = (await tx`select id from users where demo and role = 'teacher'`).map((r) => r.id);
    if (sids.length) await tx`delete from documents where owner_type = 'student' and owner_id = any(${sids}::int[])`;
    if (tids.length) await tx`delete from documents where owner_type = 'teacher' and owner_id = any(${tids}::int[])`;
    await tx`delete from budget_plans where created_by in (select id from users where demo)`;
    await tx`delete from company_debts where created_by in (select id from users where demo)`;
    await tx`delete from lessons where class_id in (select id from classes where demo)`;
    await tx`delete from students where demo`;
    await tx`delete from classes where demo`;
    await tx`delete from users where demo`;
    await tx`delete from subjects where demo and id not in (select subject_id from schedule union select subject_id from lessons)`;
    await tx`delete from expenses where demo`;
    await tx`delete from menu where demo`;
  });
  return { ok: true, cleared: true };
}

// Data retention: lesson-level records older than RETENTION_MONTHS (default 24) are removed. Students, teachers and finance stay.
route("GET", "/cron/cleanup", async ({ sql, req }) => {
  const secret = process.env.CRON_SECRET;
  const got = Buffer.from(String(req.headers.authorization || "")), want = Buffer.from(`Bearer ${secret || ""}`);
  need(secret && secret.length >= 16 && got.length === want.length && crypto.timingSafeEqual(got, want), "Ruxsat yo‘q", 401);
  const months = Math.max(6, Number(process.env.RETENTION_MONTHS) || 24);
  const cutoff = monthShift(curMonth(), -months) + "-01";
  const l = await sql`delete from lessons where date < ${cutoff}`;
  const n = await sql`delete from notifications where created_at < now() - interval '180 days'`;
  await sql`delete from login_attempts where first_at < now() - interval '1 day'`;
  await sql`delete from audit_log where at < now() - interval '3 years'`;
  await sql`delete from absences where date_to < ${cutoff}`;
  await sql`delete from files f where created_at < now() - interval '2 days' and not exists (select 1 from users where photo->>'id' = f.id::text)
    and not exists (select 1 from students where photo->>'id' = f.id::text) and not exists (select 1 from documents where file->>'id' = f.id::text)
    and not exists (select 1 from posts where files::text like '%' || f.id::text || '%') and not exists (select 1 from lessons where hw_files::text like '%' || f.id::text || '%')
    and not exists (select 1 from achievements where file->>'id' = f.id::text) and not exists (select 1 from payments where receipt->>'id' = f.id::text)
    and not exists (select 1 from salaries where receipt->>'id' = f.id::text) and not exists (select 1 from expenses where receipt->>'id' = f.id::text)`;
  // data saved before encryption existed is encrypted a little at a time
  const enc = await resealAll(sql, { limit: 300 });
  await sql`delete from push_subs where coalesce(last_ok, created_at) < now() - interval '120 days'`;
  return { ok: true, cutoff, lessons: l.count, notifications: n.count, encrypted: enc };
}, { auth: false });

/* ---------- demo data ---------- */
export const DEMO_PASSWORD = "demo1234";
/** Fixed demo logins, one or more per role (all use DEMO_PASSWORD). Shown on the login page only while demo is enabled. */
export const DEMO_ACCOUNTS = [
  { role: "owner", phone: "+998907000000", name: "Bosh admin (direktor)", note: "Hamma filiallar, umumiy hisobot" },
  { role: "manager", phone: "+998907000001", name: "Menejer", note: "Barcha filiallar" },
  { role: "manager", phone: "+998907000004", name: "Menejer", note: "Faqat 2-filial" },
  { role: "accountant", phone: "+998907000002", name: "Buxgalter", note: "Faqat 1-filial" },
  { role: "accountant", phone: "+998907000003", name: "Buxgalter", note: "Faqat 2-filial" },
  { role: "teacher", phone: "+998907001001", name: "O‘qituvchi (Matematika)", note: "1-filial, 5-A sinf rahbari" },
  { role: "teacher", phone: "+998907001002", name: "O‘qituvchi (Ona tili)", note: "2-filial, 5-B sinf rahbari" },
  { role: "teacher", phone: "+998907002001", name: "Tarbiyachi (bog‘cha)", note: "1-filial bog‘cha guruhlari, davomat" },
  { role: "teacher", phone: "+998907002002", name: "Tarbiyachi (bog‘cha)", note: "2-filial bog‘cha guruhlari, davomat" },
  { role: "parent", phone: "+998915000000", name: "Ota-ona", note: "1-filial maktab (a’lochi o‘quvchi)" },
  { role: "parent", phone: "+998915000048", name: "Ota-ona", note: "1-filial bog‘cha" },
];
/** Public: which demo logins exist (empty unless demo is enabled and loaded). */
route("GET", "/demo-info", async ({ sql }) => {
  if (!demoAllowed()) return { enabled: false, accounts: [] };
  const rows = await sql`select phone from users where demo and active`;
  const have = new Set(rows.map((r) => r.phone));
  return { enabled: true, password: DEMO_PASSWORD, accounts: DEMO_ACCOUNTS.filter((a) => have.has(a.phone)) };
}, { auth: false });
export { loadDemo, clearDemo };

/** v10 demo: kindergarten daily billing and attendance, discounts, advances and bonuses, budget plans, company debts, lesson plans. */
async function demoV10(tx, { all, teachers, R, T, B1, B2 }) {
  // kindergarten teachers (tarbiyachi): lead the groups of their branch and mark daily attendance
  const pass = await hashPassword(DEMO_PASSWORD);
  for (const [phone, name, b] of [["+998907002001", "Gulnora Karimova", B1], ["+998907002002", "Dilfuza Sodiqova", B2]]) {
    const [u] = await tx`insert into users (role, name, phone, pass_hash, demo, branch_id, profile) values ('teacher', ${name}, ${phone}, ${pass}, true, ${b}, ${tx.json({ position: "Tarbiyachi", gender: "f", salary: 3800000 })}) on conflict (phone) do nothing returning id`;
    if (u) await tx`update classes set leader_id = ${u.id} where demo and section = 'kindergarten' and branch_id = ${b}`;
  }
  const kg = all.filter((s) => s.section === "kindergarten");
  const daily = kg.filter((_, i) => i % 2 === 1);
  if (daily.length) await tx`update students set billing = 'daily', daily_fee = 90000, monthly_fee = 0 where id = any(${daily.map((s) => s.id)}::int[])`;
  const att = [];
  for (let d = addDays(T, -30); d <= T; d = addDays(d, 1)) { if (weekday(d) === 0 || weekday(d) === 6) continue; for (const s of kg) att.push({ date: d, student_id: s.id, present: R() < 0.87 }); }
  for (let i = 0; i < att.length; i += 2000) await tx`insert into kg_attendance ${tx(att.slice(i, i + 2000), "date", "student_id", "present")} on conflict do nothing`;
  const school = all.filter((s) => s.section === "school");
  const disc = [[school[5], 10, "Aka-uka chegirmasi"], [school[40], 25, "Ko‘p bolali oila"], [school[120], 10, "Aka-uka chegirmasi"], [school[300], 50, "Ustoz farzandi"]].filter((x) => x[0]);
  for (const [s, pct, note] of disc) await tx`update students set discount_pct = ${pct}, discount_note = ${note} where id = ${s.id}`;
  const m = curMonth(), prev = monthShift(m, -1);
  const adv = teachers.filter((_, i) => i % 3 !== 2).map((t) => ({ teacher_id: t.id, month: m, amount: 1700000, kind: "advance", note: "Avans", paid_at: m + "-15T12:00:00+05:00", branch_id: t.branch_id }));
  if (Number(T.slice(8)) >= 15 && adv.length) await tx`insert into salaries ${tx(adv, "teacher_id", "month", "amount", "kind", "note", "paid_at", "branch_id")}`;
  const bon = teachers.slice(0, 3).map((t, i) => ({ teacher_id: t.id, month: m, kind: "bonus", amount: [500000, 300000, 700000][i], note: ["Ochiq dars uchun", "Olimpiada g‘olibini tayyorlagani uchun", "Oyning eng yaxshi o‘qituvchisi"][i], branch_id: t.branch_id }));
  await tx`insert into salary_adjustments ${tx(bon, "teacher_id", "month", "kind", "amount", "note", "branch_id")}`;
  await tx`update salaries set kind = 'salary' where month = ${prev}`;
  const acc = await tx`select id, branch_id from users where demo and role = 'accountant' order by phone`;
  const accOf = (b) => acc.find((a) => a.branch_id === b)?.id || acc[0]?.id || null;
  const nm = monthShift(m, 1);
  const plans = [];
  for (const b of [...new Set([B1, B2])]) plans.push(
    { branch_id: b, category: "O‘qituvchilar oyligi", title: `${monthName(m)} raschoti`, amount: 52000000, due_date: nm + "-05", remind_days: 3, repeat_monthly: true, created_by: accOf(b) },
    { branch_id: b, category: "Ijara va kommunal", title: "Bino ijarasi", amount: 38000000, due_date: addDays(T, 2), remind_days: 3, repeat_monthly: true, created_by: accOf(b) },
    { branch_id: b, category: "Soliq va bank xizmatlari", title: "Soliq to‘lovi", amount: 6500000, due_date: m + "-20" < T ? addDays(T, 5) : m + "-20", remind_days: 5, repeat_monthly: false, created_by: accOf(b) },
    { branch_id: b, category: "O‘qituvchilar oyligi", title: `${monthName(nm)} avansi`, amount: 21000000, due_date: nm + "-15", remind_days: 3, repeat_monthly: true, created_by: accOf(b) });
  await tx`insert into budget_plans ${tx(plans, "branch_id", "category", "title", "amount", "due_date", "remind_days", "repeat_monthly", "created_by")}`;
  await tx`insert into company_debts (branch_id, creditor, note, amount, paid, due_date, created_by, repayments) values
    (${B1}, '“Mebel Servis” MChJ', 'Yangi partalar va stullar (bo‘lib to‘lash)', 24000000, 8000000, ${addDays(T, 20)}, ${accOf(B1)}, ${tx.json([{ id: "d1", amount: 8000000, date: addDays(T, -10), note: "1-to‘lov" }])}),
    (${B2}, '“Oziq-ovqat Savdo” MChJ', 'Oshxona mahsulotlari (nasiya)', 9500000, 0, ${addDays(T, 7)}, ${accOf(B2)}, '[]')`;
  // lesson plans for the demo maths teacher (+998 90 700 10 01)
  const [t1] = await tx`select id from users where phone = '+998907001001'`;
  if (t1) {
    const pairs = await tx`select distinct class_id, subject_id from schedule where teacher_id = ${t1.id} order by class_id limit 2`;
    const TOP = ["Kasrlarni qo‘shish va ayirish", "Kasrlarni ko‘paytirish", "Kasrlarni bo‘lish", "Aralash sonlar", "Mustahkamlash: kasrlar", "Nazorat ishi", "O‘nli kasrlar bilan amallar", "Foizga doir masalalar"];
    const { reflowPlans } = await import("./plans.js");
    for (const p of pairs) {
      await tx`insert into lesson_plans ${tx(TOP.map((topic, i) => ({ teacher_id: t1.id, class_id: p.class_id, subject_id: p.subject_id, seq: i + 1, topic })), "teacher_id", "class_id", "subject_id", "seq", "topic")}`;
      await reflowPlans(tx, t1.id, p.class_id, p.subject_id);
    }
  }
}
const monthName = (ym) => ["Yanvar", "Fevral", "Mart", "Aprel", "May", "Iyun", "Iyul", "Avgust", "Sentabr", "Oktabr", "Noyabr", "Dekabr"][Number(ym.slice(5)) - 1];
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; }; }

/* Demo school sized like a real one: ~500 children in 2 branches (16 school classes + 4 kindergarten groups), 22 teachers.
   Everything is inserted in batches so the load also fits in one serverless request. */
const DEMO_CLASS_SIZES = [28, 26, 27, 25, 26, 27, 24, 28, 26, 25, 27, 26, 28, 25, 26, 26]; // 420 school students
const DEMO_KG_SIZE = 20; // × 4 groups = 80 children
async function loadDemo(sql) {
  const R = rng(20261114), pick = (a) => a[Math.floor(R() * a.length)];
  const pass = await hashPassword(DEMO_PASSWORD);
  const T = today();
  const FM = ["Aziz", "Jasur", "Bekzod", "Otabek", "Doniyor", "Islom", "Sardor", "Umid", "Behruz", "Elbek", "Javohir", "Temur", "Abdulloh", "Diyor", "Kamron", "Asadbek",
    "Sanjar", "Shohruh", "Farrux", "Muhammadali", "Ibrohim", "Yusuf", "Ali", "Alisher", "Bobur", "Mirjalol", "Nodirbek", "Ozodbek", "Sherzod", "Ulug‘bek", "Zafar", "Humoyun"];
  const FF = ["Feruza", "Nilufar", "Laylo", "Bonu", "Madina", "Sevara", "Zarina", "Malika", "Asal", "Gulnoza", "Kamola", "Shahzoda", "Mohinur", "Sabina", "Robiya", "Oysha",
    "Dilnoza", "Durdona", "Fotima", "Hadicha", "Iroda", "Jasmina", "Lobar", "Marjona", "Nargiza", "Odina", "Parizoda", "Rayhona", "Sarvinoz", "Ugiloy", "Yasmina", "Zilola"];
  const LAST = ["Nurmatov", "Ahmedov", "Hamidov", "Abdullayev", "Ismoilov", "Sattorov", "Alimov", "Rahmonov", "Mirzayev", "Yusupov", "Olimov", "Ergashev", "Qodirov", "Rasulov", "Sodiqov", "Umarov",
    "Karimov", "Tursunov", "Xolmirzayev", "Jo‘rayev", "Nazarov", "Salimov", "To‘xtayev", "Valiyev", "Haydarov", "Bakirov", "Normatov", "Qurbonov", "Saidov", "Fayzullayev", "Muminov", "Aminov"];
  const fem = (l) => (/(ov|ev)$/.test(l) ? l + "a" : l);
  const SUBJ = { "Matematika": ["Natural sonlar", "Kasrlar", "O‘nli kasrlar", "Foizlar", "Tenglamalar", "Proporsiya", "Geometrik shakllar"],
    "Ona tili": ["Ot so‘z turkumi", "Sifat", "Fe’l", "Imlo qoidalari", "Gap bo‘laklari", "Diktant"],
    "Ingliz tili": ["Present Simple", "Past Simple", "My family", "Daily routine", "Vocabulary: school", "Reading practice"],
    "Tarix": ["Qadimgi Baqtriya", "So‘g‘diyona", "Buyuk ipak yo‘li", "Amir Temur davlati", "Xorazm davlati"],
    "Biologiya": ["O‘simlik hujayrasi", "Fotosintez", "Ildiz tuzilishi", "Gul va meva", "Hayvonlar olami"],
    "Fizika": ["Mexanik harakat", "Tezlik", "Kuch", "Bosim", "Energiya"],
    "Informatika": ["Algoritmlar", "Scratch: sikllar", "Python: o‘zgaruvchilar", "Shartli operatorlar", "Massivlar"],
    "Aviatsiya asoslari": ["Samolyot qismlari", "Ko‘tarish kuchi", "Aerodinamika", "Navigatsiya asoslari", "Dron yig‘ish"] };
  // even index = 1-filial, odd = 2-filial; each branch gets every subject, the core ones twice. #0 and #1 are the demo teacher logins.
  const TEACH = [["Nodira Saidova", "f", "Matematika", "Oliy toifa", 14], ["Sherzod Mahmudov", "m", "Ona tili", "Birinchi toifa", 9], ["Sarah Brown", "f", "Ingliz tili", "CELTA", 7],
    ["Bahrom Qosimov", "m", "Tarix", "Birinchi toifa", 11], ["Mohira Yoqubova", "f", "Biologiya", "Oliy toifa", 12], ["Rustam Umarov", "m", "Fizika", "Ikkinchi toifa", 6],
    ["Jamshid Sobirov", "m", "Informatika", "Birinchi toifa", 8], ["Akmal Xolmatov", "m", "Aviatsiya asoslari", "Uchuvchi-instruktor", 15],
    ["Gulchehra Rahimova", "f", "Ona tili", "Oliy toifa", 18], ["Anvar Toshpo‘latov", "m", "Matematika", "Birinchi toifa", 10], ["Dilfuza Ergasheva", "f", "Tarix", "Ikkinchi toifa", 5],
    ["Emily Carter", "f", "Ingliz tili", "IELTS 8.0", 6], ["Baxtiyor Normurodov", "m", "Fizika", "Oliy toifa", 16], ["Saodat Yusupova", "f", "Biologiya", "Birinchi toifa", 9],
    ["Komil Abdurahmonov", "m", "Aviatsiya asoslari", "Muhandis-konstruktor", 12], ["Zuhra Qodirova", "f", "Informatika", "Birinchi toifa", 7],
    ["Feruza Hasanova", "f", "Matematika", "Oliy toifa", 20], ["Ma’mura Ismoilova", "f", "Ona tili", "Birinchi toifa", 13], ["Oybek Karimov", "m", "Ingliz tili", "CELTA", 5],
    ["Lola Mirzayeva", "f", "Ingliz tili", "IELTS 7.5", 4], ["Nodirbek Salimov", "m", "Informatika", "Ikkinchi toifa", 3], ["Hamid Tursunov", "m", "Tarix", "Oliy toifa", 22]];
  return sql.begin(async (tx) => {
    const subj = {};
    for (const name of Object.keys(SUBJ)) {
      const [s] = await tx`insert into subjects (name, demo) values (${name}, true) on conflict (name) do update set name = excluded.name returning id`; subj[name] = s.id;
    }
    const br = (await tx`select id from branches order by id limit 2`).map((r) => r.id);
    const B1 = br[0], B2 = br[1] || br[0];
    const trows = TEACH.map(([name, g, subject, category, exp], i) => ({ role: "teacher", name, phone: "+99890700" + String(1001 + i).slice(-4), pass_hash: pass, demo: true, branch_id: i % 2 ? B2 : B1,
      profile: tx.json({ gender: g, subjects: subject, category, experience: String(exp), education: "Oliy ma’lumotli, pedagogika universiteti", salary: 4000000 + Math.round(R() * 30) * 100000, position: subject + " o‘qituvchisi", achievements: "Tuman “Yilning eng yaxshi fan o‘qituvchisi” tanlovi ishtirokchisi" }) }));
    const tgot = await tx`insert into users ${tx(trows, "role", "name", "phone", "pass_hash", "demo", "branch_id", "profile")} returning id, phone, branch_id`;
    const tByPhone = new Map(tgot.map((u) => [u.phone, u]));
    const teachers = trows.map((t, i) => ({ ...tByPhone.get(t.phone), name: t.name, subject: TEACH[i][2] }));
    // 8 school classes per branch (grades 2–9); #0 5-A (1-filial) and #1 5-B (2-filial) are led by the demo teachers
    const GR = [2, 3, 4, 6, 7, 8, 9];
    const CL = [["5-A", B1], ["5-B", B2], ...GR.map((g) => [g + "-A", B1]), ...GR.map((g) => [g + "-B", B2])];
    const leaders = { [B1]: teachers.filter((t) => t.branch_id === B1), [B2]: teachers.filter((t) => t.branch_id === B2) }, used = { [B1]: 0, [B2]: 0 };
    if (B1 === B2) leaders[B1] = teachers;
    const crows = CL.map(([name, b], i) => ({ name, grade: parseInt(name, 10), room: String(101 + i), leader_id: leaders[b][used[b]++ % leaders[b].length].id, demo: true, branch_id: b, section: "school" }));
    const cgot = await tx`insert into classes ${tx(crows, "name", "grade", "room", "leader_id", "demo", "branch_id", "section")} returning id, name, grade, branch_id, section`;
    const cByName = new Map(cgot.map((c) => [c.name, c]));
    const classes = crows.map((c) => cByName.get(c.name));
    const KG = [["Quyoshcha", B1], ["Yulduzcha", B2], ["Kamalak", B1], ["Lolacha", B2]];
    const kgot = await tx`insert into classes ${tx(KG.map(([n, b], i) => ({ name: n + " guruhi", grade: null, room: "B" + (i + 1), demo: true, branch_id: b, section: "kindergarten" })), "name", "grade", "room", "demo", "branch_id", "section")} returning id, name, branch_id, section`;
    const kgByName = new Map(kgot.map((c) => [c.name, c]));
    const kgGroups = KG.map(([n]) => kgByName.get(n + " guruhi"));
    // weekly schedule: 6 periods × 5 days + 4 on Saturday; a teacher only teaches in their own branch and never two classes at once
    const busy = new Set(), sched = [];
    for (const c of classes) for (let wd = 1; wd <= 6; wd++) for (let p = 1; p <= (wd === 6 ? 4 : 6); p++) {
      const pool = B1 === B2 ? teachers : teachers.filter((x) => x.branch_id === c.branch_id);
      const order = [...pool].sort(() => R() - 0.5);
      const t = order.find((x) => !busy.has(`${x.id}|${wd}|${p}`));
      if (!t) continue; busy.add(`${t.id}|${wd}|${p}`);
      sched.push({ class_id: c.id, weekday: wd, period: p, subject_id: subj[t.subject], teacher_id: t.id });
    }
    await tx`insert into schedule ${tx(sched, "class_id", "weekday", "period", "subject_id", "teacher_id")}`;
    // children + one parent account each. Parent phones +99891500xxxx; 0000 = top student of 5-A, 0048 = first child of the 1-filial kindergarten (demo logins)
    let k = 0;
    const nextPhone = () => { if (k === 48) k++; return "+99891" + String(5000000 + k++).padStart(7, "0"); };
    const kids = [];
    for (const [ci, c] of classes.entries()) for (let j = 0; j < DEMO_CLASS_SIZES[ci]; j++) {
      const g = R() < 0.5 ? "f" : "m", last = pick(LAST), first = g === "f" ? pick(FF) : pick(FM), star = ci === 0 && j === 0;
      kids.push({ parent: { phone: nextPhone(), name: R() < 0.5 ? pick(FF) + " " + fem(last) : pick(FM) + " " + last }, star, skill: star ? 9 : 3.2 + R() * 1.5,
        st: { first_name: first, last_name: g === "f" ? fem(last) : last, gender: g, birth_date: 2020 - c.grade + "-0" + (1 + Math.floor(R() * 9)) + "-1" + Math.floor(R() * 9), class_id: c.id,
          monthly_fee: 2000000, joined_on: monthShift(curMonth(), R() < 0.25 ? -3 : -2) + "-01", demo: true, branch_id: c.branch_id, section: "school",
          profile: tx.json(sealProfile({ address: "Toshkent sh., " + pick(["Chilonzor", "Yunusobod", "Mirzo Ulug‘bek", "Yakkasaroy", "Shayxontohur", "Sergeli", "Olmazor", "Uchtepa"]) + " tumani", prevSchool: R() < 0.4 ? pick(["110-maktab", "21-maktab", "Prezident maktabi", "64-maktab", "Ixtisoslashtirilgan maktab"]) : "" })) } });
    }
    for (const [gi, gr] of kgGroups.entries()) for (let j = 0; j < DEMO_KG_SIZE; j++) {
      const g = R() < 0.5 ? "f" : "m", last = pick(LAST), first = g === "f" ? pick(FF) : pick(FM);
      kids.push({ parent: { phone: gi === 0 && j === 0 ? "+998915000048" : nextPhone(), name: pick(FF) + " " + fem(last) },
        st: { first_name: first, last_name: g === "f" ? fem(last) : last, gender: g, birth_date: 2020 + Math.floor(R() * 3) + "-0" + (1 + Math.floor(R() * 9)) + "-1" + Math.floor(R() * 9), class_id: gr.id,
          monthly_fee: 1500000, joined_on: monthShift(curMonth(), -2) + "-01", demo: true, branch_id: gr.branch_id, section: "kindergarten", profile: tx.json({}) } });
    }
    const pgot = await tx`insert into users ${tx(kids.map((x) => ({ role: "parent", name: x.parent.name, phone: x.parent.phone, pass_hash: pass, demo: true })), "role", "name", "phone", "pass_hash", "demo")} returning id, phone`;
    const pByPhone = new Map(pgot.map((u) => [u.phone, u.id]));
    for (const x of kids) x.st.parent_id = pByPhone.get(x.parent.phone);
    const sgot = await tx`insert into students ${tx(kids.map((x) => x.st), "first_name", "last_name", "gender", "birth_date", "class_id", "parent_id", "monthly_fee", "joined_on", "demo", "branch_id", "section", "profile")}
      returning id, parent_id, class_id, branch_id, section, monthly_fee`;
    const sByParent = new Map(sgot.map((s) => [s.parent_id, s]));
    const all = kids.map((x) => ({ ...sByParent.get(x.st.parent_id), skill: x.skill, star: x.star }));
    const students = all.filter((s) => s.section === "school"), byClass = new Map();
    for (const s of students) { if (!byClass.has(s.class_id)) byClass.set(s.class_id, []); byClass.get(s.class_id).push(s); }
    // past lessons for the last 3 weeks with attendance, grades, homework and homework checks
    const lrows = [], att = [], grd = [], hwc = [];
    const HW = ["Darslikdagi 5–8-mashqlar", "Mavzu bo‘yicha konspekt yozish", "12-betdagi savollarga javob", "Test topshiriqlari (10 ta)", "Matnni o‘qib, qayta hikoya qilish"];
    for (let d = addDays(T, -21); d <= T; d = addDays(d, 1)) {
      const wd = weekday(d); if (wd === 0) continue;
      // today: only the first two lessons of 5-A are already held, the rest is left for trying the lesson flow
      for (const s of sched.filter((x) => x.weekday === wd && (d < T || (x.class_id === classes[0].id && x.period <= 2)))) {
        const subName = Object.keys(subj).find((n) => subj[n] === s.subject_id);
        lrows.push({ date: d, class_id: s.class_id, period: s.period, subject_id: s.subject_id, teacher_id: s.teacher_id, topic: pick(SUBJ[subName]), status: "ended", homework: pick(HW) });
      }
    }
    const ids = new Map();
    for (let i = 0; i < lrows.length; i += 2000) {
      const got = await tx`insert into lessons ${tx(lrows.slice(i, i + 2000), "date", "class_id", "period", "subject_id", "teacher_id", "topic", "status", "homework")} returning id, date, class_id, period`;
      for (const g of got) ids.set(`${g.date}|${g.class_id}|${g.period}`, g.id);
    }
    await tx`update lessons set started_at = (date || 'T09:00:00+05:00')::timestamptz, ended_at = (date || 'T09:45:00+05:00')::timestamptz where class_id = any(${classes.map((c) => c.id)}::int[])`;
    const lastHw = new Map();
    for (const lr of lrows) {
      const lid = ids.get(`${lr.date}|${lr.class_id}|${lr.period}`), key = `${lr.class_id}|${lr.subject_id}`, prev = lastHw.get(key);
      for (const st of byClass.get(lr.class_id) || []) {
        const absent = !st.star && R() < 0.05;
        att.push({ lesson_id: lid, student_id: st.id, status: absent ? "absent" : R() < 0.04 ? "late" : "present" });
        if (!absent && (st.star ? lr.date === T || R() < 0.7 : R() < 0.45)) grd.push({ lesson_id: lid, student_id: st.id, value: Math.max(2, Math.min(5, Math.round(st.skill + (R() - 0.5) * 1.8))) });
        if (prev && !absent) hwc.push({ lesson_id: prev, student_id: st.id, done: st.star || R() < (st.skill - 2) / 3, checked_in: lid });
      }
      lastHw.set(key, lid);
    }
    for (let i = 0; i < att.length; i += 5000) await tx`insert into attendance ${tx(att.slice(i, i + 5000), "lesson_id", "student_id", "status")}`;
    for (let i = 0; i < grd.length; i += 5000) await tx`insert into grades ${tx(grd.slice(i, i + 5000), "lesson_id", "student_id", "value")}`;
    for (let i = 0; i < hwc.length; i += 5000) await tx`insert into hw_checks ${tx(hwc.slice(i, i + 5000), "lesson_id", "student_id", "done", "checked_in")}`;
    // ratings, achievements, posts
    const CMT = ["Farzandim fanni yaxshi ko‘rib qoldi, rahmat!", "Darslari qiziqarli, mavzuni tushunarli tushuntiradi.", "Juda e’tiborli ustoz.", "Natijalar sezilarli yaxshilandi.", "Uyga vazifa biroz ko‘p, lekin foydali.", "Olimpiadaga tayyorlashda katta yordam berdi."];
    const classTeachers = new Map();
    for (const s of sched) { if (!classTeachers.has(s.class_id)) classTeachers.set(s.class_id, new Set()); classTeachers.get(s.class_id).add(s.teacher_id); }
    const star = teachers[0], starClasses = new Set(sched.filter((s) => s.teacher_id === star.id).map((s) => s.class_id));
    const rates = new Map(), ach = [];
    for (const st of students) {
      if (R() < 0.6) {
        const cand = [...(classTeachers.get(st.class_id) || [])], t = cand[Math.floor(R() * cand.length)];
        if (t) rates.set(`${st.parent_id}|${t}`, { parent_id: st.parent_id, teacher_id: t, month: curMonth(), student_id: st.id, stars: R() < 0.7 ? 5 : 4, comment: pick(CMT) });
      }
      if (R() < 0.15) ach.push({ student_id: st.id, title: pick(["Matematika olimpiadasi", "Ingliz tili olimpiadasi", "Robototexnika tanlovi", "Informatika olimpiadasi", "Aviamodelchilik musobaqasi"]), kind: "olympiad", level: pick(["Tuman", "Shahar", "Respublika"]), place: 1 + Math.floor(R() * 3), date: addDays(T, -Math.floor(R() * 200)) });
    }
    // the star teacher has a long row of five-star ratings
    for (const st of students.filter((s) => starClasses.has(s.class_id)).slice(0, 40)) rates.set(`${st.parent_id}|${star.id}`, { parent_id: st.parent_id, teacher_id: star.id, month: curMonth(), student_id: st.id, stars: 5, comment: pick(CMT) });
    if (rates.size) await tx`insert into teacher_ratings ${tx([...rates.values()], "parent_id", "teacher_id", "month", "student_id", "stars", "comment")} on conflict do nothing`;
    if (ach.length) await tx`insert into achievements ${tx(ach, "student_id", "title", "kind", "level", "place", "date")}`;
    for (const t of [teachers[0], teachers[0], ...teachers.slice(0, 5)]) await tx`insert into posts (kind, title, body, author_id, class_ids, event) values ('openlesson', ${t.subject + ": ochiq dars"}, ${"Barcha ota-onalarni ochiq darsimizga taklif qilamiz. Dars davomida o‘quvchilar o‘z bilimlarini namoyish etadi."}, ${t.id}, ${[classes.find((c) => c.branch_id === t.branch_id)?.id ?? classes[0].id]}, ${tx.json({ date: addDays(T, -Math.floor(R() * 20)), time: "10:00", subject: t.subject, place: "101-xona" })})`;
    await tx`insert into users (role, name, phone, pass_hash, demo, profile, branch_id) values ('owner', 'Demo Bosh admin', '+998907000000', ${pass}, true, ${tx.json({ position: "Direktor (demo)" })}, null),
      ('manager', 'Demo Menejer', '+998907000001', ${pass}, true, ${tx.json({ position: "O‘quv ishlari bo‘yicha menejer" })}, null),
      ('manager', 'Demo Menejer (2-filial)', '+998907000004', ${pass}, true, ${tx.json({ position: "Filial menejeri" })}, ${B2}),
      ('accountant', 'Demo Buxgalter (1-filial)', '+998907000002', ${pass}, true, ${tx.json({ position: "Buxgalter" })}, ${B1}),
      ('accountant', 'Demo Buxgalter (2-filial)', '+998907000003', ${pass}, true, ${tx.json({ position: "Buxgalter" })}, ${B2})`;
    await tx`insert into posts (kind, title, body, author_id) values ('news', 'Aviatsiya haftaligi boshlanadi', ${"Kelasi hafta maktabimizda aviatsiya haftaligi o‘tkaziladi. O‘quvchilar aerodromga ekskursiyaga boradi, dron yig‘ish bo‘yicha mahorat darslari bo‘ladi.\n\nOta-onalar ham tadbirlarda qatnashishi mumkin."}, ${teachers[7].id})`;
    // finance: last 3 months payments, salaries, expenses (this month ~60% have paid so far)
    for (let i = 2; i >= 0; i--) {
      const m = monthShift(curMonth(), -i);
      const pays = all.filter(() => (i > 0 ? R() < 0.97 : R() < 0.6)).map((st) => ({ student_id: st.id, month: m, amount: st.monthly_fee, method: pick(["Naqd", "Click", "Payme", "Uzcard"]), paid_at: m + "-0" + (3 + Math.floor(R() * 6)) + "T10:00:00+05:00", branch_id: st.branch_id, section: st.section }));
      if (pays.length) await tx`insert into payments ${tx(pays, "student_id", "month", "amount", "method", "paid_at", "branch_id", "section")}`;
      if (i > 0) await tx`insert into salaries ${tx(teachers.map((t) => ({ teacher_id: t.id, month: m, amount: 4000000 + Math.round(R() * 30) * 100000, paid_at: monthShift(m, 1) + "-05T12:00:00+05:00", branch_id: t.branch_id, section: "school" })), "teacher_id", "month", "amount", "paid_at", "branch_id", "section")}`;
      const ex = [];
      for (const b of [...new Set([B1, B2])]) for (const [category, amount, note, section] of [["Ijara va kommunal", 38000000, "Bino ijarasi va kommunal to‘lovlar", null], ["Oziq-ovqat", 42000000, "Maktab oshxonasi uchun mahsulotlar", "school"],
        ["Oziq-ovqat", 12000000, "Bog‘cha oshxonasi uchun mahsulotlar", "kindergarten"], ["O‘quv jihozlari", 4000000 + Math.round(R() * 6e6), "Darsliklar va kanselyariya", "school"],
        ["Texnik xodimlar", 18000000, "Qorovul, farrosh, oshpazlar maoshi", null], ["Soliq va bank xizmatlari", 2500000, "Bank xizmati", null]])
        ex.push({ month: m, category, amount, note, demo: true, source: "cash", branch_id: b, section });
      await tx`insert into expenses ${tx(ex, "month", "category", "amount", "note", "demo", "source", "branch_id", "section")}`;
    }
    for (let d = addDays(T, -7); d <= addDays(T, 13); d = addDays(d, 1)) {
      if (weekday(d) === 0) continue;
      await tx`insert into menu (date, meal, dish, items, demo) values (${d}, 'breakfast', ${pick(["Sutli guruch bo‘tqa", "Omlet va non", "Suli bo‘tqasi"])}, 'Choy, non, sariyog‘', true), (${d}, 'lunch', ${pick(["Osh", "Mastava", "Lag‘mon", "Sho‘rva"])}, 'Salat, kompot', true), (${d}, 'snack', ${pick(["Mevali yogurt", "Pishiriq va sharbat", "Olma va pechenye"])}, null, true) on conflict do nothing`;
    }
    // a few parent absence notes so the "kela olmaydi" flow has something to show
    const REASONS = [["sick", "Isitmasi bor, shifokor uyda davolanishni tavsiya qildi"], ["family", "Oilaviy tadbir sababli"], ["sick", "Shamollagan, 2 kun uyda bo‘ladi"], ["other", "Viloyatga qarindoshlarnikiga ketamiz"]];
    const abs = [3, 60, 150, 260, 430].map((n, i) => all[n] && { student_id: all[n].id, parent_id: all[n].parent_id, date_from: addDays(T, 1 + (i % 2)), date_to: addDays(T, 2 + (i % 3)), kind: REASONS[i % 4][0], reason: REASONS[i % 4][1] }).filter(Boolean);
    if (abs.length) await tx`insert into absences ${tx(abs, "student_id", "parent_id", "date_from", "date_to", "kind", "reason")}`;
    await demoV10(tx, { all, teachers, R, T, B1, B2 });
    return { ok: true, teachers: teachers.length, classes: classes.length + kgGroups.length, students: all.length, lessons: lrows.length, password: DEMO_PASSWORD, accounts: DEMO_ACCOUNTS };
  });
}
