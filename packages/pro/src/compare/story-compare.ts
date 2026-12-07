/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Compares two block containers (a body, a table cell, a content control) and returns the
 * output blocks as XML.
 *
 * Level one aligns whole blocks by exact content. Each run of unmatched blocks is a hunk; a
 * hunk is diffed as one token stream in which every paragraph mark is a token, so inserted,
 * deleted, split, and merged paragraphs all fall out of the same word-level diff.
 */
import { diffKeys, diffKeysBySeparators, type DiffOp } from './sequence-diff.ts';
import {
  alignParagraphMarks,
  coalesceGaps,
  dropSparseMatches,
  replaceWholeParagraphs,
  slideLeft,
} from './hunk-rules.ts';
import {
  END_KEY,
  paragraphTokens,
  SignatureNames,
  type BlockToken,
  type TextToken,
  type Token,
} from './tokens.ts';
import { objectWithBoxes } from './text-boxes.ts';
import {
  emitContent,
  notePlaceholder,
  paragraphProperties,
  paragraphXml,
  type EmitContext,
  type Item,
} from './emit.ts';
import { findMoves, movedParagraph, NO_MOVES, type Moves } from './moves.ts';
import { compareSdt, compareTable } from './table-compare.ts';
import {
  holdsAnchors,
  isCommentRangeMarker,
  revisedCommentMarker,
  wordlessParagraph,
  type BlockUnit,
  type ParagraphUnit,
  type Unit,
} from './units.ts';
import { pushAll } from './arrays.ts';
import { childNamed } from './xml-fragments.ts';

interface Hunk {
  readonly base: Unit[];
  readonly revised: Unit[];
}

type Step =
  | { readonly kind: 'pair'; readonly base: Unit; readonly revised: Unit }
  | ({ readonly kind: 'hunk' } & Hunk);

export function compareContainer(
  base: readonly Unit[],
  revised: readonly Unit[],
  ctx: EmitContext,
  /** A whole story added or removed: its final paragraph mark stays unmarked. */
  wholeStory = false
): string {
  if (base.length === 0 && revised.length === 0) return '';
  // References carried out of this container's tables go into its own paragraphs.
  const state = ctx.state;
  const outer = state.carriedReferences;
  state.carriedReferences = '';
  state.containerDepth++;
  try {
    return withCarriedReferences(containerXml(base, revised, ctx, wholeStory), ctx, outer);
  } finally {
    state.containerDepth--;
  }
}

/**
 * `out` with the references that no paragraph took yet: in its last paragraph, or for the
 * container around it when `out` does not end in a paragraph.
 *
 * A story's own container can end in a table: a header or footer (`CT_HdrFtr`, ECMA-376 Part 1
 * 17.10.4 and 17.10.3) is `EG_BlockLevelElts`, one or more. A new paragraph after that table
 * for the references stays after an accept and after a reject, since a story's last paragraph
 * mark cannot be removed, so neither document comes back. The compare refuses instead.
 */
function withCarriedReferences(out: string, ctx: EmitContext, outer: string): string {
  const state = ctx.state;
  const left = state.carriedReferences;
  state.carriedReferences = outer;
  if (left === '') return out;
  if (out.endsWith('</w:p>')) return `${out.slice(0, -'</w:p>'.length)}${left}</w:p>`;
  if (state.containerDepth > 1) state.carriedReferences += left;
  else state.unplacedReferences++;
  return out;
}

function containerXml(
  base: readonly Unit[],
  revised: readonly Unit[],
  ctx: EmitContext,
  wholeStory: boolean
): string {
  // Markers after the last paragraph (a bookmark or permission end, or an element the container
  // does not allow) are not content: the final paragraph mark is the one before them, so they
  // compare on their own after it.
  const baseEnd = contentEnd(base);
  const revisedEnd = contentEnd(revised);
  if (
    (baseEnd < base.length || revisedEnd < revised.length) &&
    base[baseEnd - 1]?.kind === 'paragraph' &&
    revised[revisedEnd - 1]?.kind === 'paragraph'
  )
    return (
      compareContainer(base.slice(0, baseEnd), revised.slice(0, revisedEnd), ctx, wholeStory) +
      compareContainer(base.slice(baseEnd), revised.slice(revisedEnd), ctx)
    );
  const steps: Step[] = [];
  let hunk: Hunk | null = null;
  for (const op of diffKeys(
    base.map((unit) => unit.key),
    revised.map((unit) => unit.key)
  )) {
    if (op.op === 'eq') {
      hunk = null;
      steps.push({ kind: 'pair', base: base[op.a]!, revised: revised[op.b]! });
    } else {
      if (!hunk) {
        hunk = { base: [], revised: [] };
        steps.push({ kind: 'hunk', ...hunk });
      }
      if (op.op === 'del') hunk.base.push(base[op.a]!);
      else hunk.revised.push(revised[op.b]!);
    }
  }
  joinAcrossEmptyPairs(steps);
  foldTrailingPair(steps);
  const lastBase = base[base.length - 1];
  const lastRevised = revised[revised.length - 1];
  const moves = findMoves(
    steps.filter((step): step is Extract<Step, { kind: 'hunk' }> => step.kind === 'hunk'),
    lastBase,
    lastRevised,
    ctx
  );
  let out = '';
  for (const step of steps) {
    if (step.kind === 'pair') {
      out += emitPair(
        step.base,
        step.revised,
        ctx,
        step.base === lastBase && step.revised === lastRevised
      );
    } else {
      const sentinel =
        lastBase?.kind === 'paragraph' &&
        lastRevised?.kind === 'paragraph' &&
        step.base.includes(lastBase) &&
        step.revised.includes(lastRevised);
      const alone = wholeStory && (base.length === 0 || revised.length === 0);
      out += emitHunk(
        step.base,
        step.revised,
        sentinel || alone ? (lastBase ?? null) : null,
        sentinel || alone ? (lastRevised ?? null) : null,
        ctx,
        moves
      );
    }
  }
  return out;
}

/**
 * A container's last paragraph mark can never be inserted or deleted, so a trailing hunk takes
 * in the matched paragraph before it and the two final marks are forced to match.
 */
/** A field data element in a serialized simple field shell. */
const FIELD_DATA = /<[A-Za-z_][\w.-]*:fldData[\s/>]/;

/** Equal text that sits in different controls in the two documents. */
function inOtherControls(base: TextToken, revised: TextToken, names: SignatureNames): boolean {
  for (let k = 0; k < base.to - base.from; k++) {
    const before = names.controls(base.unit.atoms[base.from + k]!);
    const after = names.controls(revised.unit.atoms[revised.from + k]!);
    if (before !== '' && after !== '' && before !== after) return true;
  }
  return false;
}

/**
 * Block-level elements other than paragraphs, tables, and content controls that hold content.
 * Every other one (range markers, proofing marks, and elements a block container does not
 * allow) holds no content of its own.
 */
const CONTENT_BLOCK = /^(?:customXml|altChunk|oMathPara|oMath)$/;

/** The end of a container's content: the index after its last unit that holds content. */
function contentEnd(units: readonly Unit[]): number {
  let end = units.length;
  while (end > 0) {
    const unit = units[end - 1]!;
    if (unit.kind !== 'opaque' || CONTENT_BLOCK.test(unit.node.localName)) break;
    end--;
  }
  return end;
}

/**
 * A matched pair of paragraphs without words, objects, or markers: empty lines or lone
 * punctuation. An empty line that holds a bookmark, a comment range, or a section break is not
 * one: it stays a matched pair, so its markers stay on that line when the changes are accepted.
 */
const emptyPair = (step: Step) =>
  step.kind === 'pair' &&
  wordlessParagraph(step.base) &&
  wordlessParagraph(step.revised) &&
  !holdsAnchors(step.base) &&
  !holdsAnchors(step.revised);

/** One hunk only deletes and the other only inserts. */
const oppositeSides = (x: Hunk, y: Hunk) =>
  (x.revised.length === 0 && y.base.length === 0) ||
  (x.base.length === 0 && y.revised.length === 0);

/**
 * Hunks separated only by matched paragraphs without words are one hunk. Empty paragraphs
 * match each other wherever they are, so they would cut a rewritten passage into small hunks
 * and interleave its old and new paragraphs. A plain deletion and a plain insertion on either
 * side of an empty line stay apart: joining them would pair words and paragraph properties
 * that the two documents do not share. An empty line that holds a bookmark (`w:bookmarkStart`,
 * CT_Bookmark, ECMA-376 Part 1, 17.13.6.2), a comment range (`w:commentRangeStart`,
 * CT_MarkupRange, Part 1, 17.13.4.4), or a section break (`w:sectPr`, CT_SectPr, Part 1,
 * 17.6.18) stops the join: inside a joined hunk, the word diff could match its mark with
 * another empty line, and accepting the changes would then move the markers to another
 * paragraph. In the joined hunk, the word diff still matches the empty paragraphs when the
 * text around them is related. One pass, linear in the steps.
 * The new text is then one run of inserted content (`w:ins`, CT_RunTrackChange, ECMA-376
 * Part 1, 17.13.5.18) and inserted paragraph marks (`w:ins` in the mark's `w:rPr`,
 * CT_TrackChange, Part 1, 17.13.5.20), and the old text one run of deleted content (`w:del`,
 * Part 1, 17.13.5.14) and deleted paragraph marks (Part 1, 17.13.5.15).
 */
function joinAcrossEmptyPairs(steps: Step[]): void {
  const out: Step[] = [];
  let i = 0;
  while (i < steps.length) {
    const step = steps[i]!;
    const last = out[out.length - 1];
    let j = i;
    while (j < steps.length && emptyPair(steps[j]!)) j++;
    const next = steps[j];
    if (last?.kind === 'hunk' && j > i && next?.kind === 'hunk' && !oppositeSides(last, next)) {
      // The empty pairs and the next hunk join the open hunk.
      for (const pair of steps.slice(i, j) as Extract<Step, { kind: 'pair' }>[]) {
        last.base.push(pair.base);
        last.revised.push(pair.revised);
      }
      pushAll(last.base, next.base);
      pushAll(last.revised, next.revised);
      i = j + 1;
      continue;
    }
    out.push(step);
    i++;
  }
  steps.length = 0;
  pushAll(steps, out);
}

function foldTrailingPair(steps: Step[]): void {
  const last = steps[steps.length - 1];
  const before = steps[steps.length - 2];
  if (last?.kind !== 'hunk' || before?.kind !== 'pair') return;
  if (before.base.kind !== 'paragraph' || before.revised.kind !== 'paragraph') return;
  const base = last.base[last.base.length - 1];
  const revised = last.revised[last.revised.length - 1];
  if (base?.kind === 'paragraph' && revised?.kind === 'paragraph') return;
  steps.splice(steps.length - 2, 2, {
    kind: 'hunk',
    base: [before.base, ...last.base],
    revised: [before.revised, ...last.revised],
  });
}

function emitPair(base: Unit, revised: Unit, ctx: EmitContext, last = false): string {
  if (base.kind === 'paragraph' && revised.kind === 'paragraph')
    return emitHunk([base], [revised], last ? base : null, last ? revised : null, ctx);
  if (base.kind === 'table' && revised.kind === 'table') {
    const copy = identicalCopy(base.node, revised.node, ctx);
    return copy ?? compareTable(base.node, revised.node, ctx);
  }
  if (base.kind === 'sdt' && revised.kind === 'sdt') {
    const copy = identicalCopy(base.node, revised.node, ctx);
    return copy ?? compareSdt(base.node, revised.node, ctx);
  }
  // Equal opaque content: the original's copy references the output's own relationships.
  return ctx.base.serialize(base.node);
}

/** References whose content lives in another part, which the serialized block does not show. */
const OUTSIDE_CONTENT =
  /<(?:[\w.-]+:)?(?:footnoteReference|endnoteReference|commentReference|commentRangeStart)\b/;

/**
 * The original's copy of a block that is the same in both documents, relationships resolved,
 * or null. A block that references notes or comments always compares, so their content does.
 */
function identicalCopy(base: BlockUnit['node'], revised: BlockUnit['node'], ctx: EmitContext) {
  const before = ctx.base.raw(base);
  if (OUTSIDE_CONTENT.test(before)) return null;
  const after = ctx.revised.raw(revised);
  if (ctx.base.keyOf(before) !== ctx.revised.keyOf(after)) return null;
  return ctx.base.remap(before);
}

function tokensOf(
  units: readonly Unit[],
  last: Unit | null,
  moves: Moves,
  names: SignatureNames
): Token[] {
  const out: Token[] = [];
  for (const unit of units) {
    const end = moves.get(unit);
    // A moved paragraph is one token that matches nothing in its hunk.
    if (end && unit.kind === 'paragraph')
      out.push({ kind: 'move', key: `\u0004${end.kind}:${end.name}`, unit, end });
    else if (unit.kind === 'paragraph') paragraphTokens(unit, unit === last, out, names);
    else out.push({ kind: 'block', key: unit.key, unit });
  }
  return out;
}

function emitHunk(
  base: readonly Unit[],
  revised: readonly Unit[],
  lastBase: Unit | null,
  lastRevised: Unit | null,
  ctx: EmitContext,
  moves: Moves = NO_MOVES
): string {
  const anchors = controlAnchors(base, revised, ctx);
  if (anchors.length === 0) return emitTokens(base, revised, lastBase, lastRevised, ctx, moves);
  // The content on each side of a pair stays on that side in both documents.
  let out = '';
  let fromBase = 0;
  let fromRevised = 0;
  for (const [i, j] of anchors) {
    out += emitTokens(
      base.slice(fromBase, i),
      revised.slice(fromRevised, j),
      lastBase,
      lastRevised,
      ctx,
      moves
    );
    out += compareBlockPair(base[i] as BlockUnit, revised[j] as BlockUnit, ctx);
    fromBase = i + 1;
    fromRevised = j + 1;
  }
  return (
    out +
    emitTokens(base.slice(fromBase), revised.slice(fromRevised), lastBase, lastRevised, ctx, moves)
  );
}

/** One run of units without a control pair: a token-level diff of both sides. */
function emitTokens(
  base: readonly Unit[],
  revised: readonly Unit[],
  lastBase: Unit | null,
  lastRevised: Unit | null,
  ctx: EmitContext,
  moves: Moves
): string {
  if (base.length === 0 && revised.length === 0) return '';
  // One set of names for both sides: equal signatures must get equal names.
  const names = new SignatureNames();
  const a = tokensOf(base, lastBase, moves, names);
  const b = tokensOf(revised, lastRevised, moves, names);
  const ops = deletedBlocksFirst(
    pairBlocks(
      replaceWholeParagraphs(
        dropSparseMatches(
          coalesceGaps(
            alignParagraphMarks(
              slideLeft(
                // Paragraph marks and blocks separate: past the edit limit, each paragraph pair
                // is diffed on its own when both sides keep the same marks and blocks.
                diffKeysBySeparators(
                  a.map((token) => token.key),
                  b.map((token) => token.key),
                  (index) => a[index]!.kind !== 'text',
                  (index) => b[index]!.kind !== 'text'
                ),
                a
              ),
              a,
              b
            ),
            a,
            b
          ),
          a,
          b,
          base.length > 1 || revised.length > 1
        ),
        a,
        b
      ),
      a,
      b
    ),
    a,
    b
  );
  let out = '';
  let items: Item[] = [];
  let deferred = '';
  // A block cannot sit inside the open paragraph, so it waits for the paragraph's mark. A block
  // only one document has may go first instead when the open paragraph holds nothing of that
  // document: the other document's content vanishes with the block on review, so both orders
  // stay as they were. Waiting would put that document's later content before the block.
  const block = (xml: string, side: 'base' | 'revised' | 'both' = 'both') => {
    const own = side === 'base' ? INSERTED : DELETED;
    if (
      items.length === 0 ||
      (side !== 'both' && deferred === '' && items.every((item) => own.has(item.mark)))
    )
      out += xml;
    else deferred += xml;
  };
  const closeParagraph = (
    mark: 'eq' | 'ins' | 'del',
    baseUnit: ParagraphUnit | null,
    revisedUnit: ParagraphUnit | null
  ) => {
    const trailing =
      (baseUnit && mark !== 'ins' ? baseUnit.trailingMarkers.join('') : '') +
      (revisedUnit && revisedUnit !== baseUnit && mark !== 'del'
        ? revisedUnit.trailingMarkers.join('')
        : '');
    // References that left a table before this paragraph's mark go into this paragraph.
    const carried = ctx.state.carriedReferences;
    ctx.state.carriedReferences = '';
    out += paragraphXml(
      paragraphProperties(mark, baseUnit, revisedUnit, ctx),
      emitContent(items, ctx) + carried + trailing
    );
    items = [];
    out += deferred;
    deferred = '';
  };
  const changedText = (token: TextToken, mark: 'ins' | 'del') => {
    // A simple field with field data keeps its shell, data included, when all of its result
    // is accepted or rejected away: such a field's changes are not recorded.
    const atoms = token.unit.atoms;
    for (let k = token.from; k < token.to; k++)
      if (
        atoms[k]!.wrappers.some(
          (wrapper) => wrapper.key.startsWith('fldSimple|') && FIELD_DATA.test(wrapper.start)
        )
      ) {
        ctx.state.untracked++;
        break;
      }
    for (let k = token.from; k < token.to; k++) {
      let atom = atoms[k]!;
      if (atom.note && mark === 'del')
        ctx.state.deletedNotes.push({ kind: atom.note.kind, base: atom.note.id });
      if (atom.note && mark === 'ins') {
        ctx.state.newNotes.push({ kind: atom.note.kind, revised: atom.note.id });
        const id = notePlaceholder(atom.note.kind, atom.note.id);
        atom = { ...atom, xml: atom.xml.replace(/\bw:id="[^"]*"/, `w:id="${id}"`) };
      }
      if (atom.node) {
        const xml = objectWithBoxes(
          mark === 'del' ? atom : null,
          mark === 'ins' ? atom : null,
          ctx
        );
        atom = { ...atom, xml, delXml: xml };
      }
      items.push({ mark, atom, baseRPr: '', markers: atom.markers });
    }
  };
  for (const op of ops) {
    if (op.op === 'pair') {
      block(compareBlockPair(op.base, op.revised, ctx));
      continue;
    }
    if (op.op === 'eq') {
      const left = a[op.a]!;
      const right = b[op.b]!;
      if (left.kind === 'text' && right.kind === 'text' && inOtherControls(left, right, names)) {
        // Equal text in two different controls is content of each control: it leaves one and
        // enters the other, so each control keeps its own content on accept and on reject.
        changedText(left, 'del');
        changedText(right, 'ins');
      } else if (left.kind === 'text' && right.kind === 'text') {
        for (let k = 0; k < left.to - left.from; k++) {
          const baseAtom = left.unit.atoms[left.from + k]!;
          let atom = right.unit.atoms[right.from + k]!;
          if (baseAtom.note && atom.note) {
            // The output keeps the original's note; the two notes compare later.
            ctx.state.notePairs.push({
              kind: atom.note.kind,
              base: baseAtom.note.id,
              revised: atom.note.id,
            });
            atom = { ...atom, xml: baseAtom.xml };
          }
          if (baseAtom.node && atom.node)
            atom = { ...atom, xml: objectWithBoxes(baseAtom, atom, ctx) };
          else if (atom.kind === 'object' && baseAtom.kind === 'object' && !atom.note)
            // Equal objects (pictures, charts, embedded objects) keep the original's markup and
            // relationships, so an unchanged picture is not copied as a new part.
            atom = { ...atom, xml: baseAtom.xml, delXml: baseAtom.delXml };
          // Content control properties have no revision form: equal text inside the same
          // control with other properties takes the revised control, like a block control. (A
          // control added or removed around text keeps its shell on the other side.)
          items.push({
            mark: 'eq',
            atom,
            baseRPr: baseAtom.rPr,
            markers: [...baseAtom.markers, ...atom.markers],
          });
        }
      } else if (left.kind === 'mark' && right.kind === 'mark') {
        closeParagraph('eq', left.unit, right.unit);
      } else if (left.kind === 'block' && right.kind === 'block') {
        block(emitPair(left.unit, right.unit, ctx));
      }
      continue;
    }
    const token = op.op === 'del' ? a[op.a]! : b[op.b]!;
    const mark = op.op;
    if (token.kind === 'text') {
      changedText(token, mark);
    } else if (token.kind === 'mark') {
      if (token.key === END_KEY && (a.length === 0 || b.length === 0)) {
        // The final mark of an added or removed story.
        closeParagraph('eq', token.unit, token.unit);
      } else
        closeParagraph(
          mark,
          mark === 'del' ? token.unit : null,
          mark === 'ins' ? token.unit : null
        );
    } else if (token.kind === 'move') {
      block(
        movedParagraph(token.unit, token.end, ctx),
        token.end.kind === 'moveFrom' ? 'base' : 'revised'
      );
    } else {
      block(
        mark === 'del' ? deletedBlock(token.unit, ctx) : insertedBlock(token.unit, ctx),
        mark === 'del' ? 'base' : 'revised'
      );
    }
  }
  if (items.length > 0) {
    // Unreachable for well-formed containers, whose blocks always end in a paragraph mark.
    out += paragraphXml('', emitContent(items, ctx));
    ctx.state.untracked++;
  }
  return out + deferred;
}

/** Item marks of content that only the revised document has, and only the original has. */
const INSERTED: ReadonlySet<string> = new Set(['ins', 'moveTo']);
const DELETED: ReadonlySet<string> = new Set(['del', 'moveFrom']);

type HunkOp =
  DiffOp | { readonly op: 'pair'; readonly base: BlockUnit; readonly revised: BlockUnit };

/**
 * In a run of changes, a deleted and an inserted block of the same kind compare as a pair, in
 * order. The run is cut at each pair, so the content before a pair stays before it on both
 * sides: insertions, then deletions, then the pair.
 */
function pairBlocks(ops: readonly DiffOp[], a: readonly Token[], b: readonly Token[]): HunkOp[] {
  const out: HunkOp[] = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i]!.op === 'eq') {
      out.push(ops[i]!);
      i++;
      continue;
    }
    let j = i;
    while (j < ops.length && ops[j]!.op !== 'eq') j++;
    const run = ops.slice(i, j);
    const inserted = run.filter((op): op is Extract<DiffOp, { op: 'ins' }> => op.op === 'ins');
    const deleted = run.filter((op): op is Extract<DiffOp, { op: 'del' }> => op.op === 'del');
    let fromIns = 0;
    let fromDel = 0;
    // Deleted block positions by kind, each with a cursor: the scan stays linear.
    const blocksByKind = new Map<string, { positions: number[]; next: number }>();
    deleted.forEach((op, d) => {
      const candidate = a[op.a]!;
      if (candidate.kind !== 'block') return;
      const entry = blocksByKind.get(candidate.unit.kind) ?? { positions: [], next: 0 };
      entry.positions.push(d);
      blocksByKind.set(candidate.unit.kind, entry);
    });
    for (let k = 0; k < inserted.length; k++) {
      const token = b[inserted[k]!.b]!;
      if (token.kind !== 'block' || token.unit.kind === 'opaque') continue;
      const entry = blocksByKind.get(token.unit.kind);
      if (!entry) continue;
      while (entry.next < entry.positions.length && entry.positions[entry.next]! < fromDel)
        entry.next++;
      const match = entry.positions[entry.next] ?? -1;
      if (match < 0) continue;
      pushAll(out, inserted.slice(fromIns, k), deleted.slice(fromDel, match));
      out.push({
        op: 'pair',
        base: (a[deleted[match]!.a] as BlockToken).unit,
        revised: token.unit,
      });
      fromIns = k + 1;
      fromDel = match + 1;
    }
    pushAll(out, inserted.slice(fromIns), deleted.slice(fromDel));
    i = j;
  }
  return out;
}

/**
 * In a run of changes with a deleted block, inserted paragraphs that end in their own mark go
 * first, then the deletions up to the last deleted block, then the rest.
 * Inserted text without its mark opens a paragraph that a block cannot enter, so a deleted
 * block after it would land behind the deleted text that follows the block in the original.
 * That open text waits until after the block; whole inserted paragraphs do not need to. A
 * deleted table keeps its rows as deleted rows (`w:del` in `w:trPr`, CT_TrackChange, ECMA-376
 * Part 1, 17.13.5.12).
 */
function deletedBlocksFirst(
  ops: readonly HunkOp[],
  a: readonly Token[],
  b: readonly Token[]
): HunkOp[] {
  const out: HunkOp[] = [];
  let i = 0;
  while (i < ops.length) {
    const op = ops[i]!;
    if (op.op !== 'ins' && op.op !== 'del') {
      out.push(op);
      i++;
      continue;
    }
    let j = i;
    while (j < ops.length && (ops[j]!.op === 'ins' || ops[j]!.op === 'del')) j++;
    const run = ops.slice(i, j) as DiffOp[];
    const dels = run.filter((item) => item.op === 'del');
    let cut = -1;
    dels.forEach((item, k) => {
      if (item.op === 'del' && a[item.a]!.kind === 'block') cut = k;
    });
    const lastIns = [...run].reverse().find((item) => item.op === 'ins');
    const closed = lastIns !== undefined && b[lastIns.b]!.kind === 'mark';
    if (cut < 0 || !lastIns || closed) pushAll(out, run);
    else {
      const inss = run.filter((item) => item.op === 'ins');
      let closedUpTo = 0;
      inss.forEach((item, k) => {
        if (b[item.b]!.kind === 'mark') closedUpTo = k + 1;
      });
      pushAll(
        out,
        inss.slice(0, closedUpTo),
        dels.slice(0, cut + 1),
        inss.slice(closedUpTo),
        dels.slice(cut + 1)
      );
    }
    i = j;
  }
  return out;
}

/** The properties of a block content control, comparable across the two documents. */
function controlShell(unit: Unit, side: EmitContext['base']): string | null {
  if (unit.kind !== 'sdt') return null;
  const properties = childNamed(unit.node, 'sdtPr');
  return properties ? side.keyOf(side.raw(properties)) : '';
}

/**
 * The block content control pairs of a hunk, in order on both sides: each original control in
 * turn pairs with the next revised control after the previous pair that has the same
 * properties. The hunk is cut at each pair, so the two controls compare as a pair. A control
 * holds its own content, so content outside it in one document cannot be compared with content
 * inside it in the other, and no paragraph joins across a control that stays. Each shell is
 * read once, so the pass is linear in the hunk. Empty when the hunk has nothing else.
 */
function controlAnchors(
  base: readonly Unit[],
  revised: readonly Unit[],
  ctx: EmitContext
): (readonly [number, number])[] {
  if (base.length + revised.length <= 2) return [];
  // Revised positions by shell, each list with a cursor.
  const positions = new Map<string, { readonly at: number[]; next: number }>();
  revised.forEach((unit, j) => {
    const shell = controlShell(unit, ctx.revised);
    if (shell === null) return;
    const entry = positions.get(shell) ?? { at: [], next: 0 };
    entry.at.push(j);
    positions.set(shell, entry);
  });
  const anchors: (readonly [number, number])[] = [];
  if (positions.size === 0) return anchors;
  let after = -1;
  for (let i = 0; i < base.length; i++) {
    const shell = controlShell(base[i]!, ctx.base);
    const entry = shell === null ? undefined : positions.get(shell);
    if (!entry) continue;
    while (entry.next < entry.at.length && entry.at[entry.next]! <= after) entry.next++;
    const j = entry.at[entry.next];
    if (j === undefined) continue;
    entry.next++;
    anchors.push([i, j]);
    after = j;
  }
  return anchors;
}

function compareBlockPair(base: BlockUnit, revised: BlockUnit, ctx: EmitContext): string {
  if (base.kind === 'table') return compareTable(base.node, revised.node, ctx);
  return compareSdt(base.node, revised.node, ctx);
}

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** WordprocessingML blocks that hold content the compare cannot track. */
const CONTENT_BLOCKS = new Set(['altChunk', 'customXml', 'r', 'hyperlink', 'fldSimple']);

/**
 * Content the compare cannot track: an embedded chunk, a custom XML block, a stray run, or an
 * element of another vocabulary. Markers and misplaced properties carry no content.
 */
const holdsContent = (unit: BlockUnit) =>
  unit.node.namespaceUri !== W_NS || CONTENT_BLOCKS.has(unit.node.localName);

function deletedBlock(unit: BlockUnit, ctx: EmitContext): string {
  if (unit.kind === 'table') return compareTable(unit.node, null, ctx);
  if (unit.kind === 'sdt') return compareSdt(unit.node, null, ctx);
  // A marker of the original stays; untrackable content stays and refuses the compare.
  if (holdsContent(unit)) ctx.state.untracked++;
  return ctx.base.serialize(unit.node);
}

function insertedBlock(unit: BlockUnit, ctx: EmitContext): string {
  if (unit.kind === 'table') return compareTable(null, unit.node, ctx);
  if (unit.kind === 'sdt') return compareSdt(null, unit.node, ctx);
  // The revised document's comments are kept, so a range marker of one stays, with its id as
  // a placeholder that assembly numbers. Without it, the comment's start or end goes missing.
  if (isCommentRangeMarker(unit.node))
    return revisedCommentMarker(ctx.revised.serialize(unit.node));
  if (holdsContent(unit)) ctx.state.untracked++;
  return '';
}
