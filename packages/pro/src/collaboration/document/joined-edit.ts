/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { LogicalId } from './identity.ts';
import { spliceStartIn } from './paragraph-text-splice.ts';
import type { DocumentRegistry } from './registry.ts';
import { nodeRecordJoinedAfter } from './schema.ts';
import { diffTokens, tokensOfParagraph, tokensOfText, type Token } from './paragraph-text-diff.ts';
import { decodeAttributes, encodeAttributes } from './paragraph-text.ts';
import type { InlinePlan } from './paragraph-text-writer.ts';
import { placeFollowingText } from './paragraph-text-placement.ts';

/**
 * The root of the story a node is in: the part root its parents lead to. Empty for a node
 * with no parent edge yet, which a paragraph this edit created has until the edit ends.
 */
export function storyRootOf(registry: DocumentRegistry, id: LogicalId): string {
  if (registry.parentOf(id) === null) return '';
  let at: LogicalId = id;
  for (let depth = 0; depth < registry.limits.maxTreeDepth; depth += 1) {
    const parent = registry.parentOf(at);
    if (parent === null) return at;
    at = parent;
  }
  return at;
}

/**
 * A join can display a whole right paragraph inside its predecessor without
 * moving its characters. Keep plain edits in their original w:p (CT_P, §17.3.1.22).
 * Undo then restores both sides, including formatting on w:r (CT_R, §17.3.2.25)
 * and edits to w:t (CT_Text, §17.3.3.31). Structural edits still need adoption.
 */
export function splitJoinedEdit(
  registry: DocumentRegistry,
  plan: InlinePlan,
  encoded: ReadonlyMap<LogicalId, Token[]>
): { id: LogicalId; after: Token[]; offset: number | undefined }[] | undefined {
  if (plan.paragraphs.length !== 1 || plan.embedsBefore.size) return;
  const { id, after } = plan.paragraphs[0]!;
  if (!registry.inline.follow.hasIncoming(id)) return;
  const left = registry.inline.textOf(id);
  if (!left) return;
  const shown = registry.inline.viewOf(id).shown(left);
  if (shown.hidden.size || shown.identities.moved.includes(true) || shown.incoming.length !== 1)
    return;
  const piece = shown.incoming[0]!;
  const source = piece.source;
  const join = nodeRecordJoinedAfter(registry.schema.nodes.get(source));
  // An originally empty destination has no anchor. Its incoming pieces can
  // still reorder as more joins arrive. A deleted anchor retains its identity.
  if (!left.length && !join?.identity) return;
  if (source === id || registry.replacedByOf(source) !== id || !join) return;
  const right = registry.inline.textOf(source);
  if (
    !right ||
    registry.inline.viewOf(source).shown(right).identities.moved.includes(true) ||
    piece.positions.length !== right.length ||
    piece.positions.some((pos, i) => pos !== i)
  )
    return;
  const placement = placeFollowingText(shown);
  if (
    left.length &&
    !placement.atEnd.length &&
    !placement.atPosition.get(left.length - 1)?.after.length
  )
    return;
  const limits = registry.limits;
  const before = tokensOfText(left, undefined, { limits, paragraphId: id }).concat(
    tokensOfText(right, undefined, { limits, paragraphId: source })
  );
  const tokens = encoded.get(id) ?? tokensOfParagraph(after, limits);
  const plain = (token: Token) => typeof token.insert === 'string' && token.trail === '[]';
  if (!tokens.every(plain) || !before.every(plain)) return;
  // A new character at the boundary belongs to the left. Inside the
  // right span, even a new run belongs to the paragraph that supplied it.
  let split = 0;
  let cursor = 0;
  // The destination tags IDs that belong to the incoming paragraph.
  // Preserve the exact splice so peers can delete different equal letters.
  const offset =
    plan.splice && spliceStartIn(after, plan.splice, (value) => registry.inline.shownId(id, value));
  for (const step of diffTokens(before, tokens, true, offset)) {
    if (step.op !== 'ins') cursor = step.before + 1;
    if (step.op !== 'del' && cursor <= left.length) split++;
  }
  // Characters of a run share attributes. Rebase their relative IDs once per run.
  let previous: Token['attributes'] | undefined;
  let rebased: Token['attributes'];
  const suffix = tokens.slice(split).map((token) => {
    if (previous !== token.attributes) {
      previous = token.attributes;
      rebased = encodeAttributes(decodeAttributes(previous, limits, id), source, limits);
    }
    return { ...token, attributes: rebased };
  });
  return [
    { id, after: tokens.slice(0, split), offset },
    {
      id: source,
      after: suffix,
      offset: offset === undefined ? undefined : Math.max(0, offset - left.length),
    },
  ];
}
