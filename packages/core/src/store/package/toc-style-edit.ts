// The built-in TOC paragraph styles (`TOC1` to `TOC9`, names `toc 1` to `toc 9`), added to a
// document that does not define them when a table of contents names them on its rows.
//
// ECMA-376 Part 1: `w:style` (§17.7.4.17, `CT_Style`) with `w:name` (§17.7.4.9), `w:basedOn`
// (§17.7.4.3), `w:next` (§17.7.4.10), `w:autoRedefine` (§17.7.4.2), `w:uiPriority`
// (§17.7.4.19), `w:semiHidden` (§17.7.4.16), and `w:unhideWhenUsed` (§17.7.4.20); rows name the
// style with `w:pStyle` (§17.3.1.27). A level without saved entries defaults to 100 twips of spacing after (`w:spacing`,
// §17.3.1.33) and a left indent (`w:ind`, §17.3.1.12) of one default-paragraph font size
// (`w:sz`, §17.3.2.38) per level below the first: 240 twips per level at 12 points.

import { cachedTocFormats, formatElements, type TocFormat } from './toc-format.ts';
import { detectBodyTocs, findDetectedToc } from './toc-detect.ts';
import { readHalfPointMeasure } from '../units.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import type { OoxmlElement } from './ooxml-tree.ts';
import { stylesPartOf } from './ooxml-indexes.ts';
import {
  attributeOf,
  defaultStyleIdOf,
  ensureStyleDefinition,
  styleElementsOf,
} from './style-definition-edit.ts';

/** The font size, in half-points, when no style and no document default sets one. */
const FALLBACK_HALF_POINTS = 20;
/** One half-point is 10 twips (a point is 20 twips). */
const TWIPS_PER_HALF_POINT = 10;
/** The longest `w:basedOn` chain followed; a longer or cyclic chain stops there. */
const MAX_BASED_ON_DEPTH = 16;

// Omitted w:spacing (CT_Spacing §17.3.1.33) and w:ind (CT_Ind §17.3.1.12)
// inherit from the base style. Even an empty saved format must keep that
// inheritance. Only a level without saved entries gets insertion defaults.
export function newTocLevelFormat(level: number, halfPoints: number): TocFormat {
  const indent = level * halfPoints * TWIPS_PER_HALF_POINT;
  return {
    spacing: { after: '100' },
    ...(indent > 0 ? { ind: { left: String(indent) } } : {}),
  };
}

function childOf(element: OoxmlElement | undefined, localName: string): OoxmlElement | undefined {
  for (const child of element?.children ?? []) {
    if (child.kind !== 'textValue' && child.localName === localName) return child;
  }
  return undefined;
}

/** A positive `w:sz` value of an `w:rPr`, in half-points, or undefined. */
function sizeOf(runProperties: OoxmlElement | undefined): number | undefined {
  const size = childOf(runProperties, 'sz');
  const raw = size ? attributeOf(size, 'val') : undefined;
  // `ST_HpsMeasure` (ECMA-376 Part 1, 17.18.42): an integer or a universal measure (`11pt`).
  const value = readHalfPointMeasure(raw);
  return value !== null && value > 0 && value <= 3276 ? value : undefined;
}

/**
 * The font size of the default paragraph style, in half-points: its own `w:sz` or the nearest
 * one up its `w:basedOn` chain, then the document default (`w:rPrDefault`, §17.7.5.5).
 */
export function defaultParagraphHalfPoints(stylesRoot: OoxmlElement): number {
  const styles = new Map<string, OoxmlElement>();
  for (const style of styleElementsOf(stylesRoot)) {
    const id = attributeOf(style, 'styleId');
    if (id !== undefined && attributeOf(style, 'type') === 'paragraph' && !styles.has(id)) {
      styles.set(id, style);
    }
  }
  let id = defaultStyleIdOf(stylesRoot, 'paragraph');
  for (let depth = 0; id !== null && depth < MAX_BASED_ON_DEPTH; depth += 1) {
    const style = styles.get(id);
    if (!style) break;
    const size = sizeOf(childOf(style, 'rPr'));
    if (size !== undefined) return size;
    const basedOn = childOf(style, 'basedOn');
    id = basedOn ? (attributeOf(basedOn, 'val') ?? null) : null;
  }
  const defaults = childOf(childOf(childOf(stylesRoot, 'docDefaults'), 'rPrDefault'), 'rPr');
  return sizeOf(defaults) ?? FALLBACK_HALF_POINTS;
}

/** The style id of a 0-based TOC level, as the rows name it. */
export function tocStyleIdOf(level: number): string {
  return `TOC${Math.max(1, Math.min(Math.trunc(level) + 1, 9))}`;
}

function nameOf(style: { readonly children: readonly unknown[] }): string | undefined {
  for (const child of style.children as readonly {
    kind: string;
    localName?: string;
    attributes?: readonly { localName: string; value: string }[];
  }[]) {
    if (child.kind === 'textValue' || child.localName !== 'name') continue;
    return child.attributes?.find((attribute) => attribute.localName === 'val')?.value;
  }
  return undefined;
}

/**
 * Package edits that define the TOC paragraph style of each level in `levels` that the
 * document does not define, by id or by name. With `createPart` false, a document without a
 * styles part gets no edit: a collaboration session never creates that part (see
 * `hyperlinkStyleFor`).
 */
export function tocStyleEdits(
  pkg: OoxmlPackage,
  levels: Iterable<number>,
  options: {
    readonly createPart?: boolean;
    readonly tocId?: string;
    readonly widthPt?: number;
  } = {}
): ((pkg: OoxmlPackage) => OoxmlPackage)[] {
  const root = stylesPartOf(pkg)?.root ?? null;
  if (!root && options.createPart === false) return [];
  const taken = new Set<string>();
  for (const style of root?.children ?? []) {
    if (style.kind === 'textValue' || style.localName !== 'style') continue;
    const id = attributeOf(style, 'styleId');
    if (id) taken.add(id.toLowerCase());
    const name = nameOf(style);
    if (name) taken.add(name.toLowerCase().replace(/^toc (\d)$/, 'toc$1'));
  }
  const edits: ((pkg: OoxmlPackage) => OoxmlPackage)[] = [];
  const wanted = new Set([...levels].map(tocStyleIdOf));
  const missing = [...wanted].filter((id) => !taken.has(id.toLowerCase())).sort();
  if (!missing.length) return edits;
  const body = pkg.parts.get(pkg.mainDocumentPart);
  const toc = body && options.tocId ? findDetectedToc(detectBodyTocs(body), options.tocId) : null;
  const formats = body && toc ? cachedTocFormats(body, toc, options.widthPt) : undefined;
  for (const styleId of missing) {
    const level = Number(styleId.slice(3)) - 1;
    edits.push(
      ensureStyleDefinition(styleId, (element, stylesRoot) => {
        const normal = defaultStyleIdOf(stylesRoot, 'paragraph');
        const format =
          formats?.get(level) ?? newTocLevelFormat(level, defaultParagraphHalfPoints(stylesRoot));
        return element('style', { type: 'paragraph', styleId }, [
          element('name', { val: `toc ${level + 1}` }),
          ...(normal
            ? [element('basedOn', { val: normal }), element('next', { val: normal })]
            : []),
          element('autoRedefine'),
          element('uiPriority', { val: '39' }),
          element('semiHidden'),
          element('unhideWhenUsed'),
          ...formatElements(element, format),
        ]);
      })
    );
  }
  return edits;
}
