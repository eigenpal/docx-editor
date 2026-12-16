// Explicit body updates share the result guards of REF. Never rewrite
// protected content or a field whose fldLock is set (ST_OnOff, Part 1, 22.9.2.7).
// The locator checks fldChar (CT_FldChar, ECMA-376 Part 1, 17.16.18)
// and fldSimple (CT_SimpleField, Part 1, 17.16.19).
import { fieldOnOffAttribute } from '../store/package/field-nodes.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { locatePlainFields } from '../store/store/tree-op-field-locate.ts';
import {
  fieldResultUpdateRefusal,
  MAX_FIELD_RESULT_UPDATES,
} from '../store/store/tree-op-field-results.ts';
import type { FieldUpdateSelection } from './field-ref-refresh.ts';
import { parseRelativeReference, relativeReferenceReader } from './field-relative-update.ts';
import { parseSequence, sequenceCounter } from './field-sequence-update.ts';
import type { SemanticLayout } from './semantic-records.ts';
import type { StyleCascadeTable } from './style-cascade.ts';

export function isBodyUpdateCode(code: string): boolean {
  return parseSequence(code) !== null || parseRelativeReference(code) !== null;
}

export function collectBodyFieldUpdates(
  part: OoxmlPart,
  paragraphs: () => Iterable<OoxmlElement>,
  selection: FieldUpdateSelection,
  updates: { paragraphId: string; fieldNodeId: string; text: string }[],
  styles: StyleCascadeTable | undefined,
  layout: SemanticLayout | 'probe' | undefined
): void {
  const count = sequenceCounter();
  let label: ReturnType<typeof relativeReferenceReader> | undefined;
  for (const paragraph of paragraphs()) {
    if (!(paragraphContentFlags(paragraph) & FIELD)) continue;
    for (const field of locatePlainFields(paragraph)) {
      if (updates.length >= MAX_FIELD_RESULT_UPDATES) return;
      // SEQ (§17.16.5.56) counts earlier captions outside the selection too.
      const sequence = /^\s*SEQ(?:\s|$)/i.test(field.instruction);
      const number = sequence ? count(field.instruction) : null;
      const relative = sequence ? null : parseRelativeReference(field.instruction);
      if (!sequence && !relative) continue;
      if (!selection.paragraph(paragraph.id) || !selection.field(paragraph.id, field.fieldNodeId))
        continue;
      selection.found++;
      const anchor = findNode(part, field.fieldNodeId);
      if (fieldResultUpdateRefusal(part, paragraph.id)) selection.locked++;
      else if (anchor && fieldOnOffAttribute(anchor, 'fldLock')) selection.fieldLocked++;
      else if (!field.rewritable) selection.uncomputable++;
      else {
        let text = number;
        if (relative) {
          label ??= relativeReferenceReader(part, paragraphs(), styles, layout);
          text = label(paragraph, field, relative);
        }
        if (text === null) {
          selection.uncomputable++;
          if (relative && selection.bookmarkWhole?.(relative.bookmark) === undefined)
            selection.missingBookmarks = (selection.missingBookmarks ?? 0) + 1;
        } else if (text !== field.cachedText)
          updates.push({ paragraphId: paragraph.id, fieldNodeId: field.fieldNodeId, text });
      }
    }
  }
}
