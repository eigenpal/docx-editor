/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * One wrapper element per wrapper: the characters of a wrapper agree on the revisions around it.
 *
 * Each character stores its own wrapper chain. A tracked deletion that strikes a whole inline
 * content control (`w:sdt`, CT_SdtRun, ECMA-376 Part 1 §17.5.2.31) puts the `w:del`
 * (CT_RunTrackChange, §17.13.5.14) around the control on every character it strikes. A peer
 * that concurrently types a suggestion inside the control never saw that strike, so its
 * characters hold the control with no revision around it. Grouping by chain then writes the
 * control three times, `del > sdt`, `sdt > ins`, `del > sdt`, all with one `w:id` (§17.5.2.18),
 * and each decision on the copies has a different meaning.
 *
 * So where the characters of one wrapper disagree on a revision around it, that revision goes
 * inside the wrapper, at its outer edge, for every character that holds it: the strike of the
 * whole control becomes a strike of its content (`w:sdtContent`, §17.5.2.36). Rejecting it
 * restores the one control with the text the peer suggested in it, and accepting it keeps the
 * control with that text, as concurrent typing in struck text without a wrapper stays out of
 * the strike. Characters that all agree keep the revision around the wrapper, so a strike of a
 * whole control that no one typed into still removes the control on accept.
 *
 * The rule reads shared state only. Every replica reads the same items, so every replica moves
 * the same revisions. A local edit never stores the move (`keepStoredWrappers`), so once the
 * characters agree again, as when the suggestion goes, the strike is around the control again.
 */
import type { ElementShell, LinearAttributes, LinearItem } from './paragraph-linear.ts';
import { isRevisionWrapper } from './paragraph-text-revisions.ts';

/** What makes two revisions in different characters one revision: its signature, else its ID. */
function revisionKey(attributes: LinearAttributes, at: number): string {
  return attributes.wrapSignatures?.[at] ?? `#${attributes.wrap[at]!.id}`;
}

/** The index of the wrapper with `id` in a chain that is not a revision, or -1. */
function wrapperAt(wrap: readonly ElementShell[], id: string): number {
  return wrap.findIndex((shell) => shell.id === id && !isRevisionWrapper(shell));
}

/** The keys of the revisions around the wrapper at `index`. */
function revisionsAround(attributes: LinearAttributes, index: number): string[] {
  const keys: string[] = [];
  for (let at = 0; at < index; at += 1) {
    if (isRevisionWrapper(attributes.wrap[at]!)) keys.push(revisionKey(attributes, at));
  }
  return keys;
}

/** Whether any chain holds a revision around a wrapper that is not one. */
function mayDisagree(items: readonly LinearItem[]): boolean {
  return items.some(({ attributes: { wrap } }) => {
    let revision = false;
    for (const shell of wrap) {
      if (isRevisionWrapper(shell)) revision = true;
      else if (revision) return true;
    }
    return false;
  });
}

/** The attributes with the revisions in `moved` put just inside the wrapper at `index`. */
function moveInside(
  attributes: LinearAttributes,
  index: number,
  moved: ReadonlySet<string>
): LinearAttributes {
  const order = attributes.wrap.map((_, at) => at);
  const lifted = order.filter(
    (at) =>
      at < index &&
      isRevisionWrapper(attributes.wrap[at]!) &&
      moved.has(revisionKey(attributes, at))
  );
  if (lifted.length === 0) return attributes;
  const kept = order.filter((at) => !lifted.includes(at));
  const wrapperPlace = kept.indexOf(index);
  const next = [...kept.slice(0, wrapperPlace + 1), ...lifted, ...kept.slice(wrapperPlace + 1)];
  const signatures = attributes.wrapSignatures;
  return Object.freeze({
    ...attributes,
    wrap: Object.freeze(next.map((at) => attributes.wrap[at]!)),
    ...(signatures ? { wrapSignatures: Object.freeze(next.map((at) => signatures[at]!)) } : {}),
  });
}

/**
 * The items with the characters of each wrapper agreeing on the revisions around it. Answers
 * `items` itself when no wrapper's characters disagree.
 */
export function agreeWrapperRevisions(items: readonly LinearItem[]): readonly LinearItem[] {
  if (!mayDisagree(items)) return items;
  let current = items.slice();
  let changed = false;
  // Each move puts a revision deeper in its chain, and chains are bounded, so this ends.
  for (let progress = true; progress;) {
    progress = false;
    for (let start = 0; start < current.length; start += 1) {
      for (const shell of current[start]!.attributes.wrap) {
        if (isRevisionWrapper(shell)) continue;
        // Only the first item of a span reads the span, so each span is read once per pass.
        const previous = current[start - 1];
        if (previous && wrapperAt(previous.attributes.wrap, shell.id) >= 0) continue;
        let end = start + 1;
        while (end < current.length && wrapperAt(current[end]!.attributes.wrap, shell.id) >= 0) {
          end += 1;
        }
        if (end - start < 2) continue;
        const around = current
          .slice(start, end)
          .map(({ attributes }) =>
            revisionsAround(attributes, wrapperAt(attributes.wrap, shell.id))
          );
        const shared = around.reduce((common, keys) => common.filter((key) => keys.includes(key)));
        const moved = new Set(around.flat().filter((key) => !shared.includes(key)));
        if (moved.size === 0) continue;
        // Characters of one run share one attributes object, and keep sharing the moved one,
        // so a writer encodes each run once.
        const memo = new Map<LinearAttributes, LinearAttributes>();
        for (let at = start; at < end; at += 1) {
          const item = current[at]!;
          let attributes = memo.get(item.attributes);
          if (!attributes) {
            attributes = moveInside(
              item.attributes,
              wrapperAt(item.attributes.wrap, shell.id),
              moved
            );
            memo.set(item.attributes, attributes);
          }
          if (attributes === item.attributes) continue;
          current[at] = { ...item, attributes } as LinearItem;
          progress = true;
          changed = true;
        }
      }
    }
    if (!progress) break;
    current = current.slice();
  }
  return changed ? current : items;
}
