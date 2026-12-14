/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { SemanticSpanVisit } from '@docx-editor.dev/core/layout';

const rightToLeftLines = new WeakMap<SemanticSpanVisit['line'], boolean>();

/**
 * In visual order, one lam-alef glyph represents two letters of w:t
 * (CT_Text, ECMA-376 Part 1, 17.3.3.31). Readers reorder w:rtl text
 * (CT_OnOff, §17.3.2.30) across the entire line, including letters
 * inside a glyph. Keep the four alef forms distinct.
 */
export function visualLigatureText(text: string): string {
  return /^ل[آأإا]$/u.test(text) ? text[1]! + text[0]! : text;
}

/** Whether every span of a line with visible text is at a right-to-left bidi level. */
export function rightToLeftOnly(line: SemanticSpanVisit['line']): boolean {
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
 * Keep adjacent w:rtl words (CT_OnOff, ECMA-376 Part 1 §17.3.2.30) in one
 * PDF text object. pypdf reorders each text object separately. MuPDF needs
 * the space and both words together to recover their logical order.
 *
 * Only join the writer's plain text fragments. Each starts with a fill color,
 * BT and Tf, then sets an absolute text matrix. A new line, graphics operator,
 * different font or color, or another destination breaks the sequence.
 */
export class RtlTextSequence {
  private last?: {
    line: SemanticSpanVisit['line'];
    target: string[];
    index: number;
    color: string;
    font: string;
  };

  continues(line: SemanticSpanVisit['line'], target: string[], operators: string[]): boolean {
    const last = this.last;
    return (
      !!last &&
      last.line === line &&
      last.target === target &&
      last.index === target.length - 1 &&
      last.color === operators[0] &&
      last.font === operators[2] &&
      target[last.index]!.endsWith('\nET')
    );
  }

  append(line: SemanticSpanVisit['line'], target: string[], operators: string[]): void {
    const color = operators[0]!;
    const font = operators[2]!;
    if (this.continues(line, target, operators)) {
      const index = target.length - 1;
      target[index] = target[index]!.slice(0, -3);
      operators.splice(0, 3);
    }
    this.last = { line, target, index: target.length, color, font };
  }
}
