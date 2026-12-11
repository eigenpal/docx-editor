// The boxes and separator stories of one note area, read and moved as one.

import type { LayoutBox, NoteAreaRecord } from './semantic-records.ts';

/** One separator story of a note area: a separator, a continuation separator, or a notice. */
export type NoteAreaSeparator = NonNullable<NoteAreaRecord['separator']>;

/**
 * Every separator story of `area` from the top of the page down: the separator, the
 * separators of later end-note runs, and the continuation notice below the notes.
 */
export function noteAreaSeparators(area: NoteAreaRecord): readonly NoteAreaSeparator[] {
  const out: NoteAreaSeparator[] = [];
  if (area.separator) out.push(area.separator);
  if (area.laterSeparators) out.push(...area.laterSeparators);
  if (area.continuationNotice) out.push(area.continuationNotice);
  return out;
}

/** `area` with `move` applied to its box and to every box inside it. */
export function mapNoteAreaBoxes(
  area: NoteAreaRecord,
  move: (box: LayoutBox) => LayoutBox
): NoteAreaRecord {
  const moved = (separator: NoteAreaSeparator): NoteAreaSeparator => ({
    ...separator,
    box: move(separator.box),
  });
  return {
    ...area,
    box: move(area.box),
    ...(area.separator ? { separator: moved(area.separator) } : {}),
    ...(area.continuationNotice ? { continuationNotice: moved(area.continuationNotice) } : {}),
    ...(area.laterSeparators ? { laterSeparators: area.laterSeparators.map(moved) } : {}),
    notes: area.notes.map((note) => ({ ...note, box: move(note.box) })),
  };
}
