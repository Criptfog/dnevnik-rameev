import { Capacitor, registerPlugin } from '@capacitor/core';
import type { LessonAlarm } from '../lib/lessonAlarms';

export interface AlarmStatus {
  enabled: boolean; exact: boolean; notifications: boolean; melody: string; pending: number;
  next?: LessonAlarm; muted: boolean; failed: boolean;
}
interface NativeLessonAlarms {
  checkSound(): Promise<void>;
  configure(options: { enabled: boolean; account: string; alarms: LessonAlarm[] }): Promise<AlarmStatus>;
  status(): Promise<AlarmStatus>;
  pickMelody(): Promise<AlarmStatus>;
  openExactSettings(): Promise<void>;
  openNotificationSettings(): Promise<void>;
}
export const nativeLessonAlarms = Capacitor.getPlatform() === 'android';
export const LessonAlarms = registerPlugin<NativeLessonAlarms>('LessonAlarms');
export const ALARM_PREVIEW_EVENT = 'lesson-alarm-preview';
export const previewLessonAlarm = () => window.dispatchEvent(new Event(ALARM_PREVIEW_EVENT));
