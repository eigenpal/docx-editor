/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import type { DocumentRegistry } from './registry.ts';
import {
  namespaceIdOf,
  parseAttributeMapKey,
  readNodeShell,
  unpackAttributeValue,
} from './schema.ts';
import { itemsIn } from './yjs-items.ts';

const W = namespaceIdOf(WML_NAMESPACE_URI);

function isProofFlag(registry: DocumentRegistry, name: string) {
  if (!name.endsWith('grammar') && !name.endsWith('spelling')) return false;
  const key = parseAttributeMapKey(name);
  if (
    !key ||
    key.namespaceId !== W ||
    (key.localName !== 'grammar' && key.localName !== 'spelling')
  )
    return false;
  const node = registry.schema.nodes.get(key.logicalId);
  const shell = node && readNodeShell(node);
  return shell?.namespaceId === W && shell.localName === 'proofState';
}

/** The nodes and proofing flags a step wrote. Read the history item once. */
export function stepWrites(registry: DocumentRegistry, step: object | undefined) {
  const created = new Set<string>();
  let proof: Map<string, string> | undefined;
  const { nodes, attributes } = registry.schema;
  for (const { item } of itemsIn(
    registry.doc,
    (step as { insertions?: unknown } | undefined)?.insertions
  )) {
    const name = item.parentSub;
    if (name === null) continue;
    if (item.parent === nodes) created.add(name);
    if (item.parent === attributes && isProofFlag(registry, name)) {
      const packed = item.content.getContent()[0];
      if (typeof packed === 'string' && unpackAttributeValue(packed).value === 'dirty') {
        (proof ??= new Map()).set(name, packed);
      }
    }
  }
  return { created, proof };
}

// A second author can type while w:proofState (CT_Proof, ECMA-376 Part 1
// §17.15.1.65) is already dirty. An undo of the first edit must not certify
// the second author's words. Keep the check pending until a checker runs.
export function keepProofStateDirty(
  registry: DocumentRegistry,
  proof: ReadonlyMap<string, string>
) {
  const { attributes } = registry.schema;
  for (const [name, dirty] of proof) {
    const current = attributes.get(name);
    if (
      typeof current === 'string' &&
      unpackAttributeValue(current).value === 'clean' &&
      isProofFlag(registry, name)
    ) {
      attributes.set(name, dirty);
    }
  }
}
