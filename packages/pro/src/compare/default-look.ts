/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The revised document defaults in the output's default paragraph style, as a tracked change.
 *
 * The output keeps the original's document defaults (`w:docDefaults`, `CT_DocDefaults`,
 * §17.7.5.1) as they are, so deleted and unchanged original content keeps its look in the
 * markup view. The defaults apply first in the style hierarchy (§17.7.2). When the two
 * documents show different defaults (`w:rPrDefault`, `CT_RPrDefault`, §17.7.5.5;
 * `w:pPrDefault`, `CT_PPrDefault`, §17.7.5.3), the difference goes into the output's default
 * paragraph style (`w:style`, `CT_Style`, §17.7.4.17). The style's own values win. A property
 * that only the original's defaults state takes the value that applies when no level states
 * it. A tracked property change records the original style's properties: `w:pPrChange`
 * (`CT_PPrChange`, §17.13.5.29) and `w:rPrChange` (`CT_RPrChange`, §17.13.5.31). Accept gives
 * the revised look and reject gives the original look. The fold acts only when the default
 * paragraph style's own formatting also differs between the documents; when that style is the
 * same, all content keeps the original's defaults, so the output shows one look.
 *
 * A table style applies before the paragraph style (§17.7.2). A property that a table style in
 * use states (§17.7.6) is not moved into the default paragraph style, so cells keep the table
 * style's value. A property that a parent style of the revised default style states, up its
 * `w:basedOn` chain (§17.7.4.3), is not moved either, so the parent's value stays. Styles
 * without a parent style and character styles do not inherit from the default paragraph style,
 * so they keep the original's defaults.
 *
 * Limits. A toggle property (§17.7.3) in a paragraph style combines with the same toggle in a
 * table style or a character style, but in the defaults it does not. So a toggle that is on in
 * the revised defaults and that such a style also states is not moved, and paragraphs without
 * that style keep the original value after accept. A language slot of `w:lang` has no value
 * that names "none", so a slot that only the original's defaults state stays after accept.
 */
import { readOoxmlPart, type OoxmlPackage } from '@docx-editor.dev/core/store';
import {
  attributeValue,
  declarationsOf,
  effectiveDefaults,
  HALVES,
  keyOf,
  keyOfProperties,
  lastDefaultStyle,
  propertiesOf,
  propertySet,
  recordedSet,
  withoutDeclarationsIn,
  type Half,
  type PropertySet,
} from './document-defaults.ts';
import { pushAll } from './arrays.ts';
import {
  KEYED_CHILDREN,
  LATIN_FONT_ATTRIBUTES,
  ORDER,
  RESETS,
  SLOT_RESETS,
  SLOTS,
  TOGGLES,
} from './default-look-resets.ts';
import {
  childNamed,
  elementChildren,
  elementXml,
  escapeAttribute,
  type ElementNode,
} from './xml-fragments.ts';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** One property to write: whole XML, or attributes the style's element may merge with. */
type Fold =
  | { readonly kind: 'whole'; readonly xml: string }
  | { readonly kind: 'attributes'; readonly attributes: ReadonlyMap<string, string> }
  | { readonly kind: 'children'; readonly children: ReadonlyMap<string, string> };

/** WordprocessingML attributes of `node` by local name, or null when it has any other one. */
function wAttributes(node: ElementNode): Map<string, string> | null {
  const out = new Map<string, string>();
  for (const attribute of node.attributes) {
    if (attribute.namespaceUri !== W_NS) return null;
    out.set(attribute.localName, attribute.value);
  }
  return out;
}

const slotOf = (slots: readonly (readonly string[])[], name: string) =>
  slots.find((slot) => slot.includes(name));

function wElement(name: string, attributes: ReadonlyMap<string, string>): string {
  let out = `<w:${name}`;
  for (const [key, value] of attributes) out += ` w:${key}="${escapeAttribute(value)}"`;
  return `${out}/>`;
}

/**
 * The revised slots of a property whose attributes inherit one by one, plus a reset for each
 * slot only the original states. Undefined when an attribute is outside WordprocessingML or
 * nothing is left to write.
 */
function slotFold(
  name: string,
  slots: readonly (readonly string[])[],
  before: ElementNode | undefined,
  after: ElementNode | undefined
): Fold | undefined {
  const theirs = after ? wAttributes(after) : new Map<string, string>();
  const ours = before ? wAttributes(before) : new Map<string, string>();
  if (!theirs || !ours) return undefined;
  const attributes = new Map(theirs);
  const stated = new Set([...theirs.keys()].map((key) => slotOf(slots, key)));
  for (const key of ours.keys()) {
    const slot = slotOf(slots, key);
    if (!slot || stated.has(slot)) continue;
    stated.add(slot);
    for (const [reset, value] of Object.entries(SLOT_RESETS[`${name}:${slot[0]}`] ?? {}))
      attributes.set(reset, value);
  }
  return attributes.size === 0 ? undefined : { kind: 'attributes', attributes };
}

/** The children of a keyed property by key, or null when one has no key or other attributes. */
function keyedChildren(
  node: ElementNode,
  rule: (typeof KEYED_CHILDREN)[string]
): Map<string, { readonly node: ElementNode; readonly states: boolean }> | null {
  if (node.attributes.length > 0) return null;
  const out = new Map<string, { node: ElementNode; states: boolean }>();
  for (const child of elementChildren(node)) {
    const attributes = child.namespaceUri === W_NS ? wAttributes(child) : null;
    const key = attributes ? rule.key(child.localName, attributes) : undefined;
    if (!attributes || key === undefined) return null;
    // The engine reads a border side by its own name first, then by its alias (`w:start`,
    // `w:end`), and takes the first one it finds.
    const held = node.localName === 'pBdr' ? out.get(key) : undefined;
    if (held && (held.node.localName === key || child.localName !== key)) continue;
    out.set(key, { node: child, states: rule.states(attributes) });
  }
  return out;
}

/** Keyed children as one property element, in the order the rule gives. */
function keyedXml(
  name: string,
  children: ReadonlyMap<string, string>,
  rule: (typeof KEYED_CHILDREN)[string]
): string {
  const sorted = [...children].sort(([a], [b]) => rule.rank(a) - rule.rank(b));
  return `<w:${name}>${sorted.map(([, xml]) => xml).join('')}</w:${name}>`;
}

/**
 * The revised children of a property whose children inherit one by one, plus the child that
 * removes each one only the original states. Undefined when a child has no key.
 */
function childFold(
  rule: (typeof KEYED_CHILDREN)[string],
  before: ElementNode | undefined,
  after: ElementNode | undefined
): Fold | undefined {
  const theirs = after ? keyedChildren(after, rule) : new Map();
  const ours = before ? keyedChildren(before, rule) : new Map();
  if (!theirs || !ours) return undefined;
  const children = new Map<string, string>();
  for (const [key, child] of theirs) children.set(key, wholeXml(child.node));
  for (const [key, child] of ours) {
    if (children.has(key) || !child.states) continue;
    const neutral = rule.neutral(key);
    children.set(key, wElement(neutral.name, new Map(Object.entries(neutral.attributes))));
  }
  return children.size === 0 ? undefined : { kind: 'children', children };
}

/**
 * What the default paragraph style needs so that the original's defaults under it give the
 * revised defaults: each revised property that differs, and a reset for each one only the
 * original states. `kept` names properties that stay out.
 */
function foldsOf(
  ours: ReadonlyMap<string, ElementNode>,
  theirs: ReadonlyMap<string, ElementNode>,
  half: Half,
  kept: ReadonlySet<string>
): Map<string, Fold> {
  const out = new Map<string, Fold>();
  for (const name of new Set([...ours.keys(), ...theirs.keys()])) {
    // A list in the defaults names a revised list id, which the style would not map.
    if (kept.has(name) || name === 'numPr') continue;
    const before = ours.get(name);
    const after = theirs.get(name);
    if (before && after && keyOf(before) === keyOf(after)) continue;
    const slots = SLOTS[half][name];
    const rule = half === 'pPr' ? KEYED_CHILDREN[name] : undefined;
    const fold = slots
      ? slotFold(name, slots, before, after)
      : rule
        ? childFold(rule, before, after)
        : undefined;
    if (fold) out.set(name, fold);
    else if (rule && before) continue;
    else if (after) out.set(name, { kind: 'whole', xml: wholeXml(after) });
    else if (RESETS[half][name] !== undefined)
      out.set(name, {
        kind: 'whole',
        xml: wElement(name, new Map(Object.entries(RESETS[half][name]!))),
      });
  }
  return out;
}

/** A property element with the `w` prefix, so it reads the same in any scope. */
function wholeXml(node: ElementNode): string {
  const attributes = wAttributes(node);
  return attributes && elementChildren(node).length === 0
    ? wElement(node.localName, attributes)
    : elementXml(node);
}

const rank = (half: Half, name: string) => {
  const index = ORDER[half].indexOf(name);
  return index < 0 ? ORDER[half].length : index;
};

/**
 * The properties of one set of the output style with `folds` merged in: the style's own
 * properties win, attribute by attribute for the slotted ones. `changed` says whether any fold
 * took effect.
 */
function mergedContent(
  current: ElementNode | undefined,
  folds: ReadonlyMap<string, Fold>,
  half: Half,
  scope: ReadonlyMap<string, string>
): { readonly xml: string; readonly changed: boolean } {
  const entries: { name: string; xml: string }[] = [];
  let changed = false;
  const own = propertiesOf(current, half);
  const ownXml = (node: ElementNode) => withoutDeclarationsIn(elementXml(node), scope);
  for (const child of current ? elementChildren(current) : []) {
    if (child.namespaceUri !== W_NS) {
      entries.push({ name: child.localName, xml: ownXml(child) });
      continue;
    }
    // The record is written again; a repeated property is left out.
    if (own.get(child.localName) !== child) continue;
    const fold = folds.get(child.localName);
    if (fold?.kind === 'children') {
      const rule = KEYED_CHILDREN[child.localName]!;
      const own = keyedChildren(child, rule);
      const added = own ? [...fold.children].filter(([key]) => !own.has(key)) : [];
      if (!own || added.length === 0) {
        entries.push({ name: child.localName, xml: ownXml(child) });
        continue;
      }
      // The style's own children win, key by key.
      const merged = new Map(added);
      for (const [key, value] of own) merged.set(key, ownXml(value.node));
      entries.push({ name: child.localName, xml: keyedXml(child.localName, merged, rule) });
      changed = true;
      continue;
    }
    const attributes = fold?.kind === 'attributes' ? wAttributes(child) : null;
    if (!fold || fold.kind === 'whole' || !attributes) {
      entries.push({ name: child.localName, xml: ownXml(child) });
      continue;
    }
    const slots = SLOTS[half][child.localName]!;
    const stated = new Set([...attributes.keys()].map((key) => slotOf(slots, key)));
    const merged = new Map(attributes);
    // A style that names the ascii slot takes its Latin faces from its own element. A style that
    // names only the hAnsi slot keeps the ascii face of the defaults (§17.3.2.26).
    const ownLatin =
      child.localName === 'rFonts' &&
      [...attributes.keys()].some((key) => key === 'ascii' || key === 'asciiTheme');
    for (const [key, value] of fold.attributes) {
      if (ownLatin && LATIN_FONT_ATTRIBUTES.has(key)) continue;
      // An explicit font the style names beats a theme font of the same slot, and the reverse.
      if (stated.has(slotOf(slots, key)) || merged.has(key)) continue;
      merged.set(key, value);
    }
    const grew = merged.size > attributes.size;
    changed ||= grew;
    entries.push({
      name: child.localName,
      xml: grew ? wElement(child.localName, merged) : ownXml(child),
    });
  }
  for (const [name, fold] of folds) {
    if (own.has(name)) continue;
    const xml =
      fold.kind === 'whole'
        ? fold.xml
        : fold.kind === 'children'
          ? keyedXml(name, fold.children, KEYED_CHILDREN[name]!)
          : wElement(name, fold.attributes);
    entries.push({ name, xml });
    changed = true;
  }
  entries.sort((a, b) => rank(half, a.name) - rank(half, b.name));
  return { xml: entries.map((entry) => entry.xml).join(''), changed };
}

/** Style children that follow `w:pPr` and `w:rPr` in `CT_Style`. */
const AFTER: Readonly<Record<Half, ReadonlySet<string>>> = {
  pPr: new Set(['rPr', 'tblPr', 'trPr', 'tcPr', 'tblStylePr']),
  rPr: new Set(['tblPr', 'trPr', 'tcPr', 'tblStylePr']),
};

/** Roots of the stories whose tables and runs name styles. */
const STORY_ROOTS = new Set(['document', 'hdr', 'ftr', 'footnotes', 'endnotes', 'comments']);
/** The longest `w:basedOn` chain of table styles that is read. */
const MAX_CHAIN = 32;

function styleById(root: ElementNode, id: string): ElementNode | undefined {
  let found: ElementNode | undefined;
  for (const style of elementChildren(root))
    if (style.localName === 'style' && attributeValue(style, 'styleId') === id) found = style;
  return found;
}

/** The style ids that the stories of some packages name. */
interface StylesInUse {
  /** Table styles that `w:tblStyle` (§17.4.62) names. */
  readonly table: Set<string>;
  /** Whether a table names no style, and so takes the default table style. */
  unstyled: boolean;
  /** Character styles that `w:rStyle` (§17.3.2.29) names. */
  readonly character: Set<string>;
}

function stylesInUse(packages: readonly OoxmlPackage[]): StylesInUse {
  const out: StylesInUse = { table: new Set(), unstyled: false, character: new Set() };
  for (const pkg of packages)
    for (const part of pkg.parts.values()) {
      const root = part.root as ElementNode;
      if (root.namespaceUri !== W_NS || !STORY_ROOTS.has(root.localName)) continue;
      const stack: ElementNode[] = [root];
      while (stack.length > 0) {
        const node = stack.pop()!;
        if (node.namespaceUri === W_NS && node.localName === 'tbl') {
          const tblPr = childNamed(node, 'tblPr');
          const named = tblPr && childNamed(tblPr, 'tblStyle');
          const id = named && attributeValue(named, 'val');
          if (id === undefined) out.unstyled = true;
          else out.table.add(id);
        } else if (node.namespaceUri === W_NS && node.localName === 'rStyle') {
          const id = attributeValue(node, 'val');
          if (id !== undefined) out.character.add(id);
        }
        pushAll(stack, elementChildren(node));
      }
    }
  return out;
}

/**
 * The elements that hold the formatting of the styles in use of one type, up each
 * `w:basedOn` chain (§17.7.4.3): each style, and for a table style its conditional formatting
 * (`w:tblStylePr`, §17.7.6.6).
 */
function sourcesInUse(
  root: ElementNode,
  used: StylesInUse,
  type: 'table' | 'character'
): ElementNode[] {
  const start = [...used[type]];
  const fallback = type === 'table' && used.unstyled ? lastDefaultStyle(root, 'table') : undefined;
  const fallbackId = fallback && attributeValue(fallback, 'styleId');
  if (fallbackId !== undefined) start.push(fallbackId);
  const out: ElementNode[] = [];
  for (const id of start) {
    let style = styleById(root, id);
    const seen = new Set<string>();
    while (style && seen.size < MAX_CHAIN && attributeValue(style, 'type') === type) {
      const own = attributeValue(style, 'styleId') ?? '';
      if (seen.has(own)) break;
      seen.add(own);
      out.push(style, ...elementChildren(style).filter((c) => c.localName === 'tblStylePr'));
      const parent = childNamed(style, 'basedOn');
      const parentId = parent && attributeValue(parent, 'val');
      style = parentId === undefined ? undefined : styleById(root, parentId);
    }
  }
  return out;
}

/**
 * The properties that a table style in use states, by half: in its own `w:pPr` and `w:rPr`
 * and in its conditional formatting (`w:tblStylePr`, §17.7.6.6), up its `w:basedOn` chain. A
 * table without `w:tblStyle` (§17.4.62) takes the default table style.
 */
export function tableStyleProperties(
  packages: readonly OoxmlPackage[],
  roots: readonly (ElementNode | null)[]
): Record<Half, Set<string>> {
  const used = stylesInUse(packages);
  const out: Record<Half, Set<string>> = { pPr: new Set(), rPr: new Set() };
  for (const root of roots) {
    if (!root) continue;
    for (const source of sourcesInUse(root, used, 'table'))
      for (const half of HALVES)
        for (const name of propertiesOf(childNamed(source, half), half).keys()) out[half].add(name);
  }
  return out;
}

/**
 * Properties of the revised document that the fold must not override, by half:
 * - each property that a parent style of the revised default paragraph style states, up its
 *   `w:basedOn` chain (§17.7.4.3), because the default style's own value would win over it;
 * - each toggle property (§17.7.3) that is on in the revised defaults and that a character
 *   style or a table style in use in the revised document states. A toggle in the defaults is
 *   on whatever the styles above say, but in a paragraph style it combines with the same
 *   toggle in those styles.
 */
function revisedOnlyKept(
  revisedPackage: OoxmlPackage,
  revisedStyles: ElementNode | null,
  theirs: Readonly<Record<Half, ReadonlyMap<string, ElementNode>>>
): Record<Half, Set<string>> {
  const out: Record<Half, Set<string>> = { pPr: new Set(), rPr: new Set() };
  const revised = revisedStyles && lastDefaultStyle(revisedStyles, 'paragraph');
  if (!revisedStyles || !revised) return out;
  const seen = new Set<string>([attributeValue(revised, 'styleId') ?? '']);
  const parentOf = (style: ElementNode) => {
    const basedOn = childNamed(style, 'basedOn');
    return basedOn && attributeValue(basedOn, 'val');
  };
  let parentId = parentOf(revised);
  while (parentId !== undefined && !seen.has(parentId) && seen.size <= MAX_CHAIN) {
    seen.add(parentId);
    const parent = styleById(revisedStyles, parentId);
    if (!parent) break;
    for (const half of HALVES)
      for (const name of propertiesOf(childNamed(parent, half), half).keys()) out[half].add(name);
    parentId = parentOf(parent);
  }
  const on = [...TOGGLES].filter((name) => {
    const value = theirs.rPr.get(name) && attributeValue(theirs.rPr.get(name)!, 'val');
    return theirs.rPr.has(name) && !['0', 'false', 'off'].includes(value ?? '');
  });
  if (on.length === 0) return out;
  const used = stylesInUse([revisedPackage]);
  const sources = [
    ...sourcesInUse(revisedStyles, used, 'character'),
    ...sourcesInUse(revisedStyles, used, 'table'),
  ];
  for (const source of sources) {
    const stated = propertiesOf(childNamed(source, 'rPr'), 'rPr');
    for (const name of on) if (stated.has(name)) out.rPr.add(name);
  }
  return out;
}

/**
 * Whether the formatting of the default paragraph style (its `w:pPr`, `w:rPr`, and
 * `w:basedOn`, §17.7.4.17) differs between the two documents. When it is the same, the output
 * keeps the original's defaults for all content: every paragraph shows one look, the original
 * one, and no record is written.
 */
function defaultStyleFormattingDiffers(
  originalStyle: ElementNode,
  revisedStyles: ElementNode | null
): boolean {
  const revised = revisedStyles ? lastDefaultStyle(revisedStyles, 'paragraph') : undefined;
  if (!revised) return false;
  const parentOf = (style: ElementNode) => {
    const basedOn = childNamed(style, 'basedOn');
    return basedOn ? (attributeValue(basedOn, 'val') ?? '') : '';
  };
  if (parentOf(originalStyle) !== parentOf(revised)) return true;
  return HALVES.some(
    (half) =>
      propertySet(childNamed(originalStyle, half), half).key !==
      propertySet(childNamed(revised, half), half).key
  );
}

export interface DefaultLookInput {
  /** The original's `w:styles` root, or null when it has no styles part. */
  readonly baseStyles: ElementNode | null;
  /** The revised document's `w:styles` root, or null when it has no styles part. */
  readonly revisedStyles: ElementNode | null;
  /** The revised document, whose stories name the styles in use. */
  readonly revisedPackage: OoxmlPackage;
  /** The original's default paragraph style, which the output keeps by id. */
  readonly originalStyle: ElementNode;
  /** The output's default paragraph style, serialized. */
  readonly outputStyle: string;
  /** The namespace declarations of the output's styles root. */
  readonly scope: ReadonlyMap<string, string>;
  /** Properties that a table style in use states, which stay out of the style. */
  readonly kept: () => Readonly<Record<Half, ReadonlySet<string>>>;
  /** Revision attributes (`w:id w:author w:date`) for one record, or null to write none. */
  readonly record: (() => string) | null;
}

/**
 * The output's default paragraph style with the revised default look and records of the
 * original style's properties, or null when the documents show the same defaults or no
 * property needs to move.
 */
export function revisedDefaultLook(input: DefaultLookInput): string | null {
  const { baseStyles, revisedStyles, originalStyle, outputStyle, record } = input;
  if (!defaultStyleFormattingDiffers(originalStyle, revisedStyles)) return null;
  const folds = {} as Record<Half, Map<string, Fold>>;
  const theirs = {} as Record<Half, ReadonlyMap<string, ElementNode>>;
  for (const half of HALVES) theirs[half] = effectiveDefaults(revisedStyles, half);
  let kept: Record<Half, ReadonlySet<string>> | undefined;
  const keptOf = (half: Half) => {
    if (!kept) {
      const tables = input.kept();
      const revisedOnly = revisedOnlyKept(input.revisedPackage, revisedStyles, theirs);
      kept = {
        pPr: new Set([...tables.pPr, ...revisedOnly.pPr]),
        rPr: new Set([...tables.rPr, ...revisedOnly.rPr]),
      };
    }
    return kept[half];
  };
  for (const half of HALVES) {
    const ours = effectiveDefaults(baseStyles, half);
    if (keyOfProperties(ours) === keyOfProperties(theirs[half])) folds[half] = new Map();
    else folds[half] = foldsOf(ours, theirs[half], half, keptOf(half));
  }
  if (folds.pPr.size === 0 && folds.rPr.size === 0) return null;
  const read = readOoxmlPart(outputStyle, { name: '/style.xml', contentType: 'application/xml' });
  if (!read.ok) return null;
  const style = read.part.root as ElementNode;
  let start = /^<[^>]*?\/?>/.exec(outputStyle)![0];
  const scope = new Map(input.scope);
  for (const [prefix, uri] of declarationsOf(start)) scope.set(prefix, uri);
  // The moved properties use the `w` prefix.
  if (scope.get('w') === undefined) {
    start = start.replace(/(\/?>)$/, ` xmlns:w="${W_NS}"$1`);
    scope.set('w', W_NS);
  } else if (scope.get('w') !== W_NS) return null;
  const pieces = {} as Record<Half, string>;
  let changedAny = false;
  for (const half of HALVES) {
    const current = elementChildren(style).find(
      (child) => child.namespaceUri === W_NS && child.localName === half
    );
    const { xml, changed } = mergedContent(current, folds[half], half, scope);
    changedAny ||= changed;
    const before = propertySet(childNamed(originalStyle, half), half);
    const differs = changed || (current ? propertySet(current, half).key : '') !== before.key;
    if (!differs) {
      pieces[half] = current ? withoutDeclarationsIn(elementXml(current), scope) : '';
      continue;
    }
    const after: PropertySet = { key: '', start: `<w:${half}>`, inner: xml, end: `</w:${half}>` };
    pieces[half] = recordedSet(before, after, half, record, scope);
  }
  if (!changedAny) return null;
  const name = /^<([^\s/>]+)/.exec(start)![1];
  let inner = '';
  const placed: Record<Half, boolean> = { pPr: false, rPr: false };
  const place = (half: Half) => {
    if (placed[half]) return;
    placed[half] = true;
    inner += pieces[half];
  };
  for (const child of elementChildren(style)) {
    const local = child.namespaceUri === W_NS ? child.localName : '';
    if (local === 'pPr' || local === 'rPr') {
      if (local === 'rPr') place('pPr');
      place(local);
      continue;
    }
    if (AFTER.pPr.has(local)) place('pPr');
    if (AFTER.rPr.has(local)) place('rPr');
    inner += withoutDeclarationsIn(elementXml(child), scope);
  }
  place('pPr');
  place('rPr');
  return `${start.replace(/\/>$/, '>')}${inner}</${name}>`;
}
