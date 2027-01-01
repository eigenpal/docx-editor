// Recalculate only local arithmetic after a real form edit. w:calcOnExit
// (CT_OnOff, ECMA-376 Part 1 §17.16.6) permits one update per editing
// command. No macro, link, field operand, or external resource is evaluated.
import { listBookmarks } from '../store/package/bookmark-list.ts';
import { bookmarkNameKey } from '../store/package/bookmark-names.ts';
import { legacyFormFieldDataOf } from '../store/package/field-nodes.ts';
import { legacyFormOptions } from '../store/package/legacy-form-options.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import { bodyStoryRoot, storyParagraphs } from '../store/package/story-blocks.ts';
import { inBodyToc } from '../store/package/toc-detect.ts';
import { hidingStylesOf, type HidingStyles } from '../store/package/hiding-styles.ts';
import { formContextReader, visibleProperties } from '../store/store/form-context.ts';
import { bookmarkRangeText } from './field-ref-text.ts';
import { paragraphTextOf } from '../store/store/paragraph-model-text.ts';
import { textFormFieldsOf } from '../store/store/text-form-fields.ts';
import { contentControlEditRefusal } from '../store/store/tree-op-content-controls.ts';
import { locatePlainFields } from '../store/store/tree-op-field-locate.ts';
import {
  fieldResultUpdateRefusal,
  MAX_FIELD_RESULT_UPDATES,
  MAX_FIELD_RESULT_TEXT_CHARS,
  type RefreshFieldResultsOp,
} from '../store/store/tree-op-field-results.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import { evaluateExpression } from './field-expressions.ts';

type Source = { paragraphId: string; fieldNodeId: string };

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
  if (!field?.enabled) return;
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

// Text, checkbox, and dropdown input (§§17.16.5.20–17.16.5.22).
// No story scan on an ordinary edit or when calculation is off.
export function formCalculation(
  part: OoxmlPart,
  ops: readonly TreeDocOp[],
  active: Source | null,
  styles?: () => OoxmlPart['root'] | null
) {
  const first = ops[0];
  if (!first) return;
  let source: Source;
  if (first.op === 'setLegacyCheckbox' || first.op === 'setLegacyDropdown') source = first;
  else if (
    active &&
    ops.some((op) => op.op === 'insertText' || op.op === 'deleteText') &&
    ops.every(
      (op) =>
        (op.op === 'insertText' || op.op === 'deleteText' || op.op === 'setRunProperties') &&
        !op.revision &&
        op.paragraphId === active.paragraphId
    )
  )
    source = active;
  else return;
  if (!legacyFormOptions(findNode(part, source.fieldNodeId) ?? undefined)?.recalculate) return;
  const previous = valueOf(part, source);
  const hiding = hidingStylesOf(styles?.() ?? null);
  const readContext = formContextReader('calculation', hiding);
  if (!previous || hiding.all || !readContext(part, source.fieldNodeId)) return;
  return (next: OoxmlPart): RefreshFieldResultsOp | undefined => {
    const current = valueOf(next, source);
    if (!current || (previous.value === current.value && previous.index === current.index)) return;
    const body = bodyStoryRoot(next);
    if (!body) return;
    // Only the unique bookmark around this text input can supply a number
    // (§17.16.3.2, w:bookmarkStart CT_Bookmark §17.13.6.2 and
    // w:bookmarkEnd CT_MarkupRange §17.13.6.1).
    let input: { key: string; value: string } | null | undefined;
    function bookmark(name: string) {
      const field = current?.field;
      if (!field || !current || current.value.length > 64) return null;
      if (input === undefined) {
        input = null;
        for (const entry of listBookmarks(next))
          if (
            entry.copies === 1 &&
            entry.start.paragraphId === source.paragraphId &&
            entry.end.paragraphId === source.paragraphId &&
            field.chromeIds.includes(entry.startNodeId) &&
            field.chromeIds.includes(entry.endNodeId)
          ) {
            if (!visibleInput(current.node, hiding, entry.startNodeId, entry.endNodeId))
              return null;
            // Use the same displayed digits as a manual field update.
            // Deleted text is part of model offsets, not a number.
            const value = bookmarkRangeText(current.node, entry.name);
            if (value && value.length <= 64) input = { key: bookmarkNameKey(entry.name), value };
            break;
          }
      }
      return input?.key === bookmarkNameKey(name) ? input.value : null;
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
        const text = evaluateExpression(field.instruction, {
          // A1 in a table names a cell before it names a bookmark
          // (§17.16.3.5). Leave cell references for manual updates.
          cells: context === 'table' ? () => null : undefined,
          values: [],
          bookmark,
          separator: null,
        });
        if (!text || text.length > MAX_FIELD_RESULT_TEXT_CHARS || text === field.cachedText)
          continue;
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
  };
}
