/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import * as Y from 'yjs';
import { holderItem } from './yjs-items.ts';
import { parseBindingMapKey, readNodeShell, type PackageSchema } from './schema.ts';

const PART = '/word/numbering.xml';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NUMBERING = `${RELATIONSHIPS}/numbering`;
const HYPERLINK = `${RELATIONSHIPS}/hyperlink`;

/**
 * Package records that content from several authors shares, so an undo keeps them.
 *
 * Numbering definitions from concurrent authors share one package part. Undo removes the
 * author's definitions and paragraph references, but retains the package directory entry,
 * content type, and relationship. A peer can still need that infrastructure.
 * Retaining an empty numbering part also makes redo independent of relationship winner order.
 *
 * Links to one address share one relationship (`r:id` of `w:hyperlink`, CT_Hyperlink,
 * ECMA-376 Part 1, 17.16.22). Undo removes the author's link. A peer's link can name the
 * relationship at the same moment, and an unused one is harmless (`hyperlink-part.ts` in core).
 */
export function retainsPackageInfrastructure(schema: PackageSchema, item: Y.Item): boolean {
  const parent = item.parent;
  if (parent === schema.bindings && item.parentSub) {
    const key = parseBindingMapKey(item.parentSub);
    const node = key && schema.nodes.get(key.logicalId);
    if (node) {
      const shell = readNodeShell(node);
      if (
        shell.localName === 'numbering' &&
        schema.namespaces.get(shell.namespaceId) ===
          'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
      )
        return true;
    }
  }
  if (parent === schema.overrides && item.parentSub === PART) return true;
  if (parent === schema.parts && item.parentSub === PART) return true;
  const holder = holderItem(parent);
  if (holder?.parent === schema.parts && holder.parentSub === PART) return true;
  // Relationships use a holder map, then a record map. Preserve only the shared records.
  const shared = (value: unknown): boolean => {
    const type = value instanceof Y.Map ? value.get('type') : undefined;
    return type === NUMBERING || type === HYPERLINK;
  };
  const hasShared = (value: unknown): boolean =>
    value instanceof Y.Map && [...value.values()].some(shared);
  if (parent === schema.relationships) return item.content.getContent().some(hasShared);
  if (holder?.parent === schema.relationships) return item.content.getContent().some(shared);
  const owner = holderItem(holder?.parent);
  return owner?.parent === schema.relationships && shared(parent);
}
