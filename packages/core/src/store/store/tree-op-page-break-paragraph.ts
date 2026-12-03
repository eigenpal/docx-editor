// A page break in a paragraph of its own (`insertPageBreak` with `ownParagraph`).
//
// `w:br w:type="page"` (CT_Br, ECMA-376 Part 1 §17.3.3.1, ST_BrType §17.18.4) restarts the
// content that follows it on the next page. Other DOCX applications put an inserted page
// break in a new paragraph (`w:p`, §17.3.1.22) between the text before the caret and the text
// after it:
//
// - The head keeps the text before the caret and its paragraph properties (`w:pPr`,
//   §17.3.1.26). A caret at the start of a paragraph leaves no empty head, except in a
//   numbered paragraph (`w:numPr`, §17.3.1.19), where the empty item stays.
// - The break paragraph has no paragraph properties of its own, so it takes the document
//   defaults. Its mark (`w:pPr/w:rPr`, §17.3.1.29) and its break run (`w:rPr`, §17.3.2.28)
//   take the caret formatting, so the break line has the height of the text around it.
// - The tail keeps the text after the caret and a copy of the paragraph properties. At the
//   end of a paragraph the tail is empty and keeps the same style.
//
// In a table cell, the table splits instead (`tree-op-page-break-table.ts`).
//
// A tracked insertion (§17.13.5.18) marks the break run inserted, and marks inserted every new
// paragraph mark (§17.13.5.20): the head's and the break paragraph's. Reject then removes the
// break paragraph and joins the text again.

import {
  createNodeIdAllocator,
  findNode,
  insertChildren,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { usedParaIds, w14PrefixInScopeAt } from '../package/para-id.ts';
import { wmlFreshNamespaceContextAt } from '../package/wml-namespace.ts';
import { emptyParagraph, insertedMarkProperties } from './tree-op-insert-table.ts';
import { placeBreakInTable } from './tree-op-page-break-table.ts';
import {
  attributeValueOf,
  fromEdit,
  paragraphPropertiesNodeOf,
  parentOf,
  TEXT_DEPS,
} from './tree-op-nodes.ts';
import { nextRevisionId } from './tree-op-revision-ids.ts';
import type { TreeDocOp, TreeOpEffect, TreeOpResult } from './tree-op-types.ts';

type PageBreakOp = Extract<TreeDocOp, { op: 'insertPageBreak' }>;
type Apply = (part: OoxmlPart, op: TreeDocOp, options?: EditOptions) => TreeOpResult;

/** A paragraph with its own list numbering: `w:numPr` with a `w:numId` other than 0 (§17.9.18). */
function isNumbered(paragraph: OoxmlNode): boolean {
  const pPr = paragraphPropertiesNodeOf(paragraph);
  const numPr = pPr?.children.find(
    (child) => child.kind !== 'textValue' && child.localName === 'numPr'
  );
  if (!numPr || numPr.kind === 'textValue') return false;
  const numId = numPr.children.find(
    (child) => child.kind !== 'textValue' && child.localName === 'numId'
  );
  const value = attributeValueOf(numId, 'val');
  return value !== undefined && value !== '0';
}

function merged(effects: readonly TreeOpEffect[], extra: Partial<TreeOpEffect>): TreeOpEffect {
  const union = (pick: (effect: TreeOpEffect) => readonly string[]) => [
    ...new Set(effects.flatMap(pick)),
  ];
  return {
    dirty: union((effect) => effect.dirty),
    created: union((effect) => effect.created),
    deleted: union((effect) => effect.deleted),
    dependencyKeys: union((effect) => effect.dependencyKeys),
    impact: 'flow-structural',
    ...extra,
  };
}

/** Apply `insertPageBreak` with `ownParagraph`. The op is validated as a plain page break first. */
export function applyPageBreakParagraph(
  part: OoxmlPart,
  op: PageBreakOp,
  options: EditOptions | undefined,
  apply: Apply
): TreeOpResult {
  const paragraph = findNode(part, op.paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph')
    return { ok: false, reason: 'unknown-paragraph' };
  const effects: TreeOpEffect[] = [];
  let current = part;
  let failure: TreeOpResult | undefined;
  const step = (next: TreeDocOp): boolean => {
    const result = apply(current, next, options);
    if (!result.ok) {
      failure = result;
      return false;
    }
    current = result.part;
    effects.push(result.effect);
    return true;
  };
  const fail = (): TreeOpResult => failure ?? { ok: false, reason: 'tree-invariant' };

  // The break paragraph goes before `before`: the tail of a split, the paragraph itself when
  // the caret is at its start and no empty head stays behind, or a table (in a table cell).
  let before = op.paragraphId;
  let split: TreeOpEffect['split'];
  const inTable = placeBreakInTable(part, op.paragraphId, op.revision !== undefined, options);
  if (inTable && !inTable.ok) return inTable;
  if (inTable) {
    current = inTable.part;
    if (inTable.effect) effects.push(inTable.effect);
    before = inTable.before;
  } else if (op.offset > 0 || isNumbered(paragraph)) {
    if (!step({ op: 'splitParagraph', paragraphId: op.paragraphId, offset: op.offset })) {
      return fail();
    }
    split = effects[effects.length - 1]!.split;
    if (!split) return { ok: false, reason: 'tree-invariant' };
    before = split.tail;
    if (op.revision) {
      const mark: TreeDocOp = {
        op: 'setParagraphMarkRevision',
        paragraphId: op.paragraphId,
        kind: 'ins',
        revision: op.revision,
      };
      if (!step(mark)) return fail();
    }
  }

  const parent = parentOf(current, before);
  if (!parent) return { ok: false, reason: 'tree-invariant', detail: 'paragraph has no parent' };
  const nextId = createNodeIdAllocator(current);
  const wml = wmlFreshNamespaceContextAt(current, parent);
  const blank = emptyParagraph(
    w14PrefixInScopeAt(current, parent),
    `${op.paragraphId}:${op.offset}:page`,
    new Set(usedParaIds(current.root)),
    nextId,
    wml
  );
  const breakParagraph = op.revision
    ? {
        ...blank,
        children: [
          insertedMarkProperties(
            { id: options?.revisionIds?.() ?? nextRevisionId(current)(), revision: op.revision },
            nextId,
            wml
          ),
        ],
      }
    : blank;
  const index = parent.children.findIndex((child) => child.id === before);
  const placed = fromEdit(insertChildren(current, parent.id, index, [breakParagraph], options), {
    dirty: [parent.id],
    created: [breakParagraph.id],
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
  });
  if (!placed.ok) return placed;
  current = placed.part;
  effects.push(placed.effect);

  const id = breakParagraph.id;
  const unit: TreeDocOp = {
    op: 'insertPageBreak',
    paragraphId: id,
    offset: 0,
    ...(op.revision ? { revision: op.revision } : {}),
  };
  if (!step(unit)) return fail();
  const properties = op.runProperties ?? [];
  if (properties.length > 0) {
    if (!step({ op: 'setParagraphMarkProperties', paragraphId: id, properties })) return fail();
    if (!step({ op: 'setRunProperties', paragraphId: id, start: 0, end: 1, properties })) {
      return fail();
    }
  }
  return {
    ok: true,
    part: current,
    effect: merged(effects, {
      ...(split ? { split } : {}),
      caret: split
        ? { paragraphId: split.tail, offset: 0 }
        : { paragraphId: op.paragraphId, offset: inTable ? op.offset : 0 },
    }),
  };
}
