/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { PDFPage } from 'pdf-lib';
import type {
  EquationBarGeometry,
  EquationGeometry,
  ResolvedRunStyle,
  SemanticSpanVisit,
} from '@docx-editor.dev/core/layout';
import { TextWriter } from './text.ts';
import { Work, color, number } from './context.ts';
import { pageHeight, rect } from './context.ts';
import { mergeEquationText } from './equation-text-merge.ts';
import { HIGHLIGHTS } from './highlight-colors.ts';

export function paintEquation(
  visit: SemanticSpanVisit,
  page: PDFPage,
  text: TextWriter,
  work: Work
): string {
  const equation = visit.span.equation!;
  if (equation.truncated)
    work.report('equation-truncated', 'Core truncated an equation', visit.page.index);
  const top =
    visit.storyOrigin.y + visit.line.box.y + visit.line.baseline - equation.geometry.baseline;
  const out: string[] = [];
  // A rule takes its structure's `m:ctrlPr` color (22.1.2.23), or the equation's color.
  const bar = (box: EquationBarGeometry['bar'], x: number, y: number, ruleColor?: string) =>
    out.push(
      `${color(ruleColor ?? visit.span.style.color)} rg ${rect(box, x - visit.page.box.x, y - visit.page.box.y, pageHeight(page), true)} f`
    );
  function node(g: EquationGeometry, parentX: number, parentY: number): void {
    work.tick();
    const x = parentX + g.box.x,
      y = parentY + g.box.y;
    switch (g.kind) {
      case 'text':
      case 'fallback': {
        if (g.kind === 'fallback')
          work.report('equation-fallback', 'Core uses fallback equation text', visit.page.index);
        // A math run's own `w:highlight` (17.3.2.15), else its `w:shd` (17.3.2.32), fills its
        // box. The span fill already covers a fill that the whole equation shares.
        const fill = runFill(g.runStyle, visit.span.style);
        if (fill)
          out.push(
            `${color(fill)} rg ${rect(g.box, parentX - visit.page.box.x, parentY - visit.page.box.y, pageHeight(page), true)} f`
          );
        const painted = text.paint(
          {
            ...visit,
            storyOrigin: { x: 0, y: 0 },
            line: { ...visit.line, box: { ...visit.line.box, y }, baseline: g.baseline },
            absoluteBox: { ...g.box, x, y },
            span: {
              ...visit.span,
              text: g.text,
              equation: undefined,
              glyphOffsetPt: 0,
              // The face layout measured: the math face, or an authored text face.
              style: {
                ...visit.span.style,
                ...(g.runStyle
                  ? {
                      fontFamily: g.runStyle.fontFamily,
                      fontFamilyEastAsia: g.runStyle.fontFamilyEastAsia,
                      bold: g.runStyle.bold,
                      italic: g.runStyle.italic,
                      characterSpacingPt: g.runStyle.characterSpacingPt,
                      // A math run's own `w:color` (17.3.2.6), or the equation's color.
                      color: g.runStyle.color,
                      // Automatic text takes white on the run's own dark shading.
                      highlight: g.runStyle.highlight,
                      shading: g.runStyle.shading,
                    }
                  : { fontFamily: 'Cambria Math', fontFamilyEastAsia: 'Cambria Math' }),
                fontSizePt: g.fontSizePt,
                verticalAlign: 'baseline',
                baselineShiftPt: 0,
              },
            },
          },
          page
        );
        const stretch = g.kind === 'text' ? g.stretch : undefined;
        if (!stretch) {
          out.push(painted);
          return;
        }
        // A grown delimiter character scales vertically about a fixed line of its box. A
        // widened character, such as a group brace, scales across from the left of its box.
        const fixed = pageHeight(page) - (y + stretch.originY - visit.page.box.y);
        const across = stretch.horizontalScale ?? 1;
        const left = x - visit.page.box.x;
        out.push(
          `q ${number(across)} 0 0 ${number(stretch.scale)} ${number(left * (1 - across))} ${number(fixed * (1 - stretch.scale))} cm\n${painted}\nQ`
        );
        return;
      }
      case 'row':
        for (const child of g.items) node(child, x, y);
        return;
      case 'fraction':
        bar(g.bar, x, y, g.ruleColor);
        node(g.numerator, x, y);
        node(g.denominator, x, y);
        return;
      case 'radical':
        bar(g.bar, x, y, g.ruleColor);
        node(g.sign, x, y);
        node(g.radicand, x, y);
        if (g.degree) node(g.degree, x, y);
        return;
      case 'bar':
        bar(g.bar, x, y, g.ruleColor);
        node(g.body, x, y);
        return;
      case 'delimiter':
        for (const fence of g.fences) node(fence, x, y);
        for (const item of g.items) node(item, x, y);
        return;
      case 'matrix':
        for (const row of g.rows) for (const cell of row) node(cell, x, y);
        return;
      case 'borderBox': {
        for (const stroke of g.rules) bar(stroke, x, y, g.ruleColor);
        const height = pageHeight(page);
        const px = (value: number) => (x + value - visit.page.box.x).toFixed(3);
        const py = (value: number) => (height - (y + value - visit.page.box.y)).toFixed(3);
        for (const line of g.diagonals)
          out.push(
            `q ${color(g.ruleColor ?? visit.span.style.color)} RG ${g.thickness.toFixed(3)} w ` +
              `${px(line.x1)} ${py(line.y1)} m ${px(line.x2)} ${py(line.y2)} l S Q`
          );
        node(g.body, x, y);
        return;
      }
      case 'script':
        node(g.base, x, y);
        if (g.subscript) node(g.subscript, x, y);
        if (g.superscript) node(g.superscript, x, y);
        return;
      case 'nary':
        node(g.operator, x, y);
        node(g.body, x, y);
        if (g.lowerLimit) node(g.lowerLimit, x, y);
        if (g.upperLimit) node(g.upperLimit, x, y);
        return;
      default: {
        const unknown: never = g;
        work.report(
          'equation-unsupported',
          `Equation node ${(unknown as { kind?: string }).kind ?? 'unknown'} is not painted`,
          visit.page.index
        );
      }
    }
  }
  node(equation.geometry, visit.absoluteBox.x, top);
  // Spaced atoms paint as separate nodes; one face on one baseline writes one text object.
  return mergeEquationText(out, text.faces.values()).join('\n');
}

/**
 * The fill of one math run that the equation does not share: its highlight, else its
 * shading, as body text paints it. Undefined when it has none or the equation shares it.
 */
function runFill(
  run: ResolvedRunStyle | undefined,
  equation: ResolvedRunStyle
): string | undefined {
  if (!run) return undefined;
  const highlight = run.highlight ? HIGHLIGHTS[run.highlight] : undefined;
  if (highlight) return run.highlight === equation.highlight ? undefined : highlight;
  if (!run.shading) return undefined;
  const shared =
    !(equation.highlight && HIGHLIGHTS[equation.highlight]) && run.shading === equation.shading;
  return shared ? undefined : run.shading;
}
