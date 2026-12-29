import { WML_NAMESPACE_URI, type OoxmlNode } from '../store/package/ooxml-tree.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import { paragraphMergeGroupOf } from './story-roots.ts';
import { styleSeparatorMembersOf } from './style-separator-group.ts';
import { ordinaryTableParagraph } from './table-ordinary-paragraph.ts';
import { measuringFlowDeps } from './table-probe-deps.ts';
import {
  layoutRowFragment,
  measureRowHeight,
  type TableFlowDeps,
} from './semantic-table-layout.ts';
import type { SemanticTableRow } from './semantic-table.ts';
import {
  placementFromPrevious,
  rememberRowPlacement,
  previousRowRecord,
  type PreviousRow,
} from './table-row-placement-reuse.ts';
import { withLines } from './table-row-geometry-reuse.ts';
import { noteRowFactRead, rowFacts } from './table-row-facts.ts';
import { bordersCollapse } from './table-cell-spacing.ts';

type Placement = ReturnType<typeof layoutRowFragment>;

// Resolved rows are immutable and survive text edits in other rows. The answer is kept in the
// record a row's side-rule copies share (`table-row-facts.ts`).

function sameProbeValue(a: TableFlowDeps, b: TableFlowDeps, key: keyof TableFlowDeps): boolean {
  if (key === 'pageExclusionZones') return true;
  if (key === 'rowAtPageStart') return !!a[key] === !!b[key];
  return a[key] === b[key];
}

/** Compare the union of own keys without allocating arrays and a set for every row. */
function sameProbeDeps(a: TableFlowDeps, b: TableFlowDeps): boolean {
  if (a === b) return true;
  for (const key in a)
    if (Object.hasOwn(a, key) && !sameProbeValue(a, b, key as keyof TableFlowDeps)) return false;
  for (const key in b)
    if (
      Object.hasOwn(b, key) &&
      !Object.hasOwn(a, key) &&
      !sameProbeValue(a, b, key as keyof TableFlowDeps)
    )
      return false;
  return true;
}

// A horizontal w:tr (CT_Row, ECMA-376 Part 1, 17.4.78) can use its probe
// once, at the same origin. Form fields project their result inside the run:
// w:fldChar (CT_FldChar, §17.16.18), w:ffData (CT_FFData, §17.16.17) and
// w:instrText (CT_Text, §17.16.23). They need no anchor publication. Keep
// their actual text, offsets and properties. Never carry the probe across edits.
export function inlineCellParagraph(block: OoxmlNode): boolean {
  if (block.kind !== 'paragraph' || paragraphMergeGroupOf(block) || styleSeparatorMembersOf(block))
    return false;
  return inlineCellContent(block.children, 'plain');
}

/**
 * `inlineCellParagraph`, and also tracked run content: w:ins (CT_RunTrackChange,
 * §17.13.5.18) and w:del (CT_RunTrackChange, §17.13.5.14) that hold only text runs,
 * with w:delText (CT_Text, §17.3.3.7) inside w:del. Each wrapper only marks its runs,
 * so the row places as it measures. Its probe is position-exact and keeps no anchors.
 */
function inlineTrackedCellParagraph(block: OoxmlNode): boolean {
  if (block.kind !== 'paragraph' || paragraphMergeGroupOf(block) || styleSeparatorMembersOf(block))
    return false;
  return inlineCellContent(block.children, 'paragraph');
}

/** `plain`: no wrappers. `paragraph`: wrappers allowed. `inserted`/`deleted`: inside one. */
type InlineScope = 'plain' | 'paragraph' | 'inserted' | 'deleted';

function inlineCellContent(children: readonly OoxmlNode[], scope: InlineScope): boolean {
  const tracked = scope === 'inserted' || scope === 'deleted';
  for (const child of children) {
    if (scope === 'paragraph' && child.kind === 'revisionInsert') {
      if (!inlineCellContent(child.children, 'inserted')) return false;
      continue;
    }
    if (scope === 'paragraph' && child.kind === 'revisionDelete') {
      if (!inlineCellContent(child.children, 'deleted')) return false;
      continue;
    }
    if (
      (!tracked &&
        (child.kind === 'paragraphProperties' ||
          child.kind === 'bookmarkStart' ||
          child.kind === 'bookmarkEnd')) ||
      // w:proofErr (CT_ProofErr, §17.13.8.1) marks a boundary without a drawing.
      (child.kind === 'generic' &&
        child.namespaceUri === WML_NAMESPACE_URI &&
        child.localName === 'proofErr' &&
        !child.children.length)
    )
      continue;
    if (child.kind !== 'run') return false;
    for (const node of child.children) {
      switch (node.kind) {
        case 'runProperties':
        case 'tab':
        case 'hardBreak':
          continue;
        case 'text':
          if (scope === 'deleted') return false;
          continue;
        case 'deletedText':
          if (scope !== 'deleted') return false;
          continue;
        case 'fldChar':
          if (tracked) return false;
          continue;
        case 'instrText': {
          const text = node.children[0]?.value;
          if (
            tracked ||
            node.children.length !== 1 ||
            !text ||
            text.length > 64 ||
            !/^\s*FORM(?:TEXT|CHECKBOX|DROPDOWN)\s*$/i.test(text)
          )
            return false;
          continue;
        }
        case 'generic':
          if (
            node.namespaceUri === WML_NAMESPACE_URI &&
            !node.children.length &&
            // w:softHyphen (CT_Empty, §17.3.3.29) stays in its measured line.
            (node.localName === 'lastRenderedPageBreak' ||
              node.localName === 'noBreakHyphen' ||
              node.localName === 'softHyphen')
          )
            continue;
          return false;
        default:
          return false;
      }
    }
  }
  return true;
}

const singlePass = new WeakMap<ReturnType<typeof rowFacts>, boolean>();

function singlePassRow(row: SemanticTableRow): boolean {
  const facts = rowFacts(row);
  const known = singlePass.get(facts);
  if (known !== undefined) return known;
  const eligible =
    !row.isHeader &&
    row.cells.every(
      (cell) =>
        !cell.vMergeContinue &&
        cell.textDirection === 'horizontal' &&
        cell.blocks.every(inlineTrackedCellParagraph)
    );
  singlePass.set(facts, eligible);
  return eligible;
}

/** Keep only the latest ordinary row probe until its placement, without retaining prior rows. */
export function createRowProbeReuse(
  cols: readonly number[],
  cellSpacingPt: number,
  /** The previous layout's rows of this table, offered after a refused table update. */
  previous?: ReadonlyMap<string, PreviousRow>
) {
  let probe:
    | {
        row: SemanticTableRow;
        result: Placement;
        deps: TableFlowDeps;
        left: number;
        top: number;
        zones: readonly ExclusionZone[] | undefined;
      }
    | undefined;
  const ordinary = (row: SemanticTableRow, deps: TableFlowDeps): boolean => {
    const facts = rowFacts(row);
    if (facts.ordinary === undefined) {
      noteRowFactRead('ordinary');
      facts.ordinary =
        !row.isHeader &&
        row.cells.every(
          (cell) =>
            !cell.vMergeContinue &&
            cell.textDirection === 'horizontal' &&
            cell.blocks.every((b) => b.kind === 'paragraph' && ordinaryTableParagraph(b))
        );
    }
    return (
      facts.ordinary && !row.cells.some((c) => c.blocks.some((b) => deps.listItems?.has(b.id)))
    );
  };
  // A w:tr (CT_Row, ECMA-376 Part 1 §17.4.78) can be checked several times
  // before placement. Share only the latest immutable inputs of this table.
  // In particular, preserve explicit false where no page position was supplied.
  let latest: { source: TableFlowDeps; placed: TableFlowDeps } | undefined;
  const reuse = {
    placementDeps(source: TableFlowDeps, rowAtPageStart: boolean): TableFlowDeps {
      if (source.rowAtPageStart === rowAtPageStart) return source;
      if (latest?.source === source && latest.placed.rowAtPageStart === rowAtPageStart)
        return latest.placed;
      const placed = { ...source, rowAtPageStart };
      latest = { source, placed };
      return placed;
    },
    measure(row: SemanticTableRow, left: number, top: number, deps: TableFlowDeps): number {
      probe = undefined;
      const zones = deps.pageExclusionZones?.();
      const reusable = !zones?.length && ordinary(row, deps);
      const collapsed = bordersCollapse(cellSpacingPt, row);
      if (!reusable && !singlePassRow(row)) {
        return measureRowHeight(
          row,
          cols,
          left,
          0,
          deps,
          cellSpacingPt,
          undefined,
          zones?.length ? top : undefined
        );
      }
      // An unchanged row at its old top: the exact probe result, rebuilt for the new widths.
      const before = reusable && collapsed ? previous?.get(row.id) : undefined;
      const reused = before ? placementFromPrevious(row, before, cols, left, top, deps) : null;
      // Keep the real origin: translating a zero-origin probe changes floating-point geometry.
      const result =
        reused ??
        layoutRowFragment(
          row,
          cols,
          left,
          top,
          false,
          0,
          // An inline-only w:tr (CT_Row, ECMA-376 Part 1 §17.4.78) publishes no
          // anchors. Keep the wp:anchor (CT_Anchor, §20.4.2.3) wrap zones at
          // its measured origin. Only this placement can use the result.
          measuringFlowDeps(deps, !!zones?.length),
          cellSpacingPt
        );
      // A row rebuilt at a new top is remembered there, so the next pass can move it in place.
      if (reusable && collapsed && (!reused || previousRowRecord(before!).box.y !== top))
        rememberRowPlacement(row, result, top, deps);
      if (result.remainder === null) probe = { row, result, deps, left, top, zones };
      return result.record.box.height;
    },
    /** What a `measure` call that keeps no probe leaves behind: no probe to take. */
    forget(): void {
      probe = undefined;
    },
    /** The kept probe of `row` at `top` as its placement, or null when it does not match. */
    take: takeKept,
    /**
     * `take`, or a new probe at `top` when the kept one missed. A row that opens a page was
     * probed at the old page bottom. The new probe costs what a fresh placement costs, and it
     * records the placement, so the next pass can move the row instead of laying it out again.
     * Null for a row the probes do not cover.
     */
    place(row: SemanticTableRow, left: number, top: number, deps: TableFlowDeps): Placement | null {
      const kept = takeKept(row, left, top, deps);
      if (kept) return kept;
      if (
        !bordersCollapse(cellSpacingPt, row) ||
        deps.pageExclusionZones?.().length ||
        !ordinary(row, deps)
      )
        return null;
      reuse.measure(row, left, top, deps);
      return takeKept(row, left, top, deps);
    },
  };
  function takeKept(
    row: SemanticTableRow,
    left: number,
    top: number,
    deps: TableFlowDeps
  ): Placement | null {
    const known = probe;
    probe = undefined;
    if (!known || known.row !== row || known.left !== left || known.top !== top) return null;
    const zones = deps.pageExclusionZones?.();
    if (known.zones !== zones && (known.zones?.length || zones?.length)) return null;
    // Only the placement flag differs in the derived inputs. Probe comparison
    // treats its omitted and false values alike, as in sameProbeValue.
    if (latest?.source === known.deps && latest.placed === deps) {
      if (!!deps.rowAtPageStart !== !!known.deps.rowAtPageStart) return null;
    } else if (!sameProbeDeps(deps, known.deps)) return null;
    return stampRowProbe(known.result, deps);
  }
  return reuse;
}

export function stampRowProbe(result: Placement, deps: TableFlowDeps): Placement {
  // A prior finalized row already carries the same paragraph-local line ids. Keep its
  // records when no id changes; remapping must still call nextLineId for every line.
  let cells: (typeof result.record.cells)[number][] | undefined;
  for (let cellIndex = 0; cellIndex < result.record.cells.length; cellIndex++) {
    const cell = result.record.cells[cellIndex]!;
    let blocks: (typeof cell.blocks)[number][] | undefined;
    for (let blockIndex = 0; blockIndex < cell.blocks.length; blockIndex++) {
      const block = cell.blocks[blockIndex]!;
      if (block.kind !== 'paragraph') throw new Error('Ordinary row probe contains a table');
      let lines: (typeof block.lines)[number][] | undefined;
      for (let index = 0; index < block.lines.length; index++) {
        const line = block.lines[index]!;
        const id = deps.nextLineId(line.range.paragraphId, line.range.start, index);
        if (id !== line.id) (lines ??= block.lines.slice())[index] = { ...line, id };
      }
      if (lines) (blocks ??= cell.blocks.slice())[blockIndex] = withLines(block, lines);
    }
    if (blocks) (cells ??= result.record.cells.slice())[cellIndex] = { ...cell, blocks };
  }
  return cells ? { ...result, record: { ...result.record, cells } } : result;
}
