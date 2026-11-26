// Reports for the bosh admin and accountants: short or detailed, PDF or Excel, overall / branch / school / kindergarten.
// Honour certificates (faxriy yorliq) for the 1st–3rd places of the student rating.
import PDFDocument from "pdfkit";
import { fileURLToPath } from "node:url";
import { route, need, int, str, isMonth, curMonth, monthShift, monthEnd, today, filterOf, scopeOf, can, fail, SECTION_L, ADMINS, needScope } from "../http.js";
import { getSettings } from "../db.js";
import { monthReports, overview, debtRows, companyDebts } from "./finance.js";
import { payrollMonth } from "./payroll.js";
import { studentRanking, periodRange } from "./stats.js";
import { teacherClassIds } from "./core.js";
import { xlsx, sendXlsx } from "../xlsx.js";
import { fmtMonth, fmtDate, fmtNum, sendPdf } from "../pdf.js";
import { toRu } from "../../public/js/i18n.js";

const monthOf = (col) => `to_char(${col} at time zone 'Asia/Tashkent', 'YYYY-MM')`;
const KIND_L = { advance: "Avans", salary: "Oylik (raschot)" };

/** Period from the query: ?month=YYYY-MM or ?year=YYYY (a year ends at the current month). */
export function periodOf(query) {
  const year = /^\d{4}$/.test(query.year || "") ? query.year : null;
  if (year) return { year, from: `${year}-01`, to: `${year}-12` > curMonth() ? curMonth() : `${year}-12`, label: `${year} yil` };
  const m = isMonth(query.month) ? query.month : monthShift(curMonth(), -1);
  return { month: m, from: m, to: m, label: fmtMonth(m) };
}

/** Everything a report needs for a period and a branch/section filter. detail = also every line. */
export async function reportData(sql, { from, to, branch = null, section = null, detail = false }) {
  const R = await monthReports(sql, from, to, { branch, section });
  const months = R.months, sum = (k) => months.reduce((a, x) => a + (x[k] || 0), 0);
  const B = (col) => sql`(${branch}::int is null or ${sql(col)} = ${branch})`, Sx = (col) => sql`(${section}::text is null or ${sql(col)} = ${section})`;
  const [disc] = await sql`select coalesce(sum(discount), 0)::bigint as v from payments p where ${sql.unsafe(monthOf("p.paid_at"))} between ${from} and ${to} and ${B("p.branch_id")} and ${Sx("p.section")}`;
  const totals = { income: sum("income"), salaries: sum("salaries"), expenses: sum("expenses"), out: sum("out"), profit: sum("profit"), discounts: Number(disc.v), students: months[months.length - 1]?.students ?? 0 };
  const byCat = Object.fromEntries(R.categories.map((c) => [c, months.reduce((a, x) => a + (x.byCat[c] || 0), 0)]));
  const ov = section ? null : await overview(sql, from, branch, to);
  const debts = await debtRows(sql, { branch, section });
  const cd = await companyDebts(sql, { branch, section, upTo: to });
  const out = { categories: R.categories, months, totals, byCat, overview: ov, debts, debtTotal: debts.reduce((a, d) => a + d.debt, 0), company: cd };
  out.payroll = await payrollMonth(sql, to, { branch });
  if (detail) {
    out.payments = await sql`select p.paid_at, p.month, p.amount, p.discount, p.method, p.note, s.last_name || ' ' || s.first_name as student, c.name as class_name, b.name as branch_name, p.section
      from payments p join students s on s.id = p.student_id left join classes c on c.id = s.class_id left join branches b on b.id = p.branch_id
      where ${sql.unsafe(monthOf("p.paid_at"))} between ${from} and ${to} and ${B("p.branch_id")} and ${Sx("p.section")} order by p.paid_at`;
    out.salaries = await sql`select x.paid_at, x.month, x.amount, x.kind, x.note, u.name as teacher, b.name as branch_name, x.section
      from salaries x join users u on u.id = x.teacher_id left join branches b on b.id = x.branch_id where x.month between ${from} and ${to} and ${B("x.branch_id")} and ${Sx("x.section")} order by x.month, x.paid_at`;
    out.expenses = await sql`select e.created_at, e.month, e.category, e.amount, e.note, e.recipient, e.source, e.doc_no, b.name as branch_name, e.section
      from expenses e left join branches b on b.id = e.branch_id where e.month between ${from} and ${to} and ${B("e.branch_id")} and ${Sx("e.section")} order by e.month, e.created_at`;
  }
  return out;
}

const scopeLabel = async (sql, F) => {
  const [br] = F.branch ? await sql`select name from branches where id = ${F.branch}` : [null];
  return [br?.name || "Barcha filiallar", F.section ? SECTION_L[F.section] : "maktab va bog‘cha"].join(" · ");
};

/* ---------- Excel ---------- */
route("GET", "/xlsx/report", async (ctx) => {
  const { sql, query, res } = ctx;
  const F = filterOf(ctx);
  need(scopeOf(ctx.user) !== 0, "Sizga filial biriktirilmagan", 403);
  const P = periodOf(query), detail = query.detail === "1";
  const D = await reportData(sql, { ...P, ...F, detail });
  const settings = await getSettings(sql);
  const L = query.lang === "ru" ? (v) => (typeof v === "string" ? toRu(v) : v) : (v) => v;
  const T = (rows) => rows.map((r) => r.map((c) => (c && typeof c === "object" ? { ...c, v: L(c.v) } : L(c))));
  const where = await scopeLabel(sql, F);
  const sheets = [];
  // 1. summary
  const sum = [[{ v: `${settings.school?.name || "Steam Plaza"} — ${detail ? "batafsil" : "qisqa"} hisobot`, t: 1 }], [`${P.label} · ${where}`], [`Tuzilgan: ${fmtDate(today())}`], [],
    [{ v: "Ko‘rsatkich", b: 1 }, { v: "Summa, so‘m", b: 1 }],
    ["Kirim (o‘quvchi to‘lovlari)", D.totals.income], ["Berilgan chegirmalar", D.totals.discounts], ["O‘qituvchilar oyligi", D.totals.salaries],
    ...D.categories.map((c) => ["   " + c, D.byCat[c] || 0]), ["Jami xarajatlar (oyliksiz)", D.totals.expenses], [{ v: "Jami chiqim", b: 1 }, { v: D.totals.out, b: 1 }], [{ v: "Sof foyda", b: 1 }, { v: D.totals.profit, b: 1 }], [],
    ["O‘quvchilar va bolalar (davr oxiri)", D.totals.students], ["O‘quvchilar qarzi (debitorlik)", D.debtTotal], ["Qarzdorlar soni", D.debts.length],
    ["Kompaniya qarzlari (kreditorlik)", D.company.total], ["   shundan yetkazib beruvchi / boshqa", D.company.credit], ["   shundan to‘lanmagan oyliklar", D.company.unpaid]];
  sheets.push({ name: "Umumiy", rows: T(sum), widths: [44, 20] });
  if (D.months.length > 1) sheets.push({ name: "Oylar", freeze: 1, widths: [16, 12, 16, 16, 16, 16, 16], rows: T([[...["Oy", "O‘quvchi", "Kirim", "Oyliklar", "Xarajatlar", "Chiqim", "Foyda"].map((v) => ({ v, b: 1 }))], ...D.months.map((m) => [fmtMonth(m.month), m.students, m.income, m.salaries, m.expenses, m.out, m.profit]),
    [{ v: "Jami", b: 1 }, "", { v: D.totals.income, b: 1 }, { v: D.totals.salaries, b: 1 }, { v: D.totals.expenses, b: 1 }, { v: D.totals.out, b: 1 }, { v: D.totals.profit, b: 1 }]]) });
  if (D.overview) {
    const rows = [[...["Filial / bo‘lim", "Kirim", "Chiqim", "Foyda", "O‘quvchi", "Qarz"].map((v) => ({ v, b: 1 }))]];
    for (const b of D.overview.branches) {
      rows.push([{ v: b.name, b: 1 }, { v: b.total.income, b: 1 }, { v: b.total.out, b: 1 }, { v: b.total.profit, b: 1 }, { v: b.total.students, b: 1 }, { v: b.total.debt, b: 1 }]);
      for (const [k, v] of Object.entries(b.sections)) rows.push(["   " + SECTION_L[k], v.income, v.out, v.profit, v.students, v.debt]);
      if (b.common.out) rows.push(["   Filial umumiy xarajati", 0, b.common.out, -b.common.out, "", ""]);
    }
    if (D.overview.central?.out) rows.push(["Markaziy (filialsiz) xarajatlar", 0, D.overview.central.out, -D.overview.central.out, "", ""]);
    rows.push([{ v: "Jami", b: 1 }, { v: D.overview.total.income, b: 1 }, { v: D.overview.total.out, b: 1 }, { v: D.overview.total.profit, b: 1 }, { v: D.overview.total.students, b: 1 }, { v: D.overview.total.debt, b: 1 }]);
    sheets.push({ name: "Filiallar", rows: T(rows), widths: [34, 16, 16, 16, 12, 16], freeze: 1 });
  }
  if (detail) {
    sheets.push({ name: "Kirimlar", freeze: 1, widths: [12, 30, 10, 14, 14, 12, 14, 16, 12, 30], rows: T([[...["Sana", "O‘quvchi", "Sinf", "Filial", "Bo‘lim", "Qaysi oy", "Summa", "Chegirma", "Usul", "Izoh"].map((v) => ({ v, b: 1 }))],
      ...D.payments.map((p) => [fmtDate(p.paid_at), p.student, p.class_name || "", p.branch_name || "", SECTION_L[p.section] || "", fmtMonth(p.month), p.amount, p.discount || 0, p.method || "", p.note || ""]),
      [{ v: "Jami", b: 1 }, "", "", "", "", "", { v: D.payments.reduce((a, p) => a + p.amount, 0), b: 1 }, { v: D.payments.reduce((a, p) => a + (p.discount || 0), 0), b: 1 }, "", ""]]) });
    sheets.push({ name: "Oyliklar", freeze: 1, widths: [12, 30, 16, 14, 14, 16, 30], rows: T([[...["Sana", "O‘qituvchi", "Turi", "Qaysi oy", "Filial", "Summa", "Izoh"].map((v) => ({ v, b: 1 }))],
      ...D.salaries.map((x) => [fmtDate(x.paid_at), x.teacher, KIND_L[x.kind] || x.kind, fmtMonth(x.month), x.branch_name || "markaziy", x.amount, x.note || ""]),
      [{ v: "Jami", b: 1 }, "", "", "", "", { v: D.salaries.reduce((a, x) => a + x.amount, 0), b: 1 }, ""]]) });
    sheets.push({ name: "Xarajatlar", freeze: 1, widths: [12, 22, 40, 22, 14, 12, 10, 16], rows: T([[...["Sana", "Turi", "Tavsif", "Kimga", "Filial", "Bo‘lim", "Manba", "Summa"].map((v) => ({ v, b: 1 }))],
      ...D.expenses.map((e) => [fmtDate(e.created_at), e.category, e.note, e.recipient || "", e.branch_name || "markaziy", SECTION_L[e.section] || "umumiy", e.source === "bank" ? "Bank" + (e.doc_no ? " №" + e.doc_no : "") : "Naqd", e.amount]),
      [{ v: "Jami", b: 1 }, "", "", "", "", "", "", { v: D.expenses.reduce((a, e) => a + e.amount, 0), b: 1 }]]) });
  }
  sheets.push({ name: "Qarzdorlar", freeze: 1, widths: [30, 10, 14, 26, 16, 14, 14, 12], rows: T([[...["O‘quvchi", "Sinf", "Bo‘lim", "Ota-ona", "Telefon", "To‘lov (oy/kun)", "Qarz", "Oy / kun"].map((v) => ({ v, b: 1 }))],
    ...D.debts.map((d) => [`${d.last_name} ${d.first_name}`, d.class_name || "", SECTION_L[d.section] || "", d.parent_name || "", d.parent_phone || "", d.fee, d.debt, d.monthsOwed ? `${d.monthsOwed} oy` : `${d.daysOwed} kun`]),
    [{ v: "Jami", b: 1 }, "", "", "", "", "", { v: D.debtTotal, b: 1 }, ""]]) });
  const P2 = D.payroll;
  sheets.push({ name: "O‘qituvchilar oyligi", freeze: 2, widths: [30, 16, 14, 14, 16, 14, 16, 16], rows: T([[{ v: `${fmtMonth(P2.month)} — o‘qituvchilar oyligi`, t: 1 }], [...["O‘qituvchi", "Oylik", "Bonus", "Jarima", "Hisoblangan", "Avans", "Raschot", "Qoldiq"].map((v) => ({ v, b: 1 }))],
    ...P2.rows.map((r) => [r.name, r.base, r.bonus, r.penalty, r.accrued, r.advance, r.settled, r.remaining]),
    [{ v: "Jami", b: 1 }, { v: P2.totals.base, b: 1 }, { v: P2.totals.bonus, b: 1 }, { v: P2.totals.penalty, b: 1 }, { v: P2.totals.accrued, b: 1 }, { v: P2.totals.advance, b: 1 }, { v: P2.totals.settled, b: 1 }, { v: P2.totals.remaining, b: 1 }]]) });
  if (D.company.creditors.length || D.company.salaries.length) sheets.push({ name: "Kompaniya qarzlari", freeze: 1, widths: [30, 34, 14, 16, 16, 16], rows: T([[...["Kimga", "Izoh", "Muddat", "Qarz", "To‘langan", "Qoldiq"].map((v) => ({ v, b: 1 }))],
    ...D.company.creditors.map((d) => [d.creditor, d.note || "", d.due_date ? fmtDate(d.due_date) : "", Number(d.amount), Number(d.paid), Number(d.amount) - Number(d.paid)]),
    ...D.company.salaries.map((x) => [`${x.name} (oylik)`, `${fmtMonth(x.month)} raschoti`, "", x.remaining, 0, x.remaining]),
    [{ v: "Jami", b: 1 }, "", "", "", "", { v: D.company.total, b: 1 }]]) });
  const fname = `hisobot_${detail ? "batafsil" : "qisqa"}_${P.year || P.month}.xlsx`;
  sendXlsx(res, xlsx(sheets), fname);
}, { perm: "reports" });

/* ---------- honour certificates ---------- */
const FONT = (n) => fileURLToPath(new URL(`../fonts/${n}`, import.meta.url));
const LOGO = fileURLToPath(new URL("../../public/logo-full.png", import.meta.url));
const MONTHS_GEN = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"];

/** Top places of a class (or the whole branch school section) for a month or the school year, with each student's best subjects. */
async function certificateList(sql, { classId = null, branch = null, period = "month", month = curMonth() }) {
  const ref = period === "year" ? today() : month === curMonth() ? today() : monthEnd(month);
  const rows = await studentRanking(sql, { period: period === "year" ? "year" : "month", classId, ref, branch, section: "school" });
  let rank = 0, last = null;
  const ranked = [];
  rows.forEach((r, i) => { if (r.avg == null) return; if (r.avg !== last) { rank = i + 1; last = r.avg; } if (rank <= 3) ranked.push({ ...r, rank }); });
  const [from, to] = periodRange(period === "year" ? "year" : "month", ref);
  for (const r of ranked) {
    r.subjects = await sql`select sb.name as subject, round(avg(g.value)::numeric, 2)::float as avg, count(*)::int as n from grades g join lessons l on l.id = g.lesson_id join subjects sb on sb.id = l.subject_id
      where g.student_id = ${r.id} and l.date between ${from} and ${to} group by sb.name having count(*) >= 1 order by avg desc, n desc limit 4`;
  }
  return { rows: ranked, from, to };
}

function drawCertificate(doc, { student, rank, subjects, avg, periodText, scopeText, school, lang }) {
  const T = lang === "ru" ? (v) => toRu(v) : (v) => v;
  const W = doc.page.width, H = doc.page.height;
  const green = "#083F2C", gold = "#D5A042", soft = "#FBF6EA";
  doc.save().rect(0, 0, W, H).fill(soft).restore();
  doc.save().lineWidth(10).strokeColor(green).rect(18, 18, W - 36, H - 36).stroke().restore();
  doc.save().lineWidth(2.5).strokeColor(gold).rect(34, 34, W - 68, H - 68).stroke().restore();
  // corner ornaments
  for (const [x, y] of [[34, 34], [W - 34, 34], [34, H - 34], [W - 34, H - 34]]) doc.save().circle(x, y, 9).fill(gold).restore();
  doc.save().roundedRect(W / 2 - 80, 46, 160, 64, 10).fill("#FFFFFF").restore();
  try { doc.image(LOGO, W / 2 - 70, 52, { fit: [140, 52], align: "center" }); } catch { /* logo optional */ }
  doc.font("H").fontSize(46).fillColor(green).text(T("FAXRIY YORLIQ"), 0, 116, { width: W, align: "center", characterSpacing: 3 });
  doc.font("B").fontSize(14).fillColor(gold).text(T("ENG YAXSHI O‘QUVCHI"), 0, 172, { width: W, align: "center", characterSpacing: 2 });
  // place medal
  const mx = W - 140, my = 118, medal = rank === 1 ? "#D5A042" : rank === 2 ? "#A8B2B8" : "#C27C4A";
  doc.save().circle(mx, my, 40).fill(medal).restore();
  doc.save().circle(mx, my, 33).lineWidth(2).strokeColor("#FFFFFF").stroke().restore();
  doc.font("H").fontSize(30).fillColor("#FFFFFF").text(String(rank), mx - 40, my - 20, { width: 80, align: "center" });
  doc.font("B").fontSize(9).fillColor("#FFFFFF").text(T("O‘RIN"), mx - 40, my + 12, { width: 80, align: "center" });
  doc.font("R").fontSize(13).fillColor("#5D6B64").text(T("Ushbu faxriy yorliq bilan taqdirlanadi:"), 0, 212, { width: W, align: "center" });
  doc.font("H").fontSize(34).fillColor(green).text(`${student.last_name} ${student.first_name}`, 60, 236, { width: W - 120, align: "center" });
  doc.font("B").fontSize(15).fillColor("#14231C").text(T(`${student.class_name || ""} sinf o‘quvchisi`), 0, 284, { width: W, align: "center" });
  const subj = subjects.filter((x) => x.avg != null).slice(0, 4).map((x) => `${x.subject} (${String(x.avg.toFixed(1)).replace(".", ",")})`).join(", ");
  const line = T(`${periodText} ${scopeText} ${rank}-o‘rinni egallagani, o‘rtacha bahosi ${String(Number(avg).toFixed(2)).replace(".", ",")} ekani va`);
  doc.font("R").fontSize(13).fillColor("#14231C").text(line, 90, 320, { width: W - 180, align: "center" });
  doc.font("R").fontSize(13).text(T("quyidagi fanlarni a’lo o‘zlashtirgani uchun:"), 90, doc.y + 2, { width: W - 180, align: "center" });
  doc.font("B").fontSize(15).fillColor(green).text(subj || "—", 90, doc.y + 6, { width: W - 180, align: "center" });
  const y = H - 118;
  doc.save().moveTo(90, y).lineTo(300, y).lineWidth(0.8).strokeColor("#14231C").stroke().restore();
  doc.save().moveTo(W - 300, y).lineTo(W - 90, y).lineWidth(0.8).strokeColor("#14231C").stroke().restore();
  doc.font("R").fontSize(10).fillColor("#5D6B64").text(T("Direktor"), 90, y + 6, { width: 210, align: "center" });
  doc.text(T("Sinf rahbari"), W - 300, y + 6, { width: 210, align: "center" });
  doc.font("B").fontSize(11).fillColor(green).text(school?.name || "Steam Plaza", 0, H - 84, { width: W, align: "center" });
  doc.font("R").fontSize(9).fillColor("#5D6B64").text([school?.address, fmtDate(today())].filter(Boolean).join(" · "), 0, H - 68, { width: W, align: "center" });
}

async function certificatesPdf(sql, items, meta) {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0, info: { Title: "Faxriy yorliq", Author: meta.school?.name || "Steam Plaza" } });
  doc.registerFont("R", FONT("nunito-400.ttf")); doc.registerFont("B", FONT("nunito-700.ttf")); doc.registerFont("H", FONT("manrope-800.ttf"));
  const chunks = []; doc.on("data", (c) => chunks.push(c));
  items.forEach((it, i) => { if (i) doc.addPage(); drawCertificate(doc, { ...meta, ...it }); });
  return new Promise((res) => { doc.on("end", () => res(Buffer.concat(chunks))); doc.end(); });
}

/** Who may print: staff with the permission (own branch), the teacher of the class, the parent of the child. */
async function certAccess(ctx, { classId, studentId }) {
  const { sql, user } = ctx;
  if (user.role === "parent") {
    need(studentId, "O‘quvchini tanlang");
    const [k] = await sql`select 1 from students where id = ${studentId} and parent_id = ${user.id}`; need(k, "Ruxsat yo‘q", 403);
    return;
  }
  need(can(user, "certificates") || user.role === "owner", "Faxriy yorliq uchun ruxsatingiz yo‘q", 403);
  if (user.role === "teacher") { need(classId && (await teacherClassIds(sql, user.id)).includes(classId), "Faqat o‘z sinflaringiz uchun", 403); return; }
  if (classId) { const [c] = await sql`select branch_id from classes where id = ${classId}`; need(c, "Sinf topilmadi"); needScope(user, c.branch_id); }
}

const periodTextOf = (period, month) => (period === "year" ? `${Number(today().slice(5, 7)) >= 9 ? today().slice(0, 4) : Number(today().slice(0, 4)) - 1}–${Number(today().slice(5, 7)) >= 9 ? Number(today().slice(0, 4)) + 1 : today().slice(0, 4)} o‘quv yilida` : `${Number(month.slice(0, 4))}-yil ${MONTHS_GEN[Number(month.slice(5)) - 1]} oyida`);

/** Certificates of the top 3 in one PDF (?class_id= or the whole branch), or one student (?student_id=). */
route("GET", "/pdf/certificates", async (ctx) => {
  const { sql, query, res, user } = ctx;
  const period = query.period === "year" ? "year" : "month";
  const month = isMonth(query.month) && query.month <= curMonth() ? query.month : curMonth();
  let classId = int(query.class_id) || null;
  const studentId = int(query.student_id) || null;
  let branch = null;
  if (studentId) { const [s] = await sql`select class_id, branch_id from students where id = ${studentId}`; need(s, "O‘quvchi topilmadi", 404); if (query.scope !== "school") classId = classId || s.class_id; branch = s.branch_id; }
  await certAccess(ctx, { classId, studentId });
  if (!classId) { const sc = scopeOf(user); branch = branch || (sc !== null ? sc : int(query.branch_id) || null); }
  const L = await certificateList(sql, { classId, branch, period, month });
  let items = L.rows;
  if (studentId) { items = items.filter((r) => r.id === studentId); need(items.length, "Bu o‘quvchi tanlangan davrda 1–3-o‘rinda emas"); }
  need(items.length, "Bu davrda baholar yo‘q — faxriy yorliq tayyorlab bo‘lmaydi");
  const [cls] = classId ? await sql`select name from classes where id = ${classId}` : [null];
  const settings = await getSettings(sql);
  const scopeText = cls ? `${cls.name} sinfida` : "maktabda";
  const buf = await certificatesPdf(sql, items.map((r) => ({ student: r, rank: r.rank, subjects: r.subjects, avg: r.avg })), { school: settings.school, lang: query.lang, periodText: periodTextOf(period, month), scopeText });
  sendPdf(res, buf, studentId ? `faxriy_yorliq_${items[0].last_name}_${items[0].first_name}.pdf` : `faxriy_yorliqlar_${cls?.name || "maktab"}_${period === "year" ? "yil" : month}.pdf`);
});

/** Which children of a parent (or which top students of a class) have a certificate this month — for buttons in the app. */
route("GET", "/certificates", async (ctx) => {
  const { sql, query, user } = ctx;
  const period = query.period === "year" ? "year" : "month";
  const month = isMonth(query.month) && query.month <= curMonth() ? query.month : curMonth();
  if (user.role === "parent") {
    const kids = await sql`select id, class_id, first_name from students where parent_id = ${user.id} and status = 'active' and section = 'school'`;
    const out = [];
    for (const k of kids) { if (!k.class_id) continue; const L = await certificateList(sql, { classId: k.class_id, period, month }); const me = L.rows.find((r) => r.id === k.id); if (me) out.push({ student_id: k.id, first_name: k.first_name, rank: me.rank, avg: me.avg, class_id: k.class_id }); }
    return { period, month, rows: out };
  }
  const classId = int(query.class_id) || null;
  await certAccess(ctx, { classId });
  const sc = scopeOf(user);
  const L = await certificateList(sql, { classId, branch: classId ? null : sc !== null ? sc : int(query.branch_id) || null, period, month });
  return { period, month, rows: L.rows.map((r) => ({ student_id: r.id, first_name: r.first_name, last_name: r.last_name, class_name: r.class_name, rank: r.rank, avg: r.avg, subjects: r.subjects })) };
});

export { fail, str, ADMINS, fmtNum };
