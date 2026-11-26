// Plain-text extraction from simple PDFs (Word / LibreOffice exports): FlateDecode streams, object streams,
// ToUnicode maps for fonts. Scans (images) have no text — they return "" and the user fills the form by hand.
import zlib from "node:zlib";

function inflate(buf) {
  for (const f of [zlib.inflateSync, zlib.inflateRawSync]) { try { return f(buf); } catch { /* try next */ } }
  try { return zlib.inflateSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { return null; }
}

/** All objects: number → { dict: string, stream: Buffer|null } (including objects packed inside /ObjStm). */
function readObjects(pdf) {
  const src = pdf.toString("latin1");
  const objs = new Map();
  const re = /(\d+)\s+0\s+obj\b/g;
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length;
    const end = src.indexOf("endobj", start);
    if (end < 0) break;
    const body = src.slice(start, end);
    const si = body.indexOf("stream");
    let dict = body, stream = null;
    if (si >= 0 && /<<[\s\S]*>>\s*$/.test(body.slice(0, si))) {
      dict = body.slice(0, si);
      let ds = start + si + 6;
      if (src[ds] === "\r") ds++;
      if (src[ds] === "\n") ds++;
      const lenM = /\/Length\s+(\d+)(?!\s+0\s+R)/.exec(dict);
      let de = lenM ? ds + Number(lenM[1]) : src.indexOf("endstream", ds);
      if (de > end || de < ds) de = src.indexOf("endstream", ds);
      let raw = pdf.subarray(ds, de);
      if (/\/FlateDecode/.test(dict)) raw = inflate(raw) || Buffer.alloc(0);
      else if (/\/Filter/.test(dict)) raw = Buffer.alloc(0); // DCT (images) and others: no text
      stream = raw;
    }
    objs.set(Number(m[1]), { dict, stream });
    re.lastIndex = end;
  }
  // compressed object streams (PDF 1.5+)
  for (const o of [...objs.values()]) {
    if (!o.stream || !/\/Type\s*\/ObjStm/.test(o.dict)) continue;
    const n = Number(/\/N\s+(\d+)/.exec(o.dict)?.[1] || 0), first = Number(/\/First\s+(\d+)/.exec(o.dict)?.[1] || 0);
    const s = o.stream.toString("latin1");
    const head = s.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = head[i * 2], off = head[i * 2 + 1], next = i + 1 < n ? head[(i + 1) * 2 + 1] : s.length - first;
      if (!objs.has(num)) objs.set(num, { dict: s.slice(first + off, first + next), stream: null });
    }
  }
  return objs;
}

/** ToUnicode CMap → { width (bytes per code), map: code → string }. */
function parseCMap(text) {
  const map = new Map();
  let width = 1;
  const cs = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(text);
  if (cs) { const h = /<([0-9a-fA-F]+)>/.exec(cs[1]); if (h) width = Math.max(1, h[1].length / 2); }
  const hex2str = (h) => { let out = ""; for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); if (h.length === 2) out = String.fromCharCode(parseInt(h, 16)); return out; };
  for (const b of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const x of b[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(x[1], 16), hex2str(x[2]));
  for (const b of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const x of b[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(x[1], 16), hi = parseInt(x[2], 16);
      if (hi - lo > 5000) continue;
      if (x[4] !== undefined) { const base = x[4]; const start = parseInt(base.slice(-4), 16); for (let c = lo; c <= hi; c++) map.set(c, base.length > 4 ? hex2str(base.slice(0, -4)) + String.fromCharCode(start + c - lo) : String.fromCharCode(start + c - lo)); }
      else { const arr = [...x[5].matchAll(/<([0-9a-fA-F]*)>/g)].map((y) => hex2str(y[1])); for (let c = lo; c <= hi; c++) map.set(c, arr[c - lo] || ""); }
    }
  }
  return { width, map };
}

// Windows-1251 for simple fonts without a ToUnicode map (old Russian PDFs)
const CP1251 = "ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—\u0098™љ›њќћџ ЎўЈ¤Ґ¦§Ё©Є«¬­®Ї°±Ііґµ¶·ё№є»јЅѕїАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюя";
const decode1251 = (bytes) => bytes.map((b) => (b < 128 ? String.fromCharCode(b) : CP1251[b - 128] || "")).join("");

function unescapeLiteral(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== "\\") { out.push(s.charCodeAt(i) & 255); continue; }
    const n = s[++i];
    if (n === "n") out.push(10); else if (n === "r") out.push(13); else if (n === "t") out.push(9); else if (n === "b") out.push(8); else if (n === "f") out.push(12);
    else if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(s[i + 1])) o += s[++i]; out.push(parseInt(o, 8) & 255); }
    else if (n === "\r" || n === "\n") { if (n === "\r" && s[i + 1] === "\n") i++; }
    else out.push(s.charCodeAt(i) & 255);
  }
  return out;
}

/** Extracts the text of a PDF (best effort). Returns "" for scans or encrypted files. */
export function pdfText(buf) {
  try {
    if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
    if (/\/Encrypt\s/.test(buf.subarray(Math.max(0, buf.length - 4096)).toString("latin1"))) return "";
    const objs = readObjects(buf);
    const ref = (s) => { const m = /^(\d+)\s+0\s+R/.exec(String(s).trim()); return m ? objs.get(Number(m[1])) : null; };
    // font resource name → cmap (global; good enough for contracts)
    const cmaps = new Map(), fonts = new Map();
    const fontCMap = (num) => {
      if (cmaps.has(num)) return cmaps.get(num);
      const o = objs.get(num); let cm = null;
      const tu = o && /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(o.dict);
      if (tu) { const so = objs.get(Number(tu[1])); if (so?.stream) cm = parseCMap(so.stream.toString("latin1")); }
      cmaps.set(num, cm); return cm;
    };
    for (const o of objs.values()) {
      for (const fm of o.dict.matchAll(/\/Font\s*(<<([\s\S]*?)>>|(\d+)\s+0\s+R)/g)) {
        const body = fm[2] ?? ref(fm[3] + " 0 R")?.dict ?? "";
        for (const x of body.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+0\s+R/g)) if (!fonts.has(x[1])) fonts.set(x[1], Number(x[2]));
      }
    }
    // content streams: page /Contents
    const contents = [];
    for (const o of objs.values()) {
      if (!/\/Type\s*\/Page\b/.test(o.dict)) continue;
      const c = /\/Contents\s*(\[([^\]]*)\]|(\d+)\s+0\s+R)/.exec(o.dict);
      if (!c) continue;
      const nums = c[2] ? [...c[2].matchAll(/(\d+)\s+0\s+R/g)].map((x) => Number(x[1])) : [Number(c[3])];
      contents.push(Buffer.concat(nums.map((n) => objs.get(n)?.stream || Buffer.alloc(0))));
    }
    let out = "";
    for (const cbuf of contents) out += textOfContent(cbuf.toString("latin1"), (name) => { const n = fonts.get(name); return n != null ? fontCMap(n) : null; }) + "\n";
    return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim();
  } catch (e) { console.error("pdfText", e.message); return ""; }
}

function textOfContent(s, cmapOf) {
  let out = "", cm = null, lastY = null;
  const emit = (bytes) => {
    if (cm) {
      let t = "";
      for (let i = 0; i + cm.width <= bytes.length; i += cm.width) { let code = 0; for (let k = 0; k < cm.width; k++) code = code * 256 + bytes[i + k]; t += cm.map.get(code) ?? ""; }
      out += t;
    } else out += decode1251(bytes);
  };
  const hexBytes = (h) => { h = h.replace(/\s+/g, ""); if (h.length % 2) h += "0"; const b = []; for (let i = 0; i < h.length; i += 2) b.push(parseInt(h.slice(i, i + 2), 16)); return b; };
  // tokens: strings, hex strings, arrays, names, numbers, operators
  const re = /\((?:\\[\s\S]|[^\\)])*?\)|<[0-9a-fA-F\s]*>|\[|\]|\/[^\s/<>[\]()]+|-?\d*\.?\d+|[A-Za-z'"*]+/g;
  const stack = [];
  let inArr = null, m;
  // nested parentheses inside literals are rare in contracts; handled roughly by the regex above
  while ((m = re.exec(s))) {
    const tk = m[0];
    if (tk === "[") { inArr = []; continue; }
    if (tk === "]") { stack.push({ arr: inArr || [] }); inArr = null; continue; }
    const val = tk[0] === "(" ? { str: unescapeLiteral(tk.slice(1, -1)) } : tk[0] === "<" ? { str: hexBytes(tk.slice(1, -1)) } : /^-?\d*\.?\d+$/.test(tk) ? { num: Number(tk) } : tk[0] === "/" ? { name: tk.slice(1) } : null;
    if (val) { if (inArr) inArr.push(val); else stack.push(val); continue; }
    const op = tk;
    if (op === "Tf") { const nm = stack.filter((x) => x.name).pop(); cm = nm ? cmapOf(nm.name) : null; }
    else if (op === "Tj" || op === "'" || op === '"') { if (op !== "Tj") out += "\n"; const st = stack.filter((x) => x.str).pop(); if (st) emit(st.str); }
    else if (op === "TJ") { const a = stack.filter((x) => x.arr).pop(); if (a) for (const it of a.arr) { if (it.str) emit(it.str); else if (it.num != null && it.num < -180) out += " "; } }
    else if (op === "Td" || op === "TD") { const nums = stack.filter((x) => x.num != null); const ty = nums[nums.length - 1]?.num || 0, tx = nums[nums.length - 2]?.num || 0; if (Math.abs(ty) > 1) out += "\n"; else if (tx > 1) out += " "; }
    else if (op === "Tm") { const nums = stack.filter((x) => x.num != null); const y = nums[nums.length - 1]?.num; if (lastY != null && y != null && Math.abs(y - lastY) > 1) out += "\n"; else out += " "; lastY = y; }
    else if (op === "T*") out += "\n";
    else if (op === "ET") out += " ";
    stack.length = 0;
  }
  return out;
}

/* ---------- contract fields from text ---------- */
const CYR = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "j", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "x", ц: "s", ч: "ch", ш: "sh", щ: "sh", ъ: "", ы: "i", ь: "", э: "e", ю: "yu", я: "ya", ў: "o", қ: "q", ғ: "g", ҳ: "h" };
/** Lower-case Latin form for comparing names written in Cyrillic or Latin. */
export const latin = (s) => String(s || "").toLowerCase().replace(/[а-яёўқғҳ]/g, (c) => CYR[c] ?? c).replace(/[‘’ʻʼ'`]/g, "").replace(/\s+/g, " ").trim();
const isoDate = (d, m, y) => { y = y.length === 2 ? "20" + y : y; return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`; };

/** Guesses contract fields from its text; students: [{id, first_name, last_name, parent_name, parent_phone, monthly_fee}] to match names. */
export function contractFields(text, students = []) {
  const t = String(text || "");
  const f = {};
  const num = /(?:№|N[o°º]?\.?|Nomer|raqam[i]?)\s*[:#]?\s*([A-ZА-ЯЁa-zа-яё]{0,4}[-\s]?\d[\d\-/.]*)/.exec(t);
  if (num) f.number = num[1].trim().replace(/[.,]$/, "");
  const dates = [...t.matchAll(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/g)].map((x) => isoDate(x[1], x[2], x[3])).filter((d) => /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d));
  if (dates[0]) f.date = dates[0];
  if (dates.length >= 2) { const sorted = [...new Set(dates)].sort(); f.start_date = sorted[0]; f.end_date = sorted[sorted.length - 1]; }
  const phone = /(\+?998[\s-]?\(?\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2})/.exec(t);
  if (phone) f.parent_phone = "+" + phone[1].replace(/\D/g, "").replace(/^(?!998)/, "998");
  // money: numbers followed by so‘m / сум / sum; prefer those near "oylik / har oy / ежемесяч"
  const money = [...t.matchAll(/(\d[\d\s.,]{3,15})\s*(?:\(|-)?\s*(so[‘’'`]?m|сум|sum|uzs)/gi)].map((x) => ({ v: Number(x[1].trim().replace(/[.,]\d{2}$/, "").replace(/[\s.,]/g, "")), at: x.index })).filter((x) => x.v >= 10000 && x.v < 1e10);
  if (money.length) {
    const near = money.find((x) => /(oylik|har oy|oyiga|ежемесяч|в месяц|monthly)/i.test(t.slice(Math.max(0, x.at - 120), x.at + 40)));
    f.monthly = (near || money[0]).v;
  }
  const par = /(?:Ota-?ona|Buyurtmachi|Vasiy|Заказчик|Родитель|Законный представитель)[^\n:]*[:\-–]?\s*\n?\s*([A-ZА-ЯЁЎҚҒҲ][a-zа-яёўқғҳ‘’']+(?:\s+[A-ZА-ЯЁЎҚҒҲ][a-zа-яёўқғҳ‘’']+){1,3})/.exec(t);
  if (par) f.parent_name = par[1].trim();
  // student: the name of a student of the school found in the text
  const lt = latin(t);
  let best = null;
  for (const s of students) {
    const a = latin(`${s.last_name} ${s.first_name}`), b = latin(`${s.first_name} ${s.last_name}`);
    const score = lt.includes(a) || lt.includes(b) ? 3 : lt.includes(latin(s.last_name)) && lt.includes(latin(s.first_name)) ? 2 : 0;
    if (score && (!best || score > best.score)) best = { id: s.id, score, s };
  }
  if (best) {
    f.student_id = best.id;
    if (!f.parent_name && best.s.parent_name) f.parent_name = best.s.parent_name;
    if (!f.monthly && best.s.monthly_fee) f.monthly = best.s.monthly_fee;
  }
  return f;
}
