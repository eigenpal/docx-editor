// Read the current properties of story content only. A style definition or a
// tracked snapshot of a former property cannot make a style count as used.
import type { TFunction } from '@docx-editor.dev/i18n';
import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '../store/package/ooxml-tree.ts';
import {
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  readNumPr,
} from '@docx-editor.dev/core/layout';
import { readHalfPointMeasure } from '../store/units.ts';
import { wmlChild, wmlVal } from './clipboard-html-write-tree.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';

type Session = PaginatedSurface['session'];
type FormatKind = 'paragraph' | 'character' | 'numbering' | 'table';

// ECMA-376 Part 4 §14.8.2.4: w:stylePaneFormatFilter/@w:val
// (CT_StylePaneFilter, ST_ShortHexNumber, Part 1 §17.18.79).
const filterBits = {
  allStyles: 0x0001,
  customStyles: 0x0002,
  stylesInUse: 0x0008,
  headingStyles: 0x0020,
  numberingStyles: 0x0040,
  tableStyles: 0x0080,
  directFormattingOnRuns: 0x0100,
  directFormattingOnParagraphs: 0x0200,
  directFormattingOnNumbering: 0x0400,
  directFormattingOnTables: 0x0800,
  top3HeadingStyles: 0x2000,
  visibleStyles: 0x4000,
  alternateStyleNames: 0x8000,
} as const;

function enabled(value: string) {
  return value === 'true' || value === '1' || value === 'on';
}

/** An explicit named setting, including false, takes precedence over its legacy bit. */
export function styleFilterFlag(node: OoxmlElement | null, name: keyof typeof filterBits): boolean {
  if (!node) return false;
  const value = wmlVal(node, name);
  if (value !== undefined) return enabled(value);
  const mask = wmlVal(node);
  return (
    !!mask && /^[0-9a-f]{4}$/i.test(mask) && (Number.parseInt(mask, 16) & filterBits[name]) !== 0
  );
}

interface Usage {
  readonly styles: Record<FormatKind, Set<string>>;
  readonly formats: Record<FormatKind, Map<string, readonly OoxmlElement[]>>;
  readonly truncated: Set<FormatKind>;
}

// One result per live session. No text or XML from a previous revision is retained
// by the returned picker state. Opening a menu or moving the caret reuses the read.
const latest = new WeakMap<
  Session,
  {
    revision: number;
    filter: OoxmlElement;
    details: boolean;
    usage: Usage;
  }
>();

const MAX_FORMATS_PER_KIND = 100;
const omitted = new Set([
  'pStyle',
  'rStyle',
  'tblStyle',
  'numPr',
  'rPr',
  'sectPr',
  'tblCaption',
  'tblDescription',
  'pPrChange',
  'rPrChange',
  'tblPrChange',
  'ins',
  'del',
  'numberingChange',
]);

// CT_OnOff (§17.17.4) implies true on presence. These are boolean properties
// of w:rPr, w:pPr and w:tblPr, not every element that accepts a w:val attribute.
const toggles = new Set([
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
  'rtl',
  'cs',
  'specVanish',
  'oMath',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'widowControl',
  'suppressLineNumbers',
  'suppressAutoHyphens',
  'kinsoku',
  'wordWrap',
  'overflowPunct',
  'topLinePunct',
  'autoSpaceDE',
  'autoSpaceDN',
  'bidi',
  'adjustRightInd',
  'contextualSpacing',
  'mirrorIndents',
  'suppressOverlap',
  'bidiVisual',
]);

// The menu compares only WordprocessingML formatting. Compatibility directives
// can name prefixes declared on ancestors. They do not describe the format, and
// interpreting them on isolated properties loses their namespace bindings.
function formatProperty(prop: OoxmlElement): string | readonly unknown[] {
  if (toggles.has(prop.localName)) {
    const value = wmlVal(prop);
    if (value === undefined || enabled(value)) return prop.localName + '=1';
    if (value === 'false' || value === '0' || value === 'off') return prop.localName + '=0';
  }
  const attributes: [string, string][] = [];
  for (const attr of prop.attributes) {
    if (attr.namespaceUri !== WML_NAMESPACE_URI) continue;
    const { localName, value } = attr;
    // w:sz (CT_HpsMeasure, §17.3.2.38) accepts whole half-points and
    // measurements with units (ST_HpsMeasure, §17.18.42).
    const size =
      prop.localName === 'sz' && localName === 'val' ? readHalfPointMeasure(value) : null;
    // ST_HexColorRGB (§22.9.2.5) encodes the same bytes in either case.
    const rgb =
      (localName === 'color' ||
        localName === 'fill' ||
        (prop.localName === 'color' && localName === 'val')) &&
      /^[0-9a-f]{6}$/i.test(value);
    attributes.push([localName, size !== null ? String(size) : rgb ? value.toUpperCase() : value]);
  }
  attributes.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const children: unknown[] = [];
  for (const child of prop.children) {
    if (child.kind !== 'textValue' && child.namespaceUri === WML_NAMESPACE_URI)
      children.push(formatProperty(child));
  }
  return [prop.localName, attributes, children];
}

function recordFormat(result: Usage, kind: FormatKind, pr: OoxmlElement | null): void {
  if (!pr || result.truncated.has(kind)) return;
  const properties: OoxmlElement[] = [];
  for (const prop of pr.children) {
    if (
      prop.kind !== 'textValue' &&
      prop.namespaceUri === WML_NAMESPACE_URI &&
      !omitted.has(prop.localName)
    ) {
      properties.push(prop);
    }
  }
  if (!properties.length) return;
  // Identity and serialization prefixes do not distinguish formats.
  const key = properties
    .map((prop) => JSON.stringify(formatProperty(prop)))
    .sort()
    .join('\n');
  const formats = result.formats[kind];
  if (formats.has(key)) return;
  if (formats.size < MAX_FORMATS_PER_KIND) formats.set(key, properties);
  else result.truncated.add(kind);
}

// w:num (CT_Num, §17.9.15) links a used w:numId (CT_DecimalNumber, §17.9.18)
// through w:abstractNumId (CT_DecimalNumber, §17.9.2) to a w:numStyleLink
// (§17.9.21) or w:styleLink (§17.9.27), both CT_String.
function numberingStyleIds(root: OoxmlElement | null, ids: Set<string>, used: Set<string>) {
  if (!root || !ids.size) return;
  const abstract = new Set<string>();
  for (const node of root.children) {
    if (
      node.kind === 'textValue' ||
      node.namespaceUri !== WML_NAMESPACE_URI ||
      node.localName !== 'num'
    )
      continue;
    if (!ids.has(wmlVal(node, 'numId') ?? '')) continue;
    const id = wmlVal(wmlChild(node, 'abstractNumId'));
    if (id) abstract.add(id);
  }
  for (const node of root.children) {
    if (
      node.kind === 'textValue' ||
      node.namespaceUri !== WML_NAMESPACE_URI ||
      node.localName !== 'abstractNum'
    )
      continue;
    if (!abstract.has(wmlVal(node, 'abstractNumId') ?? '')) continue;
    const id = wmlVal(wmlChild(node, 'numStyleLink')) ?? wmlVal(wmlChild(node, 'styleLink'));
    if (id) used.add(id);
  }
}

/**
 * w:stylePaneFormatFilter (CT_StylePaneFilter, §17.15.1.85). Read only requested
 * properties. An empty style ID records an implicit default of the given type.
 */
export function styleUsage(session: Session, filter: OoxmlElement, details: boolean): Usage | null {
  const inUse = styleFilterFlag(filter, 'stylesInUse');
  const headings = styleFilterFlag(filter, 'headingStyles');
  const paragraphs = details && styleFilterFlag(filter, 'directFormattingOnParagraphs');
  const runs = details && styleFilterFlag(filter, 'directFormattingOnRuns');
  const lists = details && styleFilterFlag(filter, 'directFormattingOnNumbering');
  const tables = details && styleFilterFlag(filter, 'directFormattingOnTables');
  if (!inUse && !headings && !paragraphs && !runs && !lists && !tables) return null;
  const revision = session.packageRevision();
  const cached = latest.get(session);
  if (cached?.revision === revision && cached.filter === filter && (cached.details || !details))
    return cached.usage;
  const usage: Usage = {
    styles: { paragraph: new Set(), character: new Set(), numbering: new Set(), table: new Set() },
    formats: { paragraph: new Map(), character: new Map(), numbering: new Map(), table: new Map() },
    truncated: new Set(),
  };
  const ids = new Set<string>();
  const includeRuns = runs || (details && inUse && styleFilterFlag(filter, 'allStyles'));
  const includeTables =
    tables ||
    (details &&
      inUse &&
      (styleFilterFlag(filter, 'allStyles') || styleFilterFlag(filter, 'tableStyles')));
  const includeNumbers =
    details &&
    inUse &&
    (styleFilterFlag(filter, 'allStyles') || styleFilterFlag(filter, 'numberingStyles'));
  // w:numPr (CT_NumPr, §17.3.1.19) inherits from paragraph styles. Use
  // the layout cascade so a level-only override keeps the inherited ID and
  // w:numId = 0 removes it (§17.9.18). Direct formats still use only this paragraph.
  const cascade = includeNumbers
    ? buildStyleCascadeTable(session.stylesRoot(), undefined, session.settingsRoot())
    : null;
  // w:pStyle (§17.3.1.27), w:rStyle (§17.3.2.29) and w:tblStyle (§17.4.62)
  // are CT_String. Only their owning paragraph, run or table supplies direct properties.
  function visit(node: OoxmlNode): void {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph' && (inUse || headings || paragraphs || lists)) {
      // w:pPr (CT_PPr, §17.3.1.26) and w:numPr (CT_NumPr, §17.3.1.19).
      const pr = wmlChild(node, 'pPr');
      if (inUse || headings) usage.styles.paragraph.add(wmlVal(wmlChild(pr, 'pStyle')) ?? '');
      if (paragraphs) recordFormat(usage, 'paragraph', pr);
      if (cascade) {
        const tiers = cascadeParagraphFormatting(cascade, pr ?? undefined).paragraphPropertyNodes;
        const number = readNumPr(tiers);
        if (number) ids.add(number.numId);
      }
      if (lists) recordFormat(usage, 'numbering', wmlChild(pr, 'numPr'));
    } else if (node.kind === 'run' && includeRuns) {
      // w:rPr (CT_RPr, §17.3.2.28).
      const pr = wmlChild(node, 'rPr');
      if (inUse) usage.styles.character.add(wmlVal(wmlChild(pr, 'rStyle')) ?? '');
      if (runs) recordFormat(usage, 'character', pr);
    } else if (node.kind === 'table' && includeTables) {
      // w:tblPr (CT_TblPr, §17.4.59).
      const pr = wmlChild(node, 'tblPr');
      if (inUse) usage.styles.table.add(wmlVal(wmlChild(pr, 'tblStyle')) ?? '');
      if (tables) recordFormat(usage, 'table', pr);
    }
    for (const child of node.children) visit(child);
  }
  for (const part of session.storyParts()) visit(part.root);
  if (ids.size) numberingStyleIds(session.numberingRoot(), ids, usage.styles.numbering);
  latest.set(session, { revision, filter, details, usage });
  return usage;
}

function formatDescription(t: TFunction, properties: readonly OoxmlElement[]): string {
  const labels: string[] = [];
  const find = (name: string) => wmlVal(properties.find((p) => p.localName === name) ?? null);
  const number = find('numId');
  // w:ilvl (CT_DecimalNumber, §17.9.3) counts levels from zero.
  if (number && /^[1-9]\d{0,8}$/.test(number)) {
    const level = find('ilvl') ?? '0';
    if (/^[0-8]$/.test(level))
      return t('styles.listLevel', { list: number, level: Number(level) + 1 });
  }
  for (const prop of properties) {
    const value = wmlVal(prop);
    // w:b (§17.3.2.1) and w:i (§17.3.2.16), both CT_OnOff.
    if (prop.localName === 'b')
      labels.push(
        t(
          value === undefined || enabled(value)
            ? 'revisions.formattingDetails.bold'
            : 'revisions.formattingDetails.notBold'
        )
      );
    if (prop.localName === 'i')
      labels.push(
        t(
          value === undefined || enabled(value)
            ? 'revisions.formattingDetails.italic'
            : 'revisions.formattingDetails.notItalic'
        )
      );
    // w:jc (CT_Jc, §17.3.1.13).
    if (
      prop.localName === 'jc' &&
      (value === 'left' ||
        value === 'right' ||
        value === 'center' ||
        value === 'both' ||
        value === 'start' ||
        value === 'end')
    )
      labels.push(t(`revisions.formattingDetails.${value}`));
    // w:color (CT_Color, §17.3.2.6), w:shd (CT_Shd, §17.4.31).
    const color =
      prop.localName === 'shd' ? wmlVal(prop, 'fill') : prop.localName === 'color' ? value : null;
    if (color && /^[0-9a-f]{6}$/i.test(color)) labels.push('#' + color.toUpperCase());
    // w:sz (CT_HpsMeasure, §17.3.2.38).
    if (prop.localName === 'sz') {
      const size = readHalfPointMeasure(value);
      if (size !== null && size > 0 && size <= 9999)
        labels.push(`${size / 2} ${t('revisions.formattingDetails.points')}`);
    }
    if (labels.length === 4) break;
  }
  return labels.join(', ');
}

export interface StyleReference {
  readonly label: string;
  readonly value: string;
}

export function formatReferences(t: TFunction, usage: Usage, references: StyleReference[]): void {
  const labels: Record<FormatKind, string> = {
    paragraph: t('styles.paragraphFormat'),
    character: t('styles.textFormat'),
    table: t('styles.tableFormat'),
    numbering: t('styles.listFormat'),
  };
  for (const kind of ['paragraph', 'character', 'numbering', 'table'] as const) {
    const descriptions = new Map<string, number>();
    for (const properties of usage.formats[kind].values()) {
      const description = formatDescription(t, properties) || t('styles.format');
      const count = (descriptions.get(description) ?? 0) + 1;
      descriptions.set(description, count);
      references.push({
        label: labels[kind],
        value: count === 1 ? description : `${description} (${count})`,
      });
    }
  }
  if (usage.truncated.size) references.push({ label: t('styles.moreFormats'), value: '' });
}
