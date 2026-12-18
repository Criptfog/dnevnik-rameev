import { Capacitor } from '@capacitor/core';
import type { Outbox, Session, Task, TaskState } from '../types';
import { KEYS, store } from '../lib/storage';
import { Portal, type TaskPageState } from './native';

/**
 * Сдача долгов. Список долгов приходит из API портала, а есть ли отправленная работа и что написано в условии,
 * видно только на странице задания, поэтому приложение открывает её в скрытом окне с вашей сессией.
 */

export const OPEN_RECHECK_MS = 10 * 60_000; // не отправлено: проверяем чаще, вдруг уже сдали с компьютера
export const SENT_RECHECK_MS = 30 * 60_000; // отправлено: редко, но работу могут вернуть на доработку
/** Файл, который можно поставить в очередь без сети: хранится на устройстве, пока не уйдёт. */
export const MAX_QUEUED_BYTES = 1_500_000;
/** Предел для отправки сразу: файл передаётся странице портала как строка. */
export const MAX_FILE_BYTES = 3_000_000;

export type TaskStates = Record<string, TaskState>;

export const isSubmitted = (task: Task, state?: TaskState) => task.sent === true || /^(на проверке|отправлено на проверку|проверено|зачтено)$/i.test(task.status ?? '') || state?.state === 'sent';

export const loadStates = (): TaskStates => store.get<TaskStates>(KEYS.taskState, {});
export const saveStates = (s: TaskStates) => store.set(KEYS.taskState, s);
export const loadOutbox = (): Outbox[] => store.get<Outbox[]>(KEYS.outbox, []);
export const saveOutbox = (o: Outbox[]) => store.set(KEYS.outbox, o);

/** Какие долги пора проверить на странице задания. */
export function needsCheck(tasks: Task[], states: TaskStates, now = Date.now(), force = false): Task[] {
  return tasks.filter((t) => {
    if (!t.url) return false;
    const st = states[t.id];
    if (force || !st) return true;
    return now - st.at > (st.state === 'sent' ? SENT_RECHECK_MS : OPEN_RECHECK_MS);
  });
}

/** Прежние записи для долгов, которых в списке больше нет (оценены или закрыты), удаляем. */
export function pruneStates(states: TaskStates, tasks: Task[]): TaskStates {
  const ids = new Set(tasks.map((t) => t.id));
  const next: TaskStates = {};
  for (const [id, st] of Object.entries(states)) if (ids.has(id)) next[id] = st;
  return Object.keys(next).length === Object.keys(states).length ? states : next;
}

/** Читает страницы заданий. Долги, по которым не удалось ничего прочитать, сохраняют прежнее состояние. */
export async function checkStates(tasks: Task[], prev: TaskStates, session: Session): Promise<TaskStates> {
  const next = { ...prev };
  const now = Date.now();
  if (session.demo) {
    for (const t of tasks) next[t.id] = prev[t.id] ?? { state: 'open', at: now, instruction: 'Сдача: текстовый файл .docx или .txt. Имя файла: Фамилия_Задание.docx. Скриншоты, фотографии не принимаются.' };
    return next;
  }
  // Портал в ответе долгов мог сам сообщить, что работа отправлена: страницу открывать не нужно.
  const todo: Task[] = [];
  for (const t of tasks) {
    if (t.sent && prev[t.id]?.state !== 'open') next[t.id] = { ...prev[t.id], state: 'sent', at: now };
    else todo.push(t);
  }
  const byUrl = new Map(todo.filter((t) => t.url).map((t) => [t.url!, t]));
  if (!byUrl.size || !Capacitor.isNativePlatform()) return next;
  const res = await Portal.taskStates({ urls: [...byUrl.keys()] });
  for (const it of res.items as TaskPageState[]) {
    const t = byUrl.get(it.url);
    if (!t || !it.ok) continue;
    next[t.id] = {
      state: it.state ?? 'unknown',
      instruction: it.instruction || prev[t.id]?.instruction,
      file: it.file || undefined,
      size: it.size || undefined,
      at: now,
    };
  }
  return next;
}

export interface Attachment {
  name: string;
  mime: string;
  /** base64 без префикса data: */
  data: string;
  bytes: number;
}

export function readFile(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('Не удалось прочитать файл'));
    r.onload = () => {
      const url = String(r.result);
      resolve({ name: file.name, mime: file.type, data: url.slice(url.indexOf(',') + 1), bytes: file.size });
    };
    r.readAsDataURL(file);
  });
}

export type SendResult = { ok: true } | { ok: false; code: string };

/** Отправляет ответ на задание через страницу портала. */
export async function sendAnswer(session: Session, o: { url: string; comment: string; file?: Attachment }): Promise<SendResult> {
  if (session.demo) {
    await new Promise((r) => setTimeout(r, 900));
    return { ok: true };
  }
  try {
    await Portal.submitTask({ url: o.url, comment: o.comment, fileName: o.file?.name, mime: o.file?.mime, data: o.file?.data });
    return { ok: true };
  } catch (e) {
    return { ok: false, code: (e as { code?: string }).code ?? 'FAILED' };
  }
}

export const SEND_ERRORS: Record<string, string> = {
  AUTH: 'Сессия истекла. Войдите снова в профиле.',
  NET: 'Нет связи с порталом. Попробуйте позже.',
  TIMEOUT: 'Портал не подтвердил отправку. Проверьте статус позже.',
  NOFORM: 'Не нашёл форму ответа. Откройте задание на портале.',
  NOFILE: 'Не удалось прикрепить файл. Откройте задание на портале.',
  TOOBIG: 'Файл слишком большой. Отправьте его через портал.',
  FAILED: 'Не получилось отправить. Откройте задание на портале.',
};

/** Ошибки, при которых повторять отправку без участия человека бессмысленно. */
export const isTemporary = (code: string) => code === 'NET' || code === 'TIMEOUT';

/** «Имя файла: Фамилия_Толстой.docx» в условии → «Учебный_Толстой.docx». */
export function suggestFileName(instruction: string | undefined, lastName: string): string | undefined {
  const m = instruction?.match(/Имя файла:\s*([^\s,;]+?)\.?(?:\s|$)/i);
  const raw = m?.[1]?.replace(/[.,;]+$/, '');
  if (!raw || !/\.[a-z0-9]{2,5}$/i.test(raw)) return undefined;
  return lastName ? raw.replace(/^Фамилия/i, lastName) : raw;
}

export const formatBytes = (n: number) => (n < 1024 ? `${n} Б` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1).replace('.', ',')} КБ` : `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`);
