// Recalculate only local arithmetic after a real form edit. w:calcOnExit
// (CT_OnOff, ECMA-376 Part 1 §17.16.6) permits one update per editing
// command. No macro, link, field operand, or external resource is evaluated.
import { listBookmarks } from '../package/bookmark-list.ts';
import { bookmarkNameKey } from '../package/bookmark-names.ts';
import { legacyFormFieldDataOf } from '../package/field-nodes.ts';
import { legacyFormOptions } from '../package/legacy-form-options.ts';
import { findNode } from '../package/ooxml-edit.ts';
import type { OoxmlPart } from '../package/ooxml-tree.ts';
import { FIELD, paragraphContentFlags } from '../package/paragraph-content-flags.ts';
import { bodyStoryRoot, storyParagraphs } from '../package/story-blocks.ts';
import { inBodyToc } from '../package/toc-detect.ts';
import { hidingStylesOf, type HidingStyles } from '../package/hiding-styles.ts';
import { formContextReader, visibleProperties } from './form-context.ts';
import { bookmarkRangeText } from '../package/field-ref-text.ts';
import { paragraphTextOf } from './paragraph-model-text.ts';
import { textFormFieldsOf } from './text-form-fields.ts';
import { supportsTextFormField } from './text-form-field-options.ts';
import { contentControlEditRefusal } from './tree-op-content-controls.ts';
import { locatePlainFields } from './tree-op-field-locate.ts';
import {
  fieldResultUpdateRefusal,
  MAX_FIELD_RESULT_UPDATES,
  MAX_FIELD_RESULT_TEXT_CHARS,
  type RefreshFieldResultsOp,
} from './tree-op-field-results.ts';
import type { TreeDocOp } from './tree-op-types.ts';
import { calculateField } from './field-arithmetic.ts';
import { readDocumentProtection } from '../package/document-protection.ts';
import { sessionStylesRootOf } from '../package/ooxml-indexes.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { ContentLockPolicy } from '../package/ooxml-edit.ts';
import { applyTreeOp } from './tree-ops.ts';
import { ORIGIN_IDS } from '../registry/frozen-ids.ts';

type Source = { paragraphId: string; fieldNodeId: string };
type FormValue = NonNullable<ReturnType<typeof valueOf>>;
export type FormInputs = Map<string, Source & { value: string; index?: number }>;

function valueOf(part: OoxmlPart, source: Source) {
  const { paragraphId, fieldNodeId } = source;
  const begin = findNode(part, fieldNodeId);
  if (!begin) return;
  const data = legacyFormFieldDataOf(begin);
  if (data?.kind === 'checkbox') return { value: data.checked ? '1' : '0' };
  if (data?.kind === 'dropdown')
    return { value: data.entries[data.selectedIndex] ?? '', index: data.selectedIndex };
  const node = findNode(part, paragraphId);
  if (node?.kind !== 'paragraph') return;
  const field = textFormFieldsOf(node).find((f) => f.fieldNodeId === fieldNodeId);
  // w:enabled (CT_OnOff §17.16.14) only applies during protected filling.
  // The forms gate has already checked the user's right to change this value.
  if (!field || !supportsTextFormField(field)) return;
  const value = paragraphTextOf(part, paragraphId)?.slice(field.start, field.end);
  if (value !== undefined) return { value, field, node };
}

// A number copied from a hidden run into a visible field would
// disclose text. Decline the input if its formatting is ambiguous.
function visibleInput(node: OoxmlPart['root'], hiding: HidingStyles, start: string, end: string) {
  let remaining = 4096;
  let inside = false;
  let done = false;
  function check(item: OoxmlPart['root'], depth: number): boolean {
    if (--remaining < 0 || depth > 32) return false;
    if (item.id === start) inside = true;
    if (item.id === end && inside) done = true;
    if (done || item.kind === 'revisionDelete') return true;
    if (inside && item.localName === 'rPr') return visibleProperties(item, hiding);
    if (inside && (item.localName === 'moveFrom' || item.localName === 'moveTo')) return false;
    for (const child of item.children) {
      if (child.kind !== 'textValue' && !check(child, depth + 1)) return false;
      if (done) break;
    }
    return true;
  }
  return check(node, 0) && done;
}

// Each action can replace a result with a deletion followed by an insertion.
// Save the initial value once, before the working part takes over its node index.
export function rememberFormInput(
  inputs: FormInputs | undefined,
  part: OoxmlPart,
  op: TreeDocOp,
  settings: OoxmlPart | null | undefined,
  origin: string,
  protectedFieldId?: string
): FormInputs | undefined {
  let source: Source;
  if (
    op.op === 'setLegacyCheckbox' ||
    op.op === 'setLegacyDropdown' ||
    op.op === 'setTextFormFieldDefault' ||
    op.op === 'commitTextFormField'
  ) {
    source = op;
  } else if ((op.op === 'insertText' || op.op === 'deleteText') && !op.revision) {
    const paragraph = findNode(part, op.paragraphId);
    if (paragraph?.kind !== 'paragraph' || !(paragraphContentFlags(paragraph) & FIELD))
      return inputs;
    const start = op.op === 'insertText' ? op.offset : op.start;
    const end = op.op === 'insertText' ? op.offset : op.end;
    const fieldNodeId =
      protectedFieldId ??
      op.textFormFieldId ??
      textFormFieldsOf(paragraph).find((field) => start >= field.start && end <= field.end)
        ?.fieldNodeId;
    if (!fieldNodeId) return inputs;
    source = { paragraphId: op.paragraphId, fieldNodeId };
  } else return inputs;

  // w:ffData (CT_FFData §17.16.17) and w:textInput (CT_FFTextInput
  // §17.16.33). Only local, untracked fills qualify.
  if (
    inputs?.has(source.fieldNodeId) ||
    (inputs && inputs.size >= MAX_FIELD_RESULT_UPDATES) ||
    (origin !== ORIGIN_IDS.mutationHuman &&
      origin !== ORIGIN_IDS.mutationAgent &&
      origin !== ORIGIN_IDS.mutationServer) ||
    !legacyFormOptions(findNode(part, source.fieldNodeId) ?? undefined)?.recalculate
  )
    return inputs;
  // w:documentProtection (CT_DocProtect §17.15.1.29, ST_DocProtect §17.18.18).
  // The forms gate has already checked the requested input edit.
  const protection = readDocumentProtection(settings?.root);
  if (protection.enforced && protection.edit !== 'forms') return inputs;
  const previous = valueOf(part, source);
  if (!previous) return inputs;
  inputs ??= new Map();
  inputs.set(source.fieldNodeId, {
    paragraphId: source.paragraphId,
    fieldNodeId: source.fieldNodeId,
    value: previous.value,
    ...(previous.index !== undefined ? { index: previous.index } : {}),
  });
  return inputs;
}

// Only the unique bookmark around a changed text input can supply a number
// (§17.16.3.2, w:bookmarkStart CT_Bookmark §17.13.6.2 and
// w:bookmarkEnd CT_MarkupRange §17.13.6.1).
function inputNumbers(part: OoxmlPart, inputs: Map<string, FormValue>, hiding: HidingStyles) {
  const values = new Map<string, string>();
  for (const entry of listBookmarks(part)) {
    const current = inputs.get(entry.startNodeId);
    if (
      !current?.field ||
      entry.copies !== 1 ||
      current.value.length > 64 ||
      current.node.id !== entry.start.paragraphId ||
      current.node.id !== entry.end.paragraphId ||
      !current.field.chromeIds.includes(entry.endNodeId) ||
      !visibleInput(current.node, hiding, entry.startNodeId, entry.endNodeId)
    )
      continue;
    // Read the same digits as a manual field update. Deleted text occupies
    // model offsets but must never contribute to a number.
    const value = bookmarkRangeText(current.node, entry.name);
    if (value && value.length <= 64) values.set(bookmarkNameKey(entry.name), value);
  }
  return values;
}

function formCalculation(
  next: OoxmlPart,
  inputs: FormInputs,
  hiding: HidingStyles
): RefreshFieldResultsOp | undefined {
  if (hiding.all) return;
  const readContext = formContextReader('calculation', hiding);
  let changed = false;
  const byMarker = new Map<string, FormValue>();
  for (const source of inputs.values()) {
    const current = valueOf(next, source);
    if (
      !current ||
      (source.value === current.value && source.index === current.index) ||
      !legacyFormOptions(findNode(next, source.fieldNodeId) ?? undefined)?.recalculate ||
      !readContext(next, source.fieldNodeId)
    )
      continue;
    changed = true;
    if (current.field) for (const id of current.field.chromeIds) byMarker.set(id, current);
  }
  if (!changed) return;
  const body = bodyStoryRoot(next);
  if (!body) return;
  let numbers: Map<string, string> | undefined;
  function bookmark(name: string) {
    if (!byMarker.size) return null;
    numbers ??= inputNumbers(next, byMarker, hiding);
    return numbers.get(bookmarkNameKey(name)) ?? null;
  }
  const updates: RefreshFieldResultsOp['updates'][number][] = [];
  // Bound the search separately from the write. A saved or unsupported
  // formula cannot cancel an earlier update or use one of its slots.
  let remaining = 4096;
  const result = (): RefreshFieldResultsOp | undefined =>
    updates.length ? { op: 'refreshFieldResults', updates } : undefined;
  for (const paragraph of storyParagraphs(body)) {
    if (paragraph.kind !== 'paragraph' || !(paragraphContentFlags(paragraph) & FIELD)) continue;
    // w:fldSimple (CT_SimpleField §17.16.19) and w:fldChar
    // (CT_FldChar §17.16.18) must have a plain, unlocked result.
    let permitted: boolean | undefined;
    for (const field of locatePlainFields(paragraph)) {
      if (!field.rewritable || !field.instruction.trimStart().startsWith('=')) continue;
      if (--remaining < 0) return result();
      // §17.16.3. Use only scalar arithmetic and numeric input. Omit
      // switches, quoted strings, table ranges and nested instructions.
      if (
        field.instruction.length > 512 ||
        // A function such as DEFINED cannot distinguish an unavailable
        // bookmark from an absent one. Keep its saved result.
        /[\p{L}_]\s*\(/u.test(field.instruction) ||
        !/^\s*=[\s\p{L}\p{N}_.+*/^()%-]+$/u.test(field.instruction)
      )
        continue;
      const context = readContext(next, field.fieldNodeId);
      if (!context) continue;
      const text = calculateField(field.instruction.trim(), {
        // A1 in a table names a cell before it names a bookmark
        // (§17.16.3.5). Leave cell references for manual updates.
        cells: context === 'table' ? () => null : undefined,
        operand: () => null,
        bookmark,
        separator: null,
      })?.display;
      if (!text || text.length > MAX_FIELD_RESULT_TEXT_CHARS || text === field.cachedText) continue;
      const update = { paragraphId: paragraph.id, fieldNodeId: field.fieldNodeId, text };
      // The store checks inline locks too. Exclude an unwritable paragraph
      // before it can cancel the updates of unrelated paragraphs.
      permitted ??=
        !inBodyToc(next, paragraph.id) &&
        !fieldResultUpdateRefusal(next, paragraph.id) &&
        !contentControlEditRefusal(next, { op: 'refreshFieldResults', updates: [update] });
      if (!permitted) break;
      updates.push(update);
      if (updates.length === MAX_FIELD_RESULT_UPDATES) return result();
    }
  }
  return result();
}

// The caller never supplies a replacement result. Recompute from the final
// working part and validate the generated writes, including content locks.
// Explicit refreshFieldResults requests still use the normal protection rules.
export function applyFormCalculation(
  pkg: OoxmlPackage,
  inputs: FormInputs,
  contentLockPolicy?: ContentLockPolicy
) {
  const part = pkg.parts.get(pkg.mainDocumentPart);
  if (!part) return;
  const update = formCalculation(part, inputs, hidingStylesOf(sessionStylesRootOf(pkg)));
  if (!update) return;
  const result = applyTreeOp(part, update, {
    deferValidation: true,
    ...(contentLockPolicy ? { contentLockPolicy } : {}),
  });
  return result.ok ? result : undefined;
}
