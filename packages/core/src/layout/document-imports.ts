// An immutable, layout-only view. Nothing here enters the editable tree or its relationship set.
import type {
  HeadlessDocumentView,
  OoxmlElement,
  OoxmlGenericElementNode,
  OoxmlPackage,
  OoxmlPart,
  RelationshipRecord,
} from '@docx-editor.dev/core/store';
import { screenInk } from './ink-annotations.ts';
import { resolveContentType } from '../store/package/content-types.ts';
import { relationshipOf } from '../store/package/relationship-reads.ts';
import { resolveRelationship } from '../store/package/relationships.ts';
import {
  RELATIONSHIPS_NAMESPACE_URI as R,
  WML_NAMESPACE_URI as W,
} from '../store/package/ooxml-tree.ts';
import { settingsChildNamed, settingsOnOff } from '../store/package/settings-onoff.ts';
import { importedParagraphs, MAX_IMPORT_BYTES } from './imported-paragraphs.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import { importPreview, unsupportedContentOf } from './unsupported-content.ts';

const CHUNK = R + '/aFChunk';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_IMPORTS = 8;

// ECMA-376 Part 1 §17.17.2.1 w:altChunk (CT_AltChunk). An r:id only names a
// relationship in its own part. An external or mistyped relationship is never followed.
function sourceOf(pkg: OoxmlPackage, node: OoxmlElement) {
  const id = node.attributes.find((a) => a.namespaceUri === R && a.localName === 'id')?.value;
  if (!id) return;
  const rel = relationshipOf(pkg, pkg.mainDocumentPart, id);
  if (!rel || rel.type !== CHUNK || rel.targetMode !== 'Internal') return;
  const target = resolveRelationship(rel);
  if (target.mode !== 'Internal' || !target.target.ok) return;
  const path = target.target.partName;
  const mime = resolveContentType(pkg.contentTypes, path);
  const bytes = pkg.partBytes.get(path);
  if (!mime.ok || !bytes || bytes.length > MAX_IMPORT_BYTES) return;
  switch (mime.contentType.toLowerCase()) {
    case DOCX:
      return bytes;
    case 'application/xhtml+xml':
      return pkg.parts.get(path);
  }
}

// Reuse the projected node on unrelated edits. A changed target or destination style table
// invalidates it. A negative result also costs only one lookup on the next layout.
const projected = new WeakMap<
  OoxmlElement,
  { source: Uint8Array | OoxmlPart; destination?: StyleCascadeTable; node: OoxmlGenericElementNode }
>();
function preview(
  pkg: OoxmlPackage,
  node: OoxmlGenericElementNode,
  styles?: StyleCascadeTable
): OoxmlGenericElementNode {
  if (!unsupportedContentOf(node)?.notice) return node; // An explicit host renderer owns this occurrence.
  const source = sourceOf(pkg, node);
  if (!source) return node;
  // w:altChunkPr (CT_AltChunkPr, §17.17.2.2), w:matchSrc (CT_OnOff, §17.17.2.3).
  // Only an explicit on value keeps the source in a style conflict.
  const pr = settingsChildNamed(node, 'altChunkPr');
  const destination = pr && settingsOnOff(pr, 'matchSrc') ? undefined : styles;
  const cached = projected.get(node);
  if (cached?.source === source && cached.destination === destination) return cached.node;
  const paragraphs = importedParagraphs(source, destination);
  const result = paragraphs ? importPreview(node, pkg.mainDocumentPart, paragraphs) : node;
  projected.set(node, { source, destination, node: result });
  return result;
}

// One presence check per immutable relationship list, never a body walk on ordinary files.
const importKinds = new WeakMap<readonly RelationshipRecord[], { chunks: boolean; xml: boolean }>();

export function documentWithImports(
  view: HeadlessDocumentView,
  styles?: StyleCascadeTable,
  screen = false,
  pkg = view.currentPackage()
): OoxmlPart {
  const original = view.part();
  if (original.name !== pkg.mainDocumentPart) return original;
  const rels = pkg.relationships.get(original.name);
  if (!rels) return original;
  let kinds = importKinds.get(rels);
  if (kinds === undefined) {
    kinds = { chunks: false, xml: false };
    for (const rel of rels) {
      if (rel.targetMode !== 'Internal') continue;
      if (rel.type === CHUNK) kinds.chunks = true;
      if (rel.type === R + '/customXml') kinds.xml = true;
      if (kinds.chunks && kinds.xml) break;
    }
    importKinds.set(rels, kinds);
  }
  const part = screen && kinds.xml ? screenInk(original, pkg, rels, view) : original;
  if (!kinds.chunks) return part;
  const root = part.root;
  const body = root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return part;
  let remaining = MAX_IMPORTS;
  let children;
  for (const [index, node] of body.children.entries()) {
    if (node.kind !== 'generic' || node.localName !== 'altChunk' || node.namespaceUri !== W)
      continue;
    if (remaining-- === 0) break;
    const projectedNode = preview(pkg, node, styles);
    if (projectedNode === node) continue;
    children ??= body.children.slice();
    children[index] = projectedNode;
  }
  if (!children) return part;
  const replacement = { ...body, children };
  return {
    ...part,
    root: {
      ...root,
      children: root.children.map((n) => (n === body ? replacement : n)),
    } as OoxmlElement,
  };
}
