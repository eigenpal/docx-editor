// The day an `xsd:dateTime` store value stands for, in a bound date control.
//
// A date control with `w:storeMappedDataAs w:val="dateTime"` (ECMA-376 Part 1, §17.5.2.40;
// `ST_SdtDateMappingType`, §17.18.76) stores an XML Schema dateTime, and the standard names no
// time zone for it. A stored value can be the local midnight of the chosen day as a UTC
// instant, so a day chosen east of UTC is stored as the evening before: 15 March at UTC+1 is
// `2026-03-14T23:00:00Z`. The control's `w:fullDate` (§17.5.2.7) keeps the chosen day.
//
// Both rules here depend only on the document, never on the time zone of the machine that runs
// them, so every collaboration participant derives the same day and the same stored value.

import { parseIsoDate } from './content-control-dates.ts';

const DATE_TIME =
  /^\s*(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})\s*$/;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Time zone offsets in use run from UTC-12 to UTC+14, in steps of 15 minutes.
const MIN_OFFSET = -12 * HOUR;
const MAX_OFFSET = 14 * HOUR;
const OFFSET_STEP = 15 * MINUTE;

/** The instant a dateTime with an explicit zone names, in milliseconds, or null. */
function instantOf(text: string): number | null {
  const match = DATE_TIME.exec(text);
  if (!match) return null;
  const day = parseIsoDate(`${match[1]}-${match[2]}-${match[3]}`);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? '0');
  if (!day || hour > 23 || minute > 59 || second > 59) return null;
  let zone = 0;
  if (match[7] !== 'Z') {
    const sign = match[7]!.startsWith('-') ? -1 : 1;
    const zoneHours = Number(match[7]!.slice(1, 3));
    const zoneMinutes = Number(match[7]!.slice(4, 6));
    if (zoneHours > 14 || zoneMinutes > 59) return null;
    zone = sign * (zoneHours * HOUR + zoneMinutes * MINUTE);
  }
  const local = Date.UTC(day.year, day.month - 1, day.day, hour, minute, second);
  return local - zone;
}

/** UTC midnight of an ISO day, in milliseconds, or null. */
function dayStart(day: string): number | null {
  const parsed = parseIsoDate(day.slice(0, 10));
  return parsed ? Date.UTC(parsed.year, parsed.month - 1, parsed.day) : null;
}

/** The zone offset at which `stored` is the local midnight that starts `day`, or null. */
function midnightOffset(stored: string, day: string): number | null {
  const instant = instantOf(stored);
  const start = dayStart(day);
  if (instant === null || start === null) return null;
  const offset = start - instant;
  if (offset < MIN_OFFSET || offset > MAX_OFFSET || offset % OFFSET_STEP !== 0) return null;
  return offset;
}

/**
 * The ISO day a stored date value shows. A dateTime that is the local midnight of the control's
 * `w:fullDate` day in some zone shows that day; any other value shows the day it writes.
 */
export function storedDateDay(stored: string, fullDate: string | undefined): string | null {
  const shown = fullDate?.slice(0, 10);
  if (shown && midnightOffset(stored, shown) !== null) return shown;
  return /^\s*(\d{4}-\d{2}-\d{2})(?:[T\s]|$)/.exec(stored)?.[1] ?? null;
}

/**
 * The dateTime to store for `day`: its local midnight at the zone offset the previous stored
 * value used for the previous `w:fullDate` day, or UTC midnight when that offset is unknown.
 */
export function dateTimeForDay(
  day: string,
  previous: { readonly stored: string | null; readonly fullDate?: string } | undefined
): string {
  const offset =
    previous?.stored && previous.fullDate
      ? midnightOffset(previous.stored, previous.fullDate.slice(0, 10))
      : null;
  const start = dayStart(day);
  if (offset === null || offset === 0 || start === null) return `${day}T00:00:00Z`;
  return new Date(start - offset).toISOString().replace(/\.\d{3}Z$/, 'Z');
}
