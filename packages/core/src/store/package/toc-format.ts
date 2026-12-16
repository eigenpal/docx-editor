// ECMA-376 Part 1 §17.16.5.68: each TOC result is a paragraph. Recover only the
// properties shared by its level, and only to define a missing w:style (CT_Style,
// §17.7.4.17). Never copy field markup, bookmarks, numbering or a paragraph mark's
// run properties. Direct formatting would mask later style edits (§17.7.2).
import { readTwipsMeasure } from '../units.ts';
import { findNode } from './ooxml-edit.ts';
import { WML_NAMESPACE_URI, MAX_INLINE_CONTAINER_DEPTH } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from './ooxml-tree.ts';
import { attributeOf, styleElementsOf, type StyleElementFactory } from './style-definition-edit.ts';
import type { DetectedToc } from './toc-detect.ts';
import { TOC_MAX_ENTRIES } from './toc-instruction.ts';
import { sliceTocParagraph } from './toc-result.ts';

function wordChildren(node?: OoxmlElement): OoxmlElement[] {
  return (
    (node?.children as readonly OoxmlNode[] | undefined)?.filter(
      (child): child is OoxmlElement =>
        child.kind !== 'textValue' && child.namespaceUri === WML_NAMESPACE_URI
    ) ?? []
  );
}

export function wordChild(node: OoxmlElement | undefined, name: string): OoxmlElement | undefined {
  for (const child of node?.children ?? []) {
    if (
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === name
    )
      return child;
  }
  return undefined;
}

function valueOfChild(node: OoxmlElement | undefined, name: string) {
  const child = wordChild(node, name);
  return child && attributeOf(child, 'val');
}

type Attributes = Record<string, string>;
// Read the saved w:pPr (CT_PPr §17.3.1.26) and w:rPr (CT_RPr §17.3.2.28).
// w:spacing (CT_Spacing §17.3.1.33), w:ind (CT_Ind §17.3.1.12),
// w:tabs (CT_Tabs §17.3.1.38), w:tab (CT_TabStop §17.3.1.37).
const paragraph = {
  spacing: [
    'before',
    'after',
    'line',
    'lineRule',
    'beforeLines',
    'afterLines',
    'beforeAutospacing',
    'afterAutospacing',
  ],
  ind: [
    'start',
    'end',
    'left',
    'right',
    'firstLine',
    'hanging',
    'firstLineChars',
    'hangingChars',
    'startChars',
    'endChars',
    'leftChars',
    'rightChars',
  ],
};
// w:rFonts (CT_Fonts §17.3.2.26), w:b and w:i (CT_OnOff §§17.3.2.1,
// 17.3.2.16), w:color (CT_Color §17.3.2.6), w:sz (CT_HpsMeasure §17.3.2.38).
const run = {
  rFonts: [
    'ascii',
    'hAnsi',
    'cs',
    'eastAsia',
    'asciiTheme',
    'hAnsiTheme',
    'eastAsiaTheme',
    'cstheme',
    'hint',
  ],
  b: ['val'],
  i: ['val'],
  color: ['val', 'themeColor', 'themeTint', 'themeShade'],
  sz: ['val'],
};
const fields = { ...paragraph, ...run };
type Property = keyof typeof fields;
const propertyNames = Object.keys(fields) as Property[];
export type TocFormat = Partial<Record<Property, Attributes>> & {
  tabs?: Attributes[];
};

function readAttributes(node: OoxmlElement, names: string[]): Attributes {
  const result: Attributes = {};
  for (const attr of node.attributes) {
    if (
      attr.namespaceUri === WML_NAMESPACE_URI &&
      names.includes(attr.localName) &&
      attr.value.length <= 256
    )
      result[attr.localName] = attr.value;
  }
  return result;
}

function tocFormatOf(pPr?: OoxmlElement, rPr?: OoxmlElement): TocFormat {
  const format: TocFormat = {};
  for (const key of propertyNames) {
    const node = wordChild(key in paragraph ? pPr : rPr, key);
    if (!node) continue;
    const attrs = readAttributes(node, fields[key]);
    if ((key === 'color' || key === 'sz') && !attrs.val) continue;
    if (key === 'b' || key === 'i' || Object.keys(attrs).length) format[key] = attrs;
  }
  const tabs = wordChildren(wordChild(pPr, 'tabs'))
    .filter((t) => t.localName === 'tab')
    .slice(0, 64)
    .map((t) => readAttributes(t, ['val', 'pos', 'leader']))
    .filter((t) => t.val && t.pos);
  if (tabs.length) format.tabs = tabs;
  return format;
}

function common(left: TocFormat, right: TocFormat): TocFormat {
  for (const key of Object.keys(left) as (keyof TocFormat)[]) {
    if (key === 'tabs') {
      const other = right.tabs;
      if (
        !other ||
        left.tabs?.length !== other.length ||
        left.tabs.some(
          (tab, i) =>
            tab.pos !== other[i]?.pos ||
            tab.val !== other[i]?.val ||
            tab.leader !== other[i]?.leader
        )
      )
        delete left.tabs;
      continue;
    }
    const a = left[key]!;
    const b = right[key];
    if (!b) {
      delete left[key];
      continue;
    }
    if (key === 'b' || key === 'i') {
      if ((a.val ?? '1') !== (b.val ?? '1')) delete left[key];
      continue;
    }
    // A color and its theme modifiers describe one value. A line count
    // is in 240ths of a line or twips according to its rule (§17.3.1.33).
    if (key === 'color' && fields.color.some((attr) => a[attr] !== b[attr])) {
      delete left.color;
      continue;
    }
    if (
      key === 'spacing' &&
      (a.line !== b.line || (a.lineRule ?? 'auto') !== (b.lineRule ?? 'auto'))
    ) {
      delete a.line;
      delete a.lineRule;
    }
    for (const attr of Object.keys(a)) if (a[attr] !== b[attr]) delete a[attr];
    if (!Object.keys(a).length) delete left[key];
  }
  return left;
}

export function cachedTocFormats(
  part: OoxmlPart,
  toc: DetectedToc,
  widthPt?: number
): Map<number, TocFormat> {
  const formats = new Map<number, TocFormat>();
  if (toc.resultParagraphIds.length > TOC_MAX_ENTRIES) return formats;
  for (const id of toc.resultParagraphIds) {
    const row = findNode(part, id);
    if (row?.kind !== 'paragraph') continue;
    const pPr = wordChild(row, 'pPr');
    // w:pStyle (CT_String §17.3.1.27) identifies the level even after headings move.
    const match = /^toc ?([1-9])$/i.exec(valueOfChild(pPr, 'pStyle') ?? '');
    if (!match) continue;
    const level = Number(match[1]) - 1;
    let text: TocFormat | undefined;
    let absolute: OoxmlElement | undefined;
    const visit = (node: OoxmlElement, depth: number): void => {
      if (depth >= MAX_INLINE_CONTAINER_DEPTH) return;
      if (node.kind === 'run') {
        absolute = wordChild(node, 'ptab') ?? absolute;
        if (!wordChild(node, 't')) return;
        const next = tocFormatOf(undefined, wordChild(node, 'rPr'));
        text = text ? common(text, next) : next;
      } else if (node.kind === 'paragraph' || node.kind === 'hyperlink') {
        for (const child of wordChildren(node)) visit(child, depth + 1);
      }
    };
    visit(sliceTocParagraph(row, toc, 'result'), 0);
    if (!text) continue;
    const format = { ...tocFormatOf(pPr), ...text };
    // w:ptab (CT_PTab, §17.3.3.23) ignores even a nearby explicit stop.
    // Preserve the actual right margin and leader as the level's page stop.
    if (
      widthPt &&
      absolute &&
      attributeOf(absolute, 'alignment') === 'right' &&
      attributeOf(absolute, 'relativeTo') === 'margin'
    ) {
      const stop = {
        val: 'right',
        pos: String(Math.round(widthPt * 20)),
        leader: attributeOf(absolute, 'leader') ?? 'none',
      };
      const old = pageStop(format);
      if (old && ['right', 'end'].includes(old.val ?? '')) Object.assign(old, stop);
      else format.tabs = [...(format.tabs ?? []), stop];
    }
    const previous = formats.get(level);
    formats.set(level, previous ? common(previous, format) : format);
  }
  return formats;
}

export function formatElements(element: StyleElementFactory, format: TocFormat) {
  // Style w:pPr (CT_PPrGeneral §17.7.8.2) and w:rPr (CT_RPr §17.7.9.1).
  const properties = (keys: Property[]) =>
    keys.flatMap((key) => (format[key] ? [element(key, format[key])] : []));
  const pPr = element('pPr', {}, [
    ...(format.tabs?.length
      ? [
          element(
            'tabs',
            {},
            format.tabs.map((tab) => element('tab', tab))
          ),
        ]
      : []),
    ...properties(['spacing', 'ind']),
  ]);
  const runs = properties(['rFonts', 'b', 'i', 'color', 'sz']);
  return runs.length ? [pPr, element('rPr', {}, runs)] : [pPr];
}

export function tocDefinitions(root: OoxmlElement | undefined) {
  // A localized style id can still name the built-in level through
  // w:name (CT_String §17.7.4.9). Prefer an explicit TOC1 ... TOC9 id.
  const levels = new Map<number, OoxmlElement>();
  for (const style of root ? styleElementsOf(root) : []) {
    if (attributeOf(style, 'type') !== 'paragraph') continue;
    const id = attributeOf(style, 'styleId');
    if (!id) continue;
    const match =
      /^toc([1-9])$/i.exec(id) ?? /^toc ?([1-9])$/i.exec(valueOfChild(style, 'name') ?? '');
    if (!match) continue;
    const level = Number(match[1]) - 1;
    if (!levels.has(level) || id === 'TOC' + match[1]) levels.set(level, style);
  }
  return levels;
}

// w:tab (CT_TabStop §17.3.1.37) combines by position across w:basedOn
// (CT_String §17.7.4.3). A clear removes a stop, including its leader.
function tabStops(tabs: readonly Attributes[]) {
  const stops = new Map<number, Attributes>();
  for (const tab of tabs) {
    const position = readTwipsMeasure(tab.pos);
    if (position === null || position <= 0) continue;
    if (tab.val === 'clear') stops.delete(position);
    else if (['right', 'end', 'center', 'left', 'start'].includes(tab.val ?? ''))
      stops.set(position, tab);
  }
  return stops;
}

export function pageStop(format: TocFormat) {
  return pageStopOf(tabStops(format.tabs ?? []));
}

// A plain leading w:tab (CT_TabStop §17.3.1.37) can separate a heading
// number from its text. Keep the margin w:ptab (CT_PTab §17.3.3.23)
// unless the stop is right-aligned or specifies a leader. Customize
// writes an explicit leader, including "none", for left and center tabs.
function isPageStop(tab: Attributes) {
  return tab.val === 'right' || tab.val === 'end' || tab.leader !== undefined;
}

function pageStopOf(stops: ReadonlyMap<number, Attributes>) {
  let rightmost: Attributes | undefined;
  let max = 0;
  for (const [position, tab] of stops) {
    if (position > max && isPageStop(tab)) {
      max = position;
      rightmost = tab;
    }
  }
  return rightmost;
}

export interface TocRowStyle {
  id: string;
  stop?: Attributes;
  /** Stops the page tab could reach before its destination on a short line. */
  earlierStops: string[];
  /** Moving the stop must also remove the stop at this position in a base style. */
  inheritedAtStop: boolean;
  /** Competing inherited page tabs, including edits to parent levels. */
  clearInherited?: string[];
  /** Alternate spacing units to cancel when the user sets a value in points. */
  inheritedSpacing?: Attributes;
}

export function tocRowStyles(root?: OoxmlElement, changes?: ReadonlyMap<number, TocFormat>) {
  const styles = new Map<number, TocRowStyle>();
  if (!root) return styles;
  const byId = new Map<string, OoxmlElement>();
  for (const style of styleElementsOf(root)) {
    const id = attributeOf(style, 'styleId');
    if (id && attributeOf(style, 'type') === 'paragraph') byId.set(id, style);
  }
  const defaults = wordChild(wordChild(wordChild(root, 'docDefaults'), 'pPrDefault'), 'pPr');
  const definitions = tocDefinitions(root);
  const planned = new Map<OoxmlElement, Attributes>();
  for (const [level, style] of definitions) {
    const target = changes?.get(level)?.tabs?.[0];
    if (target) planned.set(style, target);
  }
  for (const [level, style] of definitions) {
    const chain = new Set<OoxmlElement>();
    let current: OoxmlElement | undefined = style;
    while (current && !chain.has(current) && chain.size < 16) {
      chain.add(current);
      current = byId.get(valueOfChild(current, 'basedOn') ?? '');
    }
    const ancestors = [...chain].slice(1).reverse();
    const baseFormats = [
      tocFormatOf(defaults),
      ...ancestors.map((node) => tocFormatOf(wordChild(node, 'pPr'))),
    ];
    const inherited = baseFormats.flatMap((format) => format.tabs ?? []);
    const direct = tocFormatOf(wordChild(style, 'pPr')).tabs ?? [];
    const stops = tabStops([...inherited, ...direct]);
    const stop = pageStopOf(stops);
    const pos = readTwipsMeasure(stop?.pos);
    const target = readTwipsMeasure(planned.get(style)?.pos);
    let clearInherited: string[] | undefined;
    if (target !== null) {
      // A new ancestor stop before the target intercepts a run w:tab
      // (CT_Empty §17.3.3.32). A later stop takes over on the next update.
      // Cancel both in the child style, including changes several levels up.
      const added = new Set(
        ancestors.map((node) => planned.get(node)).filter((tab) => tab !== undefined)
      );
      clearInherited = [...tabStops([...inherited, ...added])]
        .filter(
          ([position, tab]) =>
            position !== target && (position > target || added.has(tab)) && isPageStop(tab)
        )
        .slice(0, 64)
        .map(([, tab]) => tab.pos!);
    }
    styles.set(level, {
      id: attributeOf(style, 'styleId')!,
      stop,
      clearInherited,
      inheritedSpacing: changes?.get(level)?.spacing
        ? baseFormats.reduce<Attributes>((attrs, format) => ({ ...attrs, ...format.spacing }), {})
        : undefined,
      earlierStops:
        pos === null
          ? []
          : [...stops]
              .filter(([position]) => position < pos)
              .slice(0, 64)
              .map(([, tab]) => tab.pos!),
      inheritedAtStop: pos !== null && tabStops(inherited).has(pos),
    });
  }
  return styles;
}
