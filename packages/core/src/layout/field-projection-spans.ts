import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import type { OoxmlParagraphNode } from '../store/package/ooxml-tree.ts';
import { parsedFieldScanOf } from '../store/package/field-nodes.ts';
import { MAX_FIELD_INSTRUCTION_CHARS, MAX_FIELD_NESTING } from './field-instruction.ts';

export interface FieldProjectionSpans {
  readonly atomBeginIds: ReadonlySet<string>;
  readonly editableResultBeginIds: ReadonlySet<string>;
  /** Complex fields whose saved result is laid out as text (the `editable` mode). */
  readonly savedResultBeginIds: ReadonlySet<string>;
  /** `w:fldSimple` elements whose saved result is laid out as text (the `editable` mode). */
  readonly savedResultSimpleIds: ReadonlySet<string>;
  readonly coveredIds: ReadonlySet<string>;
  /**
   * Markers of a list field (TOC and similar) that starts here and ends in a later paragraph.
   * The walk skips them, so the fields nested in its result are fields of this paragraph, as
   * the store addresses them (`parsedFieldScanOf`).
   */
  readonly openFieldMarkerIds: ReadonlySet<string>;
}

const NO_IDS: ReadonlySet<string> = new Set();
export const NO_FIELDS: FieldProjectionSpans = {
  atomBeginIds: NO_IDS,
  editableResultBeginIds: NO_IDS,
  savedResultBeginIds: NO_IDS,
  savedResultSimpleIds: NO_IDS,
  coveredIds: NO_IDS,
  openFieldMarkerIds: NO_IDS,
};

/** Prepare the field span indexes used by one paragraph projection. */
export function fieldProjectionSpansOf(paragraph: OoxmlParagraphNode): FieldProjectionSpans {
  if (!(paragraphContentFlags(paragraph) & FIELD)) return NO_FIELDS;
  const { spans: fields, openFieldMarkerIds } = parsedFieldScanOf(paragraph, {
    maxNesting: MAX_FIELD_NESTING,
    maxInstructionChars: MAX_FIELD_INSTRUCTION_CHARS,
  });
  const atoms = fields.filter((span) => span.addressing === 'atomic');
  const atomBeginIds = new Set(
    atoms.filter((span) => span.kind === 'complex').map((span) => span.node.id)
  );
  const editableResultBeginIds = new Set(
    fields
      .filter((span) => span.kind === 'complex' && span.addressing === 'editable-result')
      .map((span) => span.node.id)
  );
  const savedResultBeginIds = new Set<string>();
  const savedResultSimpleIds = new Set<string>();
  for (const span of fields) {
    if (span.addressing !== 'saved-result') continue;
    (span.kind === 'simple' ? savedResultSimpleIds : savedResultBeginIds).add(span.node.id);
  }
  const coveredIds = new Set<string>();
  for (const span of atoms) {
    for (const id of span.removeNodeIds) coveredIds.add(id);
  }
  return {
    atomBeginIds,
    editableResultBeginIds,
    savedResultBeginIds,
    savedResultSimpleIds,
    coveredIds,
    openFieldMarkerIds,
  };
}
