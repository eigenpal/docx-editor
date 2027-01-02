// Read only the run properties whose typography the equation lane represents.
// Unknown properties retain the bounded fallback rather than being discarded.
import { readHalfPointMeasure } from '../units.ts';
import { classifyFontSlot, type FontSlot } from './font-slot-classes.ts';
import { WML_NAMESPACE_URI, XML_NAMESPACE_URI } from './ooxml-shared.ts';
import {
  EQUATION_DEFAULT_MATH_FONT,
  equationControlPropertiesAreDefault,
  equationDefaultRunSizePt,
  equationLanguagePropertyIsSupported,
  equationRunPropertiesAreDefault,
} from './omml-control-defaults.ts';
import type { OoxmlElement, OoxmlGenericElementNode, OoxmlNode } from './ooxml-tree.ts';
import type { EquationRunShading } from './omml-equation-expression.ts';

const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

/** `ST_Script` (ECMA-376 Part 1, 22.1.3.9). */
export type EquationScript =
  'roman' | 'script' | 'fraktur' | 'double-struck' | 'sans-serif' | 'monospace';

const SCRIPTS: ReadonlySet<string> = new Set<EquationScript>([
  'roman',
  'script',
  'fraktur',
  'double-struck',
  'sans-serif',
  'monospace',
]);

export interface EquationRunFormat {
  readonly fontFamily?: string;
  readonly fontSizePt?: number;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly literal?: boolean;
  readonly normalText?: boolean;
  readonly mathStyle?: 'p' | 'b' | 'i' | 'bi';
  /** `m:scr` (22.1.2.94): the `ST_Script` (22.1.3.9) alphabet of the run's letters. */
  readonly script?: EquationScript;
  /**
   * `w:kern` (17.3.2.19): the smallest font size, in points, that takes pair kerning. Zero
   * turns kerning off.
   */
  readonly kerningMinPt?: number;
  /**
   * `w:color` (17.3.2.6): a six-digit hex RGB color in upper case, or `auto`. A theme color
   * beside it is kept in the source; the run draws the `w:val` color, as body text does.
   */
  readonly color?: string;
  /** `w:highlight` (17.3.2.15): an `ST_HighlightColor` name. `none` draws no highlight. */
  readonly highlight?: string;
  /** `w:shd` (17.3.2.32): the run shading. */
  readonly shading?: EquationRunShading;
}

/**
 * The kerning threshold a math run's format states, in points (`w:kern`, 17.3.2.19). The
 * projected expression type does not name it, so layout reads it through this helper.
 */
export function equationFormatKerningMinPt(format: object | undefined): number | undefined {
  const value = format ? (format as EquationRunFormat).kerningMinPt : undefined;
  return typeof value === 'number' ? value : undefined;
}

function element(node: OoxmlNode, namespace: string, localName: string): boolean {
  return (
    node.kind !== 'textValue' && node.namespaceUri === namespace && node.localName === localName
  );
}

function toggle(node: OoxmlElement, namespace: string): boolean | null {
  if (node.children.length !== 0 || node.attributes.length > 1) return null;
  const attribute = node.attributes[0];
  if (!attribute) return true;
  if (attribute.namespaceUri !== namespace || attribute.localName !== 'val') return null;
  if (['1', 'true', 'on'].includes(attribute.value)) return true;
  if (['0', 'false', 'off'].includes(attribute.value)) return false;
  return null;
}

type MutableRunFormat = { -readonly [K in keyof EquationRunFormat]: EquationRunFormat[K] };

const FONT_SLOTS: readonly FontSlot[] = ['ascii', 'hAnsi', 'eastAsia', 'cs'];

/**
 * The theme attributes of `w:rFonts` (`CT_Fonts`, 17.3.2.26) and the slot each one names.
 * A theme font replaces the face of the slot's explicit attribute.
 */
const THEME_FONT_SLOTS: ReadonlyMap<string, FontSlot> = new Map([
  ['asciiTheme', 'ascii'],
  ['hAnsiTheme', 'hAnsi'],
  ['eastAsiaTheme', 'eastAsia'],
  ['cstheme', 'cs'],
]);
/** `ST_Theme` (17.18.96). */
const THEME_FONTS: ReadonlySet<string> = new Set([
  'majorEastAsia',
  'majorBidi',
  'majorAscii',
  'majorHAnsi',
  'minorEastAsia',
  'minorBidi',
  'minorAscii',
  'minorHAnsi',
]);
/** `ST_Hint` (17.18.41). */
const FONT_HINTS: ReadonlySet<string> = new Set(['default', 'eastAsia', 'cs']);
/** `ST_HighlightColor` (17.18.40). */
const HIGHLIGHT_COLORS: ReadonlySet<string> = new Set([
  'black',
  'blue',
  'cyan',
  'green',
  'magenta',
  'red',
  'yellow',
  'white',
  'darkBlue',
  'darkCyan',
  'darkGreen',
  'darkMagenta',
  'darkRed',
  'darkYellow',
  'darkGray',
  'lightGray',
  'none',
]);
const HEX_COLOR = /^[0-9A-Fa-f]{6}$/;
const HEX_BYTE = /^[0-9A-Fa-f]{2}$/;
// `ST_ThemeColor` names: bounded word characters, no backtracking on file-derived text.
const THEME_COLOR = /^[A-Za-z0-9]{1,32}$/;

/**
 * The one `w:val` of a property, or undefined when the property has children, another
 * attribute, or no `w:val`.
 */
function onlyWordVal(property: OoxmlElement): string | undefined {
  const attribute = property.attributes[0];
  return property.children.length === 0 &&
    property.attributes.length === 1 &&
    attribute?.namespaceUri === WML_NAMESPACE_URI &&
    attribute.localName === 'val'
    ? attribute.value
    : undefined;
}

/**
 * Read `w:color` (`CT_Color`, 17.3.2.6): the `w:val` hex color or `auto`, and optional theme
 * attributes. Undefined means unsupported source.
 */
function readColor(property: OoxmlElement): string | undefined {
  if (property.children.length !== 0) return undefined;
  let color: string | undefined;
  const seen = new Set<string>();
  for (const attribute of property.attributes) {
    const name = attribute.localName;
    const value = attribute.value;
    if (attribute.namespaceUri !== WML_NAMESPACE_URI || seen.has(name)) return undefined;
    seen.add(name);
    if (name === 'val' && (value === 'auto' || HEX_COLOR.test(value)))
      color = value === 'auto' ? value : value.toUpperCase();
    else if (name === 'themeColor' && THEME_COLOR.test(value)) continue;
    else if ((name === 'themeTint' || name === 'themeShade') && HEX_BYTE.test(value)) continue;
    else return undefined;
  }
  return color;
}

/** `ST_Shd` (17.18.78). */
const SHADING_PATTERNS: ReadonlySet<string> = new Set([
  'nil',
  'clear',
  'solid',
  'horzStripe',
  'vertStripe',
  'reverseDiagStripe',
  'diagStripe',
  'horzCross',
  'diagCross',
  'thinHorzStripe',
  'thinVertStripe',
  'thinReverseDiagStripe',
  'thinDiagStripe',
  'thinHorzCross',
  'thinDiagCross',
  ...[
    5, 10, 12, 15, 20, 25, 30, 35, 37, 40, 45, 50, 55, 60, 62, 65, 70, 75, 80, 85, 87, 90, 95,
  ].map((percent) => `pct${percent}`),
]);
/** The theme attributes of `CT_Shd` (17.3.5). The source keeps them; drawing reads hex values. */
const SHADING_THEME_NAMES: ReadonlySet<string> = new Set(['themeColor', 'themeFill']);
const SHADING_THEME_BYTES: ReadonlySet<string> = new Set([
  'themeTint',
  'themeShade',
  'themeFillTint',
  'themeFillShade',
]);

/**
 * Read `w:shd` (`CT_Shd`, 17.3.5): a required `w:val` pattern, the `w:color` and `w:fill`
 * hex colors or `auto`, and theme attributes. Undefined means unsupported source.
 */
function readShading(property: OoxmlElement): EquationRunShading | undefined {
  if (property.children.length !== 0) return undefined;
  const shading: { pattern?: string; color?: string; fill?: string; themeColor?: string } = {};
  const seen = new Set<string>();
  for (const attribute of property.attributes) {
    const name = attribute.localName;
    const value = attribute.value;
    if (attribute.namespaceUri !== WML_NAMESPACE_URI || seen.has(name)) return undefined;
    seen.add(name);
    if (name === 'val' && SHADING_PATTERNS.has(value)) shading.pattern = value;
    else if ((name === 'color' || name === 'fill') && (value === 'auto' || HEX_COLOR.test(value)))
      shading[name] = value === 'auto' ? value : value.toUpperCase();
    else if (SHADING_THEME_NAMES.has(name) && THEME_COLOR.test(value)) {
      if (name === 'themeColor') shading.themeColor = value;
    } else if (!SHADING_THEME_BYTES.has(name) || !HEX_BYTE.test(value)) return undefined;
  }
  const { pattern, ...colors } = shading;
  return pattern === undefined ? undefined : Object.freeze({ pattern, ...colors });
}

/**
 * Read `w:rFonts` (`CT_Fonts`, 17.3.2.26) into `fonts`. A slot that a theme attribute names
 * maps to null: the face comes from the theme part, which this lane does not read. `w:hint`
 * only chooses the slot of characters that two slots share; the caller reads it through
 * `hint`.
 */
function readFonts(
  property: OoxmlElement,
  fonts: Map<FontSlot, string | null>,
  notes: RunPropertyNotes
): boolean {
  if (property.children.length !== 0) return false;
  const seen = new Set<string>();
  const themed: FontSlot[] = [];
  for (const attr of property.attributes) {
    const name = attr.localName;
    if (attr.namespaceUri !== WML_NAMESPACE_URI || seen.has(name)) return false;
    seen.add(name);
    const slot = FONT_SLOTS.find((candidate) => candidate === name);
    const themeSlot = THEME_FONT_SLOTS.get(name);
    if (slot !== undefined) {
      if (attr.value.length === 0 || attr.value.trim() !== attr.value) return false;
      fonts.set(slot, attr.value);
    } else if (themeSlot !== undefined) {
      if (!THEME_FONTS.has(attr.value)) return false;
      themed.push(themeSlot);
    } else if (name !== 'hint' || !FONT_HINTS.has(attr.value)) {
      return false;
    } else {
      notes.eastAsiaHint = attr.value === 'eastAsia';
    }
  }
  for (const slot of themed) fonts.set(slot, null);
  return true;
}

/**
 * The `w:rFonts` slots that the characters of `text` draw through, with the slot policy that
 * text layout uses (`classifyFontSlot`). Common characters, such as spaces, punctuation, and
 * operators, take a neighbour's slot, so they add no slot beside strong text. Text of only
 * common characters takes `w:ascii` when it is ASCII and `w:hAnsi` otherwise.
 */
function textFontSlots(text: string): ReadonlySet<FontSlot> {
  const slots = new Set<FontSlot>();
  let ascii = true;
  for (const character of text) {
    const codePoint = character.codePointAt(0)!;
    ascii &&= codePoint < 0x80;
    const classified = classifyFontSlot(codePoint);
    // A script outside the slot policy, such as Armenian, draws in the w:hAnsi face.
    if (classified === undefined) slots.add('hAnsi');
    else if (classified) slots.add(classified.slot);
  }
  if (slots.size === 0 && text.length > 0) slots.add(ascii ? 'ascii' : 'hAnsi');
  return slots;
}

/**
 * The one face that a run's `w:rFonts` gives its text. Undefined means no named face, and
 * null means the text needs two faces.
 *
 * Each character takes the face of its own slot: for example `w:ascii` for ASCII letters and
 * digits, `w:eastAsia` for East Asian scripts, `w:cs` for complex scripts such as Hebrew,
 * Arabic, and Thai, and `w:hAnsi` for other Latin, Greek, and Cyrillic text. So Latin text
 * keeps its Latin face beside a different East Asian or complex-script face. A slot that
 * names no face does not choose the run face, so `w:cs` alone gives ASCII digits no face.
 * A slot that names a theme font (null) gives its text no known face, so the result is null.
 */
function runFace(
  fonts: ReadonlyMap<FontSlot, string | null>,
  text: string,
  eastAsiaHint: boolean
): string | undefined | null {
  let face: string | undefined;
  const slots = new Set(textFontSlots(text));
  // An East Asian hint can move any shared character of non-ASCII text to `w:eastAsia`.
  if (eastAsiaHint && /[^\u0000-\u007f]/u.test(text)) slots.add('eastAsia');
  for (const slot of slots) {
    const family = fonts.get(slot);
    if (family === undefined) continue;
    // A theme face is not known here, so text drawn through it keeps the bounded fallback.
    if (family === null) return null;
    if (face !== undefined && face !== family) return null;
    face = family;
  }
  return face;
}

/**
 * Notes that the run property reader records for its caller. `named`: the properties name
 * formatting for complex-script characters only: `w:bCs`, or a
 * `w:szCs` that differs from `w:sz` (ISO/IEC 29500-1 17.3.2.2, 17.3.2.39). The lane does not
 * draw it, so it is supported only where no complex-script character can take it: run text
 * without one, and control properties, whose control characters are math operators. (`w:iCs`
 * is part of the default math formatting, which the default reader accepts.)
 */
interface RunPropertyNotes {
  named: boolean;
  /**
   * The properties name source that no format field carries: `w:noProof`, or a `w:rFonts`
   * hint or theme font. Such a run needs a format or the default rule, so that compact
   * replacement never writes the source away.
   */
  sourceOnly?: boolean;
  /**
   * `w:hint="eastAsia"` (`ST_Hint`, 17.18.41): characters that two slots share can take the
   * `w:eastAsia` face. ASCII text has no such character.
   */
  eastAsiaHint?: boolean;
  /** `w:iCs` is present. Alone beside default properties, it is default math formatting. */
  italicComplexScript?: boolean;
}

/**
 * Read one `w:rPr` or `m:rPr` into `format`. False means an unsupported property. The named
 * `w:rFonts` slots go into `fonts`; the caller resolves them against the run text.
 *
 * Complex-script-only formatting is recorded in `complexScript` for the caller to check
 * against the run text. `w:sz` gives the size either way.
 */
function readRunProperties(
  child: OoxmlElement,
  word: boolean,
  format: MutableRunFormat,
  fonts: Map<FontSlot, string | null> = new Map(),
  complexScript: RunPropertyNotes = { named: false }
): boolean {
  if (child.attributes.length !== 0) return false;
  const namespace = word ? WML_NAMESPACE_URI : MATH;
  const properties = new Set<string>();
  let size: number | undefined;
  for (const property of child.children) {
    if (
      property.kind === 'textValue' ||
      property.namespaceUri !== namespace ||
      properties.has(property.localName)
    )
      return false;
    properties.add(property.localName);
    if (word && property.localName === 'rFonts') {
      if (!readFonts(property, fonts, complexScript)) return false;
      if (property.attributes.some((attr) => !FONT_SLOTS.some((slot) => slot === attr.localName)))
        complexScript.sourceOnly = true;
    } else if (word && (property.localName === 'sz' || property.localName === 'szCs')) {
      const attribute = property.attributes[0];
      if (
        property.children.length !== 0 ||
        property.attributes.length !== 1 ||
        attribute?.namespaceUri !== namespace ||
        attribute.localName !== 'val'
      )
        return false;
      // `ST_HpsMeasure` (ECMA-376 Part 1, 17.18.42): an integer or a universal measure (`11pt`).
      const halfPoints = readHalfPointMeasure(attribute.value);
      if (halfPoints === null || halfPoints < 1 || halfPoints > 9999) return false;
      const points = halfPoints / 2;
      if (size !== undefined && size !== points) complexScript.named = true;
      size = points;
      if (property.localName === 'sz') format.fontSizePt = points;
    } else if (word && (property.localName === 'bCs' || property.localName === 'iCs')) {
      // `w:iCs` beside default properties is default math formatting (see the default
      // reader); beside other properties it is complex-script formatting that the lane does
      // not draw.
      if (toggle(property, namespace) === null) return false;
      complexScript.named = true;
      if (property.localName === 'iCs') complexScript.italicComplexScript = true;
    } else if (word && property.localName === 'noProof') {
      // `w:noProof` (17.3.2.21) only stops proofing. It takes no part in layout.
      if (toggle(property, namespace) === null) return false;
      complexScript.sourceOnly = true;
    } else if (word && property.localName === 'color') {
      const color = readColor(property);
      if (color === undefined) return false;
      format.color = color;
    } else if (word && property.localName === 'highlight') {
      const highlight = onlyWordVal(property);
      if (highlight === undefined || !HIGHLIGHT_COLORS.has(highlight)) return false;
      format.highlight = highlight;
    } else if (word && property.localName === 'shd') {
      const shading = readShading(property);
      if (shading === undefined) return false;
      format.shading = shading;
    } else if (word && property.localName === 'kern') {
      const attribute = property.attributes[0];
      if (
        property.children.length !== 0 ||
        property.attributes.length !== 1 ||
        attribute?.namespaceUri !== namespace ||
        attribute.localName !== 'val' ||
        !/^(?:0|[1-9][0-9]{0,3})$/.test(attribute.value)
      )
        return false;
      format.kerningMinPt = Number(attribute.value) / 2;
    } else if (word && property.localName === 'lang') {
      // Language takes no part in equation layout. The source keeps it on save.
      if (!equationLanguagePropertyIsSupported(property)) return false;
    } else if (!word && property.localName === 'sty') {
      if (property.children.length !== 0 || property.attributes.length > 1) return false;
      const attribute = property.attributes[0];
      if (attribute && (attribute.namespaceUri !== namespace || attribute.localName !== 'val'))
        return false;
      const value = attribute?.value ?? 'i';
      if (value !== 'p' && value !== 'b' && value !== 'i' && value !== 'bi') return false;
      format.mathStyle = value;
    } else if (!word && property.localName === 'scr') {
      // `m:scr` (22.1.2.94): `val` defaults to roman. An explicit value stays in the format,
      // so a copied run keeps the same markup.
      if (property.children.length !== 0 || property.attributes.length > 1) return false;
      const attribute = property.attributes[0];
      if (attribute && (attribute.namespaceUri !== namespace || attribute.localName !== 'val'))
        return false;
      const value = attribute?.value ?? 'roman';
      if (!SCRIPTS.has(value)) return false;
      format.script = value as EquationScript;
    } else {
      const key = word
        ? property.localName === 'b'
          ? 'bold'
          : property.localName === 'i'
            ? 'italic'
            : undefined
        : property.localName === 'lit'
          ? 'literal'
          : property.localName === 'nor'
            ? 'normalText'
            : undefined;
      if (key === undefined) return false;
      const value = toggle(property, namespace);
      if (value === null) return false;
      format[key] = value;
    }
  }
  // An unrepresented complex-script-only size still needs the default-source marker.
  return !properties.has('szCs') || properties.has('sz');
}

// The face marks default properties as formatted source when runs differ. Keep the size
// separately when the default reader accepts properties outside the typography allowlist.
const DEFAULT_RUN_FORMAT: EquationRunFormat = Object.freeze({
  fontFamily: EQUATION_DEFAULT_MATH_FONT,
});

/**
 * Null means unsupported source. An empty format preserves existing math defaults. Default
 * run properties (see `equationRunPropertiesAreDefault`) are always supported.
 */
export function equationRunFormat(run: OoxmlElement): EquationRunFormat | null {
  const format = readRunFormat(run);
  if (format !== null || !equationRunPropertiesAreDefault(run)) return format;
  const properties = run.children.find((child) => element(child, WML_NAMESPACE_URI, 'rPr'));
  const fontSizePt =
    properties && properties.kind !== 'textValue'
      ? equationDefaultRunSizePt(properties)
      : undefined;
  return fontSizePt === undefined
    ? DEFAULT_RUN_FORMAT
    : Object.freeze({ ...DEFAULT_RUN_FORMAT, fontSizePt });
}

function readRunFormat(run: OoxmlElement): EquationRunFormat | null {
  if (run.attributes.length !== 0) return null;
  const format: MutableRunFormat = {};
  const fonts = new Map<FontSlot, string | null>();
  const complexScript: RunPropertyNotes = { named: false };
  const seen = new Set<string>();
  let text = '';
  for (const child of run.children) {
    if (child.kind === 'textValue') return null;
    if (element(child, MATH, 't')) {
      for (const value of child.children) if (value.kind === 'textValue') text += value.value;
      continue;
    }
    const word = element(child, WML_NAMESPACE_URI, 'rPr');
    if (!word && !element(child, MATH, 'rPr')) return null;
    const namespace = word ? WML_NAMESPACE_URI : MATH;
    if (seen.has(namespace)) return null;
    seen.add(namespace);
    if (!readRunProperties(child, word, format, fonts, complexScript)) return null;
  }
  if (complexScript.named && textFontSlots(text).has('cs')) return null;
  // A run that only default properties format keeps the default reader's decision.
  if (complexScript.italicComplexScript && equationRunPropertiesAreDefault(run)) return null;
  const face = runFace(fonts, text, complexScript.eastAsiaHint === true);
  if (face === null) return null;
  if (face !== undefined) format.fontFamily = face;
  // A format keeps compact replacement refused, so a language, complex-script formatting, or
  // other source without a format field is never written away. A run whose only other
  // properties are default leaves the decision to the default reader. Any other such run,
  // such as one with `w:noProof w:val="0"` or a theme font on a slot that its text does not
  // use, draws as default math text and keeps its source.
  if (
    Object.keys(format).length === 0 &&
    (complexScript.named || complexScript.sourceOnly || runNamesLanguage(run))
  )
    return complexScript.named || equationRunPropertiesAreDefault(run) ? null : DEFAULT_RUN_FORMAT;
  return Object.freeze(format);
}

function runNamesLanguage(run: OoxmlElement): boolean {
  return run.children.some(
    (child) =>
      child.kind !== 'textValue' &&
      element(child, WML_NAMESPACE_URI, 'rPr') &&
      child.children.some(
        (property) => property.kind !== 'textValue' && element(property, WML_NAMESPACE_URI, 'lang')
      )
  );
}

const TRACKED_CONTROL_ATTRIBUTES: ReadonlySet<string> = new Set(['id', 'author', 'date']);

/** The `w:rPr` of one `m:ctrlPr`, directly or inside a tracked `w:ins` or `w:del`. */
function controlProperties(control: OoxmlElement): OoxmlElement | undefined {
  let properties = control.children[0];
  if (
    properties &&
    properties.kind !== 'textValue' &&
    (element(properties, WML_NAMESPACE_URI, 'ins') || element(properties, WML_NAMESPACE_URI, 'del'))
  ) {
    properties = properties.children[0];
  }
  if (!properties || properties.kind === 'textValue') return undefined;
  return element(properties, WML_NAMESPACE_URI, 'rPr') ? properties : undefined;
}

/** The first child property of `properties` named `localName`. */
function controlProperty(
  properties: OoxmlElement | undefined,
  localName: string
): OoxmlElement | undefined {
  const property = properties?.children.find((child) =>
    element(child, WML_NAMESPACE_URI, localName)
  );
  return property && property.kind !== 'textValue' ? property : undefined;
}

/**
 * The font size, in points, of one supported `m:ctrlPr`: the `w:sz` of its `w:rPr`, directly
 * or inside a tracked `w:ins` or `w:del`. Undefined when the control names no valid size.
 */
export function equationControlFontSizePt(control: OoxmlElement): number | undefined {
  const size = controlProperty(controlProperties(control), 'sz');
  const value = size?.attributes.find(
    (attribute) => attribute.namespaceUri === WML_NAMESPACE_URI && attribute.localName === 'val'
  )?.value;
  return value !== undefined && /^[1-9][0-9]{0,3}$/.test(value) ? Number(value) / 2 : undefined;
}

/**
 * The color of one supported `m:ctrlPr` (22.1.2.23): the `w:val` of the `w:color` (17.3.2.6)
 * of its `w:rPr`, six hex digits in upper case. Undefined when the control names no valid
 * color, or `auto`.
 */
export function equationControlColor(control: OoxmlElement): string | undefined {
  const property = controlProperty(controlProperties(control), 'color');
  const color = property ? readColor(property) : undefined;
  return color === 'auto' ? undefined : color;
}

/**
 * The highlight of one supported `m:ctrlPr` (22.1.2.23): the `w:val` of the `w:highlight`
 * (17.3.2.15) of its `w:rPr`, an `ST_HighlightColor` name or `none`. Undefined when the
 * control names no valid highlight.
 */
export function equationControlHighlight(control: OoxmlElement): string | undefined {
  const property = controlProperty(controlProperties(control), 'highlight');
  const highlight = property ? onlyWordVal(property) : undefined;
  return highlight !== undefined && HIGHLIGHT_COLORS.has(highlight) ? highlight : undefined;
}

/**
 * True when an `m:ctrlPr` holds only source the equation lane can preserve: default control
 * properties, one `w:rPr` within the math run allowlist, or one tracked `w:ins`/`w:del` around
 * such a `w:rPr`. Complex-script-only formatting is allowed unless `characters`, the
 * structure's control characters, include a complex-script character: the lane does not draw
 * it, and no other control character can take it. Such properties are not default, so they
 * keep the source. Any other content keeps the bounded fallback.
 */
export function equationControlPropertiesAreSupported(
  node: OoxmlElement,
  characters = ''
): boolean {
  if (equationControlPropertiesAreDefault(node)) return true;
  if (node.attributes.length !== 0 || node.children.length > 1) return false;
  const child = node.children[0];
  if (!child) return true;
  if (child.kind === 'textValue') return false;
  if (element(child, WML_NAMESPACE_URI, 'rPr')) return controlRunProperties(child, characters);
  if (!element(child, WML_NAMESPACE_URI, 'ins') && !element(child, WML_NAMESPACE_URI, 'del'))
    return false;
  const names = new Set<string>();
  for (const attribute of child.attributes) {
    if (
      attribute.namespaceUri !== WML_NAMESPACE_URI ||
      !TRACKED_CONTROL_ATTRIBUTES.has(attribute.localName) ||
      names.has(attribute.localName)
    )
      return false;
    names.add(attribute.localName);
  }
  if (child.children.length > 1) return false;
  const properties = child.children[0];
  return (
    properties === undefined ||
    (properties.kind !== 'textValue' &&
      element(properties, WML_NAMESPACE_URI, 'rPr') &&
      controlRunProperties(properties, characters))
  );
}

/** One control `w:rPr` within the math run allowlist, checked against its control characters. */
function controlRunProperties(properties: OoxmlElement, characters: string): boolean {
  const complexScript: RunPropertyNotes = { named: false };
  if (!readRunProperties(properties, true, {}, new Map(), complexScript)) return false;
  return !complexScript.named || !textFontSlots(characters).has('cs');
}

function isMathElement(node: OoxmlNode, localName?: string): node is OoxmlGenericElementNode {
  return (
    node.kind === 'generic' &&
    node.namespaceUri === MATH &&
    (localName === undefined || node.localName === localName)
  );
}

export function equationMathChild(
  node: OoxmlGenericElementNode,
  localName: string
): OoxmlGenericElementNode | null {
  for (const child of node.children) {
    if (isMathElement(child, localName)) return child;
  }
  return null;
}

export function equationMathChildren(
  node: OoxmlGenericElementNode,
  localName: string
): readonly OoxmlGenericElementNode[] {
  return node.children.filter((child): child is OoxmlGenericElementNode =>
    isMathElement(child, localName)
  );
}

export function equationTextIsSupported(node: OoxmlGenericElementNode): boolean {
  return (
    node.attributes.every(
      (attribute) =>
        attribute.namespaceUri === XML_NAMESPACE_URI &&
        attribute.localName === 'space' &&
        (attribute.value === 'preserve' || attribute.value === 'default')
    ) && node.children.every((child) => child.kind === 'textValue')
  );
}

/** w:contentPart (CT_Rel, ECMA-376 Part 1 §17.3.3.2) is opaque in m:r (CT_R, §22.1.2.87). */
export function isEquationContentPart(node: OoxmlNode): boolean {
  return element(node, WML_NAMESPACE_URI, 'contentPart');
}

/**
 * Read the formatting for display alone. Keep the original run ineligible for
 * copying as a source of formatting. A content part is never a run property.
 */
export function projectedRunFormat(node: OoxmlGenericElementNode): EquationRunFormat | null {
  if (node.attributes.length > 0) return null;
  let hasPart = false;
  let hasText = false;
  for (const child of node.children) {
    if (isMathElement(child, 't')) {
      if (!equationTextIsSupported(child)) return null;
      hasText = true;
    } else if (isEquationContentPart(child)) hasPart = true;
  }
  if (!hasPart) return hasText ? equationRunFormat(node) : null;
  return equationRunFormat({
    ...node,
    children: node.children.filter((child) => !isEquationContentPart(child)),
  });
}
