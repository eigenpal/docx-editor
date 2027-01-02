// Bounded scan of one paragraph for its LISTNUM fields, in reading order.
//
// The anchor of each field is the node id the field projection keys synthesis on: the begin
// `w:fldChar` of a complex field, or the `w:fldSimple` element. Only outermost fields count:
// a LISTNUM nested in another field's instruction or result is part of that field. A field
// inside a deletion does not count, because accepting the deletion removes it. A TOC, TOA,
// INDEX, or BIBLIOGRAPHY field open at the paragraph end is transparent, as in layout, so a
// LISTNUM in the first entry counts like one in a later entry.

import {
  fldSimpleInstr,
  isFldSimple,
  type OoxmlElement,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import { walkStoryParagraphs } from './story-paragraph-walk.ts';
import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { openListFieldMarkerTest } from '../store/package/field-nodes.ts';
import {
  MAX_INLINE_CONTAINER_DEPTH,
  nextInlineContainerDepth,
} from '../store/package/ooxml-shared.ts';
import {
  consumeScanNode,
  createFieldParseState,
  createScanBudget,
  effectiveFieldInstruction,
  ingestInstrTextBounded,
  isFldChar,
  isInstrText,
  MAX_STORY_FIELD_SCAN_DEPTH,
  onFldCharBegin,
  onFldCharEnd,
  onFldCharSeparate,
} from './field-instruction.ts';
import { parseListNumInstruction, type ListNumFieldSpec } from './field-listnum.ts';
import { isDrawingHost } from '../store/package/field-ref-text.ts';
import { isRevisionWrapper, revisionAttributionOf } from './revision-projection.ts';

/** Most LISTNUM fields counted in one paragraph; later ones keep their previous rendering. */
const MAX_LISTNUM_FIELDS_PER_PARAGRAPH = 64;

/** One LISTNUM field of a paragraph. */
export interface ScannedListNumField {
  readonly anchorId: string;
  readonly spec: ListNumFieldSpec;
}

const NO_FIELDS: readonly ScannedListNumField[] = Object.freeze([]);
const scans = new WeakMap<OoxmlElement, readonly ScannedListNumField[]>();
const signatures = new WeakMap<readonly ScannedListNumField[], string>();

/** Whether a deletion encloses the content: then it does not exist once changes resolve. */
function isDeletion(node: OoxmlElement): boolean {
  const kind = revisionAttributionOf(node)?.kind;
  return kind === 'delete' || kind === 'moveFrom';
}

/** The paragraph's LISTNUM fields, memoized per immutable paragraph node. */
export function listNumFieldsOf(paragraph: OoxmlElement): readonly ScannedListNumField[] {
  const memo = scans.get(paragraph);
  if (memo) return memo;
  // A LISTNUM field (§17.16.5.33) needs a w:fldChar (CT_FldChar, §17.16.18) or a
  // w:fldSimple (CT_SimpleField, §17.16.19). The cached content flags already
  // answer that, so a paragraph without either skips the walk.
  if (!(paragraphContentFlags(paragraph) & FIELD)) return NO_FIELDS;
  let fields: ScannedListNumField[] | null = null;
  const budget = createScanBudget();
  const field = createFieldParseState();
  let beginId: string | null = null;
  let captured = false;
  let deletedDepth = 0;
  // An open TOC's markers are skipped: the fields of its first entry are outermost here.
  const isOpenListFieldMarker = openListFieldMarkerTest(paragraph);

  const capture = (): void => {
    if (captured || field.nesting !== 1 || field.phase !== 'instruction') return;
    if (field.nestingOverflow || beginId === null) return;
    captured = true;
    const effective = effectiveFieldInstruction(field);
    if (effective.overflow || deletedDepth > 0) return;
    const spec = parseListNumInstruction(effective.instruction);
    if (spec && (fields?.length ?? 0) < MAX_LISTNUM_FIELDS_PER_PARAGRAPH) {
      (fields ??= []).push({ anchorId: beginId, spec });
    }
  };

  const visit = (node: OoxmlNode, depth: number, containerDepth: number): void => {
    if (node.kind === 'textValue') return;
    if (containerDepth >= MAX_INLINE_CONTAINER_DEPTH) return;
    if (budget.exhausted || depth > MAX_STORY_FIELD_SCAN_DEPTH) return;
    if (node.kind === 'run') {
      for (const grand of node.children) {
        if (!consumeScanNode(budget)) return;
        if (isOpenListFieldMarker(grand)) continue;
        if (isFldChar(grand, 'begin')) {
          onFldCharBegin(field);
          if (field.nesting === 1) {
            beginId = grand.id;
            captured = false;
          }
        } else if (isInstrText(grand)) {
          ingestInstrTextBounded(field, grand, budget, depth + 1);
        } else if (isFldChar(grand, 'separate')) {
          capture();
          onFldCharSeparate(field);
        } else if (isFldChar(grand, 'end')) {
          capture();
          onFldCharEnd(field);
        }
      }
      return;
    }
    if (isFldSimple(node)) {
      const spec = field.nesting === 0 ? parseListNumInstruction(fldSimpleInstr(node) ?? '') : null;
      if (spec && deletedDepth === 0 && (fields?.length ?? 0) < MAX_LISTNUM_FIELDS_PER_PARAGRAPH) {
        (fields ??= []).push({ anchorId: node.id, spec });
      }
      return;
    }
    if (isDrawingHost(node)) return;
    if (!consumeScanNode(budget)) return;
    const deletion = isRevisionWrapper(node) && isDeletion(node);
    if (deletion) deletedDepth += 1;
    const nextDepth = nextInlineContainerDepth(node, containerDepth);
    for (const child of node.children) visit(child, depth + 1, nextDepth);
    if (deletion) deletedDepth -= 1;
  };
  for (const child of paragraph.children) {
    if (!consumeScanNode(budget)) break;
    visit(child, 1, 0);
  }
  const result = fields ?? NO_FIELDS;
  scans.set(paragraph, result);
  return result;
}

/** A value equal for two paragraphs exactly when their LISTNUM fields count alike. */
export function listNumSignatureOf(paragraph: OoxmlElement): string {
  const fields = listNumFieldsOf(paragraph);
  if (fields.length === 0) return '';
  let signature = signatures.get(fields);
  if (signature === undefined) {
    signature = JSON.stringify(
      fields.map((f) => [f.anchorId, f.spec.name, f.spec.level, f.spec.start])
    );
    signatures.set(fields, signature);
  }
  return signature;
}

// A change to one w:tc (CT_Tc, ECMA-376 Part 1, 17.4.65) replaces its
// containing w:tbl. Keep the LISTNUM (§17.16.5.33) exclusion for each
// unchanged w:tr (CT_Row, §17.4.78), including nested table content.
const rowHasField = new WeakMap<OoxmlElement, boolean>();
const blockHasListNum = new WeakMap<OoxmlElement, boolean>();

/**
 * Whether the block holds an instruction text or a simple field anywhere. A LISTNUM field
 * needs `w:instrText` (CT_Text, 17.16.23), `w:delInstrText` (CT_Text, 17.16.13), or
 * `w:fldSimple` (CT_SimpleField, 17.16.19), the nodes the paragraph scan reads, so a block
 * without any of them needs no paragraph scan. Most blocks of a long document have no field, and
 * this walk only tests each node's kind and name, with no field state.
 */
function mayHoldField(block: OoxmlElement, checkRows = true): boolean {
  const stack: OoxmlNode[] = [block];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'textValue') continue;
    if (checkRows && node.kind === 'tableRow') {
      let field = rowHasField.get(node);
      if (field === undefined) {
        field = mayHoldField(node, false);
        rowHasField.set(node, field);
      }
      if (field) return true;
      continue;
    }
    if (isInstrText(node) || isFldSimple(node)) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
}

/** Whether any paragraph of the story's blocks holds a LISTNUM field; memoized per block. */
export function storyHasListNumFields(blocks: readonly OoxmlElement[]): boolean {
  for (const block of blocks) {
    let has = blockHasListNum.get(block);
    if (has === undefined) {
      has =
        mayHoldField(block) &&
        walkStoryParagraphs([block], 8, true).some(
          (paragraph) => listNumFieldsOf(paragraph).length > 0
        );
      blockHasListNum.set(block, has);
    }
    if (has) return true;
  }
  return false;
}
