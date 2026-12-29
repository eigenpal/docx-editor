/**
 * How an autofit table shares its width among columns that its cells size by content, and
 * how a cell spanning several columns widens them. Pure arithmetic over points; the cell
 * measuring lives in `table-autofit-widths.ts`.
 */

import { MAX_COLUMN_WIDTH_PT, type PreferredWidth } from './table-widths.ts';

const EPSILON_PT = 0.01;
/** No column collapses below a hairline, whatever its content. */
export const MIN_COLUMN_PT = 1;
/** The most content a column counts once minimums overflow: the widest a page can be. */
const MAX_CONTENT_PT = MAX_COLUMN_WIDTH_PT;
/**
 * Column minimums, each at least a hairline, settled into `room`.
 *
 * Minimums that fit come back as they are. Otherwise each column keeps its content insets
 * whole, and at least a hairline. What its content needs beyond them, counted as no more than
 * the widest a page can be, narrows by one factor shared by every column, and no column grows
 * past its minimum. One unbreakable word therefore takes the same share from every column
 * instead of collapsing the others. Insets that alone do not fit scale above the hairlines. A
 * room that is not finite keeps the minimums.
 */
export function fitMinimumsToRoom(
  minimums: readonly number[],
  room: number,
  /** Each column's horizontal content insets; pass `[]` to keep only hairlines. */
  insets: readonly number[]
): readonly number[] {
  const floor = minimums.map((minimum) => Math.max(minimum, MIN_COLUMN_PT));
  const needed = floor.reduce((sum, value) => sum + value, 0);
  if (!Number.isFinite(room) || needed <= room) return floor;
  const kept = floor.map((minimum, column) =>
    Math.min(minimum, Math.max(MIN_COLUMN_PT, insets[column] ?? 0))
  );
  const content = floor.map((minimum, column) => Math.min(minimum - kept[column]!, MAX_CONTENT_PT));
  let keptPt = 0;
  let contentPt = 0;
  for (let column = 0; column < floor.length; column++) {
    keptPt += kept[column]!;
    contentPt += content[column]!;
  }
  if (keptPt < room && contentPt > EPSILON_PT) {
    let scale = (room - keptPt) / contentPt;
    if (scale > 1) {
      // Content counted whole reaches its minimum; the content past the widest page shares
      // the room that leaves.
      let rest = room;
      let cappedPt = 0;
      for (let column = 0; column < floor.length; column++) {
        if (kept[column]! + content[column]! < floor[column]!) {
          rest -= kept[column]!;
          cappedPt += content[column]!;
        } else rest -= floor[column]!;
      }
      scale = cappedPt > EPSILON_PT ? rest / cappedPt : 1;
    }
    return kept.map((width, column) => Math.min(floor[column]!, width + content[column]! * scale));
  }
  // Scale only what each column holds above its hairline, so every hairline survives whole.
  const hairlines = floor.length * MIN_COLUMN_PT;
  const scale = Math.max(0, room - hairlines) / Math.max(keptPt - hairlines, EPSILON_PT);
  return kept.map((width) => MIN_COLUMN_PT + (width - MIN_COLUMN_PT) * scale);
}

/** What a cell spanning `count` columns from `from` needs across them, in points. */
export interface SpanRequirement {
  readonly from: number;
  readonly count: number;
  readonly minimum: number;
  /** The requirement with the insets the cell has now, before any widening. */
  readonly current?: number;
  /** The unwrapped width of a spanning cell, including its insets. */
  readonly maximum?: number;
}

/**
 * Column minimums raised so every spanning cell's content fits the columns it spans.
 *
 * A spanned group that already holds the cell keeps its minimums. Otherwise the group settles
 * at exactly the cell's minimum, shared in proportion to each column's preferred width (at
 * least its minimum) plus its widest content; a column whose share falls below its own minimum
 * keeps that and the rest share what remains. Narrower spans settle first, so a wider one sees
 * the columns they raised.
 */
export function spanAdjustedMinimums(
  widths: readonly number[],
  minimums: readonly number[],
  maximums: readonly number[],
  spans: readonly SpanRequirement[]
): readonly number[] {
  if (spans.length === 0) return minimums;
  const raised = [...minimums];
  for (const span of [...spans].sort((a, b) => a.count - b.count)) {
    const columns: number[] = [];
    for (
      let column = span.from;
      column < span.from + span.count && column < raised.length;
      column++
    )
      columns.push(column);
    if (columns.length < 2) continue;
    let held = 0;
    for (const column of columns) held += Math.max(widths[column]!, raised[column]!);
    // Exact: a span short by a rounding hair still breaks its text inside the cell.
    if (span.minimum <= held) continue;
    const weightOf = (column: number): number =>
      Math.max(widths[column]!, raised[column]!) + Math.max(maximums[column]!, raised[column]!);
    const pinned = new Set<number>();
    for (;;) {
      let remaining = span.minimum;
      let weight = 0;
      for (const column of columns) {
        if (pinned.has(column)) remaining -= raised[column]!;
        else weight += weightOf(column);
      }
      const shareOf = (column: number): number =>
        weight > 0
          ? (remaining * weightOf(column)) / weight
          : remaining / (columns.length - pinned.size);
      const short = columns.filter(
        (column) => !pinned.has(column) && shareOf(column) < raised[column]! - EPSILON_PT
      );
      if (short.length > 0 && pinned.size + short.length < columns.length) {
        for (const column of short) pinned.add(column);
        continue;
      }
      for (const column of columns)
        if (!pinned.has(column)) raised[column] = Math.max(raised[column]!, shareOf(column));
      break;
    }
  }
  return raised;
}

/**
 * Column widths for an autofit table some of whose columns no cell gives a preferred width.
 *
 * Those columns are sized by content: each holds its widest unwrapped line when the table
 * has room, and room beyond that is shared in proportion to those widths. Columns with a
 * preferred width keep it while the content-sized ones get their widest lines; past that they
 * give way down to their minimums, and then the content-sized columns wrap, each moving from
 * its minimum toward its widest line by the same fraction. A table whose minimums do not fit
 * its room narrows their content alike (see {@link fitMinimumsToRoom}).
 *
 * When every column is sized by content, `spareWeights` can weigh an empty column above its
 * widest line in that sharing (see {@link shareSpareWidth}).
 *
 * `targetPt` is the table's settled width; for a table with no width of its own, pass
 * `undefined` and it takes what its content asks for, up to `availablePt`.
 */
export function contentSizedWidths(
  widths: readonly number[],
  sizedByContent: readonly boolean[],
  minimums: readonly number[],
  maximums: readonly number[],
  targetPt: number | undefined,
  availablePt: number,
  {
    currentPt = 0,
    insets,
    spareWeights,
  }: {
    /** What the table measured before; overflowing minimums never fit into less than this. */
    readonly currentPt?: number;
    /** Each column's content insets, which overflowing minimums keep whole. */
    readonly insets: readonly number[];
    /** Each column's weight for spare width, where an empty cell weighs more than its margins. */
    readonly spareWeights?: readonly number[];
  }
): readonly number[] {
  const count = widths.length;
  const result = new Array<number>(count);
  let preferred = 0;
  let preferredFloor = 0;
  let widest = 0;
  let narrowest = 0;
  for (let index = 0; index < count; index++) {
    const minimum = Math.max(minimums[index]!, MIN_COLUMN_PT);
    if (sizedByContent[index]) {
      widest += Math.max(maximums[index]!, minimum);
      narrowest += minimum;
    } else {
      preferred += Math.max(widths[index]!, minimum);
      preferredFloor += minimum;
    }
  }
  const target = targetPt ?? Math.min(preferred + widest, availablePt);
  if (preferred + widest <= target + EPSILON_PT) {
    // Every column fits; the content-sized ones share the room left, by their widest lines.
    const extra = target - preferred - widest;
    if (
      extra > 0 &&
      targetPt !== undefined &&
      sizedByContent.every(Boolean) &&
      spareWeights?.some((weight, index) => weight > maximums[index]!)
    )
      return shareSpareWidth(target, minimums, maximums, spareWeights);
    for (let index = 0; index < count; index++) {
      const minimum = Math.max(minimums[index]!, MIN_COLUMN_PT);
      if (!sizedByContent[index]) {
        result[index] = Math.max(widths[index]!, minimum);
        continue;
      }
      const max = Math.max(maximums[index]!, minimum);
      result[index] = widest > 0 ? max + (extra * max) / widest : max;
    }
    return result;
  }
  if (preferredFloor + widest <= target + EPSILON_PT) {
    // Content-sized columns keep their widest lines; preferred ones give way by their slack.
    const need = preferred + widest - target;
    let slack = 0;
    for (let index = 0; index < count; index++) {
      if (sizedByContent[index]) continue;
      const minimum = Math.max(minimums[index]!, MIN_COLUMN_PT);
      slack += Math.max(widths[index]!, minimum) - minimum;
    }
    for (let index = 0; index < count; index++) {
      const minimum = Math.max(minimums[index]!, MIN_COLUMN_PT);
      if (sizedByContent[index]) {
        result[index] = Math.max(maximums[index]!, minimum);
        continue;
      }
      const width = Math.max(widths[index]!, minimum);
      result[index] = slack > 0 ? width - (need * (width - minimum)) / slack : width;
    }
    return result;
  }
  const room = target - preferredFloor;
  if (room >= narrowest - EPSILON_PT) {
    // Preferred columns at their minimums; content-sized ones wrap by the same fraction.
    const fraction = widest > narrowest ? (room - narrowest) / (widest - narrowest) : 0;
    for (let index = 0; index < count; index++) {
      const minimum = Math.max(minimums[index]!, MIN_COLUMN_PT);
      result[index] = sizedByContent[index]
        ? minimum + (Math.max(maximums[index]!, minimum) - minimum) * fraction
        : minimum;
    }
    return result;
  }
  // The minimums alone overflow. Never narrower than the table already was: an indent can
  // leave the text column no room.
  return fitMinimumsToRoom(minimums, Math.max(target, availablePt, currentPt), insets);
}

/**
 * `room` shared by the columns in proportion to their weights, for a table whose every column
 * is sized by content and holds its widest line with room to spare.
 *
 * With AutoFit (w:tblLayout, CT_TblLayoutType, ECMA-376 Part 1 §17.4.52; ST_TblLayoutType,
 * §17.18.87), a stated w:tblW (CT_TblWidth, §17.4.63) and automatic w:tcW (CT_TblWidth,
 * §17.4.71) leave that sharing to the application. An empty column weighs more than the width
 * it holds, so a column whose share would not hold its widest line, or a hairline, keeps that,
 * and the others share the rest.
 */
function shareSpareWidth(
  room: number,
  minimums: readonly number[],
  maximums: readonly number[],
  spareWeights: readonly number[]
): readonly number[] {
  const least = maximums.map((maximum, index) =>
    Math.max(maximum, minimums[index]!, MIN_COLUMN_PT)
  );
  // The hairline is no content, so it does not count as a weight.
  const weights = maximums.map((maximum, index) =>
    Math.max(maximum, minimums[index]!, spareWeights[index] ?? 0)
  );
  const result = [...least];
  let remaining = room;
  let weight = weights.reduce((sum, value) => sum + value, 0);
  // The column that needs the most per unit of weight is the first to fall short, so one pass
  // in that order finds every column that keeps its own width.
  const order = [...least.keys()].sort(
    (a, b) => least[b]! * weights[a]! - least[a]! * weights[b]! || a - b
  );
  let next = 0;
  for (; next < order.length; next++) {
    const index = order[next]!;
    if (remaining * weights[index]! >= least[index]! * weight) break;
    remaining -= least[index]!;
    weight -= weights[index]!;
  }
  for (const index of order.slice(next)) result[index] = (remaining * weights[index]!) / weight;
  return result;
}

/**
 * Settle an autofit table whose every column has a preferred width.
 *
 * Each column starts at its preferred width, raised to its minimum. A table that is then
 * wider than `targetPt` gives back the difference in proportion to how far each column sits
 * above its minimum, so a column whose content needs little keeps less of its preference than
 * a column whose content needs much. A `stretch` table narrower than its target grows every
 * column in proportion to its width. When the minimums alone are wider than the target, the
 * table keeps them up to `roomPt`, and narrows them into the room past it (see
 * {@link fitMinimumsToRoom}).
 */
export function spreadPreferredColumns(
  preferred: readonly number[],
  minimums: readonly number[],
  targetPt: number,
  roomPt: number,
  {
    stretch,
    insets,
  }: {
    readonly stretch: boolean;
    /** Each column's content insets, which overflowing minimums keep whole. */
    readonly insets: readonly number[];
  }
): readonly number[] {
  const floor = minimums.map((minimum) => Math.max(minimum, MIN_COLUMN_PT));
  const grown = preferred.map((width, index) => Math.max(width, floor[index]!));
  const total = grown.reduce((sum, width) => sum + width, 0);
  if (!Number.isFinite(total) || !Number.isFinite(targetPt) || targetPt < 0) return grown;
  if (total < targetPt - EPSILON_PT)
    return stretch ? grown.map((width) => (width * targetPt) / total) : grown;
  const need = total - targetPt;
  if (need <= EPSILON_PT) return grown;
  const slack = grown.map((width, index) => width - floor[index]!);
  const totalSlack = slack.reduce((sum, value) => sum + value, 0);
  if (need <= totalSlack)
    return grown.map((width, index) => width - (need * slack[index]!) / totalSlack);
  return fitMinimumsToRoom(minimums, Math.max(targetPt, roomPt), insets);
}

/**
 * Widen the columns of a table whose every column has a percentage preferred width.
 *
 * A column narrower than its minimum grows to it, and every other column gives up an equal
 * part of what they grew by, whatever its width or content. Then, from the first column to
 * the last, a column that the equal part takes below its minimum keeps the minimum, and the
 * next column that gives way gives up the difference as well. Returns `undefined` when no
 * column widens, or when the last columns cannot give up what the earlier ones need.
 */
export function equalShareWidenedWidths(
  widths: readonly number[],
  minimums: readonly number[]
): readonly number[] | undefined {
  const floor = minimums.map((minimum) => Math.max(minimum, MIN_COLUMN_PT));
  let gain = 0;
  let givers = 0;
  const widens = widths.map((width, index) => {
    const grows = width < floor[index]! - EPSILON_PT;
    if (grows) gain += floor[index]! - width;
    else givers++;
    return grows;
  });
  if (gain <= EPSILON_PT || givers === 0) return undefined;
  return giveEqualShares(
    widths,
    floor,
    widens.map((grows, index) => (grows ? floor[index] : undefined)),
    gain / givers
  );
}

/**
 * The `grown` columns at their new widths, and every other one less an equal `share`. A column
 * that this takes below its floor keeps the floor and passes the rest to the next one.
 */
function giveEqualShares(
  widths: readonly number[],
  floor: readonly number[],
  grown: readonly (number | undefined)[],
  share: number
): readonly number[] | undefined {
  let carry = 0;
  const result = widths.map((width, index) => {
    const settledAt = grown[index];
    if (settledAt !== undefined) return settledAt;
    const settled = width - share - carry;
    carry = Math.max(0, floor[index]! - settled);
    return Math.max(settled, floor[index]!);
  });
  return carry > EPSILON_PT ? undefined : result;
}

/** How far a sum of columns may miss a span's need through rounding alone. */
const ROUNDING_PT = 1e-8;

/**
 * The columns of one spanning cell at exactly its minimum, by the weights of
 * {@link spanAdjustedMinimums}. A column whose part falls below its floor keeps the floor, so a
 * neighbour can narrow to pay for it. `undefined` when the floors alone pass the minimum.
 */
function columnsHoldingSpan(
  widths: readonly number[],
  floor: readonly number[],
  maximums: readonly number[],
  { from, count, minimum }: SpanRequirement
): readonly number[] | undefined {
  const floors = floor.slice(from, from + count);
  if (floors.reduce((sum, value) => sum + value, 0) > minimum + ROUNDING_PT) return undefined;
  const weights = floors.map(
    (least, index) =>
      Math.max(widths[from + index]!, least) + Math.max(maximums[from + index]!, least)
  );
  const held = new Array<boolean>(count).fill(false);
  // Every round holds one more column at its floor, or settles.
  for (let round = 0; round <= count; round++) {
    let remaining = minimum;
    let weight = 0;
    for (let index = 0; index < count; index++) {
      if (held[index]) remaining -= floors[index]!;
      else weight += weights[index]!;
    }
    const parts = floors.map((least, index) =>
      held[index] ? least : (remaining * weights[index]!) / weight
    );
    let settled = true;
    for (let index = 0; index < count; index++) {
      if (held[index] || parts[index]! >= floors[index]! - ROUNDING_PT) continue;
      held[index] = true;
      settled = false;
    }
    if (settled) return parts;
  }
  return undefined;
}

/**
 * {@link equalShareWidenedWidths} for a table where some cells span columns.
 *
 * A spanning cell that needs more than its columns have widens them together, to exactly its
 * minimum. Only that net gain counts, even where one of its columns grows by more and another
 * narrows. The columns outside such a span that are narrower than their own minimum grow to it,
 * and all the remaining columns give up equal parts of the total gain.
 *
 * Pass 0 as the minimum of a column that only spanning cells cover: it gives way down to a
 * hairline. Returns `undefined` when two spans that share a column cannot both hold their
 * content this way, or when the other columns cannot give up the gain.
 */
export function equalShareSpannedWidths(
  widths: readonly number[],
  minimums: readonly number[],
  maximums: readonly number[],
  spans: readonly SpanRequirement[]
): readonly number[] | undefined {
  const count = widths.length;
  const floor = minimums.map((minimum) => Math.max(minimum, MIN_COLUMN_PT));
  // Column edges, so each span reads its width without a walk over its columns.
  const edgesOf = (columns: readonly number[]): readonly number[] => {
    const edges = [0];
    for (const width of columns) edges.push(edges[edges.length - 1]! + width);
    return edges;
  };
  const isShort = (edges: readonly number[], { from, count: covered, minimum }: SpanRequirement) =>
    edges[from + covered]! - edges[from]! < minimum - ROUNDING_PT;
  if (spans.some((span) => span.from < 0 || span.count < 2 || span.from + span.count > count))
    return undefined;
  const start = edgesOf(widths);
  const grown = new Array<number | undefined>(count).fill(undefined);
  let gain = 0;
  let givers = count;
  // Narrower spans settle first. One that shares a column with them waits for the last check.
  for (const span of spans
    .filter((candidate) => isShort(start, candidate))
    .sort((a, b) => a.count - b.count)) {
    const end = span.from + span.count;
    if (grown.slice(span.from, end).some((width) => width !== undefined)) continue;
    const columns = columnsHoldingSpan(widths, floor, maximums, span);
    if (!columns) return undefined;
    for (const [index, width] of columns.entries()) grown[span.from + index] = width;
    gain += span.minimum - (start[end]! - start[span.from]!);
    givers -= span.count;
  }
  for (let column = 0; column < count; column++) {
    // A hairline is no content: a column below it gives nothing up instead of growing first.
    const needed = minimums[column]!;
    if (grown[column] !== undefined || !(widths[column]! < needed - EPSILON_PT)) continue;
    grown[column] = floor[column]!;
    gain += floor[column]! - widths[column]!;
    givers--;
  }
  if (gain <= EPSILON_PT || givers === 0) return undefined;
  const settled = giveEqualShares(widths, floor, grown, gain / givers);
  if (!settled) return undefined;
  const edges = edgesOf(settled);
  return spans.some((span) => isShort(edges, span)) ? undefined : settled;
}

/** Widths that match the resolved ones come back by identity, so the shared base stays. */
export function sameOrComputed(
  structure: { readonly columnWidthsPt: readonly number[] },
  computed: readonly number[]
): readonly number[] {
  return computed.every(
    (width, column) => Math.abs(width - structure.columnWidthsPt[column]!) <= EPSILON_PT
  )
    ? structure.columnWidthsPt
    : computed;
}

/**
 * Widen autofit columns that are narrower than their minimum.
 *
 * A column below its minimum grows to it, and the table settles at `targetPt`: its own width
 * for an absolute `w:tblW`, the room it has in the text column for an automatic width, its
 * share of that room for a percentage. A table already narrower than an automatic target
 * grows only as far as its content needs. The other columns give the difference in
 * proportion to how far each one sits above its own minimum. When they reach their minimums,
 * the table grows past its target; when the minimums together are wider than `availablePt`,
 * their content narrows alike (see {@link fitMinimumsToRoom}). Widths that already
 * hold their content come back unchanged, by identity.
 */
export function widenAutofitColumns(
  widths: readonly number[],
  minimums: readonly number[],
  targetPt: number,
  availablePt: number,
  {
    shrinkToTarget = false,
    insets,
  }: {
    /** Also bring a table wider than `targetPt` down to it when no column widens. */
    readonly shrinkToTarget?: boolean;
    /** Each column's content insets, which overflowing minimums keep whole. */
    readonly insets: readonly number[];
  }
): readonly number[] {
  let deficit = 0;
  let total = 0;
  for (const [index, width] of widths.entries()) {
    deficit += Math.max(0, minimums[index]! - width);
    total += width;
  }
  if (deficit <= EPSILON_PT && !(shrinkToTarget && total > targetPt + EPSILON_PT)) return widths;
  // Nothing widens: every column gives way in proportion to its width.
  if (deficit <= EPSILON_PT) return widths.map((width) => (width * targetPt) / total);
  const grown = widths.map((width, index) => Math.max(width, minimums[index]!));
  const need = grown.reduce((sum, width) => sum + width, 0) - targetPt;
  if (need <= EPSILON_PT) return grown;
  // No column gives up its last hairline.
  const slack = widths.map((width, index) =>
    Math.max(0, width - Math.max(minimums[index]!, MIN_COLUMN_PT))
  );
  const totalSlack = slack.reduce((sum, value) => sum + value, 0);
  if (need <= totalSlack) {
    return grown.map((width, index) => width - (need * slack[index]!) / totalSlack);
  }
  // Every column keeps a hairline: a zero-width column would give its cell no box at all.
  // Never narrower than the table already was: an indent can leave the text column no room.
  return fitMinimumsToRoom(minimums, Math.max(availablePt, total), insets);
}

/** The total an autofit table settles at once a column has to widen, in points. */
export function autofitTargetPt(
  tableWidth: PreferredWidth,
  totalPt: number,
  availablePt: number,
  legacyContentAlignment = false,
  /** What a percentage is a share of: the text column, as the width resolver reads it. */
  percentBasisPt = availablePt
): number {
  // A legacy content-aligned table already spans the text column plus its outer margins.
  if (legacyContentAlignment) return totalPt;
  if (tableWidth.type === 'dxa' && tableWidth.value > 0) return totalPt;
  if (tableWidth.type === 'pct' && tableWidth.value > 0)
    // Never below the resolved total, so a column widening by a little never narrows the table.
    return Math.max(totalPt, Math.min(availablePt, (percentBasisPt * tableWidth.value) / 100));
  return availablePt;
}
