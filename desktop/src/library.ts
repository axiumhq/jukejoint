import { getLocale } from '../../web/src/i18n/locale.ts';
import type { Pause, Replay } from './replay';

/** Dates are in Unix seconds. The replay itself does not carry the match date yet. */
export type SavedMatch = Replay & {
  date: number | null;
  importedAt: number | null;
  pauses: Pause[] | null;
  bytes: number;
  stamp?: string;
};
export type BrokenMatch = { match: number; bytes: number; stamp?: string };
export type Library = {
  matches: SavedMatch[];
  broken: BrokenMatch[];
  bytes: number;
  pending: boolean;
  account: number;
  legacy: boolean;
  recovered: number;
};
export type Filter = { hero: number; days: number };

const DAY = 86_400;
const LAST = 253_402_300_799; // end of the year 9999

export function validDate(seconds: number | null) {
  return seconds && seconds > 0 && seconds <= LAST ? seconds : null;
}

/** The date used by the period filter. The import date is only a fallback. */
export function periodDate(item: Pick<SavedMatch, 'date' | 'importedAt'>) {
  const date = validDate(item.date);
  return { seconds: date ?? validDate(item.importedAt), imported: date == null };
}

/** Zero means any hero or any period. */
export function filterMatches(items: SavedMatch[], { hero, days }: Filter, now: number) {
  const byHero = items.filter((m) => !hero || m.heroes.some(([, id]) => id === hero));
  if (!days) return { matches: byHero, undated: 0, imported: false };
  const dated = byHero.filter((m) => periodDate(m).seconds != null);
  const matches = dated.filter((m) => periodDate(m).seconds! >= now - days * DAY);
  return {
    matches,
    undated: byHero.length - dated.length,
    imported: dated.some((m) => periodDate(m).imported),
  };
}

export function heroIds(items: SavedMatch[]) {
  return [...new Set(items.flatMap((m) => m.heroes.map(([, id]) => id)))];
}

export function fileSize(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (bytes >= 1000 && i < units.length - 1) {
    bytes /= 1000;
    i++;
  }
  return bytes.toLocaleString(getLocale(), { maximumFractionDigits: i > 1 && bytes < 100 ? 1 : 0 }) + ' ' + units[i];
}
