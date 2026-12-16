// Field locate walk: the fields of one paragraph whose cached results a refresh or a
// result write can address. Bounded, fail-closed, and in document order.

import {
  fieldOnOffAttribute,
  fldSimpleInstr,
  instrTextValue,
  isFldChar,
  isFldSimple,
  isInstrText,
  isDeletedInstrText,
  MAX_FIELD_INSTRUCTION_CHARS,
  MAX_FIELD_NESTING,
  parsedFieldScanOf,
} from '../package/field-nodes.ts';
import { MAX_INLINE_CONTAINER_DEPTH, nextInlineContainerDepth } from '../package/ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import { hardBreakKind } from '../package/hard-break.ts';

/** Node budget for one paragraph's locate walk (hostile fan-out fails closed to "not found"). */
const MAX_LOCATE_NODES = 4096;
const MAX_LOCATE_DEPTH = 16;

/**
 * One field whose cached result the refresh op can address, as the planner sees it.
 *
 * `rewritable` is the whole plainness contract: the field is unlocked (`w:fldLock`), its
 * boundaries sit under one parent, and the result region contains only plain runs.
 * Explicit updates can add the first run to an empty field (§17.16.2).
 * The planner never emits an update for a non-rewritable field, and the applier re-checks,
 * so a hand-crafted op degrades to a skip rather than a structural rewrite.
 */
export interface LocatedFieldResult {
  /**
   * The field's begin `w:fldChar` node, or the `w:fldSimple` element itself — the SAME key
   * the layout's calibration registry uses, so a planner can pair a located result with the
   * field's live-vs-cached verdict without a second identity vocabulary.
   */
  readonly fieldNodeId: string;
  /** Raw instruction text (concatenated `w:instrText`, or `@w:instr`). Never executed. */
  readonly instruction: string;
  /** The cached result's text (`w:t` values, `w:tab` as `\t`) — `''` when not rewritable. */
  readonly cachedText: string;
  readonly rewritable: boolean;
}

/** @internal A located field with the node ids a result rewrite needs. */
export interface LocatedField extends LocatedFieldResult {
  /** Whether the result could be rewritten if no pending insertion held the field. */
  readonly resultWritable?: boolean;
  /** Element whose child list holds the field (paragraph, hyperlink, …) or the fldSimple. */
  readonly containerId: string;
  /** Result runs in order; the first receives the new text, the rest lose theirs. */
  readonly resultRunIds: readonly string[];
  readonly emptyResultEndRunId?: string;
  readonly needsSeparator?: boolean;
  /** Nested instruction operands, in SLOT order. Only the enclosing result is writable. */
  readonly operands?: readonly LocatedField[];
}

// U+0000 is illegal in XML. A value from the file can never supply an operand slot.
// ECMA-376 Part 1 §17.16.2, fldChar (CT_FldChar, §17.16.18), instrText (CT_Text,
// §17.16.23) and fldSimple (CT_SimpleField, §17.16.19).
export const FIELD_OPERAND_SLOT = '\u0000';
export const MAX_FIELD_OPERANDS = 8;

interface LocateBudget {
  nodes: number;
  operands?: boolean;
}

function isElement(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue';
}

/** Text of one plain result run: `w:t` values, `w:tab` as `\t`, line breaks as `\n`. */
export function plainRunText(run: OoxmlElement): string {
  let text = '';
  for (const child of run.children) {
    if (child.kind === 'text') {
      for (const value of child.children) {
        if (value.kind === 'textValue') text += value.value;
      }
    } else if (child.kind === 'tab') {
      text += '\t';
    } else if (child.kind === 'hardBreak') {
      text += '\n';
    }
  }
  return text;
}

/**
 * Whether a run is PLAIN — only `w:rPr`, `w:t` and `w:tab` children, and an `w:rPr` free of
 * `w:rPrChange` (a tracked formatting change is revision markup the rewrite must not touch).
 * A computed refresh also admits line breaks, which it writes back as `w:br`; a form edit
 * does not.
 */
function isPlainResultRun(node: OoxmlNode, lineBreaks: boolean): node is OoxmlElement {
  if (node.kind !== 'run') return false;
  for (const child of node.children) {
    if (child.kind === 'runProperties') {
      const properties: readonly OoxmlNode[] = child.children;
      for (const property of properties) {
        if (property.kind !== 'textValue' && property.localName === 'rPrChange') return false;
      }
      continue;
    }
    if (child.kind === 'text') {
      if (child.children.some((value) => value.kind !== 'textValue')) return false;
      continue;
    }
    if (child.kind === 'tab') continue;
    if (lineBreaks && child.kind === 'hardBreak' && hardBreakKind(child) === 'line') continue;
    return false;
  }
  return true;
}

/** Whether a run holds exactly one field boundary (`w:fldChar`) beside its `w:rPr`. */
function isBoundaryOnlyRun(run: OoxmlElement, type: 'separate' | 'end'): boolean {
  let sawBoundary = false;
  for (const child of run.children) {
    if (child.kind === 'runProperties') continue;
    if (isFldChar(child, type) && !sawBoundary) {
      sawBoundary = true;
      continue;
    }
    return false;
  }
  return sawBoundary;
}

/**
 * Consume one complex field starting at `children[beginIndex]` (a run whose children include
 * the `begin` fldChar). Returns the located field, or null when the field does not close
 * inside this child list — nested fields, boundaries split across containers, and anything
 * else outside the plain shape either fail the locate or mark the field non-rewritable.
 */
function consumeComplexField(
  containerId: string,
  children: readonly OoxmlNode[],
  beginIndex: number,
  budget: LocateBudget,
  allowInstructionBookmarks = false,
  nesting = 1
): { field: LocatedField | null; nextIndex: number } {
  const beginRun = children[beginIndex] as OoxmlElement;
  const operands: LocatedField[] = [];
  let anchorId: string | null = null;
  let instruction = '';
  let locked = false;
  let plain = true;
  let phase: 'instruction' | 'result' = 'instruction';
  const resultRunIds: string[] = [];
  let cachedText = '';

  // The begin run itself: instruction text may share the run with the `begin` marker.
  for (const child of beginRun.children) {
    if (isFldChar(child, 'begin')) {
      if (anchorId !== null) return { field: null, nextIndex: beginIndex + 1 };
      anchorId = child.id;
      if (fieldOnOffAttribute(child, 'fldLock') === true) locked = true;
      continue;
    }
    if (child.kind === 'runProperties') continue;
    if (isInstrText(child)) {
      if (budget.operands && isDeletedInstrText(child)) plain = false;
      instruction += instrTextValue(child);
      continue;
    }
    // A second `begin` (nested field) or any other content makes the shape unsupported.
    return { field: null, nextIndex: beginIndex + 1 };
  }

  for (let index = beginIndex + 1; index < children.length; index += 1) {
    budget.nodes -= 1;
    if (budget.nodes <= 0) return { field: null, nextIndex: children.length };
    const node = children[index]!;
    // Legacy form fields place the named bookmark before their instruction.
    // Keep it in place; it is outside the rewritten result. Computed refresh stays strict.
    if (
      allowInstructionBookmarks &&
      phase === 'instruction' &&
      (node.kind === 'bookmarkStart' || node.kind === 'bookmarkEnd')
    )
      continue;
    if (
      budget.operands &&
      isElement(node) &&
      (isFldSimple(node) ||
        (node.kind === 'run' && node.children.some((child) => isFldChar(child, 'begin'))))
    ) {
      // Consume a whole child even if it is in a result. Its contents cannot become
      // independent writes when the surrounding field is unsupported or locked.
      if (nesting >= MAX_FIELD_NESTING) return { field: null, nextIndex: children.length };
      const child = isFldSimple(node)
        ? { field: locateSimpleField(node, true), nextIndex: index + 1 }
        : consumeComplexField(containerId, children, index, budget, false, nesting + 1);
      if (
        phase !== 'instruction' ||
        !child.field?.rewritable ||
        operands.length >= MAX_FIELD_OPERANDS ||
        instruction.length >= MAX_FIELD_INSTRUCTION_CHARS
      )
        plain = false;
      else {
        instruction += FIELD_OPERAND_SLOT;
        operands.push(child.field);
      }
      index = child.nextIndex - 1;
      continue;
    }
    // Only sibling RUNS are understood; a hyperlink, bookmark, SDT or revision wrapper
    // inside the field means the boundaries cannot be tracked here — fail the locate.
    if (node.kind !== 'run') return { field: null, nextIndex: index + 1 };
    if (node.children.some((child) => isFldChar(child, 'begin'))) {
      // A nested field anywhere within this one is out of scope for the rewrite.
      return { field: null, nextIndex: index + 1 };
    }
    if (node.children.some((child) => isFldChar(child, 'end'))) {
      if (!isBoundaryOnlyRun(node, 'end')) plain = false;
      if (anchorId === null) return { field: null, nextIndex: index + 1 };
      const rewritable =
        plain &&
        !locked &&
        (budget.operands ||
          phase === 'result' ||
          (allowInstructionBookmarks && instruction.trim().toUpperCase() === 'FORMDROPDOWN')) &&
        (!!budget.operands || resultRunIds.length > 0 || allowInstructionBookmarks);
      return {
        field: {
          fieldNodeId: anchorId,
          instruction,
          cachedText: rewritable ? cachedText : '',
          rewritable,
          containerId,
          resultRunIds,
          ...(operands.length ? { operands } : {}),
          ...(phase === 'instruction' ? { needsSeparator: true } : {}),
          ...(resultRunIds.length === 0 ? { emptyResultEndRunId: node.id } : {}),
        },
        nextIndex: index + 1,
      };
    }
    if (node.children.some((child) => isFldChar(child, 'separate'))) {
      if (phase !== 'instruction' || !isBoundaryOnlyRun(node, 'separate')) plain = false;
      phase = 'result';
      continue;
    }
    if (phase === 'instruction') {
      for (const child of node.children) {
        if (child.kind === 'runProperties') continue;
        if (isInstrText(child) && !(budget.operands && isDeletedInstrText(child)))
          instruction += instrTextValue(child);
        else plain = false;
      }
      continue;
    }
    if (!isPlainResultRun(node, !allowInstructionBookmarks)) {
      plain = false;
      continue;
    }
    resultRunIds.push(node.id);
    cachedText += plainRunText(node);
  }
  // The field never closed in this child list.
  return { field: null, nextIndex: children.length };
}

/** A `w:fldSimple`: the element is both anchor and result container. */
function locateSimpleField(node: OoxmlElement, allowEmpty = false): LocatedField {
  const instruction = fldSimpleInstr(node) ?? '';
  const locked = fieldOnOffAttribute(node, 'fldLock') === true;
  let plain = true;
  const resultRunIds: string[] = [];
  let cachedText = '';
  for (const child of node.children) {
    if (!isPlainResultRun(child, true)) {
      plain = false;
      continue;
    }
    resultRunIds.push(child.id);
    cachedText += plainRunText(child);
  }
  const rewritable = plain && !locked && (allowEmpty || resultRunIds.length > 0);
  return {
    fieldNodeId: node.id,
    instruction,
    cachedText: rewritable ? cachedText : '',
    rewritable,
    containerId: node.id,
    resultRunIds,
  };
}

function isDrawingContainer(node: OoxmlElement): boolean {
  return node.kind === 'drawing' || node.localName === 'drawing' || node.localName === 'pict';
}

/** A field under `w:ins` / `w:del` is revision content; the refresh leaves it untouched. */
function isRevisionContainer(node: OoxmlElement): boolean {
  return node.localName === 'ins' || node.localName === 'del';
}

const NO_IDS: ReadonlySet<string> = new Set();

function locateFieldsInContainer(
  container: OoxmlElement,
  depth: number,
  budget: LocateBudget,
  out: LocatedField[],
  allowInstructionBookmarks = false,
  insertions: 'skip' | 'enter' | 'inside' = 'skip',
  openFieldMarkerIds: () => ReadonlySet<string> = () => NO_IDS
): void {
  if (allowInstructionBookmarks ? depth >= MAX_INLINE_CONTAINER_DEPTH : depth > MAX_LOCATE_DEPTH)
    return;
  const children = container.children;
  // A field inside a pending insertion is read, never refreshed: its result belongs to the
  // proposal, so a rewrite would change what a reviewer accepts or rejects.
  const found = (field: LocatedField): LocatedField =>
    insertions === 'inside'
      ? { ...field, rewritable: false, resultWritable: field.rewritable }
      : field;
  let index = 0;
  while (index < children.length) {
    budget.nodes -= 1;
    if (budget.nodes <= 0) return;
    const node = children[index]!;
    if (!isElement(node)) {
      index += 1;
      continue;
    }
    if (isFldSimple(node)) {
      // The OUTER field only — content nested in a cached result is never live-refreshed.
      out.push(found(locateSimpleField(node, budget.operands)));
      index += 1;
      continue;
    }
    if (node.kind === 'run') {
      const begin = node.children.find((child) => isFldChar(child, 'begin'));
      if (begin && openFieldMarkerIds().has(begin.id)) {
        // A TOC (or other list field) that ends in a later paragraph: its result is ordinary
        // content here, so the fields nested in it are found on their own.
        index += 1;
        continue;
      }
      if (begin) {
        const consumed = consumeComplexField(
          container.id,
          children,
          index,
          budget,
          allowInstructionBookmarks
        );
        if (consumed.field) out.push(found(consumed.field));
        index = consumed.nextIndex;
        continue;
      }
      index += 1;
      continue;
    }
    const insertion = insertions !== 'skip' && node.localName === 'ins';
    if (!isDrawingContainer(node) && (!isRevisionContainer(node) || insertion)) {
      locateFieldsInContainer(
        node,
        allowInstructionBookmarks ? nextInlineContainerDepth(node, depth) : depth + 1,
        budget,
        out,
        allowInstructionBookmarks,
        insertion ? 'inside' : insertions,
        openFieldMarkerIds
      );
    }
    index += 1;
  }
}

/**
 * The fields inside one paragraph whose cached results this op could address, in document
 * order. Bounded walk; a paragraph past the budget answers what it found so far. With
 * `pendingInsertions`, fields inside a `w:ins` are listed too, as not rewritable.
 */
export function locateFieldResults(
  paragraph: OoxmlElement,
  allowInstructionBookmarks = false,
  pendingInsertions = false
): readonly LocatedFieldResult[] {
  return locatePlainFields(paragraph, allowInstructionBookmarks, pendingInsertions);
}

export function locatePlainFields(
  paragraph: OoxmlElement,
  allowInstructionBookmarks = false,
  pendingInsertions = false,
  operands = false
): LocatedField[] {
  const out: LocatedField[] = [];
  locateFieldsInContainer(
    paragraph,
    0,
    { nodes: MAX_LOCATE_NODES, operands },
    out,
    allowInstructionBookmarks,
    pendingInsertions ? 'enter' : 'skip',
    openFieldMarkerIdsOf(paragraph)
  );
  return out;
}

/** The markers of a list field that continues past this paragraph (see `parsedFieldScanOf`). */
function openFieldMarkerIdsOf(paragraph: OoxmlElement): () => ReadonlySet<string> {
  // Scanned at the first field `begin` only, so a paragraph without fields pays nothing.
  let ids: ReadonlySet<string> | undefined;
  return () =>
    (ids ??=
      paragraph.kind === 'paragraph'
        ? parsedFieldScanOf(paragraph as OoxmlParagraphNode).openFieldMarkerIds
        : NO_IDS);
}

/**
 * One field of a paragraph, by its anchor id, for a cached-result write by the editing API.
 *
 * The form-field locate rules apply: an empty result is writable (the write mints the result
 * run before `end`), and a result holding a line break is not. Fields inside a pending
 * insertion are found too; `resultWritable` then says whether the result itself could take
 * the write.
 */
export function locateFieldForResultWrite(
  paragraph: OoxmlElement,
  fieldNodeId: string
): LocatedField | null {
  const located: LocatedField[] = [];
  locateFieldsInContainer(
    paragraph,
    0,
    { nodes: MAX_LOCATE_NODES },
    located,
    true,
    'enter',
    openFieldMarkerIdsOf(paragraph)
  );
  return located.find((entry) => entry.fieldNodeId === fieldNodeId) ?? null;
}
