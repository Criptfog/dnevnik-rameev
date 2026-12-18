import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { Prefs } from '../types';
import type { Change } from '../lib/diff';

const native = Capacitor.isNativePlatform();
let counter = 0;

export const notifySupported = () => native || (typeof Notification !== 'undefined');

/** Текущее состояние разрешения системы, без запроса. */
export async function notifyGranted(): Promise<boolean> {
  try {
    if (native) return (await LocalNotifications.checkPermissions()).display === 'granted';
    return typeof Notification !== 'undefined' && Notification.permission === 'granted';
  } catch {
    return false;
  }
}

/** Просит разрешение (Android 13+ покажет системный диалог). true — можно слать уведомления. */
export async function requestNotifyPermission(): Promise<boolean> {
  try {
    if (native) {
      const r = await LocalNotifications.requestPermissions();
      if (r.display === 'granted') {
        await Promise.all([
          LocalNotifications.createChannel({ id: 'grades', name: 'Оценки', description: 'Новые оценки в дневнике', importance: 4 }),
          LocalNotifications.createChannel({ id: 'tasks', name: 'Долги', description: 'Новые долги', importance: 4 }),
        ]).catch(() => {});
        return true;
      }
      return false;
    }
    if (typeof Notification === 'undefined') return false;
    return (await Notification.requestPermission()) === 'granted';
  } catch {
    return false;
  }
}

async function show(c: Change, id: number) {
  const channelId = c.kind === 'grade' ? 'grades' : 'tasks';
  if (native) {
    await LocalNotifications.schedule({ notifications: [{ id, title: c.title, body: c.body, channelId, smallIcon: 'ic_stat_icon' }] });
  } else if (typeof Notification !== 'undefined') {
    new Notification(c.title, { body: c.body, icon: '/icon.png', tag: `${channelId}-${id}` });
  }
}

/** Отправляет уведомления о новых данных с учётом настроек. Если изменений много, шлёт одну сводку. */
export async function sendChanges(changes: Change[], prefs: Prefs): Promise<void> {
  if (!prefs.notify || !(await notifyGranted())) return;
  const list = changes.filter((c) => (c.kind === 'grade' ? prefs.notifyGrades : prefs.notifyTasks));
  if (!list.length) return;
  const base = (Date.now() % 1_000_000_000) * 10;
  try {
    if (list.length > 4) {
      const g = list.filter((c) => c.kind === 'grade').length;
      const t = list.length - g;
      const parts = [g && `оценок: ${g}`, t && `долгов: ${t}`].filter(Boolean).join(', ');
      await show({ kind: g ? 'grade' : 'debt', title: 'Есть новое в дневнике', body: `Новых ${parts}` }, base);
      return;
    }
    for (const c of list) await show(c, base + counter++ % 10);
  } catch {
    /* уведомление не критично: тихо пропускаем */
  }
}

export const sendTest = () =>
  show({ kind: 'grade', title: 'Уведомления работают', body: 'Так будут выглядеть новые оценки и задания.' }, (Date.now() % 1_000_000_000) * 10);
