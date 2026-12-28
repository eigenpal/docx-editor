// OMML stores ordinary letters and a separate mathematical style. Transform only
// the display string, so canonical text, editing offsets, and saves stay unchanged.
import type { EquationExpression } from '@docx-editor.dev/core/store';

type TextExpression = Extract<EquationExpression, { readonly kind: 'text' }>;
type MathStyle = 'p' | 'b' | 'i' | 'bi';
type Script = NonNullable<NonNullable<TextExpression['format']>['script']>;
type OtherScript = Exclude<Script, 'roman'>;

const GREEK_SYMBOLS = new Map([
  [0x3f4, 17],
  [0x2207, 25],
  [0x2202, 51],
  [0x3f5, 52],
  [0x3d1, 53],
  [0x3f0, 54],
  [0x3d5, 55],
  [0x3f1, 56],
  [0x3d6, 57],
]);

// The math face draws a hyphen-minus as the minus sign and an asterisk as the asterisk
// operator, so both have the width and height of the other binary operators.
const MATH_OPERATOR_GLYPHS = new Map([
  [0x2d, 0x2212],
  [0x2a, 0x2217],
]);

function mathOperatorText(value: string): string {
  return value.replace(/[-*]/g, (character) => (character === '-' ? '−' : '∗'));
}

/**
 * The first letter (A) and first digit (0) of each `ST_Script` alphabet (ECMA-376 Part 1,
 * 22.1.3.9) in the Mathematical Alphanumeric Symbols block, by plain and bold style. Small
 * letters follow the 26 capitals. Null means the block has no such form. Scripts other than
 * sans-serif have no italic form, so an italic style takes the plain or bold form.
 */
const SCRIPT_ALPHABETS: Readonly<
  Record<
    OtherScript,
    Readonly<Record<MathStyle, { readonly letters: number; readonly digits: number | null }>>
  >
> = {
  script: {
    p: { letters: 0x1d49c, digits: null },
    i: { letters: 0x1d49c, digits: null },
    b: { letters: 0x1d4d0, digits: null },
    bi: { letters: 0x1d4d0, digits: null },
  },
  fraktur: {
    p: { letters: 0x1d504, digits: null },
    i: { letters: 0x1d504, digits: null },
    b: { letters: 0x1d56c, digits: null },
    bi: { letters: 0x1d56c, digits: null },
  },
  'double-struck': {
    p: { letters: 0x1d538, digits: 0x1d7d8 },
    i: { letters: 0x1d538, digits: 0x1d7d8 },
    b: { letters: 0x1d538, digits: 0x1d7d8 },
    bi: { letters: 0x1d538, digits: 0x1d7d8 },
  },
  'sans-serif': {
    p: { letters: 0x1d5a0, digits: 0x1d7e2 },
    i: { letters: 0x1d608, digits: 0x1d7e2 },
    b: { letters: 0x1d5d4, digits: 0x1d7ec },
    bi: { letters: 0x1d63c, digits: 0x1d7ec },
  },
  monospace: {
    p: { letters: 0x1d670, digits: 0x1d7f6 },
    i: { letters: 0x1d670, digits: 0x1d7f6 },
    b: { letters: 0x1d670, digits: 0x1d7f6 },
    bi: { letters: 0x1d670, digits: 0x1d7f6 },
  },
};

/**
 * Letters that Unicode encoded in the Letterlike Symbols block before the Mathematical
 * Alphanumeric Symbols block. Their slots in that block are reserved and draw nothing.
 */
const LETTERLIKE: ReadonlyMap<number, number> = new Map([
  // Script capitals B E F H I L M R and small e g o.
  [0x1d49d, 0x212c],
  [0x1d4a0, 0x2130],
  [0x1d4a1, 0x2131],
  [0x1d4a3, 0x210b],
  [0x1d4a4, 0x2110],
  [0x1d4a7, 0x2112],
  [0x1d4a8, 0x2133],
  [0x1d4ad, 0x211b],
  [0x1d4ba, 0x212f],
  [0x1d4bc, 0x210a],
  [0x1d4c4, 0x2134],
  // Fraktur capitals C H I R Z.
  [0x1d506, 0x212d],
  [0x1d50b, 0x210c],
  [0x1d50c, 0x2111],
  [0x1d515, 0x211c],
  [0x1d51d, 0x2128],
  // Double-struck capitals C H N P Q R Z.
  [0x1d53a, 0x2102],
  [0x1d53f, 0x210d],
  [0x1d545, 0x2115],
  [0x1d547, 0x2119],
  [0x1d548, 0x211a],
  [0x1d549, 0x211d],
  [0x1d551, 0x2124],
]);

// Bold and bold italic sans-serif Greek start at these code points. No other style or
// script has Greek forms.
const SANS_SERIF_GREEK: Readonly<Partial<Record<MathStyle, number>>> = {
  b: 0x1d756,
  bi: 0x1d790,
};

function greekCodePoint(code: number, first: number): number {
  if (code >= 0x391 && code <= 0x3a9 && code !== 0x3a2) return first + code - 0x391;
  if (code >= 0x3b1 && code <= 0x3c9) return first + 26 + code - 0x3b1;
  const symbol = GREEK_SYMBOLS.get(code);
  return symbol === undefined ? code : first + symbol;
}

/** One character of an `m:scr` alphabet other than roman; others keep their code point. */
function scriptCodePoint(code: number, script: OtherScript, style: MathStyle): number {
  const operator = MATH_OPERATOR_GLYPHS.get(code);
  if (operator !== undefined) return operator;
  const alphabet = SCRIPT_ALPHABETS[script][style];
  let mapped: number | undefined;
  if (code >= 0x41 && code <= 0x5a) mapped = alphabet.letters + code - 0x41;
  else if (code >= 0x61 && code <= 0x7a) mapped = alphabet.letters + 26 + code - 0x61;
  else if (code >= 0x30 && code <= 0x39 && alphabet.digits !== null)
    mapped = alphabet.digits + code - 0x30;
  else if (script === 'sans-serif' && SANS_SERIF_GREEK[style] !== undefined)
    return greekCodePoint(code, SANS_SERIF_GREEK[style]);
  if (mapped === undefined) return code;
  return LETTERLIKE.get(mapped) ?? mapped;
}

/** The display text of `value` in the `m:scr` alphabet `script` (22.1.2.94). */
export function equationScriptText(value: string, script: OtherScript, style: MathStyle): string {
  let text = '';
  for (const character of value)
    text += String.fromCodePoint(scriptCodePoint(character.codePointAt(0)!, script, style));
  return text;
}

function styledCodePoint(code: number, style: Exclude<MathStyle, 'p'>): number {
  const operator = MATH_OPERATOR_GLYPHS.get(code);
  if (operator !== undefined) return operator;
  const latin = style === 'b' ? 0x1d400 : style === 'i' ? 0x1d434 : 0x1d468;
  if (code >= 0x41 && code <= 0x5a) return latin + code - 0x41;
  if (code >= 0x61 && code <= 0x7a) {
    // Mathematical italic small h occupies the older letterlike-symbol slot.
    if (style === 'i' && code === 0x68) return 0x210e;
    return latin + 26 + code - 0x61;
  }
  if (style === 'i' && code === 0x131) return 0x1d6a4;
  if (style === 'i' && code === 0x237) return 0x1d6a5;
  if (style !== 'i' && code >= 0x30 && code <= 0x39) return 0x1d7ce + code - 0x30;
  return greekCodePoint(code, style === 'b' ? 0x1d6a8 : style === 'i' ? 0x1d6e2 : 0x1d71c);
}

/**
 * Whether a run draws in the default italic style of the roman alphabet, the only style in
 * which a text face supplies the digits of the run.
 */
export function drawsDefaultItalicText(format: TextExpression['format']): boolean {
  return (
    !format?.normalText &&
    (format?.mathStyle ?? 'i') === 'i' &&
    (format?.script ?? 'roman') === 'roman'
  );
}

/** Internal display derivation; it does not change the source expression. */
export function equationDisplayText(
  expression: TextExpression,
  fontFamily: string | null
): {
  readonly text: string;
  readonly mathStyle: MathStyle | null;
  readonly mathematicalGlyphs: boolean;
} {
  const format = expression.format;
  if (format?.normalText)
    return { text: expression.value, mathStyle: null, mathematicalGlyphs: false };
  // m:sty defaults to i. Run bold and italic select faces of the run font; they
  // do not replace this mathematical style.
  const mathStyle = format?.mathStyle ?? 'i';
  // `m:scr` (22.1.2.94) selects another alphabet. Its letters exist only as mathematical
  // alphanumerics, which the caller draws in the math face.
  const script = format?.script ?? 'roman';
  if (script !== 'roman') {
    return {
      text: equationScriptText(expression.value, script, mathStyle),
      mathStyle,
      mathematicalGlyphs: true,
    };
  }
  if (mathStyle === 'p') {
    // Plain math keeps the authored face. The math face has no bold or italic
    // face, so only another family takes run bold and italic.
    const mathFace = fontFamily?.trim().toLowerCase() === 'cambria math';
    return mathFace
      ? { text: mathOperatorText(expression.value), mathStyle: 'p', mathematicalGlyphs: false }
      : { text: expression.value, mathStyle: null, mathematicalGlyphs: false };
  }
  // Text faces supply ordinary digits and their styled font programs in the
  // default italic style. Mathematical alphanumeric letters still use the math
  // face, including beside these digits. Bold math styles keep mathematical bold
  // digits from the math face.
  if (
    mathStyle === 'i' &&
    fontFamily &&
    fontFamily.trim().toLowerCase() !== 'cambria math' &&
    /^(?:[0-9]\p{M}*)+$/u.test(expression.value)
  ) {
    return { text: expression.value, mathStyle, mathematicalGlyphs: false };
  }
  // Styled letters become mathematical alphanumerics for every run face. The
  // caller draws them in the math face, because text faces lack these glyphs.
  const mathematicalGlyphs = true;
  const text = Array.from(expression.value, (character) =>
    String.fromCodePoint(styledCodePoint(character.codePointAt(0)!, mathStyle))
  ).join('');
  return { text, mathStyle, mathematicalGlyphs };
}
