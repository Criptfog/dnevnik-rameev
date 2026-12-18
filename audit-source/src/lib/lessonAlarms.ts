import type { Lesson } from '../types';

export interface LessonAlarm { key: string; at: number; startsAt: number; subject: string; time: string }
export const ALARM_DURATION_MS = 30_000;
export function excludedFromAlarms(subject: string): boolean {
  const name = subject.toLocaleLowerCase('ru').replace(/ё/g, 'е').replace(/[^а-яa-z0-9]+/g, ' ').trim();
  return /(^| )(обзр|о б з р|обж|физ ?ра)( |$)/u.test(name)
    || /основы безопасности|физ(ическая)? культура|физкультур/u.test(name);
}
/** Dates on the college portal are in Kazan/Moscow time. One signal per pair, including split records. */
export function planLessonAlarms(lessons: Lesson[], now = Date.now()): LessonAlarm[] {
  const groups = new Map<string, { first: number; titles: Set<string> }>();
  for (const lesson of lessons) {
    if (excludedFromAlarms(lesson.subject) || !/^\d{4}-\d{2}-\d{2}$/.test(lesson.dateISO) || !/^\d{2}:\d{2}$/.test(lesson.start)) continue;
    const starts = Date.parse(lesson.dateISO + 'T' + lesson.start + ':00+03:00');
    if (!Number.isFinite(starts)) continue;
    const key = lesson.dateISO + ':' + (lesson.pair > 0 ? 'pair-' + lesson.pair : lesson.start);
    const group = groups.get(key) ?? { first: starts, titles: new Set<string>() };
    group.first = Math.min(group.first, starts);
    group.titles.add(lesson.subject);
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => ({
    key, at: group.first - 5 * 60_000, startsAt: group.first,
    subject: [...group.titles].join(' · '),
    time: new Intl.DateTimeFormat('ru', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' }).format(group.first),
  })).filter(a => a.at > now).sort((a, b) => a.at - b.at);
}
