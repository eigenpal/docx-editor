/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Passes over a hunk's token diff that decide how changes read: where a deletion sits, which
 * changes join, when shared words are dropped, and when a paragraph is replaced as a whole.
 */
import { orderHunks, type DiffOp } from './sequence-diff.ts';
import { END_KEY, type Token } from './tokens.ts';
import { pushAll } from './arrays.ts';
import { holdsAnchors, wordlessParagraph } from './units.ts';

/**
 * A deletion that could sit one token earlier with the same result moves there, as far as it
 * can: `a{- b} c` rather than `a {-b }c`. Insertions stay where the diff put them. Only text
 * tokens of characters slide.
 */
export function slideLeft(ops: readonly DiffOp[], a: readonly Token[]): DiffOp[] {
  const out: DiffOp[] = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i]!.op !== 'del') {
      out.push(ops[i]!);
      i++;
      continue;
    }
    let j = i;
    while (j < ops.length && ops[j]!.op === 'del') j++;
    const dels = ops.slice(i, j) as Extract<DiffOp, { op: 'del' }>[];
    i = j;
    // A run next to an insertion is a replacement and stays.
    if ((j < ops.length && ops[j]!.op !== 'eq') || dels.some((op) => !plainText(a[op.a]!))) {
      pushAll(out, dels);
      continue;
    }
    // The run covers consecutive tokens, and so do the equal tokens before it: shifting by k
    // needs each of the k tokens before the run to equal the token k places from its end.
    const first = dels[0]!.a;
    const last = dels[dels.length - 1]!.a;
    let k = 0;
    while (k < out.length) {
      const before = out[out.length - 1 - k]!;
      if (before.op !== 'eq' || before.a !== first - 1 - k) break;
      const token = a[before.a]!;
      if (!plainText(token) || token.key !== a[last - k]!.key) break;
      k++;
    }
    if (k === 0) {
      pushAll(out, dels);
      continue;
    }
    const moved = out.splice(out.length - k, k) as Extract<DiffOp, { op: 'eq' }>[];
    for (let n = first - k; n <= last - k; n++) out.push({ op: 'del', a: n });
    moved.forEach((op, t) => out.push({ op: 'eq', a: last - k + 1 + t, b: op.b }));
  }
  return out;
}

/**
 * A run of deleted or inserted tokens that holds a paragraph mark (`w:p`, CT_P, ECMA-376
 * Part 1, 17.3.1.22) moves along equal text so that it removes or adds whole paragraphs. It ends
 * with a mark when it can: a whole paragraph with its own mark. Otherwise it starts with one: a
 * trailing paragraph whose content joins the final mark of the container, which has no revision
 * of its own (a deleted or inserted mark is `w:del` or `w:ins` in the mark's run properties,
 * ECMA-376 Part 1, 17.13.5.15 and 17.13.5.20). The diff can tie on where shared
 * punctuation matches: `harbor{-. ¶ Giant}.` and `harbor.{- ¶ Giant.}` keep the same tokens,
 * and only the second keeps each paragraph's text in its own paragraph.
 *
 * A run that touches a change of the other kind splits: the text before its first mark (or
 * after its last mark) stays with that change, and the part that holds the marks moves alone.
 * `The {+second+}{-first. ¶ Extra-}.` becomes `The {+second+}{-first-}.{- ¶ Extra.-}`.
 */
export function alignParagraphMarks(
  ops: readonly DiffOp[],
  a: readonly Token[],
  b: readonly Token[]
): DiffOp[] {
  const out = [...ops];
  let i = 0;
  while (i < out.length) {
    const kind = out[i]!.op;
    if (kind === 'eq') {
      i++;
      continue;
    }
    let j = i;
    while (j < out.length && out[j]!.op === kind) j++;
    const run = new MarkRun(out, kind, kind === 'del' ? a : b);
    if (!run.hasMark(i, j)) {
      i = j;
      continue;
    }
    const open = (k: number) => k < 0 || k >= out.length || out[k]!.op === 'eq';
    if (open(i - 1) && open(j)) {
      const { shift } = run.best(i, j, true, true);
      i = shift === 0 ? j : run.move(i, j, shift);
      continue;
    }
    i = run.split(i, j);
  }
  return out;
}

type Kind = 'del' | 'ins';

/**
 * The most steps that one split takes to try its cuts. Each cut walks the equal text again, so
 * repetitive text costs the square of the run. Past this, the run stays as the diff left it.
 */
const MAX_SPLIT_STEPS = 1 << 16;

/** One kind's tokens in a hunk list, and the moves of its runs along equal text. */
class MarkRun {
  /** Steps left to `best` in a split. A split abandons its cuts when they run out. */
  private steps = Infinity;

  constructor(
    private readonly out: DiffOp[],
    private readonly kind: Kind,
    private readonly tokens: readonly Token[]
  ) {}

  index(op: DiffOp): number {
    return this.kind === 'del' ? (op as { a: number }).a : (op as { b: number }).b;
  }

  hasMark(i: number, j: number): boolean {
    for (let k = i; k < j; k++) if (this.isMark(this.index(this.out[k]!))) return true;
    return false;
  }

  private isMark(n: number): boolean {
    return this.tokens[n]!.kind === 'mark';
  }

  /** A paragraph starts after a mark or a block, or at the start of the sequence. */
  private startsParagraph(n: number): boolean {
    return n === 0 || this.tokens[n - 1]!.kind !== 'text';
  }

  /**
   * The rank of the run `out[i, j)` at a shift: 0 for a whole paragraph, which both starts and
   * ends inside the run (a run that only ends with a mark would take the end of the paragraph
   * before it); 1 for a run that starts with a mark; 2 otherwise.
   */
  rank(i: number, j: number, shift: number): number {
    const first = this.index(this.out[i]!) + shift;
    const last = this.index(this.out[j - 1]!) + shift;
    if (this.isMark(last) && this.startsParagraph(first)) return 0;
    return this.isMark(first) ? 1 : 2;
  }

  /**
   * The best shift of the run `out[i, j)`, and its rank. Each equal token the run passes must be
   * plain text with the key of the run token it trades places with. Only plain text moves, so
   * the run keeps its marks.
   */
  best(i: number, j: number, toLeft: boolean, toRight: boolean): { shift: number; rank: number } {
    const { out, tokens } = this;
    const first = this.index(out[i]!);
    const last = this.index(out[j - 1]!);
    let right = 0;
    while (toRight && j + right < out.length && out[j + right]!.op === 'eq' && this.steps-- > 0) {
      const eq = out[j + right]!;
      const passed = tokens[this.index(eq)]!;
      const leaving = tokens[first + right]!;
      if (this.index(eq) !== last + 1 + right || !plainText(passed) || !plainText(leaving)) break;
      if (passed.key !== leaving.key || first + right >= last) break;
      right++;
    }
    let left = 0;
    while (toLeft && i - 1 - left >= 0 && out[i - 1 - left]!.op === 'eq' && this.steps-- > 0) {
      const eq = out[i - 1 - left]!;
      const passed = tokens[this.index(eq)]!;
      const leaving = tokens[last - left]!;
      if (this.index(eq) !== first - 1 - left || !plainText(passed) || !plainText(leaving)) break;
      if (passed.key !== leaving.key || last - left <= first) break;
      left++;
    }
    let shift = 0;
    let rank = 3;
    this.steps -= left + right;
    for (let s = -left; s <= right; s++) {
      const r = this.rank(i, j, s);
      if (r < rank || (r === rank && Math.abs(s) < Math.abs(shift))) {
        rank = r;
        shift = s;
      }
    }
    return { shift, rank };
  }

  /**
   * Moves the run `out[i, j)` by `shift` tokens: the passed equal tokens go to one side, the
   * run to the other. Returns the index after the rebuilt window.
   */
  move(i: number, j: number, shift: number): number {
    const { out, kind } = this;
    const first = this.index(out[i]!);
    const last = this.index(out[j - 1]!);
    const from = shift > 0 ? i : i + shift;
    const to = shift > 0 ? j + shift : j;
    const eqs = out.slice(shift > 0 ? j : i + shift, shift > 0 ? j + shift : i) as Extract<
      DiffOp,
      { op: 'eq' }
    >[];
    const pair = (own: number, eq: Extract<DiffOp, { op: 'eq' }>): DiffOp =>
      kind === 'del' ? { op: 'eq', a: own, b: eq.b } : { op: 'eq', a: eq.a, b: own };
    const run: DiffOp[] = [];
    for (let n = first + shift; n <= last + shift; n++)
      run.push(kind === 'del' ? { op: 'del', a: n } : { op: 'ins', b: n });
    const window =
      shift > 0
        ? [...eqs.map((eq, t) => pair(first + t, eq)), ...run]
        : [...run, ...eqs.map((eq, t) => pair(last + shift + 1 + t, eq))];
    out.splice(from, to - from, ...window);
    return from + window.length;
  }

  /**
   * The run `out[i, j)` touches a change of the other kind. The order of insertions and
   * deletions inside one change does not matter, so the run can sit at either end of it. At the
   * end, the text before its first mark stays and the rest moves right; at the start, the text
   * after its last mark stays and the rest moves left. The kept text counts as a boundary. The
   * best move applies only when it ranks better than the run as it is. Returns the index to
   * continue from.
   */
  split(i: number, j: number): number {
    const { out } = this;
    let g0 = i;
    while (g0 > 0 && out[g0 - 1]!.op !== 'eq') g0--;
    let g1 = j;
    while (g1 < out.length && out[g1]!.op !== 'eq') g1++;
    const size = j - i;
    const group = out.slice(g0, g1);
    const own = out.slice(i, j);
    const others = [...out.slice(g0, i), ...out.slice(j, g1)];
    // The change has runs of this kind on both sides of the other kind: leave it.
    if (others.some((op) => op.op === this.kind)) return j;
    const marks: number[] = [];
    for (let k = 0; k < size; k++) if (this.isMark(this.index(own[k]!))) marks.push(k);
    const current = this.rank(i, j, 0);
    let pick: { end: boolean; cut: number; shift: number; rank: number } | null = null;
    const consider = (end: boolean, cut: number, found: { shift: number; rank: number }) => {
      if (found.shift === 0 || found.rank >= current) return;
      if (
        pick === null ||
        found.rank < pick.rank ||
        (found.rank === pick.rank && Math.abs(found.shift) < Math.abs(pick.shift))
      )
        pick = { end, cut, ...found };
    };
    this.steps = MAX_SPLIT_STEPS;
    // The run at the end of the change: `out[g1 - size + cut, g1)` moves right.
    out.splice(g0, g1 - g0, ...others, ...own);
    for (let cut = 1; cut <= marks[0]! && this.steps > 0; cut++)
      consider(true, cut, this.best(g1 - size + cut, g1, false, true));
    // The run at the start of the change: `out[g0, g0 + cut)` moves left.
    out.splice(g0, g1 - g0, ...own, ...others);
    for (let cut = size - 1; cut > marks[marks.length - 1]! && this.steps > 0; cut--)
      consider(false, cut, this.best(g0, g0 + cut, true, false));
    const exhausted = this.steps <= 0;
    this.steps = Infinity;
    const chosen = exhausted ? null : (pick as { end: boolean; cut: number; shift: number } | null);
    if (chosen === null) {
      out.splice(g0, g1 - g0, ...group);
      return j;
    }
    if (chosen.end) {
      out.splice(g0, g1 - g0, ...others, ...own);
      return this.move(g1 - size + chosen.cut, g1, chosen.shift);
    }
    return this.move(g0, g0 + chosen.cut, chosen.shift);
  }
}

/**
 * Below this share of anchored equal words, a hunk of several paragraphs is unrelated text. The
 * share counts the words of both sides.
 */
export const MIN_SHARED_WORDS = 0.08;
/** In unrelated text, equal runs of at least this many words still match. */
export const MIN_KEPT_RUN = 3;

const HAS_WORD = /[\p{L}\p{N}]/u;

type EqOp = Extract<DiffOp, { op: 'eq' }>;

const isWord = (token: Token) => token.kind === 'text' && HAS_WORD.test(token.key);

/** The token before `index` ends a paragraph or a block, or nothing comes before it. */
const opensParagraph = (tokens: readonly Token[], index: number) =>
  index === 0 || tokens[index - 1]!.kind !== 'text';

/** The token after `index` is a paragraph mark or a block, or nothing comes after it. */
const closesParagraph = (tokens: readonly Token[], index: number) =>
  index === tokens.length - 1 || tokens[index + 1]!.kind !== 'text';

/**
 * Equal words that show related text: those in a run of at least `MIN_KEPT_RUN` equal words,
 * and those at the start or the end of a paragraph on both sides. Common short words that match
 * alone or in pairs in the middle of two paragraphs ("the", "in the") are noise and do not count.
 */
function anchoredSharedWords(
  ops: readonly DiffOp[],
  a: readonly Token[],
  b: readonly Token[]
): number {
  let shared = 0;
  let i = 0;
  while (i < ops.length) {
    if (ops[i]!.op !== 'eq' || a[(ops[i] as EqOp).a]!.kind !== 'text') {
      i++;
      continue;
    }
    // One stretch of equal text tokens inside one paragraph.
    let j = i;
    let words = 0;
    while (j < ops.length && ops[j]!.op === 'eq' && a[(ops[j] as EqOp).a]!.kind === 'text') {
      if (isWord(a[(ops[j] as EqOp).a]!)) words++;
      j++;
    }
    const first = ops[i] as EqOp;
    const last = ops[j - 1] as EqOp;
    const anchored =
      (opensParagraph(a, first.a) && opensParagraph(b, first.b)) ||
      (closesParagraph(a, last.a) && closesParagraph(b, last.b));
    if (words >= MIN_KEPT_RUN || anchored) shared += words;
    i = j;
  }
  return shared;
}

/**
 * The matched marks of an empty line that holds a bookmark, a comment range, or a section
 * break. The line stays where it is, with its markers, instead of being deleted and inserted
 * again.
 */
const anchoredEmptyLine = (base: Token, revised: Token) =>
  base.kind === 'mark' &&
  revised.kind === 'mark' &&
  wordlessParagraph(base.unit) &&
  wordlessParagraph(revised.unit) &&
  (holdsAnchors(base.unit) || holdsAnchors(revised.unit));

/**
 * A matched mark of an empty line moves to the deleted mark of an empty line with a bookmark
 * (`w:bookmarkStart`, CT_Bookmark, ECMA-376 Part 1, 17.13.6.2), a comment range
 * (`w:commentRangeStart`, CT_MarkupRange, Part 1, 17.13.4.4), or a section break (`w:sectPr`,
 * CT_SectPr, Part 1, 17.6.18), when only deletions lie between the two and both have the same
 * key. The diff can match an empty line with any mark of equal key. This pass keeps the line
 * that holds the markers, so they do not move to the next paragraph when the changes are
 * accepted.
 */
export function keepMarkedEmptyLines(
  ops: readonly DiffOp[],
  a: readonly Token[],
  b: readonly Token[]
): DiffOp[] {
  const out = [...ops];
  for (let i = 0; i < out.length; i++) {
    const op = out[i]!;
    if (op.op !== 'eq') continue;
    const base = a[op.a]!;
    const revised = b[op.b]!;
    if (base.kind !== 'mark' || anchoredEmptyLine(base, revised)) continue;
    const target = (k: number) => {
      const other = out[k]!;
      return (
        other.op === 'del' &&
        a[other.a]!.key === base.key &&
        anchoredEmptyLine(a[other.a]!, revised)
      );
    };
    let k = i + 1;
    while (k < out.length && out[k]!.op === 'del' && !target(k)) k++;
    if (k < out.length && target(k)) {
      // del a_i, the deletions between, eq a_k.
      const moved = (out[k] as Extract<DiffOp, { op: 'del' }>).a;
      out.splice(i, k - i + 1, { op: 'del', a: op.a }, ...out.slice(i + 1, k), {
        op: 'eq',
        a: moved,
        b: op.b,
      });
      i = k;
      continue;
    }
    k = i - 1;
    while (k >= 0 && out[k]!.op === 'del' && !target(k)) k--;
    if (k >= 0 && target(k)) {
      // eq a_k, the deletions between, del a_i.
      const moved = (out[k] as Extract<DiffOp, { op: 'del' }>).a;
      out.splice(k, i - k + 1, { op: 'eq', a: moved, b: op.b }, ...out.slice(k + 1, i), {
        op: 'del',
        a: op.a,
      });
    }
  }
  return out;
}

/**
 * Several paragraphs that share only scattered words are different text: the words they share
 * are not kept, and the hunk is replaced paragraph by paragraph. Tables and the final mark of
 * the container still pair.
 */
export function dropSparseMatches(
  ops: readonly DiffOp[],
  a: readonly Token[],
  b: readonly Token[],
  several: boolean
): DiffOp[] {
  if (!several) return [...ops];
  let words = 0;
  for (const op of ops) {
    if (op.op !== 'ins' && isWord(a[op.a]!)) words++;
    if (op.op !== 'del' && isWord(b[op.b]!)) words++;
  }
  if (words === 0 || (2 * anchoredSharedWords(ops, a, b)) / words >= MIN_SHARED_WORDS)
    return [...ops];
  // Scattered matches go; a run of several equal words in a row stays.
  const out: DiffOp[] = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i]!.op !== 'eq') {
      out.push(ops[i]!);
      i++;
      continue;
    }
    let j = i;
    let runWords = 0;
    while (j < ops.length && ops[j]!.op === 'eq') {
      if (isWord(a[(ops[j] as EqOp).a]!)) runWords++;
      j++;
    }
    for (const op of ops.slice(i, j) as EqOp[]) {
      const token = a[op.a]!;
      const scattered = runWords < MIN_KEPT_RUN;
      if (
        scattered &&
        (token.kind === 'text' ||
          (token.kind === 'mark' && token.key !== END_KEY && !anchoredEmptyLine(token, b[op.b]!)))
      )
        out.push({ op: 'del', a: op.a }, { op: 'ins', b: op.b });
      else out.push(op);
    }
    i = j;
  }
  return orderHunks(out);
}

/**
 * A paragraph that keeps none of its text is replaced as a whole: the new paragraph is
 * inserted and the old one deleted, each with its own mark. The final mark of a container
 * stays, so its paragraph changes word by word.
 */
export function replaceWholeParagraphs(
  ops: readonly DiffOp[],
  a: readonly Token[],
  b: readonly Token[]
): DiffOp[] {
  const out: DiffOp[] = [];
  let start = 0;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.op !== 'eq' || a[op.a]!.kind !== 'mark') continue;
    const segment = ops.slice(start, i);
    const textOnly = segment.every(
      (item) => item.op !== 'eq' && (item.op === 'ins' ? b[item.b] : a[item.a])!.kind === 'text'
    );
    const both =
      segment.some((item) => item.op === 'ins') && segment.some((item) => item.op === 'del');
    if (textOnly && both && a[op.a]!.key !== END_KEY) {
      pushAll(
        out,
        segment.filter((item) => item.op === 'ins'),
        [{ op: 'ins', b: op.b }],
        segment.filter((item) => item.op === 'del'),
        [{ op: 'del', a: op.a }]
      );
    } else pushAll(out, segment, [op]);
    start = i + 1;
  }
  pushAll(out, ops.slice(start));
  return out;
}

/** A text token of characters only: objects and note references never slide. */
const plainText = (token: Token) => token.kind === 'text' && !token.key.includes('\u0001');

/** Text with no letters or digits: white space and punctuation. */
const NO_WORD = /^[^\p{L}\p{N}]+$/u;

/**
 * Changes separated only by white space and punctuation read as one change: the text between
 * them is deleted and inserted with them, so a run of replaced words shows as one insertion and one deletion.
 * The joined run must hold both an insertion and a deletion, or absorbing the space would
 * change the text of one side. Changes in different paragraphs stay apart: a change whose
 * token next to the gap is a paragraph mark does not join it.
 */
export function coalesceGaps(
  ops: readonly DiffOp[],
  a: readonly Token[],
  b: readonly Token[]
): DiffOp[] {
  const out: DiffOp[] = [];
  let i = 0;
  while (i < ops.length) {
    const op = ops[i]!;
    if (op.op !== 'eq') {
      out.push(op);
      i++;
      continue;
    }
    let j = i;
    while (j < ops.length && ops[j]!.op === 'eq') j++;
    const spaces = ops.slice(i, j).every((eq) => {
      const token = a[(eq as Extract<DiffOp, { op: 'eq' }>).a]!;
      return token.kind === 'text' && NO_WORD.test(token.key);
    });
    if (
      spaces &&
      i > 0 &&
      j < ops.length &&
      mixedAround(ops, i, j) &&
      !markFacesGap(ops, i, j, a, b)
    ) {
      for (const eq of ops.slice(i, j) as Extract<DiffOp, { op: 'eq' }>[]) {
        out.push({ op: 'del', a: eq.a }, { op: 'ins', b: eq.b });
      }
    } else pushAll(out, ops.slice(i, j));
    i = j;
  }
  return orderHunks(out);
}

/**
 * Whether a change run beside `ops[from, to)` has a paragraph mark as its deleted or inserted
 * token nearest the gap.
 */
function markFacesGap(
  ops: readonly DiffOp[],
  from: number,
  to: number,
  a: readonly Token[],
  b: readonly Token[]
): boolean {
  const facing = (k: number, step: number): boolean => {
    const seen = new Set<string>();
    for (; k >= 0 && k < ops.length && ops[k]!.op !== 'eq'; k += step) {
      const op = ops[k]!;
      if (seen.has(op.op)) continue;
      seen.add(op.op);
      const token = op.op === 'del' ? a[op.a]! : b[(op as { b: number }).b]!;
      if (token.kind === 'mark') return true;
    }
    return false;
  };
  return facing(from - 1, -1) || facing(to, 1);
}

/** Whether the change runs on either side of `ops[from, to)` hold an insertion and a deletion. */
function mixedAround(ops: readonly DiffOp[], from: number, to: number): boolean {
  let ins = false;
  let del = false;
  for (let k = from - 1; k >= 0 && ops[k]!.op !== 'eq'; k--) {
    if (ops[k]!.op === 'ins') ins = true;
    else del = true;
  }
  for (let k = to; k < ops.length && ops[k]!.op !== 'eq'; k++) {
    if (ops[k]!.op === 'ins') ins = true;
    else del = true;
  }
  return ins && del;
}
