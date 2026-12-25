// A cut that joins paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) can
// leave deleted runs in place (w:del, CT_RunTrackChange, §17.13.5.14).
// Never remove history in anticipation of a rich paste. A clipboard can
// accept plain text only, or the user can paste into a different document.
import { findNode } from '../package/ooxml-edit.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';
import { completeClipboardSteps, rewriteBlocksSteps } from './clipboard-fragment-walk.ts';
import { attributeValueOf } from './tree-op-nodes.ts';

interface Source {
  readonly partName: string;
  readonly deletions: readonly WeakRef<OoxmlElement>[];
}

// Extraction and removal share one paragraph list. Record the source
// while building the full copy. The clipboard cannot supply this identity.
const copies = new WeakMap<readonly string[], Source & { readonly bytes: Uint8Array }>();
const cuts = new WeakMap<
  Uint8Array,
  Source & {
    readonly id: string;
    readonly after: WeakRef<OoxmlElement>;
  }
>();

export function noteCopiedDeletions(
  bytes: Uint8Array,
  paragraphs: readonly string[],
  partName: string,
  deletions: readonly WeakRef<OoxmlElement>[]
) {
  if (deletions.length) copies.set(paragraphs, { bytes, partName, deletions });
}

export function noteCompletedCut(paragraphs: readonly string[], id: string, after: OoxmlPackage) {
  const source = copies.get(paragraphs);
  if (!source) return;
  copies.delete(paragraphs);
  const part = after.parts.get(source.partName);
  if (!part) return;
  // Only a paste back into the unchanged story can reuse its history.
  // Undoing the cut makes this an ordinary copy, even when the original
  // deletion survived both the cut and its undo.
  cuts.set(source.bytes, {
    id,
    partName: source.partName,
    deletions: source.deletions,
    after: new WeakRef(part.root),
  });
}

export function withoutRetainedDeletions(
  blocks: readonly OoxmlNode[],
  target: OoxmlPackage,
  bytes: Uint8Array,
  cutId: string
): readonly OoxmlNode[] {
  const source = cuts.get(bytes);
  if (source?.id !== cutId) return blocks;
  const current = target.parts.get(source.partName);
  if (!current || current.root !== source.after.deref()) return blocks;

  // Match occurrences in document order. A revision ID can cover several
  // runs. Omit a run only if the original node survived the cut.
  let index = 0;
  const filtered = completeClipboardSteps(
    rewriteBlocksSteps(blocks, (node) => {
      if (node.kind !== 'revisionDelete') return node;
      const original = source.deletions[index++]?.deref();
      if (!original || attributeValueOf(node, 'id') !== attributeValueOf(original, 'id'))
        return node;
      return findNode(current, original.id) === original ? null : node;
    })
  );
  // A structural rewrite changed the sequence. Keep the full copy.
  return index === source.deletions.length ? filtered : blocks;
}
