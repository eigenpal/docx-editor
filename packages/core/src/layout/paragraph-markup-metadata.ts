import type { XmlLabel } from './screen-markup.ts';
import type { FieldAwarePiece } from './field-pieces.ts';

export type ProofError = 'spelling' | 'grammar' | 'spelling grammar';
export interface InlineCommentOrder {
  start?: number;
  end?: number;
}

export type Mark =
  | (XmlLabel & {
      readonly ordinal: number;
      readonly block?: boolean;
      readonly inlineComments?: ReadonlyMap<string, InlineCommentOrder>;
    })
  | ProofError;
export const mark = Symbol('paragraph-markup');

export function paragraphMarkOf(value: object): Mark | undefined {
  return (value as { readonly [mark]?: Mark })[mark];
}

// A column can finish with several labels at one model offset. When w:col
// (CT_Column, ECMA-376 Part 1 §17.6.3) changes width under w:cols (CT_Columns,
// §17.6.4), resume after the last placed label, even at offset zero.
export function placedXmlCount(line: import('./pending-line.ts').PendingLine, offset: number) {
  let count = 0;
  for (const span of line.spans) {
    if (span.range.end !== offset || span.range.start !== offset) continue;
    const cue = paragraphMarkOf(span);
    if (typeof cue === 'object') count = Math.max(count, cue.ordinal + 1);
  }
  return count;
}

export function markupMetadata(piece: FieldAwarePiece) {
  const value = paragraphMarkOf(piece);
  return value === undefined ? undefined : { [mark]: value };
}

/** Only a synthetic block label has no position in the editing story. */
export function isBlockLabel(span: object | undefined) {
  const cue = span && paragraphMarkOf(span);
  return typeof cue === 'object' && cue.block === true;
}
