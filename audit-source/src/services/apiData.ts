import type { Discipline, StudyProgram, Task } from '../types';
import { addDays, toISODate } from '../lib/date';
import { plural, type Section } from './report';

/**
 * Данные, которые android-plugin/api.js забрал прямо из API портала (app-api.rameevcollege.ru).
 * Ответы портала обёрнуты в {"statusCode":200,"response":{…}}; здесь они разворачиваются и превращаются в данные приложения.
 */
export interface RawApi {
  state: string;
  ms: number;
  /** Какие разделы прочитались, и почему не прочитались остальные (AUTH, HTTP 500, TIMEOUT, NET, JSON). */
  ok: Record<string, boolean>;
  err: Record<string, string>;
  trace: string[];
  profile?: { firstName: string; lastName: string; middleName: string };
  group?: { id: string; name: string; profession: string; semesterId: string; courseId: string };
  diary?: unknown;
  debts?: unknown;
  programs?: unknown;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export const unwrap = (j: unknown): unknown => (isObj(j) && 'response' in j ? j.response : j);

/** Часовой пояс портала (Казань): сроки сдачи заданы «до конца дня» по нему, а не по часовому поясу телефона. */
const MSK_MS = 3 * 3_600_000;
const mskDate = (ms: number) => new Date(ms + MSK_MS).toISOString().slice(0, 10);

export interface ApiResult<T> {
  value: T;
  section: Section;
}

/** programsProgress из дашборда выбранной группы. Пустой ответ и сбой различаются. */
export function parsePrograms(api?: RawApi): StudyProgram[] | undefined {
  if (!api?.ok.dashboard || !Array.isArray(api.programs)) return undefined;
  const count = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
  const programs = new Map<string, StudyProgram>();
  for (const raw of api.programs) {
    if (!isObj(raw) || !isObj(raw.program)) continue;
    const id = str(raw.program.id);
    const subject = str(raw.program.name);
    if (!id || !subject) continue;
    const lesson = isObj(raw.currentLesson) ? raw.currentLesson : {};
    const percent = count(raw.percent);
    programs.set(id, { id, subject, lesson: str(lesson.name),
      description: str(lesson.description) || str(raw.program.description),
      percent: percent === undefined ? undefined : Math.min(percent, 100),
      completed: count(raw.lessonsDone), total: count(raw.lessonsTotal), resume: raw.isResume === true });
  }
  if (api.programs.length && !programs.size) return undefined;
  return [...programs.values()];
}

/* ---------- Профиль ---------- */

export function parseProfileApi(api?: RawApi): { fullName?: string; initials?: string; group?: string } {
  const p = api?.profile;
  const fullName = p ? [p.lastName, p.firstName].map((x) => x.trim()).filter(Boolean).join(' ') : '';
  const initials = p ? `${p.lastName.trim()[0] ?? ''}${p.firstName.trim()[0] ?? ''}`.toUpperCase() : '';
  const g = api?.group;
  const group = g?.name ? [g.profession.split('|')[0].trim(), `гр. ${g.name}`].filter(Boolean).join(', ') : '';
  return { fullName: fullName || undefined, initials: initials.length === 2 ? initials : undefined, group: group || undefined };
}

/* ---------- Долги ---------- */

/** Портал мог сам написать, что работа уже отправлена; если подсказки нет, статус узнаём со страницы задания. */
function sentHint(it: Obj): boolean | undefined {
  for (const k of ['submitted', 'isSubmitted', 'sent', 'isSent', 'hasAttempt', 'hasAnswer', 'onReview']) if (typeof it[k] === 'boolean') return it[k] as boolean;
  for (const k of ['attempts', 'answers', 'submissions']) if (Array.isArray(it[k])) return (it[k] as unknown[]).length > 0 ? true : undefined;
  const st = str(it.status) || str(it.state);
  if (/^(sent|submitted|on_?review|review|checking|pending|waiting)/i.test(st)) return true;
  return undefined;
}

export function lessonUrl(programId: string, lessonId: string): string {
  return `https://app.rameevcollege.ru/study/spo/program/${programId}/lesson/${lessonId}`;
}

export function parseDebtsApi(api: RawApi | undefined, now = new Date()): ApiResult<Task[]> | null {
  if (!api?.ok?.debts) return null;
  const resp = unwrap(api.debts);
  const items = isObj(resp) ? resp.items : undefined;
  if (!Array.isArray(items)) return null;

  const tasks: Task[] = [];
  const seen = new Set<string>();
  items.forEach((raw, idx) => {
    if (!isObj(raw)) return;
    const program = isObj(raw.program) ? raw.program : {};
    const mod = isObj(raw.module) ? raw.module : {};
    const id = str(raw.id) || `debt-${idx}`;
    if (seen.has(id)) return;
    seen.add(id);
    const dueMs = Date.parse(str(raw.dueAt));
    const left = typeof raw.daysLeft === 'number' ? raw.daysLeft : null;
    const dueISO = Number.isFinite(dueMs) ? mskDate(dueMs) : toISODate(addDays(now, left ?? 0));
    // id долга: «урок:задание». По уроку открывается страница, где задание выполняется и сдаётся.
    const lessonId = id.split(':')[0];
    const programId = str(program.id);
    tasks.push({
      id,
      discipline: str(program.name) || str(program.subject),
      title: str(raw.title) || 'Задание',
      description: str(mod.name),
      dueISO,
      url: programId && /^[0-9a-f-]{8,}$/i.test(lessonId) ? lessonUrl(programId, lessonId) : undefined,
      kind: str(raw.type) || undefined,
      sent: sentHint(raw),
    });
  });

  const today = toISODate(now);
  const overdue = tasks.filter((t) => t.dueISO < today).length;
  const noDiscipline = tasks.filter((t) => !t.discipline).length;
  const notes: string[] = [];
  if (noDiscipline) notes.push(`у ${noDiscipline} из ${tasks.length} в ответе портала нет названия дисциплины`);
  return {
    value: tasks,
    section: { id: 'debts', title: 'Долги', status: notes.length ? 'warn' : 'ok', summary: tasks.length ? `${plural(tasks.length, 'долг', 'долга', 'долгов')}${overdue ? `, просрочено ${overdue}` : ''} (чтение: API)` : 'долгов нет (чтение: API)', notes },
  };
}

/* ---------- Оценки ---------- */

const VALUE_KEYS = ['mark', 'value', 'grade', 'score', 'rating', 'result', 'points', 'ball'];
const DATE_KEYS = ['gradedAt', 'markDate', 'date', 'dateTime', 'createdAt', 'day', 'at'];

const asMark = (v: unknown): number | 'abs' | undefined => {
  if (typeof v === 'number') return v >= 2 && v <= 5 && Number.isInteger(v) ? v : undefined;
  if (typeof v === 'string') {
    const t = v.trim();
    if (/^[2-5]$/.test(t)) return Number(t);
    if (/^н$/i.test(t)) return 'abs';
  }
  return undefined;
};

function markOf(x: unknown): { v: number | 'abs'; label: string } | undefined {
  const direct = asMark(x);
  if (direct !== undefined) return { v: direct, label: '' };
  if (!isObj(x)) return undefined;
  for (const k of VALUE_KEYS) {
    const raw = x[k];
    const nested = isObj(raw) ? markOf(raw) : undefined;
    const v = nested?.v ?? asMark(raw); // оценка бывает вложена: result.value
    if (v === undefined) continue;
    let label = '';
    for (const dk of DATE_KEYS) {
      const date = str(x[dk]);
      if (/^\d{2}\.\d{2}(?:\.\d{4})?$/.test(date) || /^\d{4}-\d{2}-\d{2}$/.test(date)) {
        label = date;
        break;
      }
      if (/^\d{4}-\d{2}-\d{2}T/.test(date) && Number.isFinite(Date.parse(date))) {
        label = mskDate(Date.parse(date));
        break;
      }
    }
    return { v, label: label || nested?.label || '' };
  }
  return undefined;
}

/**
 * Оценки внутри дисциплины. Точная вёрстка JSON заранее неизвестна, поэтому ищем массив, в котором больше всего оценок 2–5
 * (числом, строкой или в полях mark/value/grade/score…). «Н» считается пропуском.
 */
export function collectMarks(d: Obj): { grades: number[]; labels: string[]; absent: number } {
  let best: unknown[] = [];
  let bestN = 0;
  const walk = (node: unknown, depth: number) => {
    if (depth > 4 || node == null) return;
    if (Array.isArray(node)) {
      const n = node.reduce<number>((c, x) => c + (typeof markOf(x)?.v === 'number' ? 1 : 0), 0);
      if (n > bestN) {
        best = node;
        bestN = n;
      }
      node.forEach((x) => isObj(x) && walk(x, depth + 1));
    } else if (isObj(node)) {
      Object.values(node).forEach((x) => (Array.isArray(x) || isObj(x)) && walk(x, depth + 1));
    }
  };
  if (Array.isArray(d.grades)) best = d.grades;
  else walk(d, 0);
  const grades: number[] = [];
  const labels: string[] = [];
  let absent = 0;
  for (const x of best) {
    const m = markOf(x);
    if (!m) continue;
    if (m.v === 'abs') absent++;
    else {
      grades.push(m.v);
      labels.push(m.label);
    }
  }
  return { grades, labels: labels.some(Boolean) ? labels : [], absent };
}

const teacherName = (t: unknown): string => {
  if (typeof t === 'string') return t.trim();
  if (!isObj(t)) return '';
  return str(t.fullName) || str(t.name) || [t.lastName, t.firstName, t.middleName].map(str).filter(Boolean).join(' ');
};

const toAvg = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v.replace(',', '.')) : NaN;
  return Number.isFinite(n) && n >= 2 && n <= 5 ? n : undefined;
};

/** Структура объекта без значений: ключи и типы. Для «Диагностики», если оценки в ответе лежат не там, где ищем. */
export function shapeOf(v: unknown, depth = 0): string {
  if (Array.isArray(v)) return `[${v.length ? shapeOf(v[0], depth + 1) : ''}]×${v.length}`;
  if (isObj(v)) return depth > 3 ? '{…}' : `{${Object.entries(v).map(([k, x]) => `${k}:${shapeOf(x, depth + 1)}`).join(', ')}}`;
  return v === null ? 'null' : typeof v;
}

export function parseDiaryApi(api: RawApi | undefined): ApiResult<Discipline[]> | null {
  if (!api?.ok?.diary) return null;
  const resp = unwrap(api.diary);
  const courses = isObj(resp) ? resp.courses : undefined;
  if (!Array.isArray(courses)) return null;

  const sems = courses.flatMap((c) => (isObj(c) && Array.isArray(c.semesters) ? (c.semesters as unknown[]).filter(isObj) : []));
  const sem = sems.find((s) => s.id === api.group?.semesterId) ?? sems.find((s) => s.isOpen === true) ?? sems[sems.length - 1];
  const list = sem && Array.isArray(sem.disciplines) ? (sem.disciplines as unknown[]).filter(isObj) : [];

  const disciplines: Discipline[] = [];
  let sample = '';
  list.forEach((d, i) => {
    const subject = str(d.name) || str(d.subject);
    if (!subject) return;
    const { grades, labels, absent } = collectMarks(d);
    const portalAvg = toAvg(d.average);
    if (!sample && portalAvg !== undefined && !grades.length) sample = shapeOf(d);
    disciplines.push({ id: str(d.programId) || `disc-${i}`, subject, teacher: teacherName(d.teacher), grades, portalAvg, labels: labels.length ? labels : undefined, absent: absent || undefined });
  });

  const total = disciplines.reduce((n, d) => n + d.grades.length, 0);
  const notes: string[] = [];
  if (sample) notes.push(`у дисциплин есть средний балл, но оценки в ответе не найдены. Структура: ${sample.slice(0, 700)}`);
  return {
    value: disciplines,
    section: {
      id: 'grades',
      title: 'Оценки',
      status: notes.length ? 'warn' : 'ok',
      summary: `${plural(disciplines.length, 'дисциплина', 'дисциплины', 'дисциплин')}, ${total ? plural(total, 'оценка', 'оценки', 'оценок') : 'оценок пока нет'} (чтение: API)`,
      notes,
    },
  };
}
