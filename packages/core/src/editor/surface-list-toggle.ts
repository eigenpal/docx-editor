// The writes a bullet or numbering toggle makes over the paragraphs it touches.
//
// Turning a list off drops each paragraph's numbering and its List Paragraph style. Turning
// one on picks the list (`switchedListNumIds`), then writes either the List Paragraph style and
// `w:numPr`, or, for a level linked to a paragraph style, that style alone (`linkedStyleOps`).
// A paragraph that continues a nearby list (`nearbyListMarker`) takes the level `joinedLevel`
// gives it. A paragraph that goes on a plain list keeps where its first line starts
// (`leadingIndentOnList`).

import type { ParagraphIndent, StyleCascadeTable } from '@docx-editor.dev/core/layout';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import { styleNumberingOf } from './list-level-geometry.ts';
import { joinedLevel, linksStyles } from './surface-list-join.ts';
import {
  linkedStyleOps,
  mixedListSelection,
  nearbyListMarker,
  switchedListNumIds,
  type ListKind,
  type ListSwitchDeps,
} from './surface-list-switch.ts';
import type { RangeFormat } from './surface-format-batch.ts';
import type { LeadingIndent, ListStyleWrites } from './surface-list-style.ts';

export interface ListToggleDeps {
  readonly listSwitch: ListSwitchDeps;
  readonly listStyle: ListStyleWrites;
  /** The write that takes a paragraph out of its list. */
  leaveOp(paragraphId: string): TreeDocOp;
  /** The paragraph's own list level, or null when it is no list item. */
  levelOf(paragraphId: string): number | null;
  kindOf(paragraphId: string): ListKind | null;
  styleCascade(): StyleCascadeTable | undefined;
  /** The paragraph's effective indent, in points, or null when it is not laid out. */
  indentOf(paragraphId: string): ParagraphIndent | null;
  /** Whether the paragraph runs right to left (`w:bidi`), so its leading side is the right. */
  rtlOf(paragraphId: string): boolean;
  /** `w:defaultTabStop` in points. */
  defaultTabStopPt(): number;
}

/**
 * Where a paragraph that is no list item puts its own leading indent when it goes on level
 * `level` of `numId`: {@link LeadingIndent}.
 *
 * The paragraph's own `w:ind` (§17.3.1.12) outranks the level's `w:pPr` (§17.9.22), so a
 * paragraph that kept it would draw its marker and text away from the list's other items.
 * The marker goes where the paragraph's first line started, and the text one level offset
 * after it. A first line at the margin, or one already where the level puts its marker,
 * takes the level indent unchanged. A paragraph that states neither side, or is not laid
 * out, keeps its indent.
 */
function leadingIndentOnList(
  deps: ListToggleDeps,
  paragraphId: string,
  numId: string | undefined,
  level: number
): LeadingIndent {
  const sides = deps.listSwitch.directIndentSides(paragraphId);
  if (!sides.left && !sides.offset) return undefined;
  const geometry = numId === undefined ? undefined : deps.listSwitch.listGeometryOf(numId)[level];
  // Without the paragraph's laid-out indent there is no first line to keep: leave it as it is.
  const indent = deps.indentOf(paragraphId);
  if (!indent) return undefined;
  if (!geometry) return null;
  // Layout reports physical sides; a right-to-left paragraph leads from the right.
  const leading = deps.rtlOf(paragraphId) ? indent.right : indent.left;
  const firstLine = Math.round((leading + indent.firstLine - indent.hanging) * 20);
  if (firstLine === 0) return null;
  const offset = geometry.hanging !== undefined ? -geometry.hanging : (geometry.firstLine ?? 0);
  const left = firstLine - offset;
  return left === geometry.left ? null : left;
}

// A complete body never continues an adjacent list. Decide on the
// w:num (CT_Num, §17.9.15) once, before building the w:numId and
// w:ilvl references (CT_DecimalNumber, §§17.9.18, 17.9.3) in slices.
// Otherwise the counter would restart at every slice boundary.
type ListTarget = 'off' | { stock: string } | { ids: Map<string, string> };

function listTarget(
  deps: ListToggleDeps,
  touched: readonly string[],
  kind: ListKind
): ListTarget | null {
  if (touched.every((id) => deps.kindOf(id) === kind)) return 'off';
  const reads = deps.listSwitch;
  const mixed = mixedListSelection(reads, touched);
  if (mixed || !touched.some((id) => reads.markerOf(id))) {
    const stock = reads.ensureListDefinition(kind);
    return stock === null ? null : { stock };
  }
  const ids = switchedListNumIds(reads, touched, kind, undefined, null, null);
  return ids ? { ids } : null;
}

export function toggleListOverTarget(
  deps: ListToggleDeps,
  touched: readonly string[],
  kind: ListKind,
  commit: (ops: readonly TreeDocOp[]) => boolean,
  stage?: (plan: RangeFormat) => boolean,
  prior?: ListKind | null
): boolean {
  let target: ListTarget | null | undefined;
  const build = (start: number, end: number) => {
    // An earlier toggle already decided the kind for this entire
    // selection. Offscreen markers may still show the preceding list.
    if (target === undefined) {
      if (prior === kind) target = 'off';
      else if (prior === null) {
        const stock = deps.listSwitch.ensureListDefinition(kind);
        target = stock === null ? null : { stock };
      } else target = listTarget(deps, touched, kind);
    }
    return target ? (listToggleOps(deps, touched.slice(start, end), kind, target) ?? []) : [];
  };
  if (
    stage?.({
      ids: touched,
      ops: build,
      commit,
      numbering: true,
      listResult: () => (target === 'off' ? null : kind),
    })
  )
    return true;
  if (target === null) return false;
  const ops = listToggleOps(deps, touched, kind, target);
  return ops !== null && commit(ops);
}

/** The ops that toggle `kind` over `touched`, or null when no list can be found or made. */
export function listToggleOps(
  deps: ListToggleDeps,
  touched: readonly string[],
  kind: ListKind,
  target?: ListTarget
): TreeDocOp[] | null {
  // The toggle turns OFF only when the whole selection is already that list; a mixed
  // selection becomes one list rather than clearing half of it. Turning a list off removes
  // `w:numPr` (§17.3.1.19) and takes the paragraph out of List Paragraph (`w:pStyle`,
  // §17.3.1.27), which the list gesture put it in. That style states the list's `w:ind`
  // (§17.3.1.12), so keeping it would leave the text indented with no marker. This is the same
  // exit as Enter on an empty item. The style write goes first: it restates the paragraph's own
  // properties, `w:numPr` included, so the numbering op must run after it.
  if (
    target === 'off' ||
    (!target && touched.every((paragraphId) => deps.kindOf(paragraphId) === kind))
  ) {
    return touched.flatMap((paragraphId) => {
      const cleared = deps.listStyle.clearOp(paragraphId);
      return cleared ? [cleared, deps.leaveOp(paragraphId)] : [deps.leaveOp(paragraphId)];
    });
  }
  // The list item whose list the paragraphs that are no list item yet continue.
  const above = target ? null : nearbyListMarker(deps.listSwitch, touched, kind);
  const reads = { ...deps, listLevelStyleOf: deps.listSwitch.listLevelStyleOf };
  const levels = new Map<string, number>();
  const joinLevel = (paragraphId: string): number => {
    let level = levels.get(paragraphId);
    if (level === undefined) {
      level = above ? joinedLevel(reads, paragraphId, above) : 0;
      levels.set(paragraphId, level);
    }
    return level;
  };
  const mixed = target ? null : mixedListSelection(deps.listSwitch, touched);
  const numIds = target
    ? new Map(touched.map((id) => [id, 'stock' in target ? target.stock : target.ids.get(id)!]))
    : switchedListNumIds(deps.listSwitch, touched, kind, joinLevel, mixed, above);
  if (numIds === null) return null;
  const joined = new Map<string, number>();
  if (above) {
    for (const paragraphId of touched) {
      if (deps.levelOf(paragraphId) !== null || numIds.get(paragraphId) !== above.numId) continue;
      // Another path can pick the same list; a level that draws another kind does not join.
      const level = joinLevel(paragraphId);
      if (deps.listSwitch.listLevelKindOf(above.numId, level) !== kind) continue;
      joined.set(paragraphId, level);
    }
  }
  // A mix that starts with a plain paragraph and joins the list above takes its items along,
  // to that paragraph's level. The level change drops their own indent, as Tab does.
  const lead = joined.get(touched[0] ?? '');
  const moved = new Map<string, number>();
  if (lead !== undefined && mixed === 'plain-first') {
    for (const paragraphId of touched) {
      // A heading of a heading numbering keeps its style and level whatever the selection does.
      const marker = deps.listSwitch.markerOf(paragraphId);
      if (!marker || deps.listSwitch.headingLevel(marker.numId, marker.level)) continue;
      if (marker.level !== lead) moved.set(paragraphId, lead);
    }
  }
  const levelOf = (paragraphId: string) => joined.get(paragraphId) ?? deps.levelOf(paragraphId);
  // A level linked to a style moves an item by its style, so that write takes the new level.
  const linked = linkedStyleOps(numIds, {
    listLevelStyleOf: deps.listSwitch.listLevelStyleOf,
    listAbstractOf: deps.listSwitch.listAbstractOf,
    levelOf: (paragraphId) => moved.get(paragraphId) ?? levelOf(paragraphId),
    styleNumberingOf: (styleId) => styleNumberingOf(deps.styleCascade(), styleId),
    // A joined paragraph loses its whole indent; a moved item, as a level change, keeps its end.
    linkedStyleOp: (paragraphId, styleId) =>
      deps.listStyle.linkedStyleOp(
        paragraphId,
        styleId,
        joined.has(paragraphId) ? 'all' : moved.has(paragraphId) ? 'level' : false
      ),
  });
  const ops: TreeDocOp[] = [
    ...deps.listStyle.applyOps(
      touched.filter((paragraphId) => !linked.has(paragraphId)),
      // A list whose levels link styles took the level from the indent, so the indent goes.
      (paragraphId) =>
        joined.has(paragraphId) && linksStyles(deps.listSwitch, above!.numId)
          ? null
          : deps.levelOf(paragraphId) === null
            ? leadingIndentOnList(
                deps,
                paragraphId,
                numIds.get(paragraphId),
                levelOf(paragraphId) ?? 0
              )
            : undefined
    ),
    ...linked.values(),
  ];
  for (const paragraphId of touched) {
    if (linked.has(paragraphId)) continue;
    // `w:numPr` carries the level AND the definition, and the op mints a fresh one, so a call
    // that names no level silently resets `w:ilvl` to 0. A bullet converts to a number IN
    // PLACE: pressing Numbered on a level-2 item leaves it at level 2.
    const level = levelOf(paragraphId);
    ops.push({
      op: 'setListNumbering',
      paragraphId,
      numId: numIds.get(paragraphId) ?? null,
      ...(level !== null ? { level } : {}),
    });
    const to = moved.get(paragraphId);
    if (to !== undefined) ops.push({ op: 'setListLevel', paragraphId, level: to });
  }
  return ops;
}
