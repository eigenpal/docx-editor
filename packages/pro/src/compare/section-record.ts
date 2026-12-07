/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { SideContext } from './units.ts';
import { relatedPart } from './related-parts.ts';
import { elementChildren, type ElementNode } from './xml-fragments.ts';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * What a section setting is when a section does not state it. Only settings with a value that
 * means "as if absent" are listed; a section field or attribute outside this table that only
 * the revised document states cannot be recorded for a reject.
 */
const DEFAULTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  pgSz: { w: '12240', h: '15840', orient: 'portrait' },
  pgMar: {
    top: '1440',
    right: '1440',
    bottom: '1440',
    left: '1440',
    header: '720',
    footer: '720',
    gutter: '0',
  },
  cols: { num: '1', space: '720', equalWidth: '1', sep: '0' },
  vAlign: { val: 'top' },
  type: { val: 'nextPage' },
  textDirection: { val: 'lrTb' },
  pgNumType: { fmt: 'decimal', start: '0' },
  lnNumType: { countBy: '0', restart: 'newPage' },
  docGrid: { type: 'default' },
  paperSrc: { first: '0', other: '0' },
};

/** On/off section fields: absent means off. */
const ON_OFF = new Set(['titlePg', 'bidi', 'rtlGutter', 'formProt', 'noEndnote']);

/**
 * Attributes a record may leave out because the restored settings make them inert: the paper
 * code is a printer hint next to the stated size, and grid pitches have no effect while the
 * grid type is the default (no grid).
 */
const INERT: Readonly<Record<string, ReadonlySet<string>>> = {
  pgSz: new Set(['code']),
  docGrid: new Set(['linePitch', 'charSpace']),
};

const attributeKey = (attribute: { namespaceUri?: string | null; localName: string }) =>
  attribute.namespaceUri === W_NS ? attribute.localName : null;

/**
 * The old settings a `w:sectPrChange` records when `revised` replaces `base` (both without
 * header and footer references). A reject restores only the fields and attributes a record
 * names and keeps the rest, so every field or attribute that only the revised side states is
 * named here with its default value. Null when one of them has no default to name: the
 * difference cannot be recorded so that a reject restores the original.
 */
export function sectionRecord(
  base: readonly ElementNode[],
  revised: readonly ElementNode[],
  side: SideContext
): string | null {
  const baseByName = new Map(
    base.filter((node) => node.namespaceUri === W_NS).map((node) => [node.localName, node])
  );
  // Record fields by name, in schema order at the end.
  const fields: { name: string; xml: string }[] = base.map((node) => ({
    name: node.namespaceUri === W_NS ? node.localName : '',
    xml: side.serialize(node),
  }));
  const add = (name: string, xml: string) => fields.push({ name, xml });
  for (const node of revised) {
    if (node.namespaceUri !== W_NS) return null;
    const name = node.localName;
    if (name === 'footnotePr' || name === 'endnotePr') {
      // The record states every note setting the original section shows.
      const field = fields.find((entry) => entry.name === name);
      const xml = noteProperties(name, baseByName.get(name), side);
      if (field) field.xml = xml;
      else add(name, xml);
      continue;
    }
    if (name === 'pgBorders' && !baseByName.has(name)) {
      add(name, NO_PAGE_BORDERS);
      continue;
    }
    const defaults = DEFAULTS[name];
    const old = baseByName.get(name);
    if (!old) {
      if (ON_OFF.has(name)) {
        add(name, `<w:${name} w:val="0"/>`);
        continue;
      }
      // An empty field states nothing, so keeping it on reject changes nothing.
      if (node.attributes.length === 0 && node.children.length === 0) continue;
      if (!defaults || node.children.length > 0) return null;
      let attributes = name === 'docGrid' ? ' w:type="default"' : '';
      for (const attribute of node.attributes) {
        const key = attributeKey(attribute);
        if (key !== null && INERT[name]?.has(key)) continue;
        if (name === 'docGrid' && key === 'type') continue;
        const value = key === null ? undefined : defaults[key];
        if (value === undefined) return null;
        attributes += ` w:${key}="${value}"`;
      }
      add(name, `<w:${name}${attributes}/>`);
      continue;
    }
    // Attributes only the revised field states take their defaults in the record.
    const stated = new Set(old.attributes.map((attribute) => attributeKey(attribute)));
    let added = '';
    for (const attribute of node.attributes) {
      const key = attributeKey(attribute);
      if (key !== null && stated.has(key)) continue;
      if (ON_OFF.has(name) && key === 'val') {
        // A stated field without a value is on.
        added += ' w:val="1"';
        continue;
      }
      if (key !== null && INERT[name]?.has(key) && !(name === 'docGrid' && stated.has('type')))
        continue;
      const value = key === null || !defaults ? undefined : defaults[key];
      if (value === undefined) return null;
      added += ` w:${key}="${value}"`;
    }
    if (added) {
      const field = fields.find((entry) => entry.name === name);
      if (field) field.xml = field.xml.replace(/^(<[^\s/>]+)/, `$1${added}`);
    }
  }
  const rank = (name: string) => {
    const index = SECTION_ORDER.indexOf(name);
    return index < 0 ? SECTION_ORDER.length : index;
  };
  return fields
    .map((field, index) => ({ ...field, index }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index)
    .map((field) => field.xml)
    .join('');
}

/**
 * Page borders that show nothing: each border `nil`, with the default attributes (ECMA-376
 * Part 1, 17.6.10 pgBorders, CT_PageBorders: `display` omitted means all pages, `offsetFrom`
 * defaults to `text`, `zOrder` to `front`). A section with no `w:pgBorders` shows no border, so
 * a reject that keeps this record restores the original section's look whether it replaces the
 * section settings or merges the record into them.
 */
const NO_PAGE_BORDERS =
  '<w:pgBorders w:zOrder="front" w:display="allPages" w:offsetFrom="text">' +
  '<w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/>' +
  '</w:pgBorders>';

/** Note settings in CT_FtnProps and CT_EdnProps order, with the values that apply when absent. */
const NOTE_DEFAULTS: Readonly<Record<'footnotePr' | 'endnotePr', readonly [string, string][]>> = {
  // 17.11.21 pos (footnotes at the page bottom), 17.11.18 numFmt (decimal), 17.11.20 numStart
  // (1), 17.11.19 numRestart (no restart).
  footnotePr: [
    ['pos', 'pageBottom'],
    ['numFmt', 'decimal'],
    ['numStart', '1'],
    ['numRestart', 'continuous'],
  ],
  // 17.11.22 pos (endnotes at the document end), 17.11.17 numFmt (decimal).
  endnotePr: [
    ['pos', 'docEnd'],
    ['numFmt', 'decimal'],
    ['numStart', '1'],
    ['numRestart', 'continuous'],
  ],
};

/**
 * The complete note settings an original section shows (17.11.11 footnotePr and 17.11.5
 * endnotePr, Section-Wide): each setting the section states, else the document-wide one from
 * the settings part (17.11.12 and 17.11.4), which the output keeps, else its default.
 */
function noteProperties(
  name: 'footnotePr' | 'endnotePr',
  section: ElementNode | undefined,
  side: SideContext
): string {
  const settings = relatedPart(side.pkg, 'settings');
  const documentWide = settings
    ? elementChildren(settings.root as ElementNode).find(
        (child) => child.namespaceUri === W_NS && child.localName === name
      )
    : undefined;
  const stated = (node: ElementNode | undefined, child: string) =>
    node
      ? elementChildren(node).find((item) => item.namespaceUri === W_NS && item.localName === child)
      : undefined;
  let inner = '';
  for (const [child, value] of NOTE_DEFAULTS[name]) {
    const own = stated(section, child) ?? stated(documentWide, child);
    inner += own ? side.serialize(own) : `<w:${child} w:val="${value}"/>`;
  }
  return `<w:${name}>${inner}</w:${name}>`;
}

/** `w:sectPr` content order (a sequence in the schema), without header and footer references. */
const SECTION_ORDER: readonly string[] = [
  'footnotePr',
  'endnotePr',
  'type',
  'pgSz',
  'pgMar',
  'paperSrc',
  'pgBorders',
  'lnNumType',
  'pgNumType',
  'cols',
  'formProt',
  'vAlign',
  'noEndnote',
  'titlePg',
  'textDirection',
  'bidi',
  'rtlGutter',
  'docGrid',
  'printerSettings',
];
