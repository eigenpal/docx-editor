import { trailingPart } from './surface-format-preview.ts';
import { openTreeSessionViewFromPackage } from '../binding/tree-session.ts';
import { backspaceBoundary, nextGraphemeBoundary } from '../layout/grapheme.ts';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import { withPart, type OoxmlPackage } from '../store/package/ooxml-package.ts';
import type { OoxmlPart, OoxmlElement } from '../store/package/ooxml-tree.ts';
import { paragraphTextOf } from '../store/store/paragraph-model-text.ts';
import { applyTreeOp } from '../store/store/tree-ops.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import { wholeBodyRemoval, wholeBodyReplacement } from '../store/store/whole-body-removal.ts';
import { routePaste } from './clipboard-paste-router.ts';
import { insertableText, paragraphSplitOffsets } from './clipboard-plain-text.ts';
import { typedInsertText } from './content-control-prompt-landing.ts';
import { selectionsEqual } from './dom-selection.ts';
import { replacementFormatOps } from './surface-replacement-format.ts';

export type BreakCommand = 'splitParagraph' | 'insertLineBreak' | 'insertPageBreak';
export type InputCommand = BreakCommand | 'cut' | 'deleteBackward' | 'deleteForward';
export type FollowUp = { replay(): void } & (
  | { readonly command: InputCommand }
  | { readonly command: 'format'; ops(part: OoxmlPart): readonly TreeDocOp[] }
  | { readonly command: 'paste'; readonly text: string; readonly html: string | null }
);

interface Preview {
  readonly part: OoxmlPart;
  readonly caret: SemanticSelection;
  /** A caret edit on the first screen keeps all the unedited pages. */
  readonly keepTail: boolean;
  readonly tailStart?: string;
}

export interface Input extends Preview {
  readonly before: SemanticSelection;
  caret: SemanticSelection;
  readonly moves: (() => void)[];
  readonly text: string;
  readonly action?: FollowUp;
  readonly layout: SemanticLayout;
}
interface Prefix {
  readonly range: SemanticSelection;
  readonly prefix: OoxmlPart;
  readonly prefixIds: readonly string[];
}

function placed(part: OoxmlPart, at: SemanticPosition, keepTail: boolean): Preview {
  return { part, caret: { anchor: at, head: at }, keepTail };
}

// The draft needs only the formatted ends of the selection. The complete
// command still runs on the real part. Provisional node ids never leave here.
// Replacement keeps the first w:p (CT_P, ECMA-376 Part 1 §17.3.1.22).
// Delete keeps the last one and its paragraph mark.
function bookends(job: Prefix) {
  const part = job.prefix;
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return null;
  const first = body.children[0];
  if (first?.kind !== 'paragraph') return null;
  const plain = {
    ...first,
    children: first.children.filter(
      (child) => child.kind !== 'bookmarkStart' && child.kind !== 'bookmarkEnd'
    ),
  };
  const tail = body.children.at(-1)?.localName === 'sectPr' ? -2 : -1;
  const ends = { ...body, children: [plain, ...body.children.slice(tail)] };
  const root = {
    ...part.root,
    children: part.root.children.map((n) => (n === body ? ends : n)),
  } as OoxmlElement;
  return { ...part, root };
}

function joinAtEdge(previous: Preview, back: boolean): Preview | null {
  const {
    part,
    caret: { head },
    keepTail,
  } = previous;
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return null;
  const i = body.children.findIndex((p) => p.id === head.paragraphId);
  const first = body.children[back ? i - 1 : i];
  const second = body.children[back ? i : i + 1];
  if (first?.kind !== 'paragraph' || second?.kind !== 'paragraph') return null;
  // Backspace can remove an indent or a number before joining.
  if (
    back &&
    second.children.some(
      (child) =>
        child.kind === 'paragraphProperties' &&
        child.children.some((p) => p.localName === 'numPr' || p.localName === 'ind')
    )
  )
    return null;
  const offset = paragraphTextOf(part, first.id)?.length;
  if (offset === undefined) return null;
  const joined = applyTreeOp(part, {
    op: 'joinParagraphs',
    firstId: first.id,
    secondId: second.id,
  });
  return joined.ok ? placed(joined.part, { paragraphId: first.id, offset }, keepTail) : null;
}

function editAt(previous: Preview, text: string, command?: InputCommand): Preview | null {
  const {
    part,
    keepTail,
    caret: { head: at },
  } = previous;
  const anchor = previous.caret.anchor;
  if (anchor.paragraphId !== at.paragraphId) return null;
  if (anchor.offset !== at.offset) {
    const start = Math.min(anchor.offset, at.offset);
    const clipped = applyTreeOp(part, {
      op: 'deleteText',
      paragraphId: at.paragraphId,
      start,
      end: Math.max(anchor.offset, at.offset),
    });
    if (!clipped.ok) return null;
    const collapsed = placed(clipped.part, { ...at, offset: start }, keepTail);
    return command === 'deleteBackward' || command === 'deleteForward'
      ? collapsed
      : editAt(collapsed, text, command);
  }
  let op: TreeDocOp;
  switch (command) {
    case 'deleteBackward':
    case 'deleteForward': {
      const current = paragraphTextOf(part, at.paragraphId);
      if (current === null) return null;
      const start =
        command === 'deleteBackward' ? backspaceBoundary(current, at.offset) : at.offset;
      const end =
        command === 'deleteForward' ? nextGraphemeBoundary(current, at.offset) : at.offset;
      if (start === end) return joinAtEdge(previous, command === 'deleteBackward');
      op = { op: 'deleteText', paragraphId: at.paragraphId, start, end };
      break;
    }
    case 'insertPageBreak':
      op = { op: 'insertPageBreak', ...at, ownParagraph: true };
      break;
    case 'insertLineBreak':
    case 'splitParagraph':
      // w:br (CT_Br, ECMA-376 Part 1 §17.3.3.1).
      op = { op: command === 'insertLineBreak' ? 'insertHardBreak' : command, ...at };
      break;
    case 'cut':
      return null;
    default:
      if (!text) return null;
      op = typedInsertText(at, text, undefined);
  }
  const edited = applyTreeOp(part, op);
  if (!edited.ok) return null;
  const { caret, split } = edited.effect;
  const offset =
    op.op === 'deleteText'
      ? op.start
      : op.op === 'insertHardBreak'
        ? at.offset + 1
        : !command
          ? at.offset + text.length
          : 0;
  return placed(
    edited.part,
    {
      paragraphId: caret?.paragraphId ?? split?.tail ?? at.paragraphId,
      offset: caret?.offset ?? offset,
    },
    keepTail
  );
}

function replaceText(
  source: OoxmlPart,
  plan: NonNullable<ReturnType<typeof wholeBodyReplacement>>,
  lines: string[]
): Preview | null {
  const from = plan.collapseTo;
  const text = lines.join('');
  let result = plan.remaining;
  if (text) {
    const insert = typedInsertText(from, text, undefined);
    const ops = [
      insert,
      ...replacementFormatOps({
        part: source,
        from,
        to: plan.end,
        ops: [...plan.ops, insert],
        landing: from,
        length: text.length,
      }),
    ];
    for (const op of ops) {
      const applied = applyTreeOp(result, op);
      if (!applied.ok) return null;
      result = applied.part;
    }
  }
  if (lines.length > 1) {
    const edited = applyTreeOp(result, {
      op: 'splitParagraphMany',
      paragraphId: from.paragraphId,
      offsets: paragraphSplitOffsets(lines, from.offset),
    });
    if (!edited.ok) return null;
    const body = edited.part.root.children.find((n) => n.kind === 'body');
    if (body?.kind !== 'body') return null;
    const last = body.children.at(body.children.at(-1)?.localName === 'sectPr' ? -2 : -1);
    if (last?.kind !== 'paragraph') return null;
    return placed(edited.part, { paragraphId: last.id, offset: lines.at(-1)!.length }, false);
  }
  return placed(result, { ...from, offset: from.offset + text.length }, false);
}

function pastePreview(
  pkg: OoxmlPackage,
  source: OoxmlPart,
  plan: NonNullable<ReturnType<typeof wholeBodyReplacement>>,
  action: Extract<FollowUp, { command: 'paste' }>
): Preview | null {
  // A full clipboard export or a large external import belongs to the
  // ordinary paste path. Do not decode it twice to show an interim frame.
  if (action.text.length > 4096 || (action.html?.length ?? 0) > 65536) return null;
  let preview: Preview | null = null;
  routePaste(
    {
      richLaneOpen: true,
      pasteFragment(fragmentBytes, lastMarkCovered) {
        const opened = openTreeSessionViewFromPackage({ ok: true, package: withPart(pkg, source) });
        if (!opened.ok) return 'refused';
        const landed = opened.session.applyFragmentPaste(
          { kind: 'body' },
          {
            ...plan.collapseTo,
            fragmentBytes,
            lastMarkCovered,
            priorOps: plan.ops,
          }
        );
        if (!landed.ok || !landed.end) return 'refused';
        preview = placed(opened.session.part(), landed.end, false);
        return true;
      },
      insertPlainText(plain) {
        preview = replaceText(source, plan, insertableText(plain).split('\n'));
      },
    },
    { html: action.html, text: action.text, forcePlain: false }
  );
  return preview;
}

export function previewInput(
  pkg: OoxmlPackage,
  job: Prefix,
  range: SemanticSelection,
  previous: Input | undefined,
  text: string,
  action?: FollowUp
): Preview | null {
  if (action?.command === 'format') {
    // Apply the same w:rPr (CT_RPr, §17.3.2.28) edits to the preview
    // and rebuild the ops on the committed part when replaying.
    let part = job.prefix;
    const ops = action.ops(part);
    if (!ops.length) return null;
    for (const op of ops) {
      const result = applyTreeOp(part, op);
      if (!result.ok) return null;
      part = result.part;
    }
    return { part, caret: range, keepTail: true };
  }
  const command = action?.command;
  if (previous) {
    if (command === 'paste') return null;
    const next = editAt(previous, text, command);
    return next && previous.tailStart ? { ...next, tailStart: previous.tailStart } : next;
  }
  if (!selectionsEqual(job.range, range)) {
    const { head, anchor } = range;
    if (
      command === 'paste' ||
      anchor.paragraphId !== head.paragraphId ||
      anchor.offset !== head.offset
    )
      return null;
    if (job.prefixIds.includes(head.paragraphId))
      return editAt(placed(job.prefix, head, true), text, command);
    const suffix = trailingPart(job.prefix, head.paragraphId);
    if (!suffix) return null;
    const next = editAt(placed(suffix, head, false), text, command);
    return next && { ...next, tailStart: head.paragraphId };
  }
  const source = bookends(job);
  if (!source) return null;
  const deleting = command === 'cut' || command === 'deleteBackward' || command === 'deleteForward';
  const plan = (deleting ? wholeBodyRemoval : wholeBodyReplacement)(source, job.range);
  if (!plan) return null;
  const cleared = placed(plan.remaining, plan.collapseTo, false);
  if (deleting) return cleared;
  if (action?.command === 'paste') return pastePreview(pkg, source, plan, action);
  if (action) return editAt(cleared, text, action.command);
  return text ? replaceText(source, plan, [text]) : null;
}
