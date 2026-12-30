// Symbols in the interop HTML (`clipboard-html-write.ts`): `w:sym` (CT_Sym, ECMA-376 Part 1
// §17.3.3.30) and the SYMBOL field (§17.16.5.61).
//
// A SYMBOL field stores no value, so its character comes from its instruction, as the page
// shows it. A field that does store a result shows the same character in its place.

import { fontFamilyName } from '../store/package/font-family-name.ts';
import { fieldOnOffAttribute, fldSimpleInstr } from '../store/package/field-nodes.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '../store/package/ooxml-tree.ts';
import { MAX_INLINE_CONTAINER_DEPTH } from '../store/package/ooxml-shared.ts';
import { isSymbolEncodedFamily } from '../store/package/symbol-encoding.ts';
import {
  isPrivateUseCodePoint,
  isSymbolRunChild,
  type SymbolGlyph,
} from '../store/package/symbol-glyph.ts';
import { attributeValueOf } from '../store/store/tree-op-nodes.ts';
import { modelTextOfRunChild } from '../layout/field-run-text.ts';
import {
  MAX_SYMBOL_INSTRUCTION_CHARS,
  parseSymbolInstruction,
  symbolFieldGlyph,
  type SymbolFieldSpec,
} from '../layout/field-symbol.ts';
import { desktopFontName } from './clipboard-html-desktop-elements.ts';
import {
  advanceFieldCharacter,
  fieldHidesContent,
  fieldsLocked,
  type FieldState,
} from './clipboard-html-write-fields.ts';
import { PLAIN_RUN_CSS, runFaceCss, type RunCss } from './clipboard-html-write-run-css.ts';
import {
  escapeHtml,
  isElement,
  styledRunHtml,
  textUnder,
  wmlChild,
} from './clipboard-html-write-tree.ts';

/**
 * The CSS of a symbol in a run: its own font instead of the font of the run.
 *
 * A symbol font reads a Unicode character as another of its own bytes (Symbol draws × as a dot),
 * so a character that has a Unicode code leaves the symbol font. A private-use code means
 * something only in its own font and keeps it. `w:caps` (§17.3.2.5) and `w:smallCaps`
 * (§17.3.2.33) change letters only, never a character of a symbol font.
 */
export function symbolCss(
  { face }: RunCss,
  glyph: SymbolGlyph,
  sizePt: number | null = face.sizePt
): string {
  const own = (glyph.font === null ? null : desktopFontName(glyph.font)) ?? face.family;
  const fromSymbolFont = isSymbolEncodedFamily(own);
  const runFamily = isSymbolEncodedFamily(face.family) ? null : face.family;
  return runFaceCss(
    face,
    fromSymbolFont && glyph.unicode ? runFamily : own,
    sizePt,
    fromSymbolFont ? face.ownCase : face.letterCase
  );
}

/** The character that shows, or '' for a private-use code that no font gives a meaning. */
export function symbolText({ face }: RunCss, glyph: SymbolGlyph): string {
  return glyph.unicode || glyph.font !== null || face.family !== null ? glyph.text : '';
}

/** The character of a SYMBOL field in this run formatting, or null when it has none. */
function symbolFieldHtml(spec: SymbolFieldSpec, style: RunCss): string | null {
  const { family, sizePt } = style.face;
  const shown = symbolFieldGlyph(
    spec,
    family === null ? [] : [{ localName: 'rFonts', attributes: { ascii: family } }]
  );
  if (!shown) return null;
  if (style.vanish) return '';
  const glyph: SymbolGlyph = {
    text: shown.text,
    font: fontFamilyName(spec.font ?? undefined),
    unicode: !isPrivateUseCodePoint(shown.text.codePointAt(0)!),
  };
  const css = symbolCss(style, glyph, spec.sizePt ?? sizePt);
  return styledRunHtml(style, css, escapeHtml(symbolText(style, glyph)));
}

/** Read `w:instrText` (CT_Text, §17.16.23) into the innermost open field. */
export function captureFieldInstruction(node: OoxmlElement, fields: FieldState): void {
  const open = fields.stack[fields.stack.length - 1];
  if (open?.mode !== 'instr' || node.localName !== 'instrText') return;
  if (open.instruction.length <= MAX_SYMBOL_INSTRUCTION_CHARS) {
    open.instruction += textUnder(node).slice(0, MAX_SYMBOL_INSTRUCTION_CHARS + 1);
  }
}

/** Whether a run child puts text in a saved result. A page-break hint, for one, does not. */
function showsText(node: OoxmlNode): boolean {
  return modelTextOfRunChild(node) !== '' || isSymbolRunChild(node);
}

/**
 * A field value takes the formatting of the first visible run in the result it replaces, also
 * when that run is in the result of a field inside it.
 */
export function captureFieldValueStyle(
  node: OoxmlElement,
  fields: FieldState,
  style: RunCss
): void {
  let at = fields.stack.length - 1;
  while (fields.stack[at]?.mode === 'result') at -= 1;
  const open = fields.stack[at];
  if (open?.mode !== 'value' || open.styledByResult || !showsText(node)) return;
  open.style = style;
  open.styledByResult = true;
}

/**
 * Advance over a `w:fldChar` (CT_FldChar, §17.16.18) in a run that renders. Returns the
 * character of a SYMBOL field where the field ends, else ''.
 */
export function fieldCharacterHtml(node: OoxmlElement, fields: FieldState, style: RunCss): string {
  const type = attributeValueOf(node, 'fldCharType', WML_NAMESPACE_URI);
  const closing = fields.stack[fields.stack.length - 1];
  const spec =
    type === 'begin' || !closing || closing.locked
      ? null
      : parseSymbolInstruction(closing.instruction);
  const shows = closing?.mode === 'value' || closing?.mode === 'instr';
  advanceFieldCharacter(node, fields);
  if (type === 'end') {
    if (!spec || !shows || fieldHidesContent(fields)) return '';
    return symbolFieldHtml(spec, closing?.style ?? style) ?? '';
  }
  const open = fields.stack[fields.stack.length - 1];
  if (!open) return '';
  open.style = style;
  if (type === 'separate' && spec && symbolFieldHtml(spec, style) !== null) open.mode = 'value';
  return '';
}

/** The runs that show text in a saved result, in order. */
function* shownRuns(node: OoxmlElement, depth = 0): Generator<OoxmlElement> {
  if (depth >= MAX_INLINE_CONTAINER_DEPTH) return;
  for (const child of node.children) {
    if (!isElement(child)) continue;
    if (child.kind === 'run') {
      if (child.children.some(showsText)) yield child;
    } else if (child.kind !== 'revisionDelete' && child.kind !== 'revisionMoveFrom')
      yield* shownRuns(child, depth + 1);
  }
}

/**
 * The character of a `w:fldSimple` (CT_SimpleField, §17.16.19) with a SYMBOL instruction, in
 * the formatting of the first visible run of its saved result. Null for any other field and
 * for a locked one, which keeps its saved result.
 */
export function simpleSymbolFieldHtml(
  node: OoxmlElement,
  fields: FieldState,
  styleOf: (rPr: OoxmlElement | null) => RunCss
): string | null {
  const spec = parseSymbolInstruction(fldSimpleInstr(node) ?? '');
  if (!spec || fieldOnOffAttribute(node, 'fldLock') === true) return null;
  if (fieldsLocked(fields)) return null;
  for (const run of shownRuns(node)) {
    const style = styleOf(wmlChild(run, 'rPr'));
    if (!style.vanish) return symbolFieldHtml(spec, style);
  }
  return symbolFieldHtml(spec, styleOf(null));
}

/** Advance over a run of field markers without its output, as the renderer reads it. */
export function advanceFieldRun(run: OoxmlElement, fields: FieldState): void {
  for (const child of run.children) {
    if (child.kind === 'instrText') captureFieldInstruction(child, fields);
    else if (child.kind === 'fldChar') fieldCharacterHtml(child, fields, PLAIN_RUN_CSS);
  }
}

/** Whether a `w:fldSimple` shows a symbol in place of its saved result. */
export function replacesSimpleResult(node: OoxmlElement, fields: FieldState): boolean {
  return simpleSymbolFieldHtml(node, fields, () => PLAIN_RUN_CSS) !== null;
}
