// Restart a list: a new `w:num` instance over the definition an existing list uses, with a
// `w:lvlOverride`/`w:startOverride` per level (ECMA-376 §17.9.8, §17.9.26).

import { createNodeIdAllocator, insertChildren } from './ooxml-edit.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { withPart, type OoxmlPackage } from './ooxml-package.ts';
import {
  attribute,
  authoredElements,
  childrenNamed,
  CT_NUMBERING_SEQUENCE,
  LEVEL_COUNT,
  nextFreeId,
  NUMBERING_PART,
  sequenceInsertIndex,
  withFreshIds,
  type EnsuredListDefinition,
} from './numbering-part.ts';

/** The largest start value a restarted list takes, as the layout index bounds `w:start`. */
export const MAX_LIST_START = 9999;

/**
 * `level` stating `start` as its `w:start` (§17.9.25), or `level` itself when `start` is
 * undefined. A level without one gets one as its first child, the first place in CT_Lvl.
 */
function withLevelStart(level: OoxmlElement, start: number | undefined): OoxmlElement {
  if (start === undefined) return level;
  if (childrenNamed(level, 'start').length === 0) {
    const authored = authoredElements(`<w:lvl w:ilvl="0"><w:start w:val="${start}"/></w:lvl>`, [
      { localName: 'lvl' },
    ]);
    const stated = authored?.[0]?.children[0];
    return stated ? ({ ...level, children: [stated, ...level.children] } as OoxmlElement) : level;
  }
  return {
    ...level,
    children: level.children.map((child) =>
      child.kind !== 'textValue' && child.localName === 'start'
        ? {
            ...child,
            attributes: child.attributes.map((item) =>
              item.localName === 'val' ? { ...item, value: String(start) } : item
            ),
          }
        : child
    ),
  } as OoxmlElement;
}

/** A level's `w:start`, or null when it states none (§17.9.25). */
function levelStart(level: OoxmlElement): number | null {
  const start = childrenNamed(level, 'start')[0];
  const raw = (start && attribute(start, 'val')) ?? '';
  return /^\d{1,9}$/.test(raw) ? Math.min(Number(raw), MAX_LIST_START) : null;
}

/**
 * The definition whose levels a list instance counts by: the `w:abstractNum` itself, or, for a
 * delegating one (`w:numStyleLink`, §17.9.21), the definition that names the same numbering
 * style in its `w:styleLink` (§17.9.27). Null when the chain does not resolve.
 */
function countingDefinition(root: OoxmlElement, abstract: OoxmlElement): OoxmlElement | null {
  const link = childrenNamed(abstract, 'numStyleLink')[0];
  if (!link) return abstract;
  const styleId = attribute(link, 'val');
  if (!styleId) return null;
  return (
    childrenNamed(root, 'abstractNum').find((candidate) =>
      childrenNamed(candidate, 'styleLink').some((node) => attribute(node, 'val') === styleId)
    ) ?? null
  );
}

/**
 * Add a `w:num` instance over the definition that `numId` uses, which restarts the list and
 * returns its id, or null.
 *
 * Every `w:num` over one `w:abstractNum` counts on one shared counter, so the new instance
 * states a `w:lvlOverride` with a `w:startOverride` (§17.9.8, §17.9.26) for each level of the
 * definition. Level `level` starts at `startAt`, and every other level at its own `w:start`.
 * Paragraphs moved to the new instance then count from those values. The new instance keeps
 * the level formatting the old instance overrides (`w:lvl` in its `w:lvlOverride`), so the
 * markers keep their format. A delegating definition (`w:numStyleLink`, §17.9.21) counts by
 * the definition its numbering style names.
 *
 * With `onlyLevel`, only level `level` states a `w:startOverride`. The other levels count on
 * from the shared definition, so the instance continues the list and skips to `startAt`.
 */
export function ensureRestartedListInstance(
  pkg: OoxmlPackage,
  numId: string,
  level: number,
  startAt: number,
  onlyLevel = false
): EnsuredListDefinition | null {
  if (!Number.isInteger(level) || level < 0 || level >= LEVEL_COUNT) return null;
  if (!Number.isInteger(startAt) || startAt < 0 || startAt > MAX_LIST_START) return null;
  if (numId.length === 0 || numId.length > 64) return null;
  const numbering = pkg.parts.get(NUMBERING_PART);
  if (!numbering) return null;
  const root = numbering.root;
  const nums = childrenNamed(root, 'num');
  const num = nums.find((node) => attribute(node, 'numId') === numId);
  const abstractRef = num ? childrenNamed(num, 'abstractNumId')[0] : undefined;
  const abstractId = abstractRef ? attribute(abstractRef, 'val') : undefined;
  if (!num || !abstractId || !/^\d{1,9}$/.test(abstractId)) return null;
  const abstract = childrenNamed(root, 'abstractNum').find(
    (node) => attribute(node, 'abstractNumId') === abstractId
  );
  const definition = abstract ? countingDefinition(root, abstract) : null;
  if (!definition) return null;
  // The old instance's level formatting, by level: a restart keeps the markers it draws.
  const formats = new Map<number, OoxmlElement>();
  for (const override of childrenNamed(num, 'lvlOverride')) {
    const ilvl = attribute(override, 'ilvl') ?? '';
    const format = childrenNamed(override, 'lvl')[0];
    if (/^[0-8]$/.test(ilvl) && format && !formats.has(Number(ilvl))) {
      formats.set(Number(ilvl), format);
    }
  }
  const starts = new Map<number, number>();
  for (const node of childrenNamed(definition, 'lvl')) {
    const ilvl = attribute(node, 'ilvl') ?? '0';
    if (/^[0-8]$/.test(ilvl) && !starts.has(Number(ilvl))) {
      starts.set(Number(ilvl), levelStart(node) ?? 1);
    }
  }
  // An overriding level's own `w:start` outranks the definition's.
  for (const [ilvl, format] of formats) {
    starts.set(ilvl, levelStart(format) ?? starts.get(ilvl) ?? 1);
  }
  starts.set(level, startAt);
  // A level that only keeps its formatting states no `w:startOverride` (§17.9.26).
  const stated = onlyLevel ? new Set([level, ...formats.keys()]) : new Set(starts.keys());
  const overrides = [...stated]
    .sort((left, right) => left - right)
    .map((ilvl) =>
      onlyLevel && ilvl !== level
        ? `<w:lvlOverride w:ilvl="${ilvl}"/>`
        : `<w:lvlOverride w:ilvl="${ilvl}"><w:startOverride w:val="${starts.get(ilvl) ?? 1}"/></w:lvlOverride>`
    )
    .join('');
  const chosen = String(nextFreeId(nums, 'numId'));
  const authored = authoredElements(
    `<w:num w:numId="${chosen}"><w:abstractNumId w:val="${abstractId}"/>${overrides}</w:num>`,
    [{ localName: 'num', attribute: { localName: 'numId', value: chosen } }]
  );
  if (!authored?.[0]) return null;
  const nextId = createNodeIdAllocator(numbering);
  // `w:lvl` follows `w:startOverride` in CT_NumLvl (§17.9.8), so the copy goes last.
  const grafted = {
    ...authored[0],
    children: authored[0].children.map((child) => {
      if (child.kind === 'textValue' || child.localName !== 'lvlOverride') return child;
      const ilvl = Number(attribute(child, 'ilvl'));
      const format = formats.get(ilvl);
      if (!format) return child;
      // A replacement level's own `w:start` outranks the `w:startOverride` beside it, so the
      // copy states the same start: otherwise the copied value would hide `startAt`.
      const stated =
        childrenNamed(child as OoxmlElement, 'startOverride').length > 0
          ? starts.get(ilvl)
          : undefined;
      return { ...child, children: [...child.children, withLevelStart(format, stated)] };
    }),
  } as OoxmlNode;
  const inserted = insertChildren(
    numbering,
    root.id,
    sequenceInsertIndex(root.children, CT_NUMBERING_SEQUENCE, 'num'),
    [withFreshIds(grafted, nextId)]
  );
  if (!inserted.ok) return null;
  return { pkg: withPart(pkg, inserted.part), numId: chosen };
}
