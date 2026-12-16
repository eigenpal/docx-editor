/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Projection of `.rels` parts from the replicated relationship map.
//
// The map is the source of truth: `putRelationship` writes a record and never splices a
// `Relationship` child, so the node tree cannot answer what a `.rels` part contains. These
// helpers rebuild that tree from the records, reusing every child element whose record still
// says the same thing, because the part object's identity is a cache key downstream.

import { attributeValue, withRelsChildren } from './materialize-freeze.ts';
import {
  relsPartNameFor,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { elementFrom } from './node-shapes.ts';
import { asLogicalId, idOf, type LogicalId } from './identity.ts';
import { rejectDangerousKey, rejectPartName } from './limits.ts';
import type { EncodedRelationship } from './schema.ts';

const PACKAGE_RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/package/2006/relationships';
const RELATIONSHIPS_CONTENT_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';

const RELS_PART_NAME_RE = /^(.*)\/_rels\/([^/]*)\.rels$/;

export function isRelsPartName(name: string): boolean {
  return RELS_PART_NAME_RE.test(name);
}

export function relsOwnerOf(relsName: string): string | null {
  const match = RELS_PART_NAME_RE.exec(relsName);
  if (!match) return null;
  return match[2] === '' ? '/' : `${match[1]}/${match[2]}`;
}

function freezeRelationshipAttribute(localName: string, value: string): OoxmlAttribute {
  return Object.freeze({
    kind: 'genericExtension',
    namespaceUri: '',
    localName,
    value,
  });
}

/**
 * Build one Relationship element the way `readOoxmlPackage` models a `.rels` child.
 *
 * The relationship map is the source of truth. This tree is a projection for save.
 */
function freezeRelationshipElement(
  logicalId: LogicalId,
  record: EncodedRelationship
): OoxmlElement {
  const attributes: OoxmlAttribute[] = [
    freezeRelationshipAttribute('Id', record.id),
    freezeRelationshipAttribute('Type', record.type),
    freezeRelationshipAttribute('Target', record.rawTarget),
  ];
  if (record.targetMode === 'External') {
    attributes.push(freezeRelationshipAttribute('TargetMode', 'External'));
  }
  return Object.freeze(
    elementFrom({
      id: logicalId,
      kind: 'generic',
      namespaceUri: PACKAGE_RELATIONSHIPS_NAMESPACE,
      localName: 'Relationship',
      namespaceBindings: Object.freeze([]),
      attributes: Object.freeze(attributes),
      children: Object.freeze([]),
    })
  );
}

function relationshipMatchesRecord(node: OoxmlNode, record: EncodedRelationship): boolean {
  if (node.kind === 'textValue') return false;
  if (node.namespaceUri !== PACKAGE_RELATIONSHIPS_NAMESPACE) return false;
  if (node.localName !== 'Relationship') return false;
  if (attributeValue(node, 'Id') !== record.id) return false;
  if (attributeValue(node, 'Type') !== record.type) return false;
  if (attributeValue(node, 'Target') !== record.rawTarget) return false;
  const mode = attributeValue(node, 'TargetMode');
  return record.targetMode === 'External' ? mode === 'External' : mode === undefined;
}

export function childrenMatchRecords(
  root: OoxmlElement,
  records: readonly EncodedRelationship[]
): boolean {
  if (root.children.length !== records.length) return false;
  return root.children.every((child, index) => relationshipMatchesRecord(child, records[index]!));
}

export function relsShellMatches(left: OoxmlElement, right: OoxmlElement): boolean {
  if (left.id !== right.id || left.kind !== right.kind) return false;
  if (left.namespaceUri !== right.namespaceUri || left.localName !== right.localName) return false;
  if (left.prefix !== right.prefix) return false;
  if (left.attributes.length !== right.attributes.length) return false;
  for (let index = 0; index < left.attributes.length; index += 1) {
    const a = left.attributes[index]!;
    const b = right.attributes[index]!;
    if (
      a.namespaceUri !== b.namespaceUri ||
      a.localName !== b.localName ||
      a.value !== b.value ||
      a.prefix !== b.prefix
    ) {
      return false;
    }
  }
  if (left.namespaceBindings.length !== right.namespaceBindings.length) return false;
  return left.namespaceBindings.every((binding, index) => {
    const other = right.namespaceBindings[index]!;
    return binding.prefix === other.prefix && binding.namespaceUri === other.namespaceUri;
  });
}

export function relationshipChildrenOf(
  previous: readonly OoxmlNode[],
  records: readonly EncodedRelationship[],
  relsName: string
): readonly OoxmlNode[] {
  const next: OoxmlNode[] = [];
  for (const record of records) {
    if (rejectDangerousKey(record.id)) continue;
    const existing = previous.find(
      (child) => child.kind !== 'textValue' && attributeValue(child, 'Id') === record.id
    );
    if (existing && relationshipMatchesRecord(existing, record)) {
      next.push(existing);
      continue;
    }
    const logicalId =
      existing && existing.kind !== 'textValue'
        ? idOf(existing)
        : asLogicalId(`${relsName}#rel-${record.id}`);
    if (rejectDangerousKey(logicalId)) continue;
    next.push(freezeRelationshipElement(logicalId, record));
  }
  return next;
}

function emptyRelationshipsRoot(relsName: string): OoxmlElement {
  return Object.freeze(
    elementFrom({
      id: `${relsName}#root`,
      kind: 'generic',
      namespaceUri: PACKAGE_RELATIONSHIPS_NAMESPACE,
      localName: 'Relationships',
      namespaceBindings: Object.freeze([
        Object.freeze({ prefix: '', namespaceUri: PACKAGE_RELATIONSHIPS_NAMESPACE }),
      ]),
      attributes: Object.freeze([]),
      children: Object.freeze([]),
    })
  );
}

export function emptyRelsPart(relsName: string): OoxmlPart {
  return Object.freeze({
    id: relsName,
    name: relsName,
    contentType: RELATIONSHIPS_CONTENT_TYPE,
    root: emptyRelationshipsRoot(relsName),
  });
}

export function relationshipsByOwner(
  records: readonly EncodedRelationship[]
): Map<string, EncodedRelationship[]> {
  const byOwner = new Map<string, EncodedRelationship[]>();
  for (const record of records) {
    if (rejectDangerousKey(record.id)) continue;
    if (record.ownerPart !== '/' && rejectPartName(record.ownerPart)) continue;
    const list = byOwner.get(record.ownerPart) ?? [];
    list.push(record);
    byOwner.set(record.ownerPart, list);
  }
  return byOwner;
}

/**
 * Project each `.rels` part of one pass from the relationship records, by owner part.
 *
 * The map is the replicated source of truth. The node tree is not, because
 * `putRelationship` does not splice a Relationship child. `relsProjection` keeps the last
 * projection of each part, and `partCache` the parts this pass built.
 */
export function projectRelsParts(
  parts: Map<string, OoxmlPart>,
  byOwner: ReadonlyMap<string, readonly EncodedRelationship[]>,
  relsProjection: Map<string, OoxmlPart>,
  partCache: Map<string, OoxmlPart>
): void {
  const projected = new Set<string>();
  for (const [owner, records] of byOwner) {
    const relsName = relsPartNameFor(owner);
    if (relsName !== '/_rels/.rels' && rejectPartName(relsName)) continue;
    projected.add(relsName);
    const next = projectOneRelsPart(relsName, parts.get(relsName), records, relsProjection);
    if (!next) continue;
    parts.set(relsName, next);
    partCache.set(relsName, next);
  }
  for (const [name, part] of parts) {
    if (projected.has(name) || !isRelsPartName(name)) continue;
    const owner = relsOwnerOf(name);
    if (owner === null) continue;
    const next = projectOneRelsPart(name, part, byOwner.get(owner) ?? [], relsProjection);
    if (!next || next === part) continue;
    parts.set(name, next);
    partCache.set(name, next);
  }
}

function projectOneRelsPart(
  relsName: string,
  existing: OoxmlPart | undefined,
  records: readonly EncodedRelationship[],
  relsProjection: Map<string, OoxmlPart>
): OoxmlPart | null {
  if (!existing && records.length === 0) {
    relsProjection.delete(relsName);
    return null;
  }
  const cached = relsProjection.get(relsName);
  const shellOk = !!cached && (!existing || relsShellMatches(cached.root, existing.root));
  const base = shellOk && cached ? cached : (existing ?? emptyRelsPart(relsName));
  if (childrenMatchRecords(base.root, records)) {
    relsProjection.set(relsName, base);
    return base;
  }
  const previous = base.root.children;
  const next = withRelsChildren(base, relationshipChildrenOf(previous, records, relsName));
  relsProjection.set(relsName, next);
  return next;
}
