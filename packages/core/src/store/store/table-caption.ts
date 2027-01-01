// Automatic captions are inert text and bounded fields, never instructions
// copied from settings. Recheck the operation when it enters the store.
import { isValidXmlText } from '../package/sinks.ts';
import { validStyleId } from '../package/run-defaults.ts';
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import type { InsertTableOp } from './table-placement-op-types.ts';
import { inertFieldInstruction } from './inert-field-instruction.ts';
import { complexFieldRuns } from './tree-op-fields.ts';
import { textElement } from './tree-op-inline-elements.ts';
import { runElement } from './tree-op-split-runs.ts';

export type TableDefaults = NonNullable<InsertTableOp['defaults']>;
export type TableCaption = NonNullable<TableDefaults['caption']>;

// ST_NumberFormat (§17.18.59) and numeric field switches (§17.16.4.3.1).
export const captionFormats = new Map<string, TableCaption['format']>([
  ['decimal', 'Arabic'],
  ['upperLetter', 'ALPHABETIC'],
  ['lowerLetter', 'alphabetic'],
  ['upperRoman', 'ROMAN'],
  ['lowerRoman', 'roman'],
  ['numberInDash', 'ArabicDash'],
]);
// ST_ChapterSep (§17.18.6) uses a non-breaking hyphen by default.
export const chapterSeparators = new Map([
  ['hyphen', '\u2011'],
  ['period', '.'],
  ['colon', ':'],
  ['enDash', '\u2013'],
  ['emDash', '\u2014'],
]);

export function captionCode(name: string, format: TableCaption['format'], heading?: number) {
  return 'SEQ ' + name + ' \\* ' + format + (heading ? ' \\s ' + heading : '');
}

export function validCaptionName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name) &&
    inertFieldInstruction('SEQ ' + name) !== null
  );
}

function resultText(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    !/[\r\n\t]/.test(value) &&
    isValidXmlText(value)
  );
}

export function validTableDefaults(defaults: TableDefaults): boolean {
  if (!defaults || typeof defaults !== 'object') return false;
  const { styleId, caption } = defaults;
  if (
    styleId !== undefined &&
    (typeof styleId !== 'string' || !validStyleId(styleId) || !isValidXmlText(styleId))
  )
    return false;
  if (caption === undefined) return true;
  if (
    !caption ||
    typeof caption !== 'object' ||
    !validCaptionName(caption.name) ||
    ![...captionFormats.values()].includes(caption.format) ||
    typeof caption.above !== 'boolean' ||
    typeof caption.noLabel !== 'boolean' ||
    typeof caption.useCaptionStyle !== 'boolean' ||
    (caption.result !== null && !resultText(caption.result))
  )
    return false;
  const { chapter } = caption;
  if (
    chapter !== undefined &&
    (!chapter ||
      !Number.isInteger(chapter.heading) ||
      chapter.heading < 1 ||
      chapter.heading > 9 ||
      (chapter.reference !== undefined && !['name', 'id', 'text'].includes(chapter.reference)) ||
      !resultText(chapter.number) ||
      ![...chapterSeparators.values()].includes(chapter.separator))
  )
    return false;
  const code = captionCode(caption.name, caption.format, chapter?.heading);
  return inertFieldInstruction(code) === code;
}

// w:fldChar (CT_FldChar, ECMA-376 Part 1 §17.16.18), w:instrText
// (CT_Text, §17.16.23) and w:t (CT_Text, §17.3.3.31). Keep both the
// STYLEREF (§17.16.5.59) and SEQ (§17.16.5.56) results updatable.
export function captionRuns(caption: TableCaption, nextId: () => string): OoxmlNode[] {
  const { name, chapter, format, result } = caption;
  const literal = (text: string) => runElement(nextId, [textElement(nextId, text)]);
  const runs: OoxmlNode[] = [];
  if (!caption.noLabel) runs.push(literal(name + ' '));
  if (chapter) {
    if (chapter.reference === 'text') runs.push(literal(chapter.number));
    else {
      const level = String(chapter.heading);
      const ref =
        chapter.reference === 'name'
          ? '"Heading ' + level + '"'
          : chapter.reference === 'id'
            ? 'Heading' + level
            : level;
      runs.push(
        ...complexFieldRuns(nextId, 'STYLEREF ' + ref + ' \\n \\t', {
          result: chapter.number,
        })
      );
    }
    runs.push(literal(chapter.separator));
  }
  runs.push(
    ...complexFieldRuns(nextId, captionCode(name, format, chapter?.heading), {
      result,
      dirty: result === null,
    })
  );
  return runs;
}
