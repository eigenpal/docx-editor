import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';
import { isFldChar, type AllowlistedPageField } from './field-instruction.ts';
import { projectPageFieldValue } from './field-page-furniture.ts';
import type { FieldAtomMarker, PendingFieldProjection } from './field-pieces.ts';
import type { HeaderFooterLayoutPageContext, HeaderFooterStoryLayout } from './hf-layout.ts';
import { copyLineHangingPunctuation } from './line-hanging-punctuation.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';

// Only the normal field evaluator can authorize a replacement. Never infer
// a field from its digits, or parse an instruction a second time.
const decimalFields = new WeakMap<FieldAtomMarker, AllowlistedPageField>();

/** PAGE, NUMPAGES and SECTIONPAGES (ECMA-376 Part 1 §§17.16.5.44,
 * 17.16.5.42, 17.16.5.55) with no formula, picture or number switch. */
export function noteDecimalField(marker: FieldAtomMarker, pending: PendingFieldProjection): void {
  const { kind, pageSwitches } = pending;
  if (
    kind &&
    !pending.hasNestedField &&
    !marker.formField &&
    !pageSwitches.formula &&
    pageSwitches.numberFormat === undefined &&
    pageSwitches.picture === undefined
  )
    decimalFields.set(marker, kind);
}

// A single w:p (CT_P, §17.3.1.22) of w:r runs (CT_R, §17.3.2.25).
// Count every w:fldChar begin (CT_FldChar, §17.16.18), including fields
// with no visible result. Each must have exactly one known span below.
function countFields(blocks: readonly OoxmlElement[]): number {
  const p = blocks[0];
  if (blocks.length !== 1 || p?.kind !== 'paragraph' || p.children.length > 64) return 0;
  let fields = 0;
  for (const run of p.children) {
    if (run.kind === 'paragraphProperties') continue;
    if (run.kind !== 'run' || run.children.length > 32) return 0;
    for (const node of run.children) {
      switch (node.kind) {
        case 'fldChar':
          if (isFldChar(node, 'begin')) fields++;
          break;
        case 'runProperties':
        case 'text':
        case 'instrText':
        case 'tab':
          break;
        default:
          return 0;
      }
    }
  }
  return fields;
}

function sameMetrics(span: StyleSpanRecord, text: string, measurer: TextMeasurer): boolean {
  if (text === span.text) return true;
  if (text.length !== span.text.length || !/^[0-9]{1,10}$/.test(text)) return false;
  const { style } = span;
  if (
    measurer.measure(span.text, style) !== span.box.width ||
    measurer.measure(text, style) !== span.box.width ||
    measurer.faceCovers?.(text, style) === false
  )
    return false;
  const a = measurer.lineMetrics(style, span.text);
  const b = measurer.lineMetrics(style, text);
  return a.height === b.height && a.baseline === b.baseline;
}

function decimalContext(ctx: HeaderFooterLayoutPageContext | undefined) {
  // w:pgNumType (CT_PageNumber, ECMA-376 Part 1 §17.6.12).
  return !!ctx && !ctx.characterStyleValues && (!ctx.format || ctx.format === 'decimal');
}

/**
 * One measured line of a w:hdr or w:ftr (CT_HdrFtr, §§17.10.4, 17.10.3).
 * Equal digit counts alone do not preserve a right-aligned w:tab
 * (CT_Empty, §17.3.3.32). Check each advance in the actual face.
 * A new width, line height or field shape takes the full layout path.
 */
export function pageNumberLine(blocks: readonly OoxmlElement[]) {
  const count = countFields(blocks);
  if (!count || count > 8) return;
  // The story cache alone controls how many page contexts survive.
  let saved: WeakRefOf<HeaderFooterStoryLayout> | undefined;
  return {
    remember(story: HeaderFooterStoryLayout, ctx: HeaderFooterLayoutPageContext | undefined) {
      if (!decimalContext(ctx) || story.anchoredDrawings?.length || story.positionedContent) return;
      const block = story.fragments[0];
      if (story.fragments.length !== 1 || block?.kind !== 'paragraph' || block.lines.length !== 1)
        return;
      const line = block.lines[0]!;
      if (line.spans.length > 64 || line.drawings?.length || block.marker) return;
      const seen = new Set<FieldAtomMarker>();
      for (const span of line.spans) {
        if (!span.fieldAtom && !span.projected) continue;
        if (
          !span.fieldAtom ||
          !span.projected ||
          !decimalFields.has(span.fieldAtom) ||
          seen.has(span.fieldAtom) ||
          span.link ||
          span.fontSlot ||
          span.syntheticBold ||
          span.caretEdges ||
          span.glyphOffsetPt !== undefined ||
          span.style.shaping?.direction === 'rtl' ||
          span.style.verticalAlign !== 'baseline' ||
          span.range.end !== span.range.start + 1 ||
          !/^[0-9]{1,10}$/.test(span.text)
        )
          return;
        seen.add(span.fieldAtom);
      }
      if (seen.size === count) saved = weakRefOf(story);
    },
    project(
      ctx: HeaderFooterLayoutPageContext,
      measurer: TextMeasurer
    ): HeaderFooterStoryLayout | undefined {
      const template = saved?.deref();
      if (!template || !decimalContext(ctx)) return;
      const block = template.fragments[0]!;
      if (block.kind !== 'paragraph') return;
      const line = block.lines[0]!;
      const spans = [...line.spans];
      for (const [i, span] of spans.entries()) {
        if (!span.fieldAtom) continue;
        const text = projectPageFieldValue(decimalFields.get(span.fieldAtom)!, ctx);
        if (!sameMetrics(span, text, measurer)) return;
        if (span.text !== text) spans[i] = { ...span, text };
      }
      const projected = copyLineHangingPunctuation(line, { ...line, spans });
      return { ...template, fragments: [{ ...block, lines: [projected] }] };
    },
  };
}
