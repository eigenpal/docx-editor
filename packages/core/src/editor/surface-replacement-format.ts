// The run properties of text that replaces a selection.
//
// Text typed, composed, or pasted as plain text over a selection takes the run properties of
// the FIRST REPLACED CHARACTER: `w:rPr` (Run Properties, `CT_RPr`, ECMA-376 Part 1
// §17.3.2.28). The paragraph mark's `w:rPr` (§17.3.1.29) is not the source: an absent mark
// element is an unformatted mark, and generated documents rarely write one.
//
// A replacement deletes the range and then inserts, so the store gives the new text the run
// to its left, or the mark's properties when the deletion empties the paragraph. This module
// reads the first replaced character's properties before the edit, works out what the edit
// gives the inserted text, and adds one `setRunProperties` op to the same transaction only
// when the two differ. A replacement that already lands in the right run writes nothing more,
// so its run is not split.

import {
  applyTreeOp,
  paragraphTextOf,
  type FormattingDisplayMode,
  type FormattingRevisionAuthorFilter,
  type OoxmlPart,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { interiorOpCount } from '../store/store/whole-body-removal.ts';
import { carryIndexToHistoryRoot } from '../store/package/ooxml-edit.ts';
import { validateOoxmlPartDelta } from '../store/package/ooxml-tree.ts';
import { authoredRunPropertiesAt, type SurfaceProperty } from './surface-formatting.ts';
import { ACCEPTED_RUN_PROPERTIES, ADDITIVE_RUN_PROPERTIES } from '../store/store/tree-op-types.ts';

/**
 * What a replacement copies from the first replaced character: its formatting, and its
 * `w:rtl` (§17.3.2.30), which marks the text itself as right-to-left. Text typed into a
 * right-to-left run keeps that direction, and replacement text takes the replaced run's
 * place. `w:rtl` is additive: a write can add it and never removes it.
 */
const REPLACED_RUN_PROPERTIES: ReadonlySet<string> = new Set<string>([
  ...ACCEPTED_RUN_PROPERTIES,
  ...ADDITIVE_RUN_PROPERTIES,
]);
const ADDITIVE: ReadonlySet<string> = new Set<string>(ADDITIVE_RUN_PROPERTIES);

export interface ReplacementFormatInput {
  /** The story part BEFORE the edit. */
  readonly part: OoxmlPart;
  /** The first replaced character: the start of the replaced range. */
  readonly from: { readonly paragraphId: string; readonly offset: number };
  /** The end of the replaced range. */
  readonly to: { readonly paragraphId: string; readonly offset: number };
  /** The edit, in order: the deletion and the insertion this format rides on. */
  readonly ops: readonly TreeDocOp[];
  /** Where the inserted text begins once `ops` apply, and how long it is. */
  readonly landing: { readonly paragraphId: string; readonly offset: number };
  readonly length: number;
  readonly displayMode?: FormattingDisplayMode;
  readonly authorFilter?: FormattingRevisionAuthorFilter;
}

/**
 * The op that gives replacement text the first replaced character's run properties, or none
 * when the edit already gives it those properties or cannot be read ahead.
 */
export function replacementFormatOps(input: ReplacementFormatInput): TreeDocOp[] {
  const { part, from, landing, length } = input;
  if (length === 0) return [];
  // A range that begins at a paragraph's end replaces its mark first, not a character. The
  // offsets, here and in the ops, read in the field-result mode of the calling editor.
  const text = paragraphTextOf(part, from.paragraphId);
  if (text === null || from.offset >= text.length) return [];
  // The run that holds the character at `from` is the one whose range ends past it.
  const wanted = authoredRunPropertiesAt(
    part,
    from.paragraphId,
    from.offset + 1,
    input.displayMode,
    input.authorFilter,
    REPLACED_RUN_PROPERTIES
  );
  const given = givenProperties(input);
  // A write cannot remove an additive property, so one the source lacks is not a difference.
  const comparable =
    given?.filter(
      (property) =>
        !ADDITIVE.has(property.localName) ||
        wanted.some((entry) => entry.localName === property.localName)
    ) ?? null;
  if (comparable !== null && samePropertyLists(wanted, comparable)) return [];
  return [
    {
      op: 'setRunProperties',
      paragraphId: landing.paragraphId,
      start: landing.offset,
      end: landing.offset + length,
      properties: wanted,
    },
  ];
}

/**
 * The run properties the edit gives the inserted text, or null when that is not known.
 *
 * An edit inside one paragraph is applied ahead to a copy, which is cheap and exact. An edit
 * across paragraphs is not: applying a deletion of many paragraphs twice doubled the cost of
 * select-all-and-type. There the store's insertion rule is read instead. An untracked
 * replacement inserted first takes the first replaced character's run. Otherwise it lands at
 * the range start and takes the run on its left, or, at offset 0, the first character left
 * after the range. A tracked one lands in a new `w:ins` run, so writing
 * its properties splits nothing.
 */
function givenProperties(input: ReplacementFormatInput): readonly SurfaceProperty[] | null {
  const { part, from, to, landing, displayMode, authorFilter } = input;
  const read = (tree: OoxmlPart, paragraphId: string, offset: number) =>
    authoredRunPropertiesAt(
      tree,
      paragraphId,
      offset,
      displayMode,
      authorFilter,
      REPLACED_RUN_PROPERTIES
    );
  // Inserted first with right bias, the text goes into the first replaced character's run
  // (`surface-replacement-order.ts`), so the pre-edit read is exact.
  const first = input.ops[interiorOpCount(input.ops)];
  if (
    first?.op === 'insertText' &&
    first.bias === 'right' &&
    first.paragraphId === from.paragraphId &&
    first.offset === from.offset &&
    landing.paragraphId === from.paragraphId &&
    landing.offset === from.offset
  ) {
    return read(part, from.paragraphId, from.offset + 1);
  }
  if (input.ops.every((op) => 'paragraphId' in op && op.paragraphId === from.paragraphId)) {
    let after: OoxmlPart = part;
    try {
      for (const op of input.ops) {
        // Preview the w:rPr (CT_RPr, ECMA-376 Part 1 §17.3.2.28) on the inserted
        // w:r (CT_R, §17.3.2.25). The editor starts with a validated story. Check
        // each preview against the last valid tree, as the store does at commit.
        // A delete and insert would otherwise scan even unrelated tables twice.
        const applied = applyTreeOp(after, op, { deferValidation: true });
        if (!applied.ok || !validateOoxmlPartDelta(after, applied.part).ok) return null;
        after = applied.part;
      }
      return read(after, landing.paragraphId, landing.offset + 1);
    } finally {
      // The preview borrowed the story index. Returning to the published root
      // keeps its node lookups warm and preserves every ID the preview reserved.
      if (after.root !== part.root) carryIndexToHistoryRoot(after.root, part.root);
    }
  }
  if (landing.paragraphId !== from.paragraphId || landing.offset !== from.offset) return null;
  if (from.offset > 0) return read(part, from.paragraphId, from.offset);
  const rest = paragraphTextOf(part, to.paragraphId);
  return rest !== null && to.offset < rest.length
    ? read(part, to.paragraphId, to.offset + 1)
    : null;
}

function samePropertyLists(a: readonly SurfaceProperty[], b: readonly SurfaceProperty[]): boolean {
  if (a.length !== b.length) return false;
  const key = (property: SurfaceProperty): string =>
    `${property.localName}|${Object.entries(property.attributes ?? {})
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([name, value]) => `${name}=${value}`)
      .join(',')}`;
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  return left.every((entry, index) => entry === right[index]);
}
