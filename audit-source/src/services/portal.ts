import { Capacitor } from '@capacitor/core';
import type { PortalData, Session, SyncFault } from '../types';
import { KEYS, store } from '../lib/storage';
import { PortalError } from './portalError';
import { Portal, errCode, type RawPage, type RawPages } from './native';
import { takeBackground } from './background';
import { parseDebtsDetailed, parseDiaryDetailed, parseProfileHead } from './parse';
import { parseDebtsApi, parseDiaryApi, parseProfileApi, parsePrograms, shapeOf, unwrap } from './apiData';
import { plural, type Section } from './report';
import { SCHEDULE_PARSER_V, mergeSchedule, parseScheduleDetailed, reportText } from './schedule';

export { PortalError } from './portalError';
export type { PortalErrorKind } from './portalError';
export const PORTAL_HOST = 'app.rameevcollege.ru';

/**
 * Как приложение связывается с порталом.
 *
 * У портала нет публичного API (это одностраничный сайт), поэтому по умолчанию приложение действует как браузер:
 * входит на сайт в скрытом окне и читает уже отрисованные страницы (нативный плагин Portal, android-plugin/).
 * Если через F12 → Network найдутся настоящие JSON-адреса, их можно задать VITE_PORTAL_*_PATH — тогда
 * используется прямой API (portalApi.ts).
 */
const native = Capacitor.isNativePlatform();

const sessionFor = (login: string): Session => ({
  login,
  fullName: login || 'Студент',
  initials: (login || 'СТ').slice(0, 2).toUpperCase(),
  group: '—',
  token: '',
  demo: false,
});

export async function portalLogin(loginRaw: string, password: string): Promise<Session> {
  const login = loginRaw.trim();
  if (!login || !password) throw new PortalError('credentials', 'Введите логин и пароль.');
  if (!native) throw new PortalError('format', 'Вход на портал работает в установленном приложении. В браузере доступен демо-режим.');

  try {
    await Portal.signIn({ login, password });
  } catch (e) {
    switch (errCode(e)) {
      case 'CREDENTIALS':
        throw new PortalError('credentials', 'Портал не принял логин или пароль. Если они верные — возможно, нужна проверка на сайте: войдите через страницу портала.');
      case 'NOFORM':
        throw new PortalError('manual', 'Не удалось найти форму входа на портале. Войдите через страницу портала.');
      default:
        throw new PortalError('network', 'Нет связи с порталом. Проверьте интернет и попробуйте снова.');
    }
  }
  return sessionFor(login);
}

/** Запасной вход: страница портала на весь экран, человек входит сам (капча, нестандартная форма). */
export async function portalLoginInBrowser(): Promise<Session> {
  if (!native) throw new PortalError('format', 'Доступно только в установленном приложении.');
  try {
    await Portal.openLogin();
  } catch (e) {
    throw errCode(e) === 'CANCEL' ? new PortalError('cancelled', '') : new PortalError('network', 'Не удалось открыть портал. Проверьте интернет.');
  }
  return sessionFor('');
}

export async function portalSignOut(): Promise<void> {
  if (native) await Portal.signOut().catch(() => {});
}

export interface SyncResult {
  status: 'ok' | 'partial' | 'failed' | 'unauthorized';
  data: PortalData;
  message?: string;
  /** Что удалось прочитать о студенте (из API, иначе из шапки портала): имя, группа, инициалы. */
  profile?: { fullName?: string; group?: string; initials?: string };
  /** Причина сбоя: от неё зависит текст плашки («нет сети» и «портал не ответил» — разные вещи). */
  fault?: SyncFault;
  /** Итог по каждому разделу (расписание, оценки, долги). */
  sections?: Section[];
}

/** Что сохраняется в «Диагностике». */
export interface Diag {
  at: string;
  sections: Section[];
  report: string;
  dump: string;
  schedule: string;
  grades: string;
  debts: string;
  net: string;
  /** Структура данных страниц и окна урока: ключи и типы, без токенов. */
  shape: string;
}

/** Код ошибки плагина → причина для плашки. */
function faultOf(code: string): SyncFault {
  switch (code) {
    case 'NET':
      return 'net';
    case 'TIMEOUT':
      return 'timeout';
    case 'HTTP':
      return 'site';
    case 'SCRIPT':
      return 'script';
    default:
      return 'net';
  }
}

const FAULT_TEXT: Record<SyncFault, string> = {
  net: 'Нет связи с порталом',
  timeout: 'Портал отвечает слишком долго',
  site: 'Портал временно недоступен',
  parse: 'Портал открылся, но данные не прочитались',
  script: 'Страница портала открылась, но не прочиталась',
};

const sample = (p?: RawPage) => (p?.x ?? '').slice(0, 3000);

/** Журнал запросов самого портала для «Диагностики»: по нему видно настоящие адреса API. */
function netLog(pages: RawPages): string {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const [name, p] of Object.entries(pages) as [string, RawPage | undefined][]) {
    for (const e of p?.net ?? []) {
      const key = `${e.m} ${e.u}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`[${name}] ${e.m} ${e.s} ${e.u}${e.b ? `\n    ${e.b.replace(/\s+/g, ' ')}` : ''}`);
    }
    for (const u of p?.res ?? []) {
      if (seen.has(`GET ${u}`) || [...seen].some((k) => k.endsWith(` ${u}`))) continue;
      seen.add(`GET ${u}`);
      lines.push(`[${name}] ${u}`);
    }
  }
  // Токены и подписи в адресах запросов в отчёт не попадают.
  return maskSecrets(lines.join('\n')).slice(0, 14000);
}

/** Скрывает значения токенов, ключей и подписей в адресах и JSON. */
function maskSecrets(text: string): string {
  return text
    .replace(/([?&;](?:access_token|refresh_token|token|key|apikey|api_key|sig|signature|auth|session|sid|jwt)=)[^&\s"']+/gi, '$1[скрыто]')
    .replace(/("(?:access_?token|refresh_?token|token|password|passwd|secret|authorization|jwt)"\s*:\s*")[^"]+/gi, '$1[скрыто]')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[скрыто]');
}

/**
 * Превращает сырые страницы портала в данные приложения. Общий путь для обычного обновления и для данных,
 * собранных в фоне. То, что не удалось разобрать, остаётся из кеша — данные не теряются.
 */
export function applyPages(pages: RawPages, current: PortalData, at = new Date()): SyncResult {
  const next: PortalData = { ...current };
  const programs = parsePrograms(pages.api);
  if (programs) {
    next.programs = programs;
    next.programsUpdatedISO = at.toISOString();
  }
  const failed: string[] = [];
  const sections: Section[] = [];
  const missing = new Map((pages._err ?? []).map((e) => [e.page, e.code]));

  const schedule = parseScheduleDetailed(pages.schedule, at);
  if (schedule) {
    next.schedule = mergeSchedule(current.schedule, schedule.lessons, schedule.covered, current.schedVer, at);
    next.schedVer = SCHEDULE_PARSER_V;
    const r = schedule.report;
    const detailed = next.schedule.filter((l) => l.src === 'detail').length;
    sections.push({
      id: 'schedule',
      title: 'Расписание',
      status: r.warnings.length ? 'warn' : 'ok',
      summary: `${plural(r.lessons, 'запись', 'записи', 'записей')}, пар ${r.pairs}; пар с подробностями из окон уроков: ${detailed}`,
      notes: r.warnings,
    });
  } else {
    failed.push('расписание');
    sections.push({ id: 'schedule', title: 'Расписание', status: 'fail', summary: missing.has('schedule') ? 'страница не открылась' : 'ни один источник не дал достоверных пар', notes: ['Прежние данные сохранены.'] });
  }

  // Оценки и долги: сначала API портала, если он не ответил — вёрстка страницы.
  const apiDiary = parseDiaryApi(pages.api);
  const diary = apiDiary ? { disciplines: apiDiary.value, section: apiDiary.section } : parseDiaryDetailed(pages.grades);
  // Защита от «пустого» чтения: если оценок вдруг стало вдвое меньше, чем было, это скорее сбой вёрстки, чем настоящее изменение.
  if (diary && current.diary.length >= 4 && diary.disciplines.length * 2 < current.diary.length && !/нет\s+оценок/i.test(pages.grades?.x ?? '')) {
    diary.section.status = 'warn';
    diary.section.notes.unshift(`прочитано ${diary.disciplines.length} дисциплин вместо ${current.diary.length}: прежний список оставлен`);
    sections.push(diary.section);
  } else if (diary) {
    next.diary = diary.disciplines;
    sections.push(diary.section);
  } else {
    failed.push('оценки');
    sections.push({ id: 'grades', title: 'Оценки', status: 'fail', summary: missing.has('grades') ? 'страница не открылась' : pages.grades ? 'таблица оценок не найдена' : 'портал не ответил', notes: [...(pages.api?.err?.diary ? [`API: ${pages.api.err.diary}`] : []), 'Прежние данные сохранены.'] });
  }

  const apiDebts = parseDebtsApi(pages.api, at);
  const debts = apiDebts ? { tasks: apiDebts.value, section: apiDebts.section } : parseDebtsDetailed(pages.debts, pages.programs, at);
  if (debts) {
    next.tasks = debts.tasks;
    sections.push(debts.section);
  } else {
    failed.push('долги');
    sections.push({ id: 'debts', title: 'Долги', status: 'fail', summary: missing.has('debts') ? 'страница не открылась' : pages.debts ? 'карточки долгов не найдены' : 'портал не ответил', notes: [...(pages.api?.err?.debts ? [`API: ${pages.api.err.debts}`] : []), 'Прежние данные сохранены.'] });
  }

  // Что именно увидело приложение — для раздела «Диагностика» в профиле, если какая-то вкладка разобралась не так.
  const report = schedule ? reportText(schedule.report) : 'Расписание не разобрано: ни один источник не дал достоверных пар. Прежние данные сохранены.';
  const sd = pages.schedule?.sd;
  const dump = sd ? JSON.stringify({ ...sd, cards: sd.cards.slice(0, 40) }).slice(0, 24000) : '';
  const dr = pages.schedule?.drill;
  const api = pages.api;
  const firstOf = (j: unknown, pick: (r: Record<string, unknown>) => unknown) => {
    const r = unwrap(j);
    return r && typeof r === 'object' ? pick(r as Record<string, unknown>) : undefined;
  };
  const firstDiscipline = (r: Record<string, unknown>) => {
    const sems = (Array.isArray(r.courses) ? r.courses : []).flatMap((c: { semesters?: unknown[] }) => c?.semesters ?? []) as { disciplines?: unknown[] }[];
    return sems.flatMap((x) => x?.disciplines ?? [])[0];
  };
  const apiLines = api
    ? [
        `API: ${Object.keys(api.ok).join(', ') || 'ничего не прочитано'} за ${Math.round((api.ms || 0) / 100) / 10} с${Object.keys(api.err).length ? `; ошибки: ${Object.entries(api.err).map(([k, v]) => `${k}=${v}`).join(', ')}` : ''}`,
        ...(api.trace ?? []).map((l) => `  ${l}`),
        ...(api.debts ? [`Структура долга: ${shapeOf(firstOf(api.debts, (r) => (Array.isArray(r.items) ? r.items[0] : undefined)))}`] : []),
        ...(api.diary ? [`Структура дисциплины: ${shapeOf(firstOf(api.diary, firstDiscipline))}`] : []),
      ]
    : ['API: не запускалось'];
  const shape = [
    ...apiLines,
    dr ? `Обход уроков: ${dr.items.filter((i) => i.ok).length} из ${dr.items.length} открыто за ${Math.round(dr.ms / 1000)} с${dr.err ? `, остановка: ${dr.err}` : ''}${dr.cut ? ' (по времени)' : ''}` : 'Обход уроков: не запускался',
    ...(dr?.log ?? []).map((l) => `  ${l}`),
    ...(dr?.dom?.length ? ['Вёрстка окна урока:', ...dr.dom] : []),
    ...(dr?.vue?.length ? ['Данные компонента окна:', ...dr.vue.map((l) => `  ${l}`)] : []),
    ...(sd?.vue?.length ? ['Данные карточки в сетке:', ...sd.vue.map((l) => `  ${l}`)] : []),
    ...(['schedule', 'grades', 'debts'] as const).flatMap((k) => (pages[k]?.st?.length ? [`Хранилище страницы «${k}»:`, ...pages[k]!.st!.map((l) => `  ${l}`)] : [])),
    ...(['grades', 'debts'] as const).flatMap((k) => (pages[k]?.json2 ?? []).map((j) => `JSON «${k}» ${j.u}: ${j.b.replace(/\s+/g, ' ').slice(0, 600)}`)),
    ...(pages.grades?.gr ? [`Оценки по тексту: строк ${pages.grades.gr.rows.length} из ${pages.grades.gr.all}${pages.grades.gr.err ? ` (ошибка ${pages.grades.gr.err})` : ''}`] : []),
    ...(['debts', 'grades'] as const).flatMap((k) => (pages[k]?.cards?.length ? [`Карточка «${k}»: ${JSON.stringify(pages[k]!.cards[0]).slice(0, 400)}`] : [])),
    ...(pages.grades?.gradeRows?.length ? [`Строка таблицы оценок: ${JSON.stringify(pages.grades.gradeRows[0]).slice(0, 400)}`] : []),
  ].join('\n');
  const diag: Diag = { at: at.toISOString(), sections, report, dump, schedule: sample(pages.schedule), grades: sample(pages.grades), debts: sample(pages.debts), net: netLog(pages), shape: maskSecrets(shape).slice(0, 16000) };
  store.set(KEYS.diag, diag);

  if (failed.length === 3 && !programs) {
    return { status: 'failed', data: current, message: FAULT_TEXT.parse, fault: 'parse', sections };
  }
  if (pages.api && programs === undefined) failed.push('предметы');
  next.updatedISO = at.toISOString();
  return {
    status: failed.length ? 'partial' : 'ok',
    data: next,
    message: failed.length ? `Не удалось прочитать: ${failed.join(', ')}` : undefined,
    profile: { ...parseProfileHead(pages.schedule ?? pages.grades), ...Object.fromEntries(Object.entries(parseProfileApi(pages.api)).filter(([, v]) => v)) },
    sections,
  };
}

/** Читает разделы портала. */
export async function fetchPortalData(session: Session, current: PortalData, opts: { drill?: boolean } = {}): Promise<SyncResult> {
  let pages: RawPages;
  try {
    pages = await Portal.fetchPages({ drill: opts.drill !== false });
  } catch (e) {
    const code = errCode(e);
    if (code === 'AUTH') return { status: 'unauthorized', data: current };
    // Раньше любая ошибка читалась как «Нет связи с порталом». Теперь причина называется точно.
    const fault = faultOf(code);
    return { status: 'failed', data: current, message: FAULT_TEXT[fault], fault };
  }
  return applyPages(pages, current);
}

/**
 * Данные, которые фоновый воркер собрал, пока приложение было закрыто. null — ничего нового.
 * Уведомления о них уже отправил нативный слой, поэтому здесь их не шлём.
 */
export async function ingestBackground(current: PortalData): Promise<SyncResult | null> {
  const bg = await takeBackground();
  if (!bg) return null;
  const res = applyPages(bg.pages, current, new Date(bg.atMs));
  return res.status === 'failed' ? null : res;
}
