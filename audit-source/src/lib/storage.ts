export const KEYS = {
  session: 'rameev.session.v2',
  data: 'rameev.data.v2',
  /** Что известно о сдаче каждого долга: отправлен ли, текст задания. */
  taskState: 'rameev.taskstate.v1',
  /** Отправки, которые ждут сети. */
  outbox: 'rameev.outbox.v1',
  /** Когда в последний раз заходили в каждый урок расписания (мс). */
  drill: 'rameev.drill.v1',
  prefs: 'rameev.prefs.v2',
  diag: 'rameev.diag.v3',
  /** Карточка студента с платформы «Моя карточка»: код, данные, время получения. */
  card: 'rameev.card.v1',
  /** Отчёт последнего чтения платформы для «Диагностики». */
  cardDiag: 'rameev.carddiag.v1',
  /** Журнал запросов карточки (последние 20) для «Диагностики». */
  cardLog: 'rameev.cardlog.v1',
} as const;

export const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* хранилище переполнено или недоступно — работаем без кеша */
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      /* noop */
    }
  },
};

// Старая версия принимала любой пароль и хранила поддельный токен — стираем её следы.
export function purgeLegacy(): void {
  ['rameev_user_session_v1', 'rameev_college_data_cache_v1', 'rameev_theme_mode_v1', 'rameev.done.v2'].forEach((k) => store.remove(k));
}
