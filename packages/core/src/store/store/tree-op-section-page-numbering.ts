// The page numbering half of `setSectionProperties`: `w:pgNumType` (`CT_PageNumber`, ECMA-376
// §17.6.12) on each targeted `w:sectPr`. `w:fmt` (`ST_NumberFormat`, §17.18.59) picks the
// format of the PAGE field in the section, and `w:start` restarts the count at the first page
// of the section. A section without `w:start` continues from the section before it.

import { WML_NAMESPACE_URI, type OoxmlNode } from '../package/ooxml-tree.ts';

/** The page number formats the editor writes: a subset of `ST_NumberFormat` (§17.18.59). */
export type PageNumberFormat =
  'decimal' | 'lowerRoman' | 'upperRoman' | 'lowerLetter' | 'upperLetter';

/** The formats in dialog order. */
export const PAGE_NUMBER_FORMATS: readonly PageNumberFormat[] = [
  'decimal',
  'lowerRoman',
  'upperRoman',
  'lowerLetter',
  'upperLetter',
];

/** The largest start value, as the read side bounds `w:start`. */
export const MAX_PAGE_NUMBER_START = 9999;

/** The page numbering fields of a section write. */
export interface PageNumberingWrite {
  /** `w:fmt`. `null` removes it, so the section numbers in decimal. */
  readonly pageNumberFormat?: PageNumberFormat | null;
  /** `w:start`. `null` removes it, so the section continues from the one before it. */
  readonly pageNumberStart?: number | null;
}

/** Whether the write states a page numbering field. */
export function writesPageNumbering(op: PageNumberingWrite): boolean {
  return op.pageNumberFormat !== undefined || op.pageNumberStart !== undefined;
}

/** Whether the page numbering fields are valid: a known format, and a start in range. */
export function pageNumberingValid(op: PageNumberingWrite): boolean {
  const format = op.pageNumberFormat;
  if (format !== undefined && format !== null && !PAGE_NUMBER_FORMATS.includes(format)) {
    return false;
  }
  const start = op.pageNumberStart;
  return (
    start === undefined ||
    start === null ||
    (Number.isInteger(start) && start >= 0 && start <= MAX_PAGE_NUMBER_START)
  );
}

interface Attribute {
  readonly localName: string;
  readonly value: string;
}

const attributesOf = (node: OoxmlNode): readonly Attribute[] =>
  node.kind !== 'textValue' && 'attributes' in node
    ? (node.attributes as readonly Attribute[])
    : [];

const wmlAttribute = (localName: string, value: string) => ({
  kind: 'genericExtension' as const,
  namespaceUri: WML_NAMESPACE_URI,
  localName,
  prefix: 'w',
  value,
});

/**
 * Whether the section already holds the write's page numbering, so the write changes nothing.
 * `null` is the implicit body-level section, which holds no `w:pgNumType`.
 */
export function pageNumberingMatches(section: OoxmlNode | null, op: PageNumberingWrite): boolean {
  const element =
    section && 'children' in section
      ? (section.children as readonly OoxmlNode[]).find(
          (child) =>
            child.kind !== 'textValue' && 'localName' in child && child.localName === 'pgNumType'
        )
      : undefined;
  const value = (name: string): string | null =>
    (element ? attributesOf(element) : []).find((entry) => entry.localName === name)?.value ?? null;
  const format = op.pageNumberFormat === 'decimal' ? null : op.pageNumberFormat;
  const start = op.pageNumberStart;
  return (
    (format === undefined || (value('fmt') ?? 'decimal') === (format ?? 'decimal')) &&
    (start === undefined || value('start') === (start === null ? null : String(start)))
  );
}

/**
 * The section's children with the write's page numbering merged into `w:pgNumType`.
 *
 * Surgical, like the page size and margin merge: only `w:fmt` and `w:start` change, and
 * `w:chapStyle` and `w:chapSep` keep their authored values. An element left with no attribute
 * is removed, because an empty `w:pgNumType` states nothing. A new element goes where
 * `insertIndex` says `CT_SectPr` puts it.
 */
export function withPageNumbering(
  children: readonly OoxmlNode[],
  op: PageNumberingWrite,
  nextId: () => string,
  insertIndex: (children: readonly OoxmlNode[]) => number
): OoxmlNode[] {
  if (!writesPageNumbering(op)) return [...children];
  const existing = children.find(
    (child) => child.kind !== 'textValue' && 'localName' in child && child.localName === 'pgNumType'
  );
  const kept = (existing ? attributesOf(existing) : []).filter(
    (entry) =>
      !(entry.localName === 'fmt' && op.pageNumberFormat !== undefined) &&
      !(entry.localName === 'start' && op.pageNumberStart !== undefined)
  );
  const written = [
    ...(op.pageNumberFormat ? [wmlAttribute('fmt', op.pageNumberFormat)] : []),
    ...(op.pageNumberStart !== undefined && op.pageNumberStart !== null
      ? [wmlAttribute('start', String(op.pageNumberStart))]
      : []),
  ];
  const without = children.filter((child) => child !== existing);
  if (kept.length === 0 && written.length === 0) return without;
  const element = {
    id: existing?.id ?? nextId(),
    kind: 'generic',
    namespaceUri: WML_NAMESPACE_URI,
    localName: 'pgNumType',
    prefix: 'w',
    namespaceBindings:
      existing && 'namespaceBindings' in existing ? existing.namespaceBindings : [],
    attributes: [...written, ...kept],
    children: [],
  } as unknown as OoxmlNode;
  if (existing) return children.map((child) => (child === existing ? element : child));
  const at = insertIndex(without);
  return [...without.slice(0, at), element, ...without.slice(at)];
}
