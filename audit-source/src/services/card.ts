import { Capacitor, registerPlugin } from '@capacitor/core';
import { CARD_URL } from '../config';
import { KEYS, store } from '../lib/storage';
import { normalizeCard, parseCardRaw, type CardData, type CardRaw } from './cardData';

/** Версия формата сохранённой карточки и версия разбора. Сменили разбор: старые данные перечитываются при следующем открытии. */
export const CARD_STORE_V = 2;
export const CARD_PARSER_V = 2;

export interface CardStored {
  code: string;
  data: CardData;
  /** Когда данные получены, мс. */
  at: number;
  /** Версия формата хранения и версия разбора, которым данные получены. */
  v?: number;
  pv?: number;
}

/** Строка журнала запросов карточки для «Диагностики»: рядом с запросами портала. Кода здесь нет. */
export interface CardLogEntry {
  at: number;
  /** Что делали: вход, фоновое обновление. */
  kind: 'вход' | 'обновление';
  /** Адрес без параметров и без кода. */
  url: string;
  ms: number;
  ok: boolean;
  /** Код причины: CODE, TIMEOUT, NET, UNSUPPORTED, PARSE, WEB. */
  reason?: string;
  /** Фазы чтения со страницы платформы (find/wait/settle). */
  phases?: string;
}

interface CardPortalPlugin {
  /**
   * Открывает платформу в скрытом браузере, вводит код, дожидается страницы «Оценки», открывает «Мой месяц»
   * и отдаёт то, что на них показано, и ответы google.script.run. Ответ: ok, payload (JSON-строка CardRaw) или code ошибки.
   */
  fetchCard(opts: { code: string; url: string }): Promise<{ ok: boolean; code?: string; payload?: string; diag?: string }>;
}
const CardPortal = registerPlugin<CardPortalPlugin>('CardPortal');
const native = Capacitor.isNativePlatform();

export class CardError extends Error {
  constructor(
    message: string,
    public kind: 'code' | 'net' | 'parse' | 'unsupported' | 'web',
  ) {
    super(message);
  }
}

const LOG_MAX = 20;
const REPORT_MAX = 14000;

export const loadCardLog = (): CardLogEntry[] => store.get<CardLogEntry[]>(KEYS.cardLog, []);
export function logCard(e: CardLogEntry): void {
  store.set(KEYS.cardLog, [e, ...loadCardLog()].slice(0, LOG_MAX));
}

/** Сохранённая карточка. Данные старого формата (до версии 2) не теряются: читаются как есть и обновляются при открытии. */
export function loadStoredCard(): CardStored | null {
  const c = store.get<CardStored | null>(KEYS.card, null);
  if (!c || !c.code || !c.data?.student) return null;
  return c;
}
export const saveStoredCard = (c: CardStored): void => store.set(KEYS.card, c);
export const clearStoredCard = (): void => store.remove(KEYS.card);
/** Данные получены разбором старее текущего: перечитать при открытии независимо от возраста. */
export const needsReparse = (c: CardStored): boolean => c.v !== CARD_STORE_V || c.pv !== CARD_PARSER_V;

/** Код вида ###-###: шесть букв или цифр, как в окне ввода. */
export const isValidCode = (c: string): boolean => /^[a-zа-я0-9]{3}-[a-zа-я0-9]{3}$/i.test(c.trim());

const NATIVE_ERRORS: Record<string, [string, CardError['kind']]> = {
  CODE: ['Платформа не приняла код. Проверьте его и попробуйте снова.', 'code'],
  TIMEOUT: ['Платформа отвечает слишком долго. Попробуйте ещё раз.', 'net'],
  NET: ['Нет связи с платформой. Проверьте интернет.', 'net'],
  UNSUPPORTED: ['Эта версия Android System WebView слишком старая. Обновите её в Google Play.', 'unsupported'],
  NOFORM: ['На платформе не нашлось поля для кода.', 'parse'],
};

/** Отчёт о последнем чтении платформы: что на ней написано и что из этого понято. Код в отчёте закрыт. */
function cardReport(raw: CardRaw, data: CardData | null, diag?: string): string {
  const out: string[] = [
    `Прочитано: ${new Date().toLocaleString('ru-RU')}`,
    `Распознано: ${data ? `предметов ${data.subjects.length}, двоек ${data.debts.length}, оценок ${data.gradeDistribution.reduce((a, g) => a + g.count, 0)}, посещаемость ${data.student.attendancePct}%, занятий в месяце ${data.december.groups.reduce((a, g) => a + g.items.length, 0)}` : 'ничего'}`,
  ];
  if (diag) out.push('', '== Ход чтения ==', diag);
  (raw.captured ?? []).slice(0, 6).forEach((c) => {
    const body = c.r && typeof c.r === 'object' ? c.r : {};
    out.push('', `== Ответ ${c.k} ${c.n ?? ''}: ключи ${Object.keys(body as object).join(', ') || '—'} ==`, JSON.stringify(c.r).slice(0, 3500));
  });
  (raw.tabs ?? []).forEach((t) => {
    out.push('', `== Вкладка «${t.t}»: строки ==`, ...t.lines.slice(0, 140));
  });
  return out.join('\n').replace(/\b[a-zа-я0-9]{3}-[a-zа-я0-9]{3}\b/gi, '###-###').slice(0, REPORT_MAX);
}

/** Скрытый браузер: вводит код на странице платформы и забирает данные. */
async function readPlatform(code: string, onStatus: (t: string) => void): Promise<{ data: CardData; phases: string }> {
  onStatus('Открываем платформу…');
  let res: Awaited<ReturnType<CardPortalPlugin['fetchCard']>>;
  try {
    res = await CardPortal.fetchCard({ code, url: CARD_URL });
  } catch {
    throw Object.assign(new CardError(NATIVE_ERRORS.NET[0], 'net'), { reason: 'NET' });
  }
  if (!res.ok) {
    store.set(KEYS.cardDiag, `Чтение платформы не удалось: ${res.code ?? 'ошибка'}\n${res.diag ?? ''}`.slice(0, REPORT_MAX));
    const [msg, kind] = NATIVE_ERRORS[res.code ?? ''] ?? ['Не удалось получить данные с платформы.', 'net'];
    throw Object.assign(new CardError(msg, kind), { reason: res.code ?? 'NET', phases: res.diag });
  }
  onStatus('Переносим данные…');
  let raw: CardRaw;
  try {
    raw = JSON.parse(res.payload ?? '{}') as CardRaw;
  } catch {
    throw Object.assign(new CardError('Платформа вернула непонятный ответ.', 'parse'), { reason: 'PARSE', phases: res.diag });
  }
  const data = parseCardRaw(raw, code);
  store.set(KEYS.cardDiag, cardReport(raw, data, res.diag));
  if (!data) throw Object.assign(new CardError('Платформа открылась, но данные на ней не распознаны. Подробности в «Диагностике» профиля.', 'parse'), { reason: 'PARSE', phases: res.diag });
  return { data, phases: res.diag ?? '' };
}

/** Демо-данные для демо-режима приложения: настоящий вход невозможен без кода платформы. */
function demoCard(code: string): CardData {
  return normalizeCard(
    {
      student: { fullName: 'Учебный Студент', group: 'Группа 00-00', journalTimestamp: 'Демо-данные: настоящий код подключается вне демо-режима.' },
      subjects: [
        { name: 'Русский язык', attended: 5, total: 5, grades: [{ v: '2', d: '08.10' }, { v: '4', d: '29.10' }, { v: '5', d: '05.11' }] },
        { name: 'Математика', attended: 8, total: 8, grades: [{ v: '5', d: '12.10' }, { v: '4', d: '02.11' }] },
        { name: 'История', attended: 4, total: 4, grades: [{ v: '3', d: '26.10' }] },
        { name: 'Информатика', attended: 17, total: 19, grades: [{ v: '5', d: '03.11' }, { v: '5', d: '17.11' }] },
      ],
    },
    code,
  ) as CardData;
}

/** Входит на платформу по коду и возвращает данные. Результат сохраняется на устройстве, каждая попытка пишется в журнал. */
export async function connectCard(code: string, opts: { demo: boolean; onStatus: (t: string) => void; kind?: CardLogEntry['kind'] }): Promise<CardStored> {
  const clean = code.trim().toLowerCase();
  if (!isValidCode(clean)) throw new CardError('Код состоит из шести символов: ###-###.', 'code');
  const started = Date.now();
  const kind = opts.kind ?? 'вход';
  const url = CARD_URL.replace(/\?.*$/, '');
  try {
    let data: CardData;
    let phases = '';
    if (opts.demo) {
      data = demoCard(clean);
    } else {
      if (!native) throw Object.assign(new CardError('Чтение платформы работает в установленном приложении. В браузере доступен демо-режим.', 'web'), { reason: 'WEB' });
      ({ data, phases } = await readPlatform(clean, opts.onStatus));
    }
    const saved: CardStored = { code: clean, data: { ...data, student: { ...data.student, code: clean } }, at: Date.now(), v: CARD_STORE_V, pv: CARD_PARSER_V };
    saveStoredCard(saved);
    logCard({ at: started, kind, url, ms: Date.now() - started, ok: true, phases: phases.split('\n').slice(-3).join(' | ') });
    return saved;
  } catch (e) {
    const x = e as CardError & { reason?: string; phases?: string };
    logCard({ at: started, kind, url, ms: Date.now() - started, ok: false, reason: x.reason ?? 'ERR', phases: (x.phases ?? '').split('\n').slice(-3).join(' | ') });
    throw e;
  }
}
