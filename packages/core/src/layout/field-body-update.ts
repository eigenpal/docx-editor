// Explicit body updates share the result guards of REF. Never rewrite
// protected content or a field whose fldLock is set (ST_OnOff, Part 1, 22.9.2.7).
// The locator checks fldChar (CT_FldChar, ECMA-376 Part 1, 17.16.18)
// and fldSimple (CT_SimpleField, Part 1, 17.16.19).
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import { isValidXmlText } from '../store/package/sinks.ts';
import { EXPRESSION_INSTRUCTION } from './field-expressions.ts';
import { expressionReader } from './field-expression-update.ts';
import { bodyStatistics } from './field-statistics.ts';
import { documentFieldData } from './field-document-data.ts';
import { parsePropertyUpdate } from './field-property-update.ts';
import { fieldOnOffAttribute } from '../store/package/field-nodes.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { locatePlainFields } from '../store/store/tree-op-field-locate.ts';
import {
  fieldResultUpdateRefusal,
  MAX_FIELD_RESULT_TEXT_CHARS,
} from '../store/store/tree-op-field-results.ts';
import { MAX_MANUAL_FIELD_RESULTS } from './field-reference-budget.ts';
import type { FieldUpdateSelection } from './field-ref-refresh.ts';
import {
  fieldLanguageReader,
  parseRelativeReference,
  relativeReferenceReader,
} from './field-relative-update.ts';
import { bodyStyleReader, STYLE_INSTRUCTION } from './field-style-update.ts';
import { parseCharacterStyleField } from './field-character-style.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import type { RevisionDisplayMode } from './revision-projection.ts';
import { resolveParagraphOutlineLevel } from './paragraph-outline-level.ts';
import { propertiesOf } from './paragraph-flow.ts';
import { styleIdFromProps } from './style-chain.ts';
import { parseSequence, sequenceCounter } from './field-sequence-update.ts';
import type { SemanticLayout } from './semantic-records.ts';
import type { StyleCascadeTable } from './style-cascade.ts';

export function isBodyUpdateCode(code: string): boolean {
  return (
    (STYLE_INSTRUCTION.test(code) && parseCharacterStyleField(code, true) !== null) ||
    EXPRESSION_INSTRUCTION.test(code) ||
    parseSequence(code) !== null ||
    parseRelativeReference(code) !== null ||
    parsePropertyUpdate(code) !== null
  );
}

export function collectBodyFieldUpdates(
  part: OoxmlPart,
  paragraphs: () => Iterable<OoxmlElement>,
  selection: FieldUpdateSelection,
  updates: { paragraphId: string; fieldNodeId: string; text: string }[],
  styles: StyleCascadeTable | undefined,
  layout: SemanticLayout | 'probe' | undefined,
  pkg: OoxmlPackage | undefined,
  listItems: ReadonlyMap<string, ResolvedListItem> | undefined,
  displayMode: RevisionDisplayMode | undefined
): void {
  const count = sequenceCounter();
  let data: ReturnType<typeof documentFieldData> | undefined;
  const languageOf = fieldLanguageReader(part, styles);
  // A probe cannot know the page or the final counts. A placeholder can even
  // create a division by zero in a valid formula. Decide those fields on F9.
  let provisional = false;
  const inputs =
    layout === 'probe'
      ? () => {
          provisional = true;
          return '1';
        }
      : layout;
  const readData = () =>
    (data ??= documentFieldData(pkg, bodyStatistics(paragraphs, styles, displayMode, inputs)));
  const style = bodyStyleReader(part, paragraphs, styles, displayMode, listItems, languageOf);
  const evaluate = expressionReader({
    part,
    layout: inputs,
    style,
    styles,
    data: readData,
    now: selection.date,
    language: languageOf,
  });
  let label: ReturnType<typeof relativeReferenceReader> | undefined;
  for (const paragraph of paragraphs()) {
    // A heading can have no fields. Include its inherited pStyle (CT_String, §17.3.1.27).
    const pPr = paragraph.children.find((child) => child.kind === 'paragraphProperties');
    if (pPr && pPr.kind !== 'textValue') {
      const props = propertiesOf(pPr);
      const level = resolveParagraphOutlineLevel(props, styles, styleIdFromProps(props, 'pStyle'));
      if (level !== null) count.heading(level);
    }
    if (!(paragraphContentFlags(paragraph) & FIELD)) continue;
    for (const field of locatePlainFields(paragraph, false, false, true)) {
      if (selection.overLimit) return;
      // SEQ (§17.16.5.56) counts earlier captions outside the selection too.
      const sequence = /^\s*SEQ(?:\s|$)/i.test(field.instruction);
      const number = sequence ? count.next(field.instruction) : null;
      const relative = sequence ? null : parseRelativeReference(field.instruction);
      const property = parsePropertyUpdate(field.instruction);
      const expression =
        EXPRESSION_INSTRUCTION.test(field.instruction) || STYLE_INSTRUCTION.test(field.instruction);
      if (!sequence && !relative && !property && !expression) continue;
      if (!selection.paragraph(paragraph.id) || !selection.field(paragraph.id, field.fieldNodeId))
        continue;
      if (++selection.found > MAX_MANUAL_FIELD_RESULTS) {
        selection.overLimit = true;
        return;
      }
      const anchor = findNode(part, field.fieldNodeId);
      if (fieldResultUpdateRefusal(part, paragraph.id)) selection.locked++;
      else if (anchor && fieldOnOffAttribute(anchor, 'fldLock')) selection.fieldLocked++;
      else if (!field.rewritable) selection.uncomputable++;
      else {
        provisional = false;
        let text = expression ? evaluate(paragraph, field) : number;
        if (property)
          text = property(readData(), selection.date, languageOf(paragraph, field) ?? 'und');
        if (
          text !== null &&
          (text.length > MAX_FIELD_RESULT_TEXT_CHARS ||
            text.includes('\r') ||
            !isValidXmlText(text))
        )
          text = null;
        if (relative) {
          label ??= relativeReferenceReader(part, paragraphs(), styles, layout);
          text = label(paragraph, field, relative);
        }
        if (text === null) {
          if (expression && provisional) continue;
          selection.uncomputable++;
          if (relative && selection.bookmarkWhole?.(relative.bookmark) === undefined)
            selection.missingBookmarks = (selection.missingBookmarks ?? 0) + 1;
        } else if (text !== field.cachedText)
          updates.push({ paragraphId: paragraph.id, fieldNodeId: field.fieldNodeId, text });
      }
    }
  }
}
