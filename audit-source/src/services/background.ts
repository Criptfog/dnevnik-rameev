import { Capacitor } from '@capacitor/core';
import type { Prefs } from '../types';
import { BackgroundSync, type BgStatus, type RawPages } from './native';

const native = Capacitor.isNativePlatform();

/** Фоновая проверка есть только в установленном Android-приложении. */
export const backgroundSupported = () => native;

/** Передаёт нативному слою настройки; он включает или выключает периодическую работу WorkManager. */
export async function configureBackground(prefs: Prefs, active: boolean): Promise<BgStatus | null> {
  if (!native) return null;
  try {
    return await BackgroundSync.configure({
      enabled: active,
      everyMin: prefs.bgEveryMin,
      notify: prefs.notify,
      notifyGrades: prefs.notifyGrades,
      notifyTasks: prefs.notifyTasks,
    });
  } catch {
    return null;
  }
}

export async function backgroundStatus(): Promise<BgStatus | null> {
  if (!native) return null;
  try {
    return await BackgroundSync.status();
  } catch {
    return null;
  }
}

/** Данные, собранные в фоне, пока приложение было закрыто. Отдаются один раз. */
export async function takeBackground(): Promise<{ pages: RawPages; atMs: number } | null> {
  if (!native) return null;
  try {
    const r = await BackgroundSync.takePending();
    return r.pages ? { pages: r.pages, atMs: r.atMs || Date.now() } : null;
  } catch {
    return null;
  }
}

export const backgroundRunNow = () => (native ? BackgroundSync.runNow().catch(() => {}) : Promise.resolve());
export const openBatterySettings = () => (native ? BackgroundSync.openBatterySettings().catch(() => {}) : Promise.resolve());

export async function saveBackgroundCredentials(login: string, password: string): Promise<BgStatus | null> {
  try {
    return await BackgroundSync.saveCredentials({ login, password });
  } catch {
    return null;
  }
}

export async function clearBackgroundCredentials(): Promise<BgStatus | null> {
  try {
    return await BackgroundSync.clearCredentials();
  } catch {
    return null;
  }
}
