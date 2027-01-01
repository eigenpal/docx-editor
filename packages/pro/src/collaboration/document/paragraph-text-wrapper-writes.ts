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
 *
 * The same holds for the one copy of a control's properties that all its characters show
 * (`agreeControlProperties`). Two suggested values each keep their own `w:sdtPr` (CT_SdtPr,
 * §17.5.2.38), so that taking one of them out leaves the other with its own properties.
 */
import { dividedControls } from './control-one-element.ts';
import { isSymbol } from './control-texts.ts';
import { asLogicalId } from './identity.ts';
import type { DocumentLimits } from './limits.ts';
import type { DocumentRegistry } from './registry.ts';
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
    return entryData(entry);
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

/** A wrapper entry without its revision lists, as one string. */
function entryData(entry: Record<string, unknown>): string {
  const { r: _inside, x: _outside, ...wrapper } = entry;
  return JSON.stringify(wrapper);
}

/** The ID of the `w:t` that holds a character. */
function textIdOf({ attributes }: Token): unknown {
  const text = parseJson(attributes.t ?? 'null');
  return isRecord(text) ? text.i : undefined;
}

/**
 * The new `w:t` (CT_Text, §17.3.3.31) that hold characters of several old ones: a value that
 * somebody sets over two values. Its characters take the properties that come with it.
 */
function composedTexts(
  before: readonly Token[],
  after: readonly Token[],
  steps: readonly Step[]
): ReadonlySet<unknown> {
  const known = new Set(before.map(textIdOf));
  const sources = new Map<unknown, unknown>();
  const composed = new Set<unknown>();
  for (const step of steps) {
    if (step.op !== 'eq') continue;
    const text = textIdOf(after[step.after]!);
    if (text === undefined || known.has(text)) continue;
    const source = textIdOf(before[step.before]!);
    if (!sources.has(text)) sources.set(text, source);
    else if (sources.get(text) !== source) composed.add(text);
  }
  return composed;
}

/**
 * The `after` tokens, with each kept character that shows another character's copy of a
 * control's properties holding its own copy. Answers `after` itself when none does.
 *
 * Only the copy that the reader shows is taken back. A character that got any other value got
 * it from this edit, such as a decision that returns the properties of the value it keeps.
 */
function keepStoredCopies(
  before: readonly Token[],
  after: Token[],
  steps: readonly Step[],
  registry: DocumentRegistry,
  paragraphId: string
): Token[] {
  const divided = dividedControls(
    before,
    ({ attributes }) => decodeAttributes(attributes, registry.limits, paragraphId),
    ({ insert }) =>
      typeof insert === 'string' || ('n' in insert && isSymbol(registry, asLogicalId(insert.n)))
  );
  if (divided.length === 0) return after;
  const composed = composedTexts(before, after, steps);
  let kept: Token[] | null = null;
  for (const step of steps) {
    if (step.op !== 'eq') continue;
    if (composed.has(textIdOf(after[step.after]!))) continue;
    const was = before[step.before]!.attributes[KEY_WRAP];
    const now = after[step.after]!;
    const wanted = now.attributes[KEY_WRAP];
    if (was === undefined || wanted === undefined || was === wanted) continue;
    const spans = divided.filter(({ start, end }) => start <= step.before && step.before < end);
    if (spans.length === 0) continue;
    const stored = parseJson(was);
    const next = parseJson(wanted);
    if (!Array.isArray(stored) || !Array.isArray(next) || stored.length !== next.length) continue;
    let changed = false;
    const entries = next.map((entry, at) => {
      const own = stored[at];
      if (!isRecord(entry) || !isRecord(own)) return entry;
      const data = entryData(entry);
      if (data === entryData(own) || !spans.some(({ shown }) => shown.signature === data)) {
        return entry;
      }
      changed = true;
      const { r: _inside, x: _outside, ...wrapper } = own;
      return {
        ...wrapper,
        ...(entry.r === undefined ? {} : { r: entry.r }),
        ...(entry.x === undefined ? {} : { x: entry.x }),
      };
    });
    if (!changed) continue;
    kept ??= after.slice();
    kept[step.after] = {
      ...now,
      attributes: { ...now.attributes, [KEY_WRAP]: JSON.stringify(entries) },
    };
  }
  return kept ?? after;
}

/** Whether two values of one revision attribute name the same revision element. */
function sameRevision(stored: string, wanted: string): boolean {
  const left = parseJson(stored);
  const right = parseJson(wanted);
  return isRecord(left) && isRecord(right) && JSON.stringify(left.e) === JSON.stringify(right.e);
}

/**
 * `tokens`, with neighbors that have equal attributes holding one attributes object, as a decoded
 * paragraph does. Readers of tokens take the characters that share one object as one stretch.
 */
function shareAttributes(tokens: readonly Token[]): Token[] {
  const shared: Token[] = [];
  let last: { readonly attributes: Token['attributes']; signature: string | null } | null = null;
  for (const token of tokens) {
    const { attributes } = token;
    if (last && last.attributes !== attributes) {
      const signature = attributeSignature(attributes);
      last.signature ??= attributeSignature(last.attributes);
      if (signature === last.signature) {
        shared.push({ ...token, attributes: last.attributes });
        continue;
      }
      last = { attributes, signature };
    }
    last ??= { attributes, signature: null };
    shared.push(token);
  }
  return shared;
}

/**
 * The `after` tokens, with each kept character whose wrapper list changed only by the reader's
 * move taking its stored wrapper list. Answers `shownAfter` itself when none does.
 */
export function keepStoredWrappers(
  before: readonly Token[],
  shownAfter: Token[],
  steps: readonly Step[],
  registry: DocumentRegistry,
  paragraphId: string
): Token[] {
  const { limits } = registry;
  const wrapsChanged = steps.some(
    (step) =>
      step.op === 'eq' &&
      before[step.before]!.attributes[KEY_WRAP] !== shownAfter[step.after]!.attributes[KEY_WRAP]
  );
  if (!wrapsChanged) return shownAfter;
  const after = keepStoredCopies(before, shownAfter, steps, registry, paragraphId);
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
  const written = kept ?? after;
  return written === shownAfter ? shownAfter : shareAttributes(written);
}
