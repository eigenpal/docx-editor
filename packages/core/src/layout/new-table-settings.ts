// Read document defaults only when the caller commits a table insertion.
// The editor and automation use the same insertion point and field counters.
import { isValidStyleId } from './style-definition-reader.ts';
import { settingsPartOf } from '../store/package/note-properties.ts';
import { numberingRootOf, sessionStylesRootOf } from '../store/package/ooxml-indexes.ts';
import { WML_NAMESPACE_URI as W } from '../store/package/ooxml-shared.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import { storyParagraphs } from '../store/package/story-blocks.ts';
import { FIELD, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import {
  settingsAttributeValue as attr,
  settingsChildNamed as child,
} from '../store/package/settings-onoff.ts';
import { locatePlainFields } from '../store/store/tree-op-field-locate.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import {
  captionCode,
  captionFormats,
  chapterSeparators,
  validCaptionName,
  type TableDefaults,
  type TableCaption,
} from '../store/store/table-caption.ts';
import { sequenceCounter } from './field-sequence-update.ts';
import {
  buildStyleCascadeTable,
  MAX_STYLE_DEFINITIONS,
  type StyleCascadeTable,
} from './style-cascade.ts';
import { styleNamed } from './character-style-index.ts';
import { buildNumberingIndex } from './numbering-index.ts';
import { resolveStoryListItems } from './list-resolve.ts';
import { listItemReferenceNumber } from './list-reference-number.ts';
import { storyBlocks } from './story-roots.ts';
import { walkStoryParagraphs } from './story-paragraph-walk.ts';
import { resolveParagraphOutlineLevel } from './paragraph-outline-level.ts';
import { propertiesOf } from './paragraph-flow.ts';
import { styleIdFromProps } from './style-chain.ts';

function enabledAttribute(node: OoxmlElement, key: string): boolean {
  const value = attr(node, key);
  return value === '1' || value === 'true' || value === 'on';
}

// w:captions / w:caption (CT_Captions and CT_Caption, ECMA-376 Part 1
// §17.15.1.17 and §17.15.1.16). Both table identifiers occur in the
// examples for w:autoCaption (CT_AutoCaption, §17.15.1.7) under
// w:autoCaptions (CT_AutoCaptions, §17.15.1.8). Use one matching rule.
function tableRule(captions: OoxmlElement) {
  const auto = child(captions, 'autoCaptions');
  if (!auto) return null;
  let name: string | undefined;
  for (const entry of auto.children) {
    if (entry.kind === 'textValue' || entry.namespaceUri !== W || entry.localName !== 'autoCaption')
      continue;
    const type = attr(entry, 'name');
    if (type !== 'wfwTable' && type !== 'wfwTables') continue;
    name = attr(entry, 'caption');
    break;
  }
  if (!validCaptionName(name)) return null;
  for (const entry of captions.children) {
    if (
      entry.kind === 'textValue' ||
      entry.namespaceUri !== W ||
      entry.localName !== 'caption' ||
      attr(entry, 'name') !== name
    )
      continue;
    const pos = attr(entry, 'pos') ?? 'below';
    const format = captionFormats.get(attr(entry, 'numFmt') ?? 'decimal');
    // ST_CaptionPos (§17.18.5). Side captions require a different layout.
    if (!format || (pos !== 'above' && pos !== 'below')) return null;
    // w:heading is ST_DecimalNumber (§17.18.10). A plus sign and leading zeros are valid.
    const heading = attr(entry, 'heading')?.trim() ?? '1';
    const chapter =
      enabledAttribute(entry, 'chapNum') && /^\+?0*[1-9]$/.test(heading)
        ? Number(heading)
        : undefined;
    const separator = chapterSeparators.get(attr(entry, 'sep') ?? 'hyphen');
    if (chapter && !separator) return null;
    return {
      name,
      format,
      above: pos === 'above',
      noLabel: enabledAttribute(entry, 'noLabel'),
      chapter,
      separator,
    };
  }
  return null;
}

// A SEQ in one story must not change the body counter (§17.16.5.56).
function* paragraphs(part: OoxmlPart, id: string, styles: StyleCascadeTable): Iterable<OoxmlNode> {
  if (part.root.localName === 'footnotes' || part.root.localName === 'endnotes') {
    let owner = parentNodeOf(part, id);
    while (owner && owner.kind !== 'note') owner = parentNodeOf(part, owner.id);
    if (owner) yield* storyParagraphs(owner);
    return;
  }
  // Stop before flattening tables beyond the insertion point.
  for (const block of storyBlocks(part, 'proposed', undefined, styles)) {
    if (block.kind === 'paragraph') yield block;
    else if (block.kind === 'table') yield* walkStoryParagraphs([block], 8, true);
  }
}

// w:caption (§17.15.1.16) names an exact built-in ID. STYLEREF
// (§17.16.5.59) looks up names first. Do not let a custom name redirect
// an update to a different paragraph. Only emit known aliases.
function chapterReference(styles: StyleCascadeTable, level: number) {
  const match = (key: string) => styleNamed(styles, key)?.styleId === 'Heading' + level;
  if (match(String(level))) return undefined;
  if (match('heading ' + level)) return 'name';
  if (match('heading' + level)) return 'id';
  return 'text';
}

function captionAt(
  rule: NonNullable<ReturnType<typeof tableRule>>,
  pkg: OoxmlPackage,
  styles: StyleCascadeTable,
  part: OoxmlPart,
  id: string,
  offset: number,
  useCaptionStyle: boolean
): TableCaption | undefined {
  const count = sequenceCounter();
  const chapterStyle = rule.chapter && 'Heading' + rule.chapter;
  const prior: OoxmlElement[] = [];
  let heading: string | undefined;
  let reached = false;
  for (const p of paragraphs(part, id, styles)) {
    if (p.kind !== 'paragraph') continue;
    reached = p.id === id;
    if (reached && !offset) break;
    if (rule.chapter) prior.push(p);
    // Earlier sequences can restart by heading even without a chapter prefix here.
    const pPr = p.children.find((node) => node.kind === 'paragraphProperties');
    if (pPr) {
      const props = propertiesOf(pPr);
      const style = styleIdFromProps(props, 'pStyle');
      const level = resolveParagraphOutlineLevel(props, styles, style);
      if (level !== null) count.heading(level);
      if (chapterStyle && style === chapterStyle) heading = p.id;
    }
    if (paragraphContentFlags(p) & FIELD) {
      const index = reached ? paragraphOffsetIndex(p) : undefined;
      for (const field of locatePlainFields(p, false, true, true)) {
        if (index && (index.spanOf(field.fieldNodeId)?.start ?? offset) >= offset) continue;
        if (/^\s*SEQ(?:\s|$)/i.test(field.instruction)) count.next(field.instruction);
      }
    }
    if (reached) break;
  }
  if (!reached) return undefined;
  let chapter: TableCaption['chapter'];
  if (rule.chapter && rule.separator && heading) {
    const numbering = numberingRootOf(pkg);
    if (numbering) {
      const list = resolveStoryListItems(prior, buildNumberingIndex(numbering), styles).get(
        heading
      );
      const number = list && listItemReferenceNumber(list, true, true);
      if (number && number.length <= 1024 && !/[\t\n\r]/.test(number)) {
        const reference = chapterReference(styles, rule.chapter);
        chapter = {
          number,
          heading: rule.chapter,
          separator: rule.separator,
          ...(reference ? { reference } : {}),
        };
      }
    }
  }
  const { name, format, above, noLabel } = rule;
  return {
    name,
    format,
    above,
    noLabel,
    useCaptionStyle,
    result: count.next(captionCode(name, format, chapter?.heading)),
    ...(chapter ? { chapter } : {}),
  };
}

// w:defaultTableStyle (CT_String, §17.15.1.24) addresses a w:style
// (CT_Style, §17.7.4.17) by its ID, never by display name.
export function newTableDefaults(
  pkg: OoxmlPackage | null,
  part: OoxmlPart,
  id: string,
  offset: number
): TableDefaults | undefined {
  if (!pkg) return undefined;
  const settings = settingsPartOf(pkg)?.root;
  if (!settings || settings.namespaceUri !== W || settings.localName !== 'settings')
    return undefined;
  const reference = child(settings, 'defaultTableStyle');
  const raw = reference ? attr(reference, 'val') : undefined;
  const requested = isValidStyleId(raw) ? raw : undefined;
  const captions = child(settings, 'captions');
  const rule = captions && tableRule(captions);
  if (!requested && !rule) return undefined;
  const source = sessionStylesRootOf(pkg);
  const root = source?.namespaceUri === W && source.localName === 'styles' ? source : null;
  let styleId: string | undefined;
  let useCaptionStyle = false;
  let seen = 0;
  // Match the style limit and duplicate order of the cascade. Style-only
  // insertions need no formatting or list calculations.
  for (const style of root?.children ?? []) {
    if (style.kind === 'textValue' || style.localName !== 'style') continue;
    if (++seen > MAX_STYLE_DEFINITIONS) break;
    if (style.namespaceUri !== W) continue;
    const key = attr(style, 'styleId');
    if (requested && key === requested) styleId = attr(style, 'type') === 'table' ? key : undefined;
    if (rule && key === 'Caption') useCaptionStyle = attr(style, 'type') === 'paragraph';
  }
  const caption =
    rule && captionAt(rule, pkg, buildStyleCascadeTable(root), part, id, offset, useCaptionStyle);
  return styleId || caption
    ? { ...(styleId ? { styleId } : {}), ...(caption ? { caption } : {}) }
    : undefined;
}
