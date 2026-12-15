import { isContentControlContent } from './content-control-walk.ts';
import { cachedUniqueNode, findNode } from './ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart } from './ooxml-tree.ts';
import { detectBodyTocs, type DetectedToc } from './toc-detect.ts';
import { weakRefOf, type WeakRefOf } from './weak-ref.ts';

interface TocContent {
  readonly fields: readonly DetectedToc[];
  readonly containers: readonly OoxmlElement[];
}

const byPart = new WeakMap<OoxmlPart, object>();
const recent = new WeakMap<DetectedToc, WeakRefOf<TocContent>>();

/**
 * A TOC (ECMA-376 Part 1 §17.16.5.68) inside a w:sdt (CT_SdtBlock,
 * §17.5.2.29) has all its field paragraphs in one w:sdtContent
 * (CT_SdtContentBlock, §17.5.2.34). Matching the immutable containers
 * in field order proves every w:p (CT_P, §17.3.1.22) still matches.
 * Field detection alone cannot prove this after edits to result text.
 * Bare fields and ambiguous ids keep the per-part cache.
 */
export function tocContentKey(part: OoxmlPart): object {
  const held = byPart.get(part);
  if (held) return held;
  byPart.set(part, part);
  const fields = detectBodyTocs(part);
  const first = fields[0];
  if (!first?.contentControlId) return part;
  // The range readers need this index. A later edit can move it to
  // another root before the first read of a retained revision.
  if (!findNode(part, first.containerId)) return part;
  const containers: OoxmlElement[] = [];
  for (const field of fields) {
    const node = cachedUniqueNode(part.root, field.containerId);
    if (!field.contentControlId || !node || !isContentControlContent(node)) return part;
    containers.push(node);
  }
  const last = recent.get(first)?.deref();
  if (
    last?.fields.length === fields.length &&
    fields.every((field, i) => last.fields[i] === field && last.containers[i] === containers[i])
  ) {
    byPart.set(part, last);
    return last;
  }
  const key = { fields, containers };
  byPart.set(part, key);
  recent.set(first, weakRefOf(key));
  return key;
}
