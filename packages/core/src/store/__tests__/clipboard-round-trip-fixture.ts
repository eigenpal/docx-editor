// A whole-body copy and paste between two synthetic packages, at the store level.
import { strToU8, zipSync } from 'fflate';
import { readFragmentPackage } from '../package/fragment-package-read.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';
import { resolveRelationship } from '../package/relationships.ts';
import { extractFragmentPackage } from '../store/clipboard-fragment-extract.ts';
import { mergePasteResources } from '../store/clipboard-fragment-merge.ts';
import type { FragmentTrust } from '../store/clipboard-travel-parts.ts';
import { CT, R, REL, W, fullBodyCoverage, loadPackage } from './clipboard-fragment-fixtures.ts';

export const NS =
  `xmlns:w="${W}" xmlns:r="${R}" xmlns:v="urn:schemas-microsoft-com:vml" ` +
  'xmlns:o="urn:schemas-microsoft-com:office:office" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ' +
  'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';

export const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (character) => character.charCodeAt(0)
);
export const OLE = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 7, 7, 7, 7]);

/** Id, type (a full URI, or the last segment of an Office one), target, and whether external. */
export type Rel = readonly [id: string, type: string, target: string, external?: boolean];

export interface Doc {
  readonly body: string;
  readonly rels?: readonly Rel[];
  /** Zip entry name → content. */
  readonly files?: Readonly<Record<string, string | Uint8Array>>;
  /** Part name → content type. */
  readonly types?: Readonly<Record<string, string>>;
}

export function relationshipsXml(rels: readonly Rel[]): string {
  const rows = rels.map(
    ([id, type, target, external]) =>
      `<Relationship Id="${id}" Type="${type.includes(':') ? type : `${R}/${type}`}" ` +
      `Target="${target}"${external ? ' TargetMode="External"' : ''}/>`
  );
  return `<Relationships xmlns="${REL}">${rows.join('')}</Relationships>`;
}

export function docBytes({ body, rels = [], files = {}, types = {} }: Doc): Uint8Array {
  const overrides = Object.entries(types)
    .map(([name, type]) => `<Override PartName="${name}" ContentType="${type}"/>`)
    .join('');
  const extra = Object.entries(files).map(([name, content]) => [
    name,
    typeof content === 'string' ? strToU8(content) : content,
  ]);
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="png" ContentType="image/png"/>` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        `${overrides}</Types>`
    ),
    '_rels/.rels': strToU8(relationshipsXml([['rId1', 'officeDocument', 'word/document.xml']])),
    'word/_rels/document.xml.rels': strToU8(relationshipsXml(rels)),
    'word/document.xml': strToU8(`<w:document ${NS}><w:body>${body}</w:body></w:document>`),
    ...(Object.fromEntries(extra) as Record<string, Uint8Array>),
  });
}

export const doc = (input: Doc): OoxmlPackage => loadPackage(docBytes(input));
export const para = (inner: string): string => `<w:p>${inner}</w:p>`;
export const text = (value: string): string =>
  `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
export const blank = (): OoxmlPackage => doc({ body: para('') });

/** Copy the body of `source`, as the bytes of a fragment. */
export function copyBody(source: OoxmlPackage): Uint8Array {
  const copied = extractFragmentPackage(source, fullBodyCoverage(source));
  if (!copied.ok) throw new Error(`copy: ${copied.reason}`);
  return copied.bytes;
}

export interface Pasted {
  readonly pkg: OoxmlPackage;
  readonly blocks: readonly OoxmlNode[];
}

/** Paste the fragment `bytes` into `target`. */
export function pasteInto(
  target: OoxmlPackage,
  bytes: Uint8Array,
  trust: FragmentTrust,
  owner = target.mainDocumentPart
): Pasted {
  const read = readFragmentPackage(bytes, trust === 'own');
  if (!read.ok) throw new Error(`read: ${JSON.stringify(read)}`);
  const merged = mergePasteResources(target, read.package, owner, { trust });
  if (!merged.ok) throw new Error(`merge: ${merged.reason}`);
  return merged;
}

export const roundTrip = (source: Doc, trust: FragmentTrust, target = blank()): Pasted =>
  pasteInto(target, copyBody(doc(source)), trust);

/** Every element of `nodes` with the local name `name`. */
export function all(nodes: readonly OoxmlNode[], name: string): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.localName === name) found.push(node);
    node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return found;
}

export const attr = (node: OoxmlElement, name: string): string | undefined =>
  node.attributes.find(({ localName }) => localName === name)?.value;

/** The part or address that relationship `id` of `owner` names, or null when nothing does. */
export function targetOf(pkg: OoxmlPackage, id: string, owner = pkg.mainDocumentPart) {
  const record = (pkg.relationships.get(owner) ?? []).find((candidate) => candidate.id === id);
  if (!record) return null;
  const resolved = resolveRelationship(record);
  if (resolved.mode === 'External') return record.rawTarget;
  return resolved.target.ok ? resolved.target.partName : null;
}

/** The relationship ids in `nodes` that name nothing in `pkg`. */
export function dangling(pkg: OoxmlPackage, nodes: readonly OoxmlNode[]): string[] {
  const ids: string[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    for (const { namespaceUri, value } of node.attributes)
      if (namespaceUri === R && value !== '' && targetOf(pkg, value) === null) ids.push(value);
    node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return ids;
}
