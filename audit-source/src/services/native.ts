import { registerPlugin } from '@capacitor/core';
import type { RawApi } from './apiData';

/** Страница, как её отдаёт android-plugin/extract.js (структурные поля + запасной «сырой» текст). */
export interface RawPage {
  u: string;
  len: number;
  /** Текст страницы целиком (для запасного разбора и диагностики). */
  x: string;
  /** Все таблицы страницы: строки → ячейки. */
  t: string[][][];
  /** Карточки с заголовком и ссылкой на урок (страница долгов). */
  cards: { h: string; p: string; ty: string; d: number | null; f: boolean; u: string; l?: string[]; g?: string; dl?: string; st?: string; dd?: string; od?: number | null }[];
  /** Строки таблицы дневника: предмет, оценки, средний балл; mc — номера столбцов оценок, hd — заголовки столбцов. */
  gradeRows: { s: string; m: string[]; a: string; mc?: number[]; hd?: string[] }[];
  /** Универсальный разбор дневника по строкам текста (если оценки лежат не в таблице). */
  gr?: { rows: { s: string; m: string[]; a: string; t: string; n: number }[]; all: number; err?: string } | null;
  /** Версия скрипта чтения страницы. */
  v?: number;
  /** Число из текста страницы («Долги 3»): для сверки с числом прочитанных карточек. */
  cnt?: number | null;
  /** Сводка структуры данных страницы (Vuex-хранилище): только ключи и типы, без токенов. */
  st?: string[];
  /** JSON про оценки и долги, перехваченный у самого портала. */
  json2?: { u: string; b: string }[];
  /** Результат обхода уроков (drill.js): подробности каждого урока из его окна. */
  drill?: Drill;
  /** Ссылки на программы обучения (для названий дисциплин). */
  links: { h: string; t: string }[];
  /** Структура страницы расписания (extract.js → sched): карточки пар, заголовки дней, вкладки дней, ссылки. */
  sd?: SchedDump;
  /** Полные JSON-ответы портала, похожие на расписание (nethook.js). Если у портала есть API, это самый надёжный источник. */
  json?: { u: string; b: string }[];
  /** Запросы fetch/XHR самого портала (nethook.js): метод, адрес, статус, тип, начало JSON-ответа. */
  net?: { m: string; u: string; s: number; t: string; b?: string }[];
  /** Адреса запросов из Performance API — работает, даже если перехватчик не успел встать. */
  res?: string[];
}

/** Одна карточка пары в DOM: строки текста, ссылки и заголовок дня, под которым она стоит. */
export interface SchedCard {
  l: string[];
  /** href всех ссылок внутри карточки. */
  a: string[];
  /** Адреса из textContent (даже скрытого, например свёрнутого описания). */
  u: string[];
  /** Ближайший выше по странице заголовок дня («Среда, 18 ноября»). */
  d: string;
}

export interface SchedDump {
  cards: SchedCard[];
  heads: string[];
  tabs: { t: string; on: boolean }[];
  months: string[];
  weeks: string[];
  /** Ссылки на конференции, найденные где угодно на странице. */
  conf: { h: string; t: string }[];
  n: number;
  /** true — каждый день отдельным разделом, вкладки стоят внутри страницы. */
  sm?: boolean;
  /** Данные Vue-компонента первой карточки (только для «Диагностики»). */
  vue?: string[];
  err?: string;
}

/** Строка окна урока: текст, размер и насыщенность шрифта. */
export type StyledLine = [string, number, number];

export interface DrillItem {
  ok: boolean;
  /** Вкладка дня, с которой открыта карточка ('' — выбранная по умолчанию). */
  v: string;
  /** Строки карточки в сетке. */
  c: string[];
  /** Время из карточки. */
  tr: string;
  /** Строки окна урока. */
  d?: StyledLine[];
  /** Ссылки (href) из окна. */
  a?: string[];
  /** Адреса конференций, найденные в тексте окна (в том числе скрытом). */
  u?: string[];
  /** Подробности раскрылись внутри самой карточки, а не в отдельном окне. */
  in?: boolean;
  ms: number;
  /** Заголовок дня над карточкой в сетке. */
  dh?: string;
}

export interface Drill {
  state: string;
  items: DrillItem[];
  views: { t: string; n: number }[];
  log: string[];
  /** Обход остановлен по времени. */
  cut: boolean;
  err: string;
  ms: number;
  vue?: string[];
  dom?: string[];
}

export interface RawPages {
  /** Какие страницы не прочитались, если остальные прочитаны: [страница, код ошибки]. */
  _err?: { page: string; code: string }[];
  /** Оценки, долги и профиль из API портала: основной путь, вёрстка страниц — запасной. */
  api?: RawApi;
  schedule?: RawPage;
  grades?: RawPage;
  debts?: RawPage;
  programs?: RawPage;
}

/** Что нашлось на странице одного задания (android-plugin/task.js). */
export interface TaskPageState {
  url: string;
  ok: boolean;
  state?: 'open' | 'sent' | 'unknown';
  instruction?: string;
  file?: string;
  size?: string;
}

export interface PortalPlugin {
  /** Вход по логину и паролю. Ошибки: CREDENTIALS, NOFORM, NET. */
  signIn(opts: { login: string; password: string }): Promise<{ ok: boolean }>;
  /** Страница входа портала на весь экран — запасной путь (капча, нестандартная форма). Ошибка CANCEL — закрыли окно. */
  openLogin(): Promise<{ ok: boolean }>;
  /** Читает портал с текущей сессией. drill: false — не заходить в каждый урок расписания. Ошибки: AUTH (сессия истекла), NET. */
  fetchPages(opts?: { drill?: boolean }): Promise<RawPages>;
  /** Открывает страницы заданий и читает, отправлена ли работа и что написано в задании. Ошибки: AUTH, NET. */
  taskStates(opts: { urls: string[] }): Promise<{ items: TaskPageState[] }>;
  /** Заполняет форму ответа на странице задания и нажимает «Отправить». Ошибки: AUTH, NET, NOFORM, NOFILE, FAILED, TIMEOUT. */
  submitTask(opts: { url: string; comment: string; fileName?: string; mime?: string; data?: string }): Promise<{ ok: boolean }>;
  signOut(): Promise<void>;
}

export const Portal = registerPlugin<PortalPlugin>('Portal');

/** Код ошибки плагина (call.reject(message, code)). */
export const errCode = (e: unknown): string => String((e as { code?: unknown })?.code ?? '');

export interface AppIconPlugin {
  /** Идентификатор включённой иконки. */
  getCurrent(): Promise<{ id: string }>;
  /** Включает иконку и перезапускает приложение. Ошибки: UNKNOWN, FAILED. */
  set(opts: { id: string }): Promise<{ id: string }>;
}

export const AppIcon = registerPlugin<AppIconPlugin>('AppIcon');

export interface BgStatus {
  enabled: boolean;
  everyMin: number;
  /** Время последней фоновой проверки (мс, 0 — ещё не было). */
  lastRunMs: number;
  /** ok — прочитано, auth — сессия истекла, net — нет связи с порталом, '' — не запускалась. */
  lastState: 'ok' | 'auth' | 'net' | '';
  lastChanges: number;
  pending: boolean;
  /** Сохранены ли логин и пароль для автовхода в фоне. */
  vault: boolean;
  vaultSupported: boolean;
  notificationsOn: boolean;
}

export interface BackgroundSyncPlugin {
  configure(opts: { enabled: boolean; everyMin: number; notify: boolean; notifyGrades: boolean; notifyTasks: boolean }): Promise<BgStatus>;
  status(): Promise<BgStatus>;
  /** Страницы, собранные в фоне и ещё не показанные. Отдаются один раз. */
  takePending(): Promise<{ pages?: RawPages; atMs?: number; changes?: number }>;
  runNow(): Promise<void>;
  saveCredentials(opts: { login: string; password: string }): Promise<BgStatus>;
  clearCredentials(): Promise<BgStatus>;
  openBatterySettings(): Promise<void>;
}

export const BackgroundSync = registerPlugin<BackgroundSyncPlugin>('BackgroundSync');
