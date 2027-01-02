// A tracked insertion that gives a control its value, after its prompt is struck.

import { findNode, replaceChildren, type EditOptions } from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { withoutPlaceholderStyle } from './content-control-checkbox.ts';
import { canDropPromptFlag } from './content-control-decision-state.ts';
import { withoutPlaceholderFlag } from './named-placeholder-control.ts';
import { enclosingContentControls } from './tree-op-content-controls.ts';
import { isRunContent } from './placeholder-values.ts';
import { hasPlaceholderFlag } from './tree-op-nodes.ts';
import type { TreeDocOp, TreeOpResult } from './tree-op-types.ts';

/** The runs under `node` that show content: inserted runs count, and struck runs do not. */
function shownRuns(node: OoxmlNode | null | undefined): OoxmlElement[] {
  const runs: OoxmlElement[] = [];
  const pending: OoxmlNode[] = node ? [node] : [];
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (next.kind === 'textValue') continue;
    if (next.kind === 'revisionDelete' || next.kind === 'revisionMoveFrom') continue;
    if (next.kind === 'run') {
      if (next.children.some(isRunContent)) runs.push(next);
    } else pending.push(...next.children);
  }
  return runs;
}

/**
 * Whether the op can add content beside a struck prompt: a tracked insertion, a pasted fragment
 * (its blocks carry their own `w:ins`), or a new paragraph. Other direct insertions replace the
 * prompt of the control themselves.
 */
const addsBesideStruckPrompt = (op: TreeDocOp): op is TreeDocOp & { paragraphId: string } =>
  'paragraphId' in op &&
  (op.op === 'insertFragment' ||
    op.op === 'splitParagraph' ||
    ('revision' in op && op.revision !== undefined));

/**
 * `apply`, and then the flags that its result makes wrong. Suggesting mode strikes the prompt of a
 * block, row or cell control (CT_SdtBlock, CT_SdtRow and CT_SdtCell, ECMA-376 Part 1,
 * §§17.5.2.29, 17.5.2.30 and 17.5.2.32) and then inserts the new content. The control holds a
 * value from then on, so `w:showingPlcHdr` (§17.5.2.39) goes if a rejection can find the prompt
 * and set the flag again (`content-control-decision-state.ts`). The new runs do not take the
 * character style of the prompt.
 */
export function withProposedControlValues(
  part: OoxmlPart,
  op: TreeDocOp,
  options: EditOptions | undefined,
  apply: () => TreeOpResult
): TreeOpResult {
  if (!addsBesideStruckPrompt(op)) return apply();
  const { paragraphId } = op;
  // A control around this one keeps its flag: an edit never replaces a nested value.
  const owner = enclosingContentControls(part, paragraphId).at(-1);
  if (!owner || !hasPlaceholderFlag(owner)) return apply();
  if (shownRuns(findNode(part, paragraphId)).length > 0) return apply();
  const prompt = new Set(shownRuns(owner).map((run) => run.id));
  const result = apply();
  const control = result.ok ? findNode(result.part, owner.id) : null;
  if (!result.ok || !control) return result;
  const added = shownRuns(control).filter((run) => !prompt.has(run.id));
  // A new paragraph is a value too. Any other op can add nothing.
  if (added.length === 0 && op.op !== 'splitParagraph') return result;
  let current = result.part;
  // A prompt that a rejection cannot find again keeps its flag until an acceptance removes it.
  if (canDropPromptFlag(owner, options)) {
    const unflagged = withoutPlaceholderFlag(current, control, paragraphId, options);
    if (!unflagged) return result;
    current = unflagged.part;
  }
  for (const run of added) {
    const properties = run.children.find((child) => child.kind === 'runProperties');
    const kept = withoutPlaceholderStyle(properties, options?.placeholderStyle?.());
    if (!properties || kept === properties) continue;
    const children = run.children.flatMap((child) =>
      child === properties ? (kept ? [kept] : []) : [child]
    );
    const styled = replaceChildren(current, run.id, children, options);
    if (styled.ok) current = styled.part;
  }
  return { ...result, part: current };
}
