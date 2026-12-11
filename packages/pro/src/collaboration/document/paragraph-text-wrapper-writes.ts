/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A local edit never stores the move that `agreeWrapperRevisions` makes when it reads.
 *
 * The reader puts a revision inside a wrapper while the wrapper's characters disagree on it, so
 * the editor's tree holds the moved chain. Written back, the move stays after the characters
 * agree again: when the peer's suggestion inside a control struck whole goes, the strike still
 * covers only the control's content, and an accept leaves an empty control instead of removing
 * it. So for a character the edit keeps, a wrapper list that differs from the stored one only
 * by revisions placed deeper inside other wrappers keeps the stored value. Every other change
 * of the list, such as a link added around the text or a revision moved out of a wrapper, is
 * still written, and so is every other attribute.
 */
import type { DocumentLimits } from './limits.ts';
import type { Step, Token } from './paragraph-text-diff.ts';
import { attributeSignature, decodeAttributes } from './paragraph-text.ts';
import { isRecord } from './paragraph-text-codec.ts';
import { isRevisionWrapper, parseJson, REVISION_PREFIX } from './paragraph-text-revisions.ts';

const KEY_WRAP = 'w';

/**
 * The wrapper entries of a `w` value without the revision lists they name (`r` and `x`), or
 * null for a value that does not read as a list.
 */
function wrapperData(value: string | undefined): string[] | null {
  const data = parseJson(value ?? '[]');
  if (!Array.isArray(data)) return null;
  return data.map((entry) => {
    if (!isRecord(entry)) return JSON.stringify(entry);
    const { r: _inside, x: _outside, ...wrapper } = entry;
    return JSON.stringify(wrapper);
  });
}

/**
 * Whether `after`'s wrapper chain is `before`'s with some revisions placed deeper inside other
 * wrappers, and no other change: every wrapper keeps its data, such as a control's properties
 * or a link's target, and the character holds the same revisions.
 */
function onlyRevisionsDeeper(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
  limits: DocumentLimits,
  paragraphId: string
): boolean {
  const stored = wrapperData(before[KEY_WRAP]);
  const wanted = wrapperData(after[KEY_WRAP]);
  if (!stored || !wanted || stored.join('\u0000') !== wanted.join('\u0000')) return false;
  const from = decodeAttributes(before, limits, paragraphId).wrap;
  const to = decodeAttributes(after, limits, paragraphId).wrap;
  if (from.length !== to.length) return false;
  const ids = (chain: typeof from, revisions: boolean) =>
    chain
      .filter((shell) => isRevisionWrapper(shell) === revisions)
      .map((shell) => shell.id)
      .join('\u0000');
  if (ids(from, false) !== ids(to, false)) return false;
  // A revision the reader lifts can pass one that stays around the wrapper, so the order of
  // the revisions may change; their set may not.
  const revisionSet = (chain: typeof from) =>
    chain
      .filter(isRevisionWrapper)
      .map((shell) => shell.id)
      .sort()
      .join('\u0000');
  if (revisionSet(from) !== revisionSet(to)) return false;
  // Each revision has at least as many other wrappers around it as before.
  const wrappersAround = (chain: typeof from, id: string) =>
    chain
      .slice(
        0,
        chain.findIndex((shell) => shell.id === id)
      )
      .filter((shell) => !isRevisionWrapper(shell)).length;
  return from
    .filter(isRevisionWrapper)
    .every((shell) => wrappersAround(to, shell.id) >= wrappersAround(from, shell.id));
}

/** Whether two values of one revision attribute name the same revision element. */
function sameRevision(stored: string, wanted: string): boolean {
  const left = parseJson(stored);
  const right = parseJson(wanted);
  return isRecord(left) && isRecord(right) && JSON.stringify(left.e) === JSON.stringify(right.e);
}

/**
 * The `after` tokens, with each kept character whose wrapper list changed only by the reader's
 * move taking its stored wrapper list. Answers `after` itself when none does.
 */
export function keepStoredWrappers(
  before: readonly Token[],
  after: Token[],
  steps: readonly Step[],
  limits: DocumentLimits,
  paragraphId: string
): Token[] {
  let kept: Token[] | null = null;
  const verdicts = new Map<string, boolean>();
  for (const step of steps) {
    if (step.op !== 'eq') continue;
    const was = before[step.before]!;
    const now = after[step.after]!;
    if (was.attributes === now.attributes) continue;
    const wanted = now.attributes[KEY_WRAP];
    const stored = was.attributes[KEY_WRAP];
    if (wanted === stored) continue;
    const key = JSON.stringify([
      attributeSignature(was.attributes),
      attributeSignature(now.attributes),
    ]);
    let keep = verdicts.get(key);
    if (keep === undefined) {
      keep = onlyRevisionsDeeper(was.attributes, now.attributes, limits, paragraphId);
      verdicts.set(key, keep);
    }
    if (!keep) continue;
    kept ??= after.slice();
    const { [KEY_WRAP]: _wanted, ...rest } = now.attributes;
    const attributes: Record<string, string> =
      stored === undefined ? rest : { ...rest, [KEY_WRAP]: stored };
    // A revision whose value changed only in its order among the revisions keeps the stored one.
    for (const key of Object.keys(rest)) {
      const storedValue = was.attributes[key];
      if (
        key.startsWith(REVISION_PREFIX) &&
        storedValue !== undefined &&
        sameRevision(storedValue, rest[key]!)
      ) {
        attributes[key] = storedValue;
      }
    }
    kept[step.after] = { ...now, attributes };
  }
  return kept ?? after;
}
