// The numbered level to which a paragraph points. Save must read the same
// two inherited fields as list layout, even when only one is set directly.
import {
  defaultParagraphStyleIdOf,
  MAX_DEFAULT_STYLE_CANDIDATES,
  type DefaultParagraphStyleCandidate,
} from './default-paragraph-style.ts';
import { isDangerousKey } from './safe-record.ts';
import { validStyleId } from './run-defaults.ts';
import { readOmitsElements } from './ooxml-read-metadata.ts';
import { WML_NAMESPACE_URI as W } from './ooxml-shared.ts';
import type { OoxmlElement } from './ooxml-tree.ts';
import {
  settingsAttributeValue as attribute,
  settingsChildNamed as child,
} from './settings-onoff.ts';

export function listIndex(element: OoxmlElement | null, name: string): number | undefined {
  const value = element && attribute(element, name)?.trim();
  if (!value || value.length > 64 || !/^[+-]?\d+$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) && id >= 0 ? id : undefined;
}

function reference(node: OoxmlElement | null, name: string) {
  const entry = node && child(node, name);
  return entry ? attribute(entry, 'val') : undefined;
}

interface Fields {
  readonly id?: number;
  readonly level?: number;
}
const empty: Fields = {};

// w:numPr (CT_NumPr, ECMA-376 Part 1 §17.3.1.19) can supply w:numId,
// w:ilvl, or both (CT_DecimalNumber, §17.9.18 and §17.9.3). Zero
// cancels numbering. An invalid stated value cannot select a level.
function fields(props: OoxmlElement | null, inherited: Fields): Fields {
  const num = props && child(props, 'numPr');
  if (!num) return inherited;
  const id = child(num, 'numId'),
    level = child(num, 'ilvl');
  return {
    id: id ? (listIndex(id, 'val') ?? 0) : inherited.id,
    level: level ? (listIndex(level, 'val') ?? -1) : inherited.level,
  };
}

type StyleLookup = (name: string | undefined) => Fields;
interface ListStyles {
  readonly paragraph: StyleLookup | null;
  readonly linkedId: (name: string) => number | undefined;
}
const styleCache = new WeakMap<OoxmlElement, ListStyles>();

// w:style (CT_Style, §17.7.4.17), w:pStyle and w:basedOn (CT_String,
// §17.3.1.27 and §17.7.4.3). Use the same style limits and default as layout.
export function listStyles(root?: OoxmlElement): ListStyles | null {
  if (!root || readOmitsElements(root, ['numPr'])) return null;
  const known = styleCache.get(root);
  if (known) return known;
  const styles = new Map<string, OoxmlElement>();
  const candidates: DefaultParagraphStyleCandidate[] = [];
  let numbered = false;
  let count = 0;
  for (const style of root.children) {
    if (style.kind === 'textValue' || style.namespaceUri !== W || style.localName !== 'style')
      continue;
    if (++count > MAX_DEFAULT_STYLE_CANDIDATES) break;
    const styleId = validStyleId(attribute(style, 'styleId'));
    if (!styleId || isDangerousKey(styleId)) continue;
    const type = attribute(style, 'type') ?? '';
    candidates.push({
      styleId,
      type,
      name: reference(style, 'name'),
      isDefault: ['1', 'true', 'on'].includes(attribute(style, 'default') ?? ''),
    });
    styles.set(styleId, style);
    const props = type === 'paragraph' && child(style, 'pPr');
    if (props && child(props, 'numPr')) numbered = true;
  }
  const fallback = defaultParagraphStyleIdOf(candidates);
  // w:docDefaults (CT_DocDefaults, §17.7.5.1) / w:pPrDefault
  // (CT_PPrDefault, §17.7.5.3) / w:pPr (CT_PPrGeneral, §17.7.5.2).
  const defaults = child(root, 'docDefaults');
  const paragraphs = defaults && child(defaults, 'pPrDefault');
  const base = fields(paragraphs && child(paragraphs, 'pPr'), empty);
  const resolved = new Map<string, Fields>();
  // A numbering link needs an explicit style, without paragraph defaults.
  const lookup = (key: string): Fields => {
    const existing = resolved.get(key);
    if (existing) return existing;
    let style = styles.get(key);
    if (!style) return empty;
    const type = attribute(style, 'type');
    if (type !== 'numbering' && type !== 'paragraph') return empty;
    const chain = new Set<OoxmlElement>();
    while (style && chain.size < 32 && !chain.has(style) && attribute(style, 'type') === type) {
      chain.add(style);
      const parent = reference(style, 'basedOn');
      style = parent ? styles.get(parent) : undefined;
    }
    let prior = empty;
    for (const entry of [...chain].reverse()) prior = fields(child(entry, 'pPr'), prior);
    resolved.set(key, prior);
    return prior;
  };
  const paragraph: StyleLookup = (name) => {
    const declared = name && styles.get(name);
    const key = declared && attribute(declared, 'type') === 'paragraph' ? name : fallback;
    const style = key && styles.get(key);
    if (!key || !style || attribute(style, 'type') !== 'paragraph') return base;
    const inherited = lookup(key);
    return { id: inherited.id ?? base.id, level: inherited.level ?? base.level };
  };
  const result: ListStyles = {
    paragraph: numbered || base !== empty ? paragraph : null,
    linkedId: (name) => lookup(name).id,
  };
  styleCache.set(root, result);
  return result;
}

export function paragraphListReference(
  paragraph: OoxmlElement,
  styles: StyleLookup | null
): Fields {
  const props = child(paragraph, 'pPr');
  return fields(props, styles ? styles(reference(props, 'pStyle')) : empty);
}
