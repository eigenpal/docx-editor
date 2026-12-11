/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { createGlyphBatch } from './glyph-batch.ts';
import type { ResolvedRevisionMarkup } from '@docx-editor.dev/core/editor';
import { markupColor, spanMarkup, type RowRevision } from './revision-markup.ts';
import { PDFName, type PDFDocument, type PDFPage, type PDFRef } from 'pdf-lib';
import type {
  FontBackedExportCapabilities,
  ExportAdmittedFontIdentity,
} from '@docx-editor.dev/core/export';
import {
  automaticTextColor,
  baselineShiftPtOf,
  depthBelowGlyphs,
  noteSeparatorRuleBox,
  glyphSizeFactorOf,
  styleForFontSlot,
  SYNTHETIC_BOLD_ADVANCE_EM,
  TAB_LEADER_GLYPH,
  tabLeaderPattern,
  type BlockFragmentRecord,
  type LayoutBox,
  type SemanticSpanVisit,
  type ShapedRun,
} from '@docx-editor.dev/core/layout';
import { lineEndBlankWidth } from '@docx-editor.dev/core/output';
import { ownedGapAfter } from './owned-gap.ts';
import { legacyCheckboxOperators } from './legacy-checkbox.ts';
import { paragraphGridOffsetX } from './paragraph-grid-origin.ts';
import { EmbeddedFace } from './fonts.ts';
import { paintedBaselineUnits, PDF_PAINT_GRID_PT, shiftedBaselinePt } from './baseline-grid.ts';

export { paintedBaselineFromTop, snapToGrid } from './baseline-grid.ts';
import { colorGlyph, glyphOutline, type ColorGlyphLayer } from './color-glyphs.ts';
import {
  color,
  flateStream,
  number as n,
  pageHeight,
  rect,
  roundedCoordinate,
  Work,
} from './context.ts';
import { outlineOperators, type OutlinePlacement } from './outline-placement.ts';
import { missingGlyphHint } from './font-provisioning.ts';
import { composedPairOr } from './sound-mark-text.ts';

/** The named highlight colours. A run with one paints it in place of its shading. */
const HIGHLIGHT_NAME =
  /^(?:black|blue|cyan|green|magenta|red|yellow|white|lightGray|dark(?:Blue|Cyan|Gray|Green|Magenta|Red|Yellow))$/;

/**
 * Drawn size of a run in half points, after any superscript or subscript reduction.
 *
 * `w:sz` is authored in half points, and the reduction applies in that unit: an 11pt script
 * run is `round(22 * 0.65) = 14` half points, which is 7pt and draws at 6.96pt. Reducing the
 * point size instead gives 7.15pt and draws 7.20, a whole device unit away. Eleven
 * measured base sizes from 8pt to 24pt fit this and fit no rule applied to points.
 *
 * Paint only. Layout keeps its own script scale, so advances and line breaking do not move;
 * applying this reduction to layout instead made `footnote-overlap-regression.docx` worse
 * against its expected render, from 0.906% to 2.160%.
 */
function reducedHalfPoints(fontSizePt: number, factor: number): number {
  const authored = Math.max(1, Math.round(fontSizePt * 2));
  return factor === 1 ? authored : Math.max(1, Math.round(authored * factor));
}

/**
 * The synthetic style for a face that lacks the requested weight or slant, as measured on
 * the PDF output of single-weight faces (Noto Sans Arabic, Noto Sans Math) at 10pt and
 * 20pt. Bold fills and strokes the outline (`2 Tr`) with a line of `size / 50 + 0.12` points,
 * draws it 1/1.02 as tall, and raises the baseline by half the line over 1.02. Italic skews the
 * text matrix by 87/256 of its height. Synthetic bold also widens its advances by about
 * 0.018em; layout does not model that, so paint keeps layout's advances.
 */
const SYNTHETIC_ITALIC_SKEW = 87 / 256;
const SYNTHETIC_BOLD_VERTICAL = 1 / 1.02;
const syntheticBoldStrokePt = (size: number): number => size / 50 + 0.12;

const rightToLeftLines = new WeakMap<SemanticSpanVisit['line'], boolean>();

/** Whether every span of a line with visible text is at a right-to-left bidi level. */
function rightToLeftOnly(line: SemanticSpanVisit['line']): boolean {
  let known = rightToLeftLines.get(line);
  if (known === undefined) {
    known = line.spans.every(
      (span) => !/\S/u.test(span.text) || (span.style.shaping?.level ?? 0) % 2 === 1
    );
    rightToLeftLines.set(line, known);
  }
  return known;
}

/**
 * Pen positions for a run, summed from the UNROUNDED advances.
 *
 * A glyph's position is the running sum of the advances before it, written either as the `Tm`
 * that opens its batch or as the `TJ` adjustment that precedes it. `ShapedGlyph.originX` is that sum over advances already rounded to
 * the fixed-point grid, which biases every instance of a character the same way: the error
 * does not cancel, it grows with the glyph count. Summing before rounding and rounding once,
 * at the absolute position, removes it. Worth 0.0022pt at the end of a 90-glyph 11pt line in
 * `footnote-overlap-regression.docx` — small, because the layout grid is 1/1000pt. The larger
 * residual against the expected PDF on that page is that PDF's own quantisation: it shows a
 * whole run at once and lets the consumer accumulate integer 1/1000-em widths, which is
 * 0.0055pt of step at 11pt. See `.cache/pdf/claude-advance-exact/`.
 *
 * Layout is untouched: line breaking still measures the rounded advances, and this only
 * decides where a glyph is drawn inside a span whose own origin layout already fixed.
 *
 * Indexed by glyph, so it makes no assumption about the order paint walks clusters in.
 */
function penOrigins(run: ShapedRun): readonly number[] | undefined {
  const advances = run.exactAdvancesX;
  if (!advances || advances.length !== run.glyphs.length) return undefined;
  const origins: number[] = [];
  let pen = 0;
  for (const advance of advances) {
    origins.push(pen);
    pen += advance;
  }
  return origins;
}

export class TextWriter {
  readonly faces = new Map<string, EmbeddedFace>();
  /** Outline glyphs of the current line, for {@link takeOutlines}. */
  private pendingOutlines: OutlinePlacement[] = [];
  /** The outline glyphs painted since the last call; the caller places them after a line. */
  takeOutlines(): string {
    const taken = this.pendingOutlines.length > 0 ? outlineOperators(this.pendingOutlines) : '';
    this.pendingOutlines = [];
    return taken;
  }
  private readonly refused = new Map<string, string>();
  private readonly variableFaces = new Set<string>();
  constructor(
    readonly doc: PDFDocument,
    readonly session: FontBackedExportCapabilities,
    readonly work: Work,
    readonly showRevisionMarkup: boolean,
    readonly revisionMarkup: ResolvedRevisionMarkup,
    readonly authorSlots: ReadonlyMap<string, number> = new Map(),
    readonly rowRevisions: ReadonlyMap<BlockFragmentRecord, RowRevision> = new Map()
  ) {}
  private readonly lineBaselines = new WeakMap<
    SemanticSpanVisit['line'],
    { top: number; paragraph: SemanticSpanVisit['paragraph']; units: number }
  >();
  /**
   * The device unit of a line's baseline, computed once for a line at a position. Every run
   * on the line then shares it, whatever its face: a line has one baseline.
   */
  private lineUnits(visit: SemanticSpanVisit, top: number, face: EmbeddedFace): number {
    const { line, paragraph } = visit;
    const known = this.lineBaselines.get(line);
    if (known && known.top === top && known.paragraph === paragraph) return known.units;
    const units = paintedBaselineUnits(top, line, face, paragraph);
    this.lineBaselines.set(line, { top, paragraph, units });
    return units;
  }
  /** `marker`: a list marker, which a tracked row's revision does not mark. */
  paint(
    visit: SemanticSpanVisit,
    page: PDFPage,
    marker = false,
    repeat?: { at?: (absoluteX: number) => string }
  ): string {
    const { span, line, storyOrigin, absoluteBox } = visit;
    if (span.style.hidden || !span.text) return '';
    if (span.noteSeparator) {
      const box = noteSeparatorRuleBox(span, line);
      return `${color(span.style.color)} rg ${rect(box, storyOrigin.x - visit.page.box.x, storyOrigin.y - visit.page.box.y, pageHeight(page), true)} f`;
    }
    const checkbox = legacyCheckboxOperators(visit, pageHeight(page));
    if (checkbox !== undefined) return checkbox;
    if (/^[\t\n\r\f]+$/.test(span.text)) {
      if (span.tabLeader) return this.leader(visit, page);
      // An underlined tab draws its rule across the tab: paint it as a space of the tab's
      // width, which places no ink of its own and keeps the run's underline metrics.
      if (span.text === '\t' && (span.style.underline || span.revisions?.length))
        return this.paint({ ...visit, span: { ...span, text: ' ' } }, page, marker);
      return '';
    }
    const report = (code: string, message: string): string => {
      this.work.report(code, message, visit.page.index);
      return '';
    };
    const shaped = this.session.shapeLaidOutText(span);
    // Name the font. Nearly every unshaped span is text in a family the document neither
    // embeds nor the bundle carries, and the reader's fix is to supply that family.
    const family = styleForFontSlot(span.style, span.fontSlot).fontFamily ?? 'the default font';
    if (!shaped)
      return report(
        'unshaped-text',
        `Core could not provide exact shaping for a visible span in ${family}`
      );
    if (shaped.run.glyphs.some((g) => g.id === 0))
      return report(
        'missing-glyph',
        `A visible span in ${family} contains missing glyphs${missingGlyphHint(span.text)}`
      );
    const face = this.embeddedFace(shaped.font, visit, page);
    if (!face) return '';
    const style = styleForFontSlot(span.style, span.fontSlot);
    const factor = glyphSizeFactorOf(style);
    // The drawn size goes on the same 0.24pt device grid as baselines
    // and rules, never on a half point: 11 draws at 11.04, 13 at 12.96, 10.5 at 10.56 and
    // 21 at 21.12. Eleven measured base sizes from 8pt to 24pt agree, and so do their
    // superscripts once `glyphSizeFactorOf` reduces in half points: 11pt reduces to 7pt and
    // draws at 6.96. Paint only — the shaped advances keep the size layout used, which is the
    // same reduced size, so the run that follows a script still starts where it is painted.
    const size = roundedCoordinate(
      Math.max(1, Math.round(reducedHalfPoints(style.fontSizePt, factor) / 2 / PDF_PAINT_GRID_PT)) *
        PDF_PAINT_GRID_PT
    );
    const horizontal = style.horizontalScalePercent / 100;
    const scale = factor / shaped.fixedPointScale;
    const gridOffset = paragraphGridOffsetX(visit);
    const x = absoluteBox.x - visit.page.box.x + (span.glyphOffsetPt ?? 0) + gridOffset;
    // Every text baseline goes on a 0.24pt grid measured from the page top:
    // 109.44, 126.00, 141.84 and 168.72 are 456, 525, 591 and 703 units exactly.
    // `paintedBaselineUnits` holds the rule that picks the unit. The line's HEIGHT is never
    // rounded: layout keeps its exact metrics, so flow and pagination cannot move.
    const baseline =
      pageHeight(page) -
      shiftedBaselinePt(
        this.lineUnits(visit, storyOrigin.y - visit.page.box.y + line.box.y, face),
        baselineShiftPtOf(style)
      );
    // Automatic text takes white on dark run shading, else on dark paragraph shading. A named
    // highlight replaces the run shading behind the text, so only the paragraph's counts then.
    const shading = HIGHLIGHT_NAME.test(style.highlight ?? '') ? null : style.shading;
    const authored = style.color ?? automaticTextColor(shading ?? visit.paragraph.shading ?? null);
    let foreground = authored;
    const row = marker ? undefined : this.rowRevisions.get(visit.paragraph);
    const markup = this.showRevisionMarkup ? spanMarkup(visit, this.revisionMarkup, row) : null;
    if (markup)
      foreground =
        // An unmarked change (formatting by default) keeps the text's own color, automatic
        // white on dark shading included.
        markup.mark === 'none'
          ? authored
          : markupColor(
              markup.color,
              this.authorSlots.get(markup.author) ?? 0,
              authored ?? undefined
            );
    const revisionUnderline =
      markup !== null && (markup.mark === 'underline' || markup.mark === 'doubleUnderline');
    const revisionStrike =
      markup !== null && (markup.mark === 'strikethrough' || markup.mark === 'doubleStrikethrough');
    const replacesAuthoredDecoration = markup !== null && (revisionUnderline || revisionStrike);
    const only = shaped.run.glyphs.length === 1 ? shaped.run.glyphs[0] : undefined;
    const cluster = only && shaped.run.clusters.length === 1 ? shaped.run.clusters[0] : undefined;
    if (
      only &&
      cluster?.glyphStart === 0 &&
      cluster.glyphEnd === 1 &&
      !shaped.fonts &&
      !face.colorLayers &&
      !style.textOutline &&
      (!style.bold || face.bold) &&
      (!style.italic || face.slanted) &&
      !revisionUnderline &&
      !revisionStrike &&
      !style.underline &&
      !style.strike &&
      !style.doubleStrike &&
      (style.shaping?.level ?? 0) % 2 === 0 &&
      (only.drawScale ?? 1) === 1
    ) {
      this.work.tick();
      const origin = shaped.run.exactAdvancesX?.length === 1 ? 0 : only.originX;
      const glyphOffset = (origin + only.offsetX) * scale * horizontal;
      const gx = x + glyphOffset;
      const gy = baseline + (only.originY + only.offsetY) * scale;
      const encoded = face.encode(
        only.id,
        composedPairOr(shaped.run.text.slice(cluster.textStart, cluster.textEnd))
      );
      const prefix = `${color(foreground)} rg\nBT\n/${face.name} ${n(size)} Tf\n${n(horizontal)} 0 0 1 `;
      const suffix = ` ${n(gy)} Tm <${encoded}> Tj\nET`;
      if (repeat) {
        const pageX = visit.page.box.x;
        const spanOffset = span.glyphOffsetPt ?? 0;
        repeat.at = (absoluteX) => {
          this.work.tick();
          return prefix + n(absoluteX - pageX + spanOffset + gridOffset + glyphOffset) + suffix;
        };
      }
      return prefix + n(gx) + suffix;
    }
    // A color face is selected as a text font only when it writes a monochrome glyph; its
    // color glyphs are painted as layers below.
    const out = [`${color(foreground)} rg`, 'BT'];
    // The face and size of the text object's current `Tf`.
    let selected: { face: EmbeddedFace; size: number } | null = null;
    if (!face.colorLayers) {
      out.push(`/${face.name} ${n(size)} Tf`);
      selected = { face, size };
    }
    // No `q`/`Q` pair around the outline's stroke state, as for synthetic bold below. Poppler
    // places a span's `ActualText` at the text position in effect at `EMC`, and `Q` restores
    // the position from before the span, so its extraction reversed the words of the line.
    if (style.textOutline)
      out.unshift(`${color(style.textOutline.color)} RG ${n(style.textOutline.widthPt)} w 2 Tr`);
    // The run's render mode (ISO 32000-1 §9.3.6). A `w14:textOutline` fills each glyph in the
    // run's color (`w:color`, CT_Color, ECMA-376 Part 1, 17.3.2.6) and strokes it; `w14` is an
    // extension namespace that a consumer reads or ignores (Part 3, 7.2). Other text is filled
    // only. An emoji carrier returns to this mode, so the glyphs after the emoji keep the outline.
    const runMode = style.textOutline ? '2 Tr' : '0 Tr';
    const origins = penOrigins(shaped.run);
    const batch = createGlyphBatch(out, horizontal);
    // The color glyphs of a COLR face are not written as text: a PDF font has no color
    // glyph, and the line's `ActualText` already carries the characters. Their palette
    // layers are filled after the text object, in place. The face's monochrome glyphs are
    // written as text in its embedded subset.
    const colorGlyphs: {
      layers: readonly ColorGlyphLayer[];
      x: number;
      y: number;
      scale: number;
    }[] = [];
    // Glyphs without text of their own, filled as outlines after the text object.
    const outlineGlyphs: {
      face: EmbeddedFace;
      id: number;
      path: string;
      x: number;
      y: number;
      scale: number;
      skew: number;
      vertical: number;
      strokeWidth: number;
    }[] = [];
    const rightToLeft = (style.shaping?.level ?? 0) % 2 === 1;
    let extra = 0;
    let strokeWidth = 0;
    let stroked = false;
    let activeSize = size;
    let activeFace = face;
    let activeIdentity = shaped.font.identity;
    for (const cluster of [...shaped.run.clusters].sort((a, b) => a.glyphStart - b.glyphStart)) {
      const identity = shaped.fonts?.[cluster.fontSpan];
      if (identity && identity.identity !== activeIdentity) {
        const clusterFace = this.embeddedFace(identity, visit, page);
        if (!clusterFace) return '';
        activeFace = clusterFace;
        activeIdentity = identity.identity;
        batch.flush();
        if (!activeFace.colorLayers) {
          out.push(`/${activeFace.name} ${n(activeSize)} Tf`);
          selected = { face: activeFace, size: activeSize };
        }
      }
      const text = shaped.run.text.slice(cluster.textStart, cluster.textEnd);
      // The cluster's text rides the glyph with the widest advance: the base letter, not a
      // mark. In a right-to-left run a mark can come first in glyph order, and text on a
      // zero-advance dot makes an extractor see a gap before the base and split the word.
      let textGlyph = cluster.glyphStart;
      for (let i = cluster.glyphStart + 1; i < cluster.glyphEnd; i++)
        if (shaped.run.glyphs[i]!.advanceX > shaped.run.glyphs[textGlyph]!.advanceX) textGlyph = i;
      for (let i = cluster.glyphStart; i < cluster.glyphEnd; i++) {
        this.work.tick();
        const glyph = shaped.run.glyphs[i]!;
        const glyphSize = size * (glyph.drawScale ?? 1);
        if (glyphSize !== activeSize) {
          batch.flush();
          if (!activeFace.colorLayers) {
            out.push(`/${activeFace.name} ${n(glyphSize)} Tf`);
            selected = { face: activeFace, size: glyphSize };
          }
          activeSize = glyphSize;
        }
        const origin = origins?.[i] ?? glyph.originX;
        const gx = x + (origin + glyph.offsetX) * scale * horizontal + extra;
        const gy = baseline + (glyph.originY + glyph.offsetY) * scale;
        const paint = activeFace.colorLayers
          ? colorGlyph(activeFace.font, glyph.id, this.work)
          : null;
        // A glyph this writer cannot paint is reported and left out, carrier included, so
        // strict export refuses and best-effort never extracts text the page does not show.
        if (paint?.kind === 'refused') {
          this.work.report(
            'color-glyph',
            `A color glyph could not be painted: ${paint.reason}`,
            visit.page.index
          );
          continue;
        }
        if (paint?.kind === 'layers') {
          colorGlyphs.push({
            layers: paint.layers,
            x: gx,
            y: gy,
            scale: glyphSize / activeFace.font.unitsPerEm,
          });
          // The cluster's characters ride an invisible space of an embedded text face, so
          // extraction and search find the emoji even in a reader that ignores ActualText.
          const host = i === textGlyph && text ? this.textHost(face, page, visit) : null;
          const carrier = host?.carrier(text) ?? null;
          if (host && carrier) {
            // Stretched to the cluster's own advance, so an extractor that reads the pen
            // sees one word, not the emoji, a gap, and the next word.
            let advance = 0;
            for (let j = cluster.glyphStart; j < cluster.glyphEnd; j++)
              advance += shaped.run.glyphs[j]!.advanceX * scale;
            const spaceWidth = (host.declaredWidth(carrier) / 1000) * activeSize;
            const stretch =
              spaceWidth > 0 && advance > 0
                ? Math.min(10_000, Math.max(1, (100 * advance) / spaceWidth))
                : 100;
            batch.flush();
            out.push(`/${host.name} ${n(activeSize)} Tf 3 Tr ${n(stretch)} Tz`);
            selected = { face: host, size: activeSize };
            batch.add(host, activeSize, gx, gy, carrier);
            batch.flush();
            out.push(`${runMode} 100 Tz`);
            strokeWidth = 0;
          }
          continue;
        }
        // Synthetic bold and italic, per FACE: a fallback face in the same run can be real
        // bold while the primary is not. A text outline already strokes, so it takes no bold.
        const synthesizeBold = style.bold && !style.textOutline && !activeFace.bold;
        const width = synthesizeBold ? syntheticBoldStrokePt(activeSize) : 0;
        if (width !== strokeWidth) {
          batch.flush();
          if (width > 0 && !stroked) out.push(`${color(foreground)} RG`);
          stroked ||= width > 0;
          out.push(width > 0 ? `${n(width)} w 2 Tr` : '0 Tr');
          strokeWidth = width;
        }
        batch.matrix(
          style.italic && !activeFace.slanted ? SYNTHETIC_ITALIC_SKEW : 0,
          width > 0 ? SYNTHETIC_BOLD_VERTICAL : 1,
          width > 0 ? (width / 2) * SYNTHETIC_BOLD_VERTICAL : 0
        );
        // A space on a line of right-to-left text draws nothing and is not written. MuPDF
        // reorders such a line per word when it meets a written space, and emitted the words
        // in visual order; from the gap it infers the space and reorders the whole line
        // (ISO 32000-1 §14.8.2.5). pdf.js and Poppler also infer the space from the
        // gap. A line that also holds left-to-right text keeps its spaces: MuPDF keeps its
        // runs in visual order there either way, and without the spaces it merged the words.
        if (rightToLeft && /^ +$/.test(text) && rightToLeftOnly(line)) continue;
        if (i === textGlyph) {
          // A kana and sound mark drawn as one glyph read as the precomposed character.
          const glyphText =
            cluster.glyphEnd - cluster.glyphStart === 1 ? composedPairOr(text) : text;
          // A monochrome glyph, of a text face or of a color face, is written as text in the
          // run's font (`w:rFonts`, CT_Fonts, ECMA-376 §17.3.2.26) and color (`w:color`,
          // CT_Color, §17.3.2.6). A color face is selected only here, where a glyph is
          // encoded, so a page never names a color face that the PDF does not embed.
          if (selected?.face !== activeFace || selected.size !== activeSize) {
            batch.flush();
            this.registerFont(page, activeFace);
            out.push(`/${activeFace.name} ${n(activeSize)} Tf`);
            selected = { face: activeFace, size: activeSize };
          }
          batch.add(activeFace, activeSize, gx, gy, activeFace.encode(glyph.id, glyphText));
          continue;
        }
        // A glyph without text of its own, such as the dots a face draws apart from an
        // Arabic base letter, is filled as an outline after the text object. Text there would
        // need a mapping every extractor ignores, and none exists: pdf.js reads a raw code or
        // a format character, MuPDF prints the format character, and marked content around
        // the glyph splits pdf.js's words. Its base letters stay one `TJ`.
        const outline = glyphOutline(activeFace.font, glyph.id, this.work);
        if (outline === null) {
          this.work.report(
            'glyph-outline',
            `A glyph outline in ${family} is malformed or too long`,
            visit.page.index
          );
          continue;
        }
        if (outline) {
          outlineGlyphs.push({
            face: activeFace,
            id: glyph.id,
            path: outline,
            x: gx,
            y: gy + (width > 0 ? (width / 2) * SYNTHETIC_BOLD_VERTICAL : 0),
            scale: glyphSize / activeFace.font.unitsPerEm,
            skew: style.italic && !activeFace.slanted ? SYNTHETIC_ITALIC_SKEW : 0,
            vertical: width > 0 ? SYNTHETIC_BOLD_VERTICAL : 1,
            strokeWidth: width,
          });
        }
      }
      // A face without bold widens each inked glyph it emboldens, as layout measured it.
      let emboldened = 0;
      if (style.bold && !activeFace.bold)
        for (let i = cluster.glyphStart; i < cluster.glyphEnd; i++) {
          const glyph = shaped.run.glyphs[i]!;
          if (glyph.advanceX > 0 && glyph.outline.path.length > 0) emboldened++;
        }
      extra +=
        text.length * style.characterSpacingPt +
        (text.match(/ /g)?.length ?? 0) * (style.shaping?.wordSpacingPt ?? 0) +
        emboldened * activeSize * SYNTHETIC_BOLD_ADVANCE_EM * horizontal;
    }
    batch.flush();
    // The render mode outlives `ET`; every other stroke in this writer sets its own colour
    // and width. No `q`/`Q` pair: pdf.js ends a text item at `Q`, which split a bold
    // right-to-left line into visual-order pieces.
    if (strokeWidth > 0 || style.textOutline) out.push('0 Tr');
    out.push('ET');
    const placements: OutlinePlacement[] = [];
    for (const glyph of outlineGlyphs) {
      // Font units to page: the glyph's size, the run's horizontal scale, and the same
      // synthetic skew, height and stroke the text object applies. The stroke is set in the
      // scaled space, so its width is divided back out.
      const matrix = [
        glyph.scale * horizontal,
        0,
        glyph.skew * glyph.scale * glyph.vertical,
        glyph.scale * glyph.vertical,
        glyph.x,
        glyph.y,
      ];
      const outlineStroke = style.textOutline
        ? { color: style.textOutline.color, width: style.textOutline.widthPt }
        : glyph.strokeWidth > 0
          ? { color: foreground, width: glyph.strokeWidth }
          : null;
      const stroke = outlineStroke
        ? `${color(outlineStroke.color)} RG ${n(outlineStroke.width / (glyph.scale * glyph.vertical))} w `
        : '';
      const form = this.outlineForm(
        glyph.face,
        glyph.id,
        glyph.path,
        outlineStroke ? 'B' : 'f',
        page
      );
      placements.push({
        state: `${color(foreground)} rg ${stroke}`,
        a: matrix[0]!,
        c: matrix[2]!,
        d: matrix[3]!,
        x: glyph.x,
        y: glyph.y,
        form,
      });
    }
    // pdf.js ends its text item at `Do`, so an outline between two spans split a line into
    // visual-order pieces. The line's painter places them after the line's text instead,
    // unless the paragraph clips each span, where they must stay inside the clip.
    if (visit.paragraph.clipToBox) {
      if (placements.length > 0) out.push(outlineOperators(placements));
    } else {
      for (const placement of placements) this.pendingOutlines.push(placement);
    }
    for (const { layers, x: gx, y: gy, scale: glyphScale } of colorGlyphs) {
      out.push(`q ${n(glyphScale * horizontal)} 0 0 ${n(glyphScale)} ${n(gx)} ${n(gy)} cm`);
      for (const layer of layers) {
        // A translucent palette layer keeps its alpha through a graphics state.
        const alpha = layer.alpha < 1 ? this.alphaState(page, layer.alpha) : null;
        // A layer with palette index 0xFFFF takes the text color.
        const fill = layer.fill ?? `${color(foreground)} rg`;
        out.push(alpha ? `q /${alpha} gs ${fill} ${layer.path} f Q` : `${fill} ${layer.path} f`);
      }
      out.push('Q');
    }
    if (
      !revisionUnderline &&
      !revisionStrike &&
      !style.underline &&
      !style.strike &&
      !style.doubleStrike
    )
      return out.join('\n');
    const metricScale = size / face.font.unitsPerEm;
    // Every edge of every thin filled rule lands on the device grid, so the
    // ends do too, not just the offset and the thickness. Rounding each end rather than the
    // width keeps two rules that abut sharing one edge, which is how a single underline split
    // across runs stays continuous.
    const onGrid = (value: number): number =>
      Math.round(value / PDF_PAINT_GRID_PT) * PDF_PAINT_GRID_PT;
    // Every line mark runs on across the gap the span owns, as screen paint draws it. The
    // spaces that end the line carry none: the marks stop at its last visible character.
    const blank = this.lineEndBlank(visit);
    const owned = ownedGapAfter(visit);
    // A hanging mark's compressed blank comes as a negative gap; the larger blank wins.
    const markWidth =
      blank > 0
        ? absoluteBox.width - Math.max(blank, -Math.min(0, owned))
        : absoluteBox.width + owned;
    const lineRule = (
      y: number,
      thickness: number,
      c: string | null = foreground,
      width = markWidth
    ): void => {
      const left = onGrid(x);
      const right = onGrid(x + width);
      const painted = right > left ? right - left : width > 0 ? PDF_PAINT_GRID_PT : 0;
      if (painted <= 0) return;
      out.push(
        `${color(c)} rg ${n(left)} ${n(y - thickness / 2)} ${n(painted)} ${n(thickness)} re f`
      );
    };
    if (revisionUnderline || (!replacesAuthoredDecoration && style.underline)) {
      const variant =
        revisionUnderline && markup
          ? markup.mark === 'doubleUnderline'
            ? 'double'
            : 'single'
          : (style.underline?.variant ?? 'single');
      // `post.underlinePosition` is the TOP of the stroke, not its centre, and both the
      // offset and the thickness sit on whole device units. Times New Roman at
      // 10.5pt suggests 1.1433pt and 0.5127pt; every underline in
      // `issue-483-firstline-marker.docx` draws at exactly 1.20pt below the baseline and 0.48pt
      // thick, which are 5 and 2 units. Centring on the suggested position instead put the
      // stroke 0.31pt high.
      //
      // A face with no usable `post` metrics (a subset embedded by a PDF-to-DOCX converter
      // leaves them zero) gets a stroke of 1/20 em set 1/10 em under the baseline, which is
      // where Arial, Times New Roman and Calibri all put theirs to within a device unit.
      // Reported at information level: the line is drawn, its exact placement is not the
      // font's own.
      const metricsUsable =
        face.font.underlineThickness > 0 && Number.isFinite(face.font.underlinePosition);
      if (!metricsUsable)
        this.work.report(
          'underline-metrics',
          'Font has no valid underline metrics; the underline uses a default position and thickness',
          visit.page.index,
          'information'
        );
      const rawThickness = metricsUsable ? face.font.underlineThickness * metricScale : size / 20;
      const rawOffset = metricsUsable ? -face.font.underlinePosition * metricScale : size / 10;
      const thickness =
        Math.max(1, Math.round(rawThickness / PDF_PAINT_GRID_PT)) * PDF_PAINT_GRID_PT;
      const position =
        baseline - Math.round(rawOffset / PDF_PAINT_GRID_PT) * PDF_PAINT_GRID_PT - thickness / 2;
      {
        const c = replacesAuthoredDecoration ? foreground : (style.underline?.color ?? foreground);
        const supported = [
          'single',
          'double',
          'thick',
          'dotted',
          'dash',
          'dashLong',
          'dotDash',
          'dotDotDash',
          'wave',
          'wavyDouble',
          'wavyHeavy',
          'dottedHeavy',
          'dashedHeavy',
          'dashLongHeavy',
          'dashDotHeavy',
          'dashDotDotHeavy',
          'words',
        ];
        if (!supported.includes(variant))
          this.work.report(
            'underline-style',
            `Unsupported underline: ${variant}`,
            visit.page.index
          );
        const heavy = variant === 'thick' || variant.endsWith('Heavy');
        const weight = thickness * (heavy ? 2 : 1);
        if (variant === 'wave' || variant.startsWith('wavy')) {
          const wave = (y: number): void => {
            const period = Math.max(2, weight * 6),
              amplitude = Math.max(0.6, weight);
            const path = [`${n(x)} ${n(y)} m`];
            for (let dx = 0; dx < markWidth; dx += period) {
              this.work.tick();
              const end = Math.min(dx + period, markWidth),
                length = end - dx;
              path.push(
                `${n(x + dx + length / 4)} ${n(y + amplitude)} ${n(x + dx + length / 4)} ${n(y + amplitude)} ${n(x + dx + length / 2)} ${n(y)} c`,
                `${n(x + dx + (3 * length) / 4)} ${n(y - amplitude)} ${n(x + dx + (3 * length) / 4)} ${n(y - amplitude)} ${n(x + end)} ${n(y)} c`
              );
            }
            out.push(`q ${color(c)} RG ${n(weight)} w ${path.join(' ')} S Q`);
          };
          wave(position);
          if (variant === 'wavyDouble') wave(position - weight * 4);
        } else if (variant.startsWith('dot') || variant.toLowerCase().includes('dash')) {
          const dotted = variant.startsWith('dotted');
          const pattern = dotted
            ? [weight, weight * 2]
            : variant.toLowerCase().includes('dotdot')
              ? [weight * 4, weight * 2, weight, weight * 2, weight, weight * 2]
              : variant.toLowerCase().includes('dot')
                ? [weight * 4, weight * 2, weight, weight * 2]
                : [weight * (variant.includes('Long') ? 8 : 4), weight * 2];
          out.push(
            `q ${color(c)} RG ${n(weight)} w [${pattern.map(n).join(' ')}] 0 d ${n(x)} ${n(position)} m ${n(x + markWidth)} ${n(position)} l S Q`
          );
        } else if (variant === 'words') {
          for (const cluster of shaped.run.clusters) {
            if (/^\s+$/.test(shaped.run.text.slice(cluster.textStart, cluster.textEnd))) continue;
            const glyph = shaped.run.glyphs[cluster.glyphStart]!;
            const left = x + glyph.originX * scale * horizontal;
            // A words underline (`w:u w:val="words"`) also stops before a compressed blank.
            const width = Math.min(cluster.advance * scale * horizontal, x + markWidth - left);
            if (width <= 0) continue;
            out.push(
              `${color(c)} rg ${n(left)} ${n(position - thickness / 2)} ${n(width)} ${n(thickness)} re f`
            );
          }
        } else {
          lineRule(position, weight, c);
          if (variant === 'double') lineRule(position - thickness * 2, thickness, c);
        }
      }
    }
    if (revisionStrike || (!replacesAuthoredDecoration && (style.strike || style.doubleStrike))) {
      // On the device grid like the underline: a whole number of units thick, at a whole
      // number of units above the baseline. A face with no OS/2 strike metrics still draws.
      // Its stroke borrows the underline weight, and it sits at three tenths of the ascent,
      // which is where the faces that do declare a position put it (Times New Roman 0.259em,
      // Arial 0.251em against 0.27em). That is an approximation, so it is reported as one,
      // not as a refusal: a strict export of a struck word must not fail on a font table.
      const declared = face.strike && face.strike.thickness > 0 ? face.strike : null;
      if (!declared)
        this.work.report(
          'strike-metrics',
          'Font has no strike metrics; the strike is placed from the ascent',
          visit.page.index,
          'information'
        );
      const rawThickness = (declared?.thickness ?? face.font.underlineThickness) * metricScale;
      const rawOffset = declared
        ? declared.position * metricScale
        : Math.abs(face.font.ascent) * 0.3 * metricScale;
      const thickness =
        Math.max(1, Math.round(rawThickness / PDF_PAINT_GRID_PT)) * PDF_PAINT_GRID_PT;
      const position = baseline + Math.round(rawOffset / PDF_PAINT_GRID_PT) * PDF_PAINT_GRID_PT;
      lineRule(position, thickness);
      if (replacesAuthoredDecoration ? markup?.mark === 'doubleStrikethrough' : style.doubleStrike)
        lineRule(position + thickness * 2, thickness);
    }
    return out.join('\n');
  }
  /**
   * The width at the end of a span that its highlight, shading, underline, and strikethrough
   * leave unpainted: the spaces that end its line ({@link lineEndBlankWidth}). The absolute box
   * may be scaled from the span box, so the blank scales with it.
   */
  lineEndBlank(visit: SemanticSpanVisit): number {
    const { span, line, absoluteBox } = visit;
    const blank = lineEndBlankWidth(line, span);
    if (blank <= 0 || span.box.width <= 0) return 0;
    return Math.min(absoluteBox.width, (blank * absoluteBox.width) / span.box.width);
  }
  /**
   * The band a highlight or character shading fills: the span's own face box, seated on the
   * line's baseline.
   *
   * Layout publishes every span box at the LINE top with the span's own face height. That is
   * the selection band, and the screen painter seats it on the baseline with
   * `vertical-align`. Filling the box where it is published puts a small highlighted run at
   * the top of a line a larger run made tall, with its glyphs hanging out under the band.
   * The band goes around the run's own face, ascent and external leading above the
   * baseline and descent below, so a mixed-size line highlights stepped: each run at its own
   * height, all seated on one baseline. A raised or lowered script carries its band with it.
   *
   * The split above and below the baseline comes from the face when it is admitted, and from
   * the line's own glyph band otherwise, so a span this writer cannot shape (a tab, a face it
   * refused) still lands on the baseline instead of at the line top.
   */
  bandBox(visit: SemanticSpanVisit): LayoutBox {
    const { span, line, absoluteBox } = visit;
    const shaped = this.session.shapeLaidOutText(span);
    const face = shaped ? this.admittedFace(shaped.font, visit) : undefined;
    const leading = line.leading ?? 0;
    const above = face
      ? Math.abs(face.font.ascent) + Math.max(0, face.font.lineGap)
      : line.baseline - leading;
    const total = face
      ? above + Math.abs(face.font.descent)
      : line.box.height - leading - depthBelowGlyphs(line);
    // A symbol-face character can paint in a glyph fallback face whose ascent splits the band
    // at another height. Layout measured the named face and publishes its baseline.
    const measured = span.style.border ? undefined : span.borderBaselinePt;
    const faceBaseline =
      measured !== undefined
        ? Math.min(measured, span.box.height)
        : total > 0
          ? (span.box.height * above) / total
          : span.box.height;
    const top =
      line.box.y +
      line.baseline -
      faceBaseline -
      baselineShiftPtOf(styleForFontSlot(span.style, span.fontSlot));
    return { ...absoluteBox, y: absoluteBox.y + (top - span.box.y) };
  }
  /**
   * The band a `w:highlight` or character shading (`w:rPr/w:shd`) fills. A line whose runs share
   * one band (`LineRecord.characterFillBand`: `w:lineRule="exact"` spacing, or an inline drawing
   * beside the text) fills it at the span's advance. Any other line fills each span's own
   * {@link bandBox}.
   */
  characterFillBox(visit: SemanticSpanVisit): LayoutBox {
    const { span, line, absoluteBox } = visit;
    const band = line.characterFillBand;
    if (!band || span.equation || !(band.height > 0)) return this.bandBox(visit);
    return {
      ...absoluteBox,
      y: absoluteBox.y + (line.box.y + band.top - span.box.y),
      height: band.height,
    };
  }
  private readonly outlineForms = new Map<
    EmbeddedFace,
    Map<string, { name: string; ref: PDFRef }>
  >();
  /**
   * A form XObject that paints one glyph outline in font units, registered on the page.
   *
   * The same few dot and mark glyphs repeat across a page, so each outline is written once
   * per face and paint operator and placed with `Do`. The form sets no colour or width, so
   * the caller's fill, stroke and line width apply.
   */
  private outlineForm(
    face: EmbeddedFace,
    glyphId: number,
    path: string,
    operator: 'f' | 'B',
    page: PDFPage
  ): string {
    let forms = this.outlineForms.get(face);
    if (!forms) this.outlineForms.set(face, (forms = new Map()));
    const key = `${glyphId}:${operator}`;
    let form = forms.get(key);
    if (!form) {
      this.work.reserveContent(path.length + 2);
      // Room for a synthetic stroke, which reaches past the outline by half its width.
      const margin = face.font.unitsPerEm / 4;
      const bbox = face.font.bbox;
      const ref = this.doc.context.register(
        flateStream(this.doc.context, `${path} ${operator}`, {
          Type: 'XObject',
          Subtype: 'Form',
          BBox: [bbox.minX - margin, bbox.minY - margin, bbox.maxX + margin, bbox.maxY + margin],
        })
      );
      form = { name: `${face.name}G${forms.size + 1}`, ref };
      forms.set(key, form);
    }
    page.node.setXObject(PDFName.of(form.name), form.ref);
    return form.name;
  }
  private readonly alphaStates = new Map<number, PDFRef>();
  /** A registered constant-alpha graphics state, shared across layers of the same alpha. */
  private alphaState(page: PDFPage, alpha: number): string {
    const key = Math.round(alpha * 1000);
    let ref = this.alphaStates.get(key);
    if (!ref) {
      ref = this.doc.context.register(
        this.doc.context.obj({ Type: 'ExtGState', ca: key / 1000, CA: key / 1000 })
      );
      this.alphaStates.set(key, ref);
    }
    const name = `LayerAlpha${key}`;
    page.node.setExtGState(PDFName.of(name), ref);
    return name;
  }
  /**
   * An embedded face on this page to carry extractable characters: the run's own, which a
   * color face is too, since it embeds its monochrome glyphs. Another face lends its space
   * when the run's face has none.
   */
  private textHost(
    face: EmbeddedFace,
    page: PDFPage,
    visit: SemanticSpanVisit
  ): EmbeddedFace | null {
    let host = face.hasSpace
      ? face
      : ([...this.faces.values()].find((candidate) => candidate.hasSpace) ?? null);
    // Before any text face is embedded, as when a document opens with an emoji, the face
    // that draws a space in the run's own style carries the characters.
    if (!host) {
      const space = this.session.shapeLaidOutText({ ...visit.span, text: ' ' });
      const spaceFace = space ? this.admittedFace(space.font, visit) : undefined;
      host = spaceFace?.hasSpace ? spaceFace : null;
    }
    if (host) this.registerFont(page, host);
    return host;
  }
  private embeddedFace(
    font: ExportAdmittedFontIdentity,
    visit: SemanticSpanVisit,
    page: PDFPage
  ): EmbeddedFace | undefined {
    const face = this.admittedFace(font, visit);
    if (face && !face.colorLayers) this.registerFont(page, face);
    return face;
  }
  private readonly pageFonts = new WeakMap<PDFPage, Set<EmbeddedFace>>();
  /**
   * Name a face in the page's font resources once. pdf-lib re-reads the page's inherited
   * resources on every call, and nearly every span on a page names a face already there.
   */
  private registerFont(page: PDFPage, face: EmbeddedFace): void {
    let registered = this.pageFonts.get(page);
    if (!registered) this.pageFonts.set(page, (registered = new Set()));
    if (registered.has(face)) return;
    registered.add(face);
    page.node.setFontDictionary(PDFName.of(face.name), face.ref);
  }
  /** The embedded face for a shaped font, without registering it on a page. */
  private admittedFace(
    font: ExportAdmittedFontIdentity,
    visit: SemanticSpanVisit
  ): EmbeddedFace | undefined {
    const report = (code: string, message: string): undefined => {
      this.work.report(code, message, visit.page.index);
      return undefined;
    };
    // A variable face embeds one static instance per request weight.
    const instanceKey = `${font.identity}@${font.request.weight}`;
    let face = this.faces.get(this.variableFaces.has(font.identity) ? instanceKey : font.identity);
    try {
      if (this.refused.has(font.identity))
        return report('font-embedding', this.refused.get(font.identity)!);
      if (!face) {
        const admitted = this.session.admittedFontFace(font.request);
        if (!admitted || admitted.identity !== font.identity)
          return report('font-identity', 'The shaped face does not match the admitted font');
        face = new EmbeddedFace(this.doc, admitted, this.faces.size + 1);
        if (face.variable) this.variableFaces.add(font.identity);
        this.faces.set(face.variable ? instanceKey : font.identity, face);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Font embedding refused';
      this.refused.set(font.identity, reason);
      return report('font-embedding', reason);
    }
    return face;
  }
  private leader(visit: SemanticSpanVisit, page: PDFPage): string {
    const glyph = TAB_LEADER_GLYPH.get(visit.span.tabLeader!);
    if (!glyph || visit.absoluteBox.width <= 0) return '';
    const advance = visit.span.tabLeaderAdvancePt;
    if (!advance || advance <= 0) {
      this.work.report(
        'tab-leader-metrics',
        'Tab leader has no measured advance',
        visit.page.index
      );
      return '';
    }
    const x = visit.absoluteBox.x - visit.page.box.x;
    const pattern = tabLeaderPattern(
      visit.textboxDepth ? visit.span.box.x : x,
      visit.absoluteBox.width,
      advance
    );
    const y =
      pageHeight(page) -
      (visit.storyOrigin.y + visit.line.box.y - visit.page.box.y) -
      visit.line.box.height;
    const out = [
      `q ${n(x)} ${n(y)} ${n(visit.absoluteBox.width)} ${n(visit.line.box.height)} re W n`,
    ];
    // w:tab (CT_TabStop, ECMA-376 Part 1, 17.3.1.37) repeats the same leader
    // character. Its shape, font, and baseline stay fixed across the tab.
    const absoluteBox = { ...visit.absoluteBox, width: advance };
    const glyphVisit = {
      ...visit,
      absoluteBox,
      span: {
        ...visit.span,
        text: glyph,
        tabLeader: undefined,
        style: {
          ...visit.span.style,
          characterSpacingPt: 0,
          underline: null,
          bold: visit.span.tabLeader === 'heavy' || visit.span.style.bold,
        },
      },
    };
    const repeat: { at?: (absoluteX: number) => string } = {};
    for (let i = 0; i < pattern.count; i++) {
      this.work.tick();
      absoluteBox.x = visit.absoluteBox.x + pattern.offsetPt + i * advance;
      out.push(repeat.at ? repeat.at(absoluteBox.x) : this.paint(glyphVisit, page, false, repeat));
    }
    out.push('Q');
    return out.join('\n');
  }
}
