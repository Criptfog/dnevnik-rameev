/**
 * Данные «Моей карточки»: формат, нормализация и разбор ответа платформы.
 *
 * Платформа (Google Apps Script «Моя карточка — Цифровой колледж») отдаёт данные тремя способами,
 * приложение пробует их по очереди (см. card.ts):
 *   1. JSON по адресу платформы (?code=…) — формат CardData ниже;
 *   2. значения, которые страница получает из google.script.run (перехватывает card.js);
 *   3. то, что нарисовано на странице: разбор текста по подписям («Посещаемость», «Средний балл», «Двоек»…).
 * Чего платформа не дала, считаем сами из того, что есть (оценки → распределение, средний, двойки).
 */

export type Tone = 'blue' | 'warn' | 'neutral' | 'bad' | 'good';

export interface CardStudent {
  fullName: string;
  group: string;
  code: string;
  attendancePct: number;
  gpa: number;
  gpaLabel: string;
  twosCount: number;
  journalTimestamp: string;
  /** Сколько оценок всего по данным платформы. */
  gradesCount?: number;
}
export interface GradeSlice {
  grade: string;
  count: number;
  pct: number;
  color: string;
}
export interface CardDebt {
  subject: string;
  grade: string;
  date: string;
  text: string;
}
export interface CardSubject {
  name: string;
  twos: number;
  avg: string;
  avgTone: Tone;
  attended: number;
  total: number;
  pct: number;
  grades: { v: string; d: string }[];
  /** Что платформа написала про предмет, если оценки не распознаны (показывается как есть). */
  raw?: string;
}
export interface DecemberItem {
  id: string;
  day: string;
  sub: string;
  subject: string;
  type: string;
  isExam?: boolean;
  teacher: string;
  twos: number;
  format: string;
  tasks: string[];
}
export interface CardDecember {
  title: string;
  subtitle: string;
  countdown: string;
  milestones: { date: string; desc: string; accent: boolean }[];
  warning: string;
  groups: { title: string; items: DecemberItem[] }[];
  /** Текст вкладки как на платформе, если занятия не распознаны. */
  raw?: string[];
}
export interface CardData {
  student: CardStudent;
  gradeDistribution: GradeSlice[];
  debts: CardDebt[];
  subjects: CardSubject[];
  december: CardDecember;
}

/** Что отдаёт card.js из страницы платформы. */
export interface CardRaw {
  url?: string;
  title?: string;
  /** Значения google.script.run / fetch / XHR, которые страница получила сама. */
  captured?: { k: string; n?: string; r: unknown }[];
  /** Вкладки страницы: «Оценки», «Мой декабрь» (текст по строкам). */
  tabs?: { t: string; lines: string[]; cards?: { lines: string[]; y: number }[] }[];
  /** Текст страницы целиком, если вкладки не нашлись. */
  lines?: string[];
}

export const GRADE_COLORS: Record<string, string> = { '5': '#30d158', '4': '#0a84ff', '3': '#ffd60a', '2': '#ff453a' };

const num = (v: unknown, d = 0): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.').replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : d;
};
const str = (v: unknown, d = ''): string => (v == null ? d : String(v).trim() || d);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Единственное место, где считается процент посещаемости: был / (был + не был), округление Math.round. */
export const pctOf = (present: number, total: number): number => (total > 0 ? Math.round((present / total) * 100) : 0);

export const fmtGpa = (g: number): string => (g > 0 ? g.toFixed(1).replace('.', ',') : '—');

/** Оценка 2…5 из строки вроде «2/5» (двойка, исправленная на пятёрку): считаем по первой. */
const markOf = (v: string): number => {
  const m = /[2-5]/.exec(v);
  return m ? Number(m[0]) : 0;
};

function toneOf(avg: number): Tone {
  if (!avg) return 'neutral';
  if (avg >= 4) return 'blue';
  if (avg >= 3) return 'warn';
  return 'bad';
}

function normSubject(r: Record<string, unknown>): CardSubject {
  const grades = arr<Record<string, unknown> | string>(r.grades).map((g) => (isObj(g) ? { v: str(g.v ?? g.grade ?? g.mark), d: str(g.d ?? g.date) } : { v: str(g), d: '' })).filter((g) => g.v);
  const marks = grades.map((g) => markOf(g.v)).filter(Boolean);
  const avgNum = marks.length ? marks.reduce((a, b) => a + b, 0) / marks.length : 0;
  const attended = num(r.attended ?? r.was ?? r.present);
  const total = num(r.total ?? r.lessons);
  const avgRaw = str(r.avg ?? r.average);
  return {
    name: str(r.name ?? r.subject ?? r.title, 'Предмет'),
    twos: r.twos != null ? num(r.twos) : marks.filter((m) => m === 2).length,
    avg: (avgRaw || (avgNum ? String(Math.round(avgNum * 10) / 10) : '—')).replace('.', ','),
    avgTone: (str(r.avgTone) as Tone) || toneOf(num(avgRaw, avgNum)),
    attended,
    total,
    pct: total > 0 ? pctOf(attended, total) : r.pct != null ? Math.min(100, num(r.pct)) : 100,
    grades,
    raw: str(r.raw) || undefined,
  };
}

function normItem(r: Record<string, unknown>, i: number): DecemberItem {
  return {
    id: str(r.id, `d${i}`),
    day: str(r.day),
    sub: str(r.sub),
    subject: str(r.subject ?? r.name, 'Предмет'),
    type: str(r.type),
    isExam: Boolean(r.isExam),
    teacher: str(r.teacher),
    twos: num(r.twos),
    format: str(r.format),
    tasks: arr<unknown>(r.tasks).map((t) => str(t)).filter(Boolean),
  };
}

/** Приводит любые данные в законченный CardData: пропуски заполняются расчётом, ничего не падает. */
export function normalizeCard(raw: unknown, code: string): CardData | null {
  if (!isObj(raw)) return null;
  const st = isObj(raw.student) ? raw.student : raw;
  const hasSignal = isObj(raw.student) || 'attendancePct' in st || 'fullName' in st || Array.isArray(raw.subjects);
  if (!hasSignal) return null;

  const subjects = arr<Record<string, unknown>>(raw.subjects).filter(isObj).map(normSubject);
  const debtsRaw = arr<Record<string, unknown>>(raw.debts).filter(isObj);

  // Распределение оценок: из ответа, иначе считаем по оценкам предметов.
  let dist: GradeSlice[] = arr<Record<string, unknown>>(raw.gradeDistribution)
    .filter(isObj)
    .map((g) => ({ grade: str(g.grade), count: num(g.count), pct: num(g.pct), color: str(g.color) || GRADE_COLORS[str(g.grade)] || '#8e929b' }));
  if (!dist.length) {
    const cnt: Record<string, number> = { '5': 0, '4': 0, '3': 0, '2': 0 };
    subjects.forEach((s) => s.grades.forEach((g) => { const m = markOf(g.v); if (m) cnt[String(m)]++; }));
    const total = Object.values(cnt).reduce((a, b) => a + b, 0);
    dist = ['5', '4', '3', '2'].map((g) => ({ grade: g, count: cnt[g], pct: total ? Math.round((cnt[g] / total) * 100) : 0, color: GRADE_COLORS[g] }));
  }
  const marksTotal = dist.reduce((a, g) => a + g.count, 0);
  const gpaCalc = marksTotal ? dist.reduce((a, g) => a + Number(g.grade) * g.count, 0) / marksTotal : 0;
  const twosCalc = dist.find((g) => g.grade === '2')?.count ?? 0;

  // Посещаемость: из ответа, иначе по сумме «был / всего» по предметам.
  const att = subjects.reduce((a, s) => a + s.attended, 0);
  const tot = subjects.reduce((a, s) => a + s.total, 0);
  const calcAtt = pctOf(att, tot);
  const attendance = st.attendancePct != null && !(num(st.attendancePct) === 0 && calcAtt > 0) ? Math.round(num(st.attendancePct)) : calcAtt;
  const gpa = st.gpa != null && num(st.gpa) > 0 ? num(st.gpa) : Math.round(gpaCalc * 10) / 10;
  const twos = st.twosCount != null ? num(st.twosCount) : twosCalc;

  const debts: CardDebt[] = debtsRaw.map((d) => ({ subject: str(d.subject ?? d.name), grade: str(d.grade ?? d.v, '2'), date: str(d.date ?? d.d), text: str(d.text ?? d.title) }));
  if (!debts.length && !('debts' in raw)) {
    // Платформа списка двоек не дала: собираем из оценок предметов.
    subjects.forEach((s) => s.grades.filter((g) => markOf(g.v) === 2).forEach((g) => debts.push({ subject: s.name, grade: g.v, date: g.d, text: '' })));
  }

  const dec = isObj(raw.december) ? raw.december : {};
  const december: CardDecember = {
    title: str(dec.title, 'Мой декабрь'),
    subtitle: str(dec.subtitle),
    countdown: str(dec.countdown),
    milestones: arr<Record<string, unknown>>(dec.milestones).filter(isObj).map((m) => ({ date: str(m.date), desc: str(m.desc), accent: Boolean(m.accent) })),
    warning: str(dec.warning),
    groups: arr<Record<string, unknown>>(dec.groups)
      .filter(isObj)
      .map((g) => ({ title: str(g.title), items: arr<Record<string, unknown>>(g.items).filter(isObj).map(normItem) })),
    raw: arr<unknown>(dec.raw).map((x) => str(x)).filter(Boolean),
  };

  return {
    student: {
      fullName: str(st.fullName ?? st.name, 'Студент'),
      group: str(st.group),
      code: str(st.code, code),
      attendancePct: attendance,
      gpa,
      gpaLabel: str(st.gpaLabel, fmtGpa(gpa)),
      twosCount: twos,
      journalTimestamp: str(st.journalTimestamp),
      gradesCount: st.gradesCount != null ? num(st.gradesCount) : undefined,
    },
    gradeDistribution: dist,
    debts,
    subjects,
    december,
  };
}

/** Ищет в произвольном JSON объект, похожий на данные карточки (на любой глубине). */
function findCardShape(v: unknown, depth = 0): unknown {
  if (depth > 4 || v == null) return null;
  if (typeof v === 'string' && /^\s*[{[]/.test(v)) {
    try {
      return findCardShape(JSON.parse(v), depth + 1);
    } catch {
      return null;
    }
  }
  if (isObj(v)) {
    if (isObj(v.student) || (('attendancePct' in v || 'fullName' in v) && ('subjects' in v || 'gradeDistribution' in v))) return v;
    for (const k of Object.keys(v)) {
      const r = findCardShape(v[k], depth + 1);
      if (r) return r;
    }
  } else if (Array.isArray(v)) {
    for (const x of v.slice(0, 8)) {
      const r = findCardShape(x, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

/* ---------------- Разбор страницы платформы ---------------- */

type Card = { lines: string[]; y: number };
const clean = (l: string): string => l.replace(/\s+/g, ' ').trim();
const MONTHS = '(?:янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек)';
const DATE_RE = /\d{1,2}\.\d{1,2}(?:\.\d{2,4})?/;
const MARK_LINE = /^[2-5](?:\s*\/\s*[2-5])?$/;
const LABEL_WORDS = /^(оценки|мой\s+\S+|по предметам|что исправить|статистика|код)/i;

/** Оценки и даты из куска текста: «5 (12.10)», «5 12.10», «4, 5, 3», «2/5». */
function marksFrom(text: string): { v: string; d: string }[] {
  const out: { v: string; d: string }[] = [];
  const re = new RegExp(`(?<![\\d.,/%])([2-5](?:\\s*/\\s*[2-5])?)(?![\\d.,%/])(?:\\s*[(\\[·•:\\-–—,|¦]*\\s*(${DATE_RE.source})\\)?)?`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push({ v: m[1].replace(/\s+/g, ''), d: m[2] ?? '' });
  return out;
}

/** Карточка предмета: название, «был N из M (P%)», «ср. X», оценки. */
function parseSubjectCard(lines: string[]): Record<string, unknown> | null {
  const L = lines.map(clean).filter(Boolean);
  if (L.length < 2) return null;
  const name = L[0];
  if (name.length > 70 || /^\d/.test(name) || LABEL_WORDS.test(name)) return null;
  let rest = L.slice(1).join(' ¦ ');
  const sub: Record<string, unknown> = { name, grades: [] };
  let hit = 0;

  const att = /(?:был[аио]?|посещ\p{L}*)\D{0,10}?(\d{1,3})\s*(?:из|\/)\s*(\d{1,3})/iu.exec(rest) ?? /(?<![\d.])(\d{1,3})\s*(?:из|\/)\s*(\d{1,3})(?![\d.])/.exec(rest.replace(/\b[2-5]\s*\/\s*[2-5]\b/g, ''));
  if (att && (Number(att[2]) > 5 || Number(att[1]) >= Number(att[2]) || /был|посещ/i.test(att[0]))) {
    sub.attended = Number(att[1]);
    sub.total = Number(att[2]);
    rest = rest.replace(att[0], ' ¦ ');
    hit++;
  }
  const pct = /\(?\s*(\d{1,3})\s*%\s*\)?/.exec(rest);
  if (pct) { sub.pct = Number(pct[1]); rest = rest.replace(pct[0], ' ¦ '); hit++; }
  const avg = /(?:ср\.?|средн\p{L}*(?:\s+балл)?)\s*[:\-–]?\s*(\d(?:[.,]\d+)?|—|-)/iu.exec(rest);
  if (avg) { sub.avg = /\d/.test(avg[1]) ? avg[1] : ''; rest = rest.replace(avg[0], ' ¦ '); hit++; }
  const tw = /двоек\D{0,4}(\d+)/i.exec(rest);
  if (tw) { sub.twos = Number(tw[1]); rest = rest.replace(tw[0], ' ¦ '); }

  rest = rest.replace(/оценок пока нет/i, ' ¦ ');
  const grades = marksFrom(rest);
  (sub.grades as { v: string; d: string }[]).push(...grades);
  if (grades.length) hit++;
  const left = rest
    .split('¦')
    .map(clean)
    .filter((x) => x && !(grades.length && /^[\s\d.,/()\-–—·•|2-5]+$/.test(x)));
  if (!grades.length && left.length) sub.raw = left.join(' · ');
  return hit ? sub : null;
}

/** Карточка двойки: предмет, оценка («2», «2/5»), «дата · описание». */
function parseDebtCard(lines: string[]): Record<string, unknown> | null {
  const L = lines.map(clean).filter(Boolean);
  const dl = L.findIndex((l) => new RegExp(`^${DATE_RE.source}\\s*[·•\\-–]`).test(l));
  if (dl < 1) return null;
  const grade = L.find((l, i) => i > 0 && MARK_LINE.test(l)) ?? '2';
  const m = new RegExp(`^(${DATE_RE.source})\\s*[·•\\-–]\\s*(.*)$`).exec(L[dl])!;
  const tail = L.slice(dl + 1).filter((l) => !MARK_LINE.test(l));
  return { subject: L[0], grade: grade.replace(/\s+/g, ''), date: m[1], text: [m[2], ...tail].filter(Boolean).join(' ') };
}

/** Показатели («90%», «3,9», «5») из карточек и строк страницы. */
function kpi(all: string[], label: RegExp, val: RegExp, cards: Card[]): string {
  for (const c of cards) {
    const i = c.lines.findIndex((l) => label.test(l));
    if (i >= 0) for (const l of c.lines) { const m = val.exec(clean(l)); if (m && !label.test(l)) return m[1]; }
  }
  const i = all.findIndex((l) => label.test(l));
  if (i < 0) return '';
  for (const j of [i, i - 1, i + 1, i - 2, i + 2]) {
    const m = all[j] && val.exec(all[j]);
    if (m && (j === i || !label.test(all[j]))) return m[1];
  }
  return '';
}

function parseGradesTab(tab: { lines: string[]; cards?: Card[] }): Record<string, unknown> {
  const all = tab.lines.map(clean).filter(Boolean);
  const cards = tab.cards ?? [];
  const student: Record<string, unknown> = {};

  const iGroup = all.findIndex((l) => /^групп[аы]?\s+[\p{L}\d\-–]+/iu.test(l) && l.length < 40);
  if (iGroup >= 0) student.group = all[iGroup];
  for (let i = Math.max(0, iGroup - 3); i <= Math.min(all.length - 1, Math.max(iGroup, 3)); i++) {
    if (/^[А-ЯЁ][а-яё\-]+(\s+[А-ЯЁ][а-яё\-]+){1,2}$/.test(all[i]) && !/групп/i.test(all[i]) && !LABEL_WORDS.test(all[i])) { student.fullName = all[i]; break; }
  }
  const stamp = all.find((l) => /данные журнала/i.test(l));
  if (stamp) student.journalTimestamp = stamp;

  const att = kpi(all, /посещаемост/i, /(\d{1,3})\s*%/, cards);
  if (att) student.attendancePct = Number(att);
  const gpa = kpi(all, /средн\p{L}*\s+балл/iu, /(\d[.,]\d)/, cards);
  if (gpa) student.gpa = num(gpa);
  const tw = kpi(all, /^двоек|двойк/i, /^(\d{1,2})$/, cards);
  if (tw) student.twosCount = Number(tw);

  const debts: Record<string, unknown>[] = [];
  const subjects: Record<string, unknown>[] = [];
  const usedSubj = new Set<string>();
  for (const c of cards) {
    if (c.lines.some((l) => /посещаемост|средн\p{L}*\s+балл|^двоек$/iu.test(l)) && c.lines.length <= 6) continue; // показатели
    const d = parseDebtCard(c.lines);
    if (d) { debts.push(d); continue; }
    const sj = parseSubjectCard(c.lines);
    if (sj && !usedSubj.has(String(sj.name))) { usedSubj.add(String(sj.name)); subjects.push(sj); }
  }
  // Запасной путь: карточки не нашлись, разбираем строки подряд.
  if (!debts.length && !subjects.length) {
    const iS = all.findIndex((l) => /^по предметам/i.test(l));
    const iD = all.findIndex((l) => /что исправить|двойки$/i.test(l));
    const blocks = (from: number, to: number, isStart: (l: string, next: string) => boolean) => {
      const out: string[][] = [];
      for (let i = from + 1; i < to; i++) {
        if (/^\d{1,2}$/.test(all[i]) && i === from + 1) continue;
        if (isStart(all[i], all[i + 1] ?? '')) out.push([all[i]]);
        else if (out.length) out[out.length - 1].push(all[i]);
      }
      return out;
    };
    const nameLike = (l: string) => /^[А-ЯЁA-Z]/.test(l) && l.length >= 3 && l.length < 60 && !/\d/.test(l) && !LABEL_WORDS.test(l);
    const endS = all.findIndex((l) => /данные журнала/i.test(l));
    if (iD >= 0) blocks(iD, iS > iD ? iS : all.length, (l) => nameLike(l)).forEach((b) => { const d = parseDebtCard(b); if (d) debts.push(d); });
    if (iS >= 0) blocks(iS, endS > iS ? endS : all.length, (l) => nameLike(l)).forEach((b) => { const sj = parseSubjectCard(b); if (sj) subjects.push(sj); });
  }
  return { student, debts, subjects };
}

/** Вкладка «Мой месяц»: шапка, занятия по группам, предупреждение. Не распознанное остаётся текстом как есть. */
function parseMonthTab(tab: { lines: string[]; cards?: Card[] }): Record<string, unknown> {
  const all = tab.lines.map(clean).filter(Boolean).filter((l) => !/^(оценки|мой\s+\S+)$/i.test(l) && !/^оценки\s*мой/i.test(l));
  const dec: Record<string, unknown> = { raw: all };
  const title = all.find((l) => l.length >= 8);
  if (title) dec.title = title;
  const sub = all.find((l) => l !== title && /нажми|^групп/i.test(l));
  if (sub) dec.subtitle = sub;
  const cd = all.find((l) => /^до \d{1,2} \p{L}+/iu.test(l) || /\d+\s*(дн|дней|день)/i.test(l));
  if (cd) dec.countdown = cd;
  const warn = all.find((l) => /недопуск|не закрыт|задолж/i.test(l));
  if (warn) dec.warning = warn;

  const cards = tab.cards ?? [];
  const groups: { title: string; items: Record<string, unknown>[] }[] = [];
  let ptr = 0;
  let cur: { title: string; items: Record<string, unknown>[] } | null = null;
  const dayRe = /^\d{1,2}$/;
  cards.forEach((c, n) => {
    const L = c.lines.map(clean).filter(Boolean);
    const di = L.findIndex((l, i) => dayRe.test(l) && new RegExp(`^${MONTHS}`, 'i').test(L[i + 1] ?? ''));
    if (di < 0) {
      // шапка/предупреждение: двигаем указатель, чтобы заголовки групп искались после них
      const at = all.indexOf(L[L.length - 1], ptr);
      if (at >= 0) ptr = at + 1;
      return;
    }
    const at = all.indexOf(L[0], ptr);
    if (at >= 0) {
      for (let i = ptr; i < at; i++) {
        if (/^[А-ЯЁ0-9 ,.:–\-]{6,}$/.test(all[i]) && /[А-ЯЁ]{4}/.test(all[i])) { cur = { title: all[i], items: [] }; groups.push(cur); }
      }
      ptr = at + L.length;
    }
    if (!cur) { cur = { title: '', items: [] }; groups.push(cur); }
    const rest = L.filter((_, i) => i !== di && i !== di + 1);
    const item: Record<string, unknown> = { id: `d${n}`, day: L[di], sub: L[di + 1], tasks: [] as string[] };
    for (const l of rest) {
      if (!item.subject && !/^(контрол|зач|экзам|тест)/i.test(l)) { item.subject = l; continue; }
      if (!item.type && /контрол|зач[её]т|экзамен|тест|диктант|работ/i.test(l) && l.length < 28) { item.type = l; item.isExam = /зач[её]т|экзамен/i.test(l); continue; }
      if (!item.teacher && /^[А-ЯЁ][а-яё]+\s+[А-ЯЁ]\.\s?[А-ЯЁ]?\.?$/.test(l)) { item.teacher = l; continue; }
      const t = /(\d+)\s*двоек|двоек\D{0,3}(\d+)/i.exec(l);
      if (t) { item.twos = Number(t[1] ?? t[2]); continue; }
      if (!item.format && l.length > 30) { item.format = l; continue; }
      (item.tasks as string[]).push(l);
    }
    cur.items.push(item);
  });
  if (groups.some((g) => g.items.length)) { dec.groups = groups.filter((g) => g.items.length); dec.raw = []; }
  return dec;
}

/* ---------------- Ответ платформы getCard ---------------- */

/**
 * Платформа сама отдаёт странице готовые данные (google.script.run.getCard):
 *   kpi {pct, twos, gradesCount, total, avg, present}, klass,
 *   subjects [{name, pct, twos, total, present, avg, last:[{d, g}]}],
 *   twos [{date, topic, subj, grade}].
 * Это точнее разбора вёрстки: берём его, а вёрстка нужна только для шапки (ФИО, группа) и вкладки «Мой месяц».
 */
function findGetCard(v: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 3 || v == null) return null;
  if (typeof v === 'string' && /^\s*\{/.test(v)) {
    try {
      return findGetCard(JSON.parse(v), depth + 1);
    } catch {
      return null;
    }
  }
  if (!isObj(v)) return null;
  if (isObj(v.kpi) && (Array.isArray(v.subjects) || Array.isArray(v.twos))) return v;
  for (const k of Object.keys(v)) {
    const r = findGetCard(v[k], depth + 1);
    if (r) return r;
  }
  return null;
}

/** Строка поля из ответа платформы по возможным названиям ключа (ФИО, группа). */
function textKey(o: Record<string, unknown>, re: RegExp): string {
  for (const k of Object.keys(o)) if (re.test(k) && typeof o[k] === 'string' && (o[k] as string).trim()) return (o[k] as string).trim();
  return '';
}

function fromGetCard(gc: Record<string, unknown>, header: Record<string, unknown>): Record<string, unknown> {
  const kpiO = gc.kpi as Record<string, unknown>;
  const present = num(kpiO.present);
  const total = num(kpiO.total);
  const subjects = arr<Record<string, unknown>>(gc.subjects).filter(isObj).map((sj) => {
    const t = num(sj.total);
    const p = num(sj.present);
    return {
      name: sj.name,
      twos: num(sj.twos),
      avg: sj.avg != null ? String(sj.avg) : '',
      attended: p,
      total: t,
      pct: pctOf(p, t),
      grades: arr<Record<string, unknown>>(sj.last).filter(isObj).map((g) => ({ v: str(g.g), d: str(g.d) })),
    };
  });
  const debts = arr<Record<string, unknown>>(gc.twos).filter(isObj).map((d) => ({ subject: str(d.subj), grade: str(d.grade, '2'), date: str(d.date), text: str(d.topic) }));
  const student = {
    ...header,
    fullName: textKey(gc, /^(fio|fullname|name|student|фио)$/i) || header.fullName,
    group: textKey(gc, /^(group|grp|группа)$/i) || header.group,
    attendancePct: total > 0 ? pctOf(present, total) : undefined,
    gpa: kpiO.avg != null ? num(kpiO.avg) : undefined,
    twosCount: kpiO.twos != null ? num(kpiO.twos) : debts.length,
    gradesCount: kpiO.gradesCount != null ? num(kpiO.gradesCount) : undefined,
  };
  return { student, subjects, debts };
}

/** Главная точка входа: из того, что принёс card.js, получает CardData (или null, если данных нет). */
export function parseCardRaw(raw: CardRaw, code: string): CardData | null {
  const tabs = raw.tabs?.length ? raw.tabs : raw.lines ? [{ t: 'Оценки', lines: raw.lines }] : [];
  const gradesTab = tabs.find((t) => /оценк/i.test(t.t)) ?? tabs[0];
  const monthTab = tabs.find((t) => t !== gradesTab);
  const dom = gradesTab ? parseGradesTab(gradesTab) : null;
  const month = monthTab ? parseMonthTab(monthTab) : null;

  // 1. Данные, которые платформа сама отдала странице: основной источник.
  for (const c of raw.captured ?? []) {
    const gc = findGetCard(c.r);
    if (gc) {
      const mapped = fromGetCard(gc, (dom?.student as Record<string, unknown>) ?? {});
      const dec = isObj(gc.december) ? gc.december : isObj(gc.dec) ? gc.dec : isObj(gc.month) ? gc.month : null;
      mapped.december = month && (arr(month.groups).length || !dec) ? month : dec ?? month ?? undefined;
      const n = normalizeCard(mapped, code);
      if (n) return n;
    }
  }
  for (const c of raw.captured ?? []) {
    const shape = findCardShape(c.r);
    const n = shape ? normalizeCard(shape, code) : null;
    if (n) return n;
  }

  // 2. Запасной путь: содержимое страниц по вкладкам.
  if (!dom) return null;
  const parsed: Record<string, unknown> = { ...dom };
  if (month) parsed.december = month;
  const st = parsed.student as Record<string, unknown>;
  const hasAny = Object.keys(st).length > 0 || arr(parsed.subjects).length > 0 || arr(parsed.debts).length > 0;
  return hasAny ? normalizeCard(parsed, code) : null;
}

/* ---------------- Пересчёт на лету: свежесть, дедлайн, предметы портала ---------------- */

const RU_MONTHS: Record<string, number> = { января: 0, февраля: 1, марта: 2, апреля: 3, мая: 4, июня: 5, июля: 6, августа: 7, сентября: 8, октября: 9, ноября: 10, декабря: 11 };
const plural = (n: number, a: string, b: string, c: string) => {
  const m = Math.abs(n) % 100;
  const d = m % 10;
  return m > 10 && m < 20 ? c : d === 1 ? a : d >= 2 && d <= 4 ? b : c;
};

/** «До 13 декабря — 13 дней» приходит с сервера готовым текстом и устаревает. Дату берём из текста, дни считаем от сегодня. */
export function freshCountdown(text: string, now = new Date()): string {
  const m = /^до\s+(\d{1,2})\s+([а-яё]+)\s*[—–-]\s*.+$/i.exec(text.trim());
  const mon = m ? RU_MONTHS[m[2].toLowerCase()] : undefined;
  if (!m || mon === undefined) return text;
  // Считаем календарные дни (от полуночи до полуночи): 7 декабря → 13 декабря = 6 дней, независимо от времени суток.
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(now.getFullYear(), mon, Number(m[1]));
  if (target.getTime() - today.getTime() < -200 * 864e5) target.setFullYear(target.getFullYear() + 1);
  const days = Math.round((target.getTime() - today.getTime()) / 864e5);
  const head = `До ${m[1]} ${m[2].toLowerCase()}`;
  if (days < 0) return `${head} — срок прошёл`;
  if (days === 0) return `${head} — сегодня`;
  return `${head} — ${days} ${plural(days, 'день', 'дня', 'дней')}`;
}

/** Когда журнал обновлялся, мс: «Данные журнала на 07.12.2026, 13:07 МСК». */
export function journalMs(line: string): number | null {
  const m = /(\d{1,2})\.(\d{1,2})\.(\d{4}),?\s*(\d{1,2}):(\d{2})/.exec(line);
  return m ? Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]) - 3, Number(m[5])) : null;
}

const STALE_MS = 24 * 3600e3;

/**
 * Данные для показа: дедлайн пересчитан от сегодняшней даты, под данными пометка «устарели», если журнал старше суток,
 * и пометка о неудачном обновлении. Хранимые данные не меняются.
 */
export function withFreshness(data: CardData, opts: { at: number; notice?: string; now?: Date }): CardData {
  const now = opts.now ?? new Date();
  const j = journalMs(data.student.journalTimestamp);
  const ref = j ?? opts.at;
  const parts = [data.student.journalTimestamp || `Данные получены ${new Date(opts.at).toLocaleString('ru-RU')}`];
  if (now.getTime() - ref > STALE_MS) parts.push('данные устарели: откройте «Ввести другой код» и войдите заново');
  if (opts.notice) parts.push(opts.notice);
  return {
    ...data,
    student: { ...data.student, journalTimestamp: parts.join(' · ') },
    december: { ...data.december, countdown: data.december.countdown ? freshCountdown(data.december.countdown, now) : '' },
  };
}

/** Список дисциплин берём у портала: чего нет в старом журнале, добавляем с пустыми оценками, а не теряем. */
export function mergePortalSubjects(data: CardData, portalNames: string[]): CardData {
  if (!portalNames.length) return data;
  const key = (x: string) => x.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
  const have = new Map(data.subjects.map((s) => [key(s.name), s]));
  const ordered: CardSubject[] = [];
  const seen = new Set<string>();
  for (const name of portalNames) {
    const k = key(name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    ordered.push(have.get(k) ?? { name, twos: 0, avg: '—', avgTone: 'neutral', attended: 0, total: 0, pct: 100, grades: [] });
  }
  for (const s of data.subjects) if (!seen.has(key(s.name))) ordered.push(s);
  return { ...data, subjects: ordered };
}

