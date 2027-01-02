// Read only package data. No file names, operating system identity or external
// relationships enter the result. ECMA-376 Part 1, DOCPROPERTY §17.16.5.14,
// DOCVARIABLE §17.16.5.15. docVars (CT_DocVars, §17.15.1.32) contains docVar
// (CT_DocVar, §17.15.1.31). listSeparator (CT_String, §17.15.1.56) selects
// the separator in a formula's list of arguments.
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import { type OoxmlElement } from '../store/package/ooxml-tree.ts';
import { resolveRelationship } from '../store/package/relationships.ts';
import { WML_NAMESPACE_URI as W } from '../store/package/ooxml-shared.ts';
import { settingsPartOf } from '../store/package/note-properties.ts';
import { readDocumentProperties } from '../store/package/document-properties.ts';
import { MAX_FIELD_RESULT_TEXT_CHARS } from '../store/store/tree-op-field-results.ts';
import { wmlAttribute } from '../store/package/field-ref-text.ts';

const cp = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties';
const terms = 'http://purl.org/dc/terms/';
const base = 'http://schemas.openxmlformats.org/officeDocument/2006/';
const app = base + 'extended-properties';
const custom = base + 'custom-properties';
const vt = base + 'docPropsVTypes';

function partRoot(pkg: OoxmlPackage | undefined, kind: 'core' | 'app' | 'custom') {
  if (!pkg) return;
  const rel =
    kind === 'core'
      ? 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties'
      : base + 'relationships/' + (kind === 'app' ? 'extended' : 'custom') + '-properties';
  const matches = pkg.relationships.get('/')?.filter((r) => r.type === rel);
  if (!matches?.length) return pkg.parts.get('/docProps/' + kind + '.xml')?.root;
  if (matches.length !== 1) return;
  const target = resolveRelationship(matches[0]!);
  return target.mode === 'Internal' && target.target.ok
    ? pkg.parts.get(target.target.partName)?.root
    : undefined;
}

function text(node: OoxmlElement): string | undefined {
  const child = node.children[0];
  return node.children.length === 1 &&
    child?.kind === 'textValue' &&
    child.value.length <= MAX_FIELD_RESULT_TEXT_CHARS
    ? child.value
    : undefined;
}

function collect(
  map: Map<string, string | null>,
  name: string | undefined,
  value: string | undefined
) {
  if (!name || name.length > 256) return;
  const key = name.toUpperCase();
  map.set(
    key,
    map.has(key) || value === undefined || value.length > MAX_FIELD_RESULT_TEXT_CHARS ? null : value
  );
}

// Only scalar variants, never a link or an embedded object. Properties (CT_Properties
// §22.3.2.1), property (CT_Property §22.3.2.2), lpwstr (§22.4.2.18), bool
// (§22.4.2.3), i4 (§22.4.2.14), filetime (§22.4.2.11).
function customValues(root: OoxmlElement | undefined) {
  const values = new Map<string, string | null>();
  if (root?.namespaceUri !== custom || root.localName !== 'Properties') return values;
  for (const entry of root.children) {
    if (
      entry.kind === 'textValue' ||
      entry.namespaceUri !== custom ||
      entry.localName !== 'property'
    )
      continue;
    const name = entry.attributes.find(
      (attr) => !attr.namespaceUri && attr.localName === 'name'
    )?.value;
    const parts = entry.children.filter((c) => c.kind !== 'textValue');
    const child = parts[0];
    let value: string | undefined;
    if (
      child &&
      parts.length === 1 &&
      child.namespaceUri === vt &&
      !entry.attributes.some((a) => a.localName === 'linkTarget')
    ) {
      const raw = text(child);
      if (raw !== undefined) {
        if (child.localName === 'lpwstr') value = raw;
        if (
          child.localName === 'i4' &&
          /^-?\d{1,10}$/.test(raw) &&
          Number(raw) >= -2147483648 &&
          Number(raw) <= 2147483647
        )
          value = raw;
        if (child.localName === 'bool' && /^(?:true|false|1|0)$/.test(raw))
          value = raw === 'true' || raw === '1' ? 'True' : 'False';
        if (child.localName === 'filetime' && storedDate(raw)) value = raw;
      }
    }
    collect(values, name, value);
  }
  return values;
}

// Explicit zones only. Reject rollover dates instead of displaying a different day.
export function storedDate(value: string): Date | null {
  const match =
    /^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(
      value
    );
  if (!match) return null;
  const [, y, m, d] = match;
  const year = Number(y),
    month = Number(m),
    day = Number(d);
  if (
    year < 100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate()
  )
    return null;
  const result = new Date(value);
  return Number.isFinite(result.getTime()) ? result : null;
}

export function documentFieldData(
  pkg: OoxmlPackage | undefined,
  statistic?: (name: string) => string | undefined
) {
  const core = partRoot(pkg, 'core'),
    extended = partRoot(pkg, 'app');
  const props = readDocumentProperties(core, extended);
  const vars = new Map<string, string | null>();
  const extra = new Map<string, string | null>();
  const settings = pkg ? settingsPartOf(pkg)?.root : undefined;
  let separator: string | null = null;
  for (const group of settings?.children ?? []) {
    if (group.kind === 'textValue' || group.namespaceUri !== W) continue;
    if (group.localName === 'listSeparator') separator = wmlAttribute(group, 'val') ?? '';
    if (group.localName !== 'docVars') continue;
    for (const entry of group.children)
      if (entry.kind !== 'textValue' && entry.namespaceUri === W && entry.localName === 'docVar')
        collect(vars, wmlAttribute(entry, 'name'), wmlAttribute(entry, 'val'));
  }
  for (const item of core?.children ?? []) {
    if (item.kind === 'textValue') continue;
    if (
      (item.namespaceUri === terms &&
        (item.localName === 'created' || item.localName === 'modified')) ||
      (item.namespaceUri === cp && ['revision', 'category', 'lastPrinted'].includes(item.localName))
    )
      collect(extra, item.localName, text(item)?.trim());
  }
  // Without a live body, use the recorded values in the application properties part.
  // Words §22.2.2.28, Characters §22.2.2.3, CharactersWithSpaces §22.2.2.4,
  // Lines §22.2.2.13, Paragraphs §22.2.2.19, Pages §22.2.2.18, TotalTime §22.2.2.27.
  for (const item of extended?.children ?? []) {
    if (item.kind === 'textValue' || item.namespaceUri !== app) continue;
    if (
      [
        'Words',
        'Characters',
        'CharactersWithSpaces',
        'Lines',
        'Paragraphs',
        'Pages',
        'TotalTime',
      ].includes(item.localName)
    ) {
      const value = text(item)?.trim();
      collect(extra, item.localName, value && /^\d{1,10}$/.test(value) ? value : undefined);
    }
  }
  return {
    props,
    extra,
    vars,
    separator,
    statistic,
    custom: customValues(partRoot(pkg, 'custom')),
  };
}
