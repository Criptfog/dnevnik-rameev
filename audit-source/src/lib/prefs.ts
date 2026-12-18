import type { Prefs } from '../types';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { KEYS, store } from './storage';

/** Слабые устройства (≤3 ГБ ОЗУ) стартуют без размытия: так приложение не тормозит с первого запуска. */
const lowEndDevice = () => {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return typeof mem === 'number' && mem <= 3;
};

export const defaultPrefs = (): Prefs => ({
  autoSync: true,
  lessonAlarms: false,
  theme: 'auto',
  accent: 'blue',
  reduceBlur: lowEndDevice(),
  notify: false, // включается пользователем: сначала нужно разрешение системы
  notifyGrades: true,
  notifyTasks: true,
  appIcon: 'classic',
  bgSync: true,
  bgEveryMin: 30,
});

const device = Capacitor.getPlatform() === 'android' ? registerPlugin<{
  read(): Promise<{ json: string }>;
  save(options: { json: string }): Promise<void>;
}>('DevicePrefs') : null;

export async function loadPrefs(): Promise<Prefs> {
  const defaults = defaultPrefs();
  const local = store.get<Partial<Prefs>>(KEYS.prefs, {});
  let saved = local;
  if (device) {
    try {
      const { json } = await device.read();
      if (json) saved = JSON.parse(json);
    } catch { /* use the local copy */ }
  }
  for (const key of Object.keys(defaults) as (keyof Prefs)[]) {
    if (typeof saved?.[key] === typeof defaults[key]) Object.assign(defaults, { [key]: saved[key] });
  }
  return defaults;
}

export function savePrefs(prefs: Prefs) {
  store.set(KEYS.prefs, prefs);
  void device?.save({ json: JSON.stringify(prefs) }).catch(() => console.warn('Настройки сохранены только в WebView'));
}
