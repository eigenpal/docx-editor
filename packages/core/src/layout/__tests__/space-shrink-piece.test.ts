import { expect, test } from 'bun:test';
import type { FieldAwarePiece } from '../field-pieces.ts';
import { isolateFixedWidthSpaces, withFormTextPlaceholder } from '../fixed-width-spaces.ts';
import { lineEndAt } from '../paragraph-space-shrink.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { isSpaceShrinkWordPiece, isTextFieldPlaceholderPiece } from '../space-shrink-piece.ts';
import { COMPRESSED_LEGACY_SPACE_SHRINK, JUSTIFIED_SPACE_SHRINK } from '../space-shrink-rule.ts';

const piece = (extra: Partial<FieldAwarePiece>): FieldAwarePiece =>
  ({ text: '3.4', props: [], style: {}, start: 10, end: 11, ...extra }) as FieldAwarePiece;

test('a field shown by its saved result completes a justified word', () => {
  expect(
    isSpaceShrinkWordPiece(
      piece({ projected: true, fieldAtom: { formField: false, fixedResult: true } })
    )
  ).toBe(true);
});

test('page-number and form fields keep their own width policy', () => {
  expect(
    isSpaceShrinkWordPiece(
      piece({ projected: true, fieldAtom: { formField: false, pageField: { kind: 'PAGE' } } })
    )
  ).toBe(false);
  expect(isSpaceShrinkWordPiece(piece({ projected: true, fieldAtom: { formField: true } }))).toBe(
    false
  );
  // A field result without the fixed-width mark (a body PAGE placeholder) stays out.
  expect(isSpaceShrinkWordPiece(piece({ projected: true, fieldAtom: { formField: false } }))).toBe(
    false
  );
  // A projected unit that is neither a citation nor a field result stays out.
  expect(isSpaceShrinkWordPiece(piece({ projected: true }))).toBe(false);
});

// The empty result of a text form field (FORMTEXT, ECMA-376 Part 1 §17.16.5.22).
const EN_SPACES = '\u2002'.repeat(5);
const literal = (text: string, start: number, extra: Partial<FieldAwarePiece> = {}) =>
  piece({ text, style: DEFAULT_RUN_STYLE, start, end: start + text.length, ...extra });
const placeholder = (extra: Partial<FieldAwarePiece> = {}): FieldAwarePiece => {
  const source = literal(EN_SPACES, 3, { fieldAtom: { formField: true }, ...extra });
  return isolateFixedWidthSpaces(withFormTextPlaceholder({ placeholderEnd: 3 }, source)).at(-1)!;
};

test('only the literal placeholder of a text form field completes the last word', () => {
  expect(isTextFieldPlaceholderPiece(placeholder())).toBe(true);
  // The placeholder is no ordinary word: only its place at the paragraph end counts.
  expect(isSpaceShrinkWordPiece(placeholder())).toBe(false);
  for (const other of [
    literal(EN_SPACES, 3),
    literal(EN_SPACES, 3, { fieldAtom: { formField: true } }),
    placeholder({ fieldAtom: { formField: false } }),
    placeholder({ measureText: '0' }),
    placeholder({ projected: true }),
    // A blank dropdown choice of one character, which is one model unit long too.
    isolateFixedWidthSpaces([
      literal('\u2002', 3, {
        fieldAtom: { formField: true, formControl: { kind: 'dropdown' } } as never,
      }),
    ])[0]!,
  ]) {
    expect(isTextFieldPlaceholderPiece(other)).toBe(false);
  }
});

test('a final placeholder ends its paragraph, except under a legacy rule with a floor', () => {
  const pieces = [literal('aa ', 0), placeholder()];
  const modern = lineEndAt(pieces, JUSTIFIED_SPACE_SHRINK);
  expect(modern(1, 5)).toBe(true);
  expect(modern(1, 4)).toBe(false);
  expect(modern(0, 3)).toBe(false);
  expect(lineEndAt(pieces, COMPRESSED_LEGACY_SPACE_SHRINK)(1, 5)).toBe(false);
  // Text after the field moves the paragraph end past it.
  expect(lineEndAt([...pieces, literal('bb', 8)], JUSTIFIED_SPACE_SHRINK)(1, 5)).toBe(false);
});
