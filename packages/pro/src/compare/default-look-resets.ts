/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The values that apply when no level of the style hierarchy (§17.7.2) states a property.
 * The default paragraph style writes one of these values for each property that only the
 * original's document defaults state, so accept removes that property from the look.
 *
 * Properties with no neutral value are not in these tables: custom tab stops (`w:tabs`,
 * `CT_Tabs`, §17.3.1.38) add to the stops below them, and paragraph borders (`w:pBdr`,
 * `CT_PBdr`, §17.3.1.24) and the language slots of `w:lang` (`CT_Language`, §17.3.2.20) have
 * no value that names "none". A difference in them is not moved into the default style.
 */
import type { Half } from './document-defaults.ts';

/** `CT_PPrBase` children in schema order. */
const PPR_ORDER = [
  'pStyle',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'framePr',
  'widowControl',
  'numPr',
  'suppressLineNumbers',
  'pBdr',
  'shd',
  'tabs',
  'suppressAutoHyphens',
  'kinsoku',
  'wordWrap',
  'overflowPunct',
  'topLinePunct',
  'autoSpaceDE',
  'autoSpaceDN',
  'bidi',
  'adjustRightInd',
  'snapToGrid',
  'spacing',
  'ind',
  'contextualSpacing',
  'mirrorIndents',
  'suppressOverlap',
  'jc',
  'textDirection',
  'textAlignment',
  'textboxTightWrap',
  'outlineLvl',
  'divId',
  'cnfStyle',
];

/** `EG_RPrBase` children, for a stable output order. */
const RPR_ORDER = [
  'rStyle',
  'rFonts',
  'b',
  'bCs',
  'i',
  'iCs',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'outline',
  'shadow',
  'emboss',
  'imprint',
  'noProof',
  'snapToGrid',
  'vanish',
  'webHidden',
  'color',
  'spacing',
  'w',
  'kern',
  'position',
  'sz',
  'szCs',
  'highlight',
  'u',
  'effect',
  'bdr',
  'shd',
  'fitText',
  'vertAlign',
  'rtl',
  'cs',
  'em',
  'lang',
  'eastAsianLayout',
  'specVanish',
  'oMath',
];

export const ORDER: Readonly<Record<Half, readonly string[]>> = {
  pPr: PPR_ORDER,
  rPr: RPR_ORDER,
};

/**
 * Properties whose attributes inherit one by one, each list one slot: stating any attribute
 * of a slot replaces the whole slot. A theme font supersedes the explicit font of its slot
 * (§17.3.2.26), and `w:firstLine` and `w:hanging` are one first-line offset (§17.3.1.12).
 */
export const SLOTS: Readonly<
  Record<Half, Readonly<Record<string, readonly (readonly string[])[]>>>
> = {
  pPr: {
    spacing: [
      ['before'],
      ['beforeLines'],
      ['beforeAutospacing'],
      ['after'],
      ['afterLines'],
      ['afterAutospacing'],
      ['line', 'lineRule'],
    ],
    ind: [
      ['left', 'start'],
      ['right', 'end'],
      ['firstLine', 'hanging'],
      ['leftChars', 'startChars'],
      ['rightChars', 'endChars'],
      ['firstLineChars', 'hangingChars'],
    ],
  },
  rPr: {
    rFonts: [
      ['ascii', 'asciiTheme'],
      ['hAnsi', 'hAnsiTheme'],
      ['eastAsia', 'eastAsiaTheme'],
      ['cs', 'cstheme'],
      ['hint'],
    ],
    lang: [['val'], ['eastAsia'], ['bidi']],
  },
};

/**
 * The attributes of the Latin font slots of `w:rFonts` (§17.3.2.26). The engine takes one
 * Latin face from the one `w:rFonts` element that names any of them.
 */
export const LATIN_FONT_ATTRIBUTES: ReadonlySet<string> = new Set([
  'ascii',
  'hAnsi',
  'asciiTheme',
  'hAnsiTheme',
]);

/**
 * The value of a slot that no level of the style hierarchy states. §17.3.1.33: no space before
 * or after, single line spacing, automatic spacing off. §17.3.1.12: no indentation.
 */
export const SLOT_RESETS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'spacing:before': { before: '0' },
  'spacing:after': { after: '0' },
  'spacing:beforeAutospacing': { beforeAutospacing: '0' },
  'spacing:afterAutospacing': { afterAutospacing: '0' },
  'spacing:line': { line: '240', lineRule: 'auto' },
  'ind:left': { left: '0' },
  'ind:right': { right: '0' },
  'ind:firstLine': { firstLine: '0' },
};

type Attributes = Readonly<Record<string, string>>;

const valued = (names: readonly string[], val: string) =>
  Object.fromEntries(names.map((name) => [name, { val }])) as Record<string, Attributes>;

/** No shading (§17.3.1.31, §17.3.2.32): a clear pattern with automatic colors. */
const NO_SHADING: Attributes = { val: 'clear', color: 'auto', fill: 'auto' };

/**
 * Whole properties with the attributes that apply when no level states them.
 *
 * Paragraph: §17.3.1.13 start alignment. These on/off properties are on when nothing states
 * them: `w:widowControl` (§17.3.1.44), `w:kinsoku` (§17.3.1.16), `w:wordWrap` (§17.3.1.45),
 * `w:autoSpaceDE` (§17.3.1.2), `w:autoSpaceDN` (§17.3.1.3), `w:snapToGrid` (§17.3.1.32), and
 * `w:overflowPunct` (§17.3.1.21), which the engine also lays out as on. These are off:
 * `w:bidi` (§17.3.1.6) and `w:suppressAutoHyphens` (§17.3.1.34).
 *
 * Run: §17.3.2.6 automatic color. §17.3.2.38 and §17.3.2.39 leave the size to the application;
 * 10 pt is the size the engine lays out with when the defaults state none. `w:snapToGrid`
 * (§17.3.2.34) is on. `w:rtl` (§17.3.2.30), `w:cs` (§17.3.2.7), `w:noProof` (§17.3.2.21), and
 * the toggle properties are off.
 */
export const RESETS: Readonly<Record<Half, Readonly<Record<string, Attributes>>>> = {
  pPr: {
    jc: { val: 'start' },
    textAlignment: { val: 'auto' },
    shd: NO_SHADING,
    ...valued(
      [
        'widowControl',
        'kinsoku',
        'wordWrap',
        'overflowPunct',
        'autoSpaceDE',
        'autoSpaceDN',
        'snapToGrid',
      ],
      '1'
    ),
    ...valued(
      [
        'keepNext',
        'keepLines',
        'pageBreakBefore',
        'contextualSpacing',
        'mirrorIndents',
        'bidi',
        'suppressAutoHyphens',
      ],
      '0'
    ),
  },
  rPr: {
    color: { val: 'auto' },
    sz: { val: '20' },
    szCs: { val: '20' },
    kern: { val: '0' },
    position: { val: '0' },
    spacing: { val: '0' },
    w: { val: '100' },
    u: { val: 'none' },
    highlight: { val: 'none' },
    vertAlign: { val: 'baseline' },
    effect: { val: 'none' },
    shd: NO_SHADING,
    ...valued(['snapToGrid'], '1'),
    ...valued(
      [
        'b',
        'bCs',
        'i',
        'iCs',
        'caps',
        'smallCaps',
        'strike',
        'dstrike',
        'outline',
        'shadow',
        'emboss',
        'imprint',
        'vanish',
        'webHidden',
        'rtl',
        'cs',
        'noProof',
      ],
      '0'
    ),
  },
};

/**
 * Properties with no neutral value. When the original's defaults state one and the revised
 * defaults state another value, the default style does not take the difference.
 */
export const NO_NEUTRAL: Readonly<Record<Half, ReadonlySet<string>>> = {
  pPr: new Set(['tabs', 'pBdr']),
  rPr: new Set(),
};

/**
 * The toggle properties (§17.7.3), as the engine combines them. A toggle that a paragraph
 * style states combines with the same toggle in a table style or a character style, but a
 * toggle in the document defaults does not.
 */
export const TOGGLES: ReadonlySet<string> = new Set([
  'b',
  'bCs',
  'caps',
  'emboss',
  'i',
  'iCs',
  'imprint',
  'outline',
  'shadow',
  'smallCaps',
  'strike',
  'vanish',
]);
