/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Read back an edit that the browser applied with no `beforeinput` first.
//
// Every edit the surface handles arrives as a `beforeinput`, which it prevents and applies to
// the model. `document.execCommand('insertText')` is different: Chromium and Gecko apply it to
// the DOM and fire only `input`. Proofing extensions apply their fixes this way, so without this
// lane a fix showed on the page until the next repaint and never reached the document.
//
// The lane reads the paragraph that holds the browser's caret, finds the differing middle with
// `changedMiddle`, selects that range in the model, and replaces it through the surface's
// own typing path. Undo, tracked changes, protection, and collaboration then apply as they do
// to typed text. A loose text node that Gecko writes beside a paragraph is read back too.
// When the readback sees no change, the text that the event names replaces the model
// selection. Otherwise the paragraph is repainted from the document.

import type {
  ProofingHost,
  ProofingSelection,
  ProofingSpanChanges,
} from '@docx-editor.dev/core/editor';

/** The part of the surface that the readback drives. */
export type UnannouncedInputDeps = Pick<
  ProofingHost,
  | 'pages'
  | 'textOf'
  | 'selection'
  | 'setSelection'
  | 'type'
  | 'deleteSelection'
  | 'repaint'
  | 'around'
  | 'paintedText'
  | 'typingPending'
>;

/**
 * Edits the lane reads back. A format or history `input` has no text to read. An `input` with
 * no `inputType` is a synthetic event from a writer that changed the text nodes itself.
 */
const TEXT_INPUT = /^(insert|delete|$)/;

/** @internal */
export function bindUnannouncedInputReadback(deps: UnannouncedInputDeps): { destroy(): void } {
  const pagesLayer = deps.pages;
  // The last `beforeinput`. When the surface let it through, the `input` that follows is its
  // own, and another lane owns the edit. A prevented one has no `input`, so an `input` after
  // it is a write that came with no `beforeinput`, even in the same task as the keystroke.
  // It is forgotten after its task: a let-through `beforeinput` whose `input` never came
  // must not make a later write look like the surface's own.
  let announced: Event | null = null;
  const onBeforeInput = (event: Event): void => {
    announced = event;
    pagesLayer.ownerDocument.defaultView?.setTimeout(() => {
      if (announced === event) announced = null;
    }, 0);
  };
  // Only `takeRecords` reads these records: in the `input` of an `execCommand`, they are the
  // writes of that command. The callback drops the records of every other write. The observer
  // comes from the window that holds the pages now, and is made again when they move.
  let mutations: MutationObserver | null = null;
  let observedView: Window | null = null;
  const observe = (): void => {
    const view = pagesLayer.ownerDocument.defaultView;
    if (view === observedView) return;
    mutations?.disconnect();
    observedView = view;
    mutations = view ? new view.MutationObserver(() => {}) : null;
    mutations?.observe(pagesLayer, { childList: true, subtree: true });
  };
  observe();
  const onInput = (event: Event): void => {
    const input = event as InputEvent;
    // The surface's own edit: a `beforeinput` that it let through, or a deletion that it
    // prevented and applied, which the browser applied to the DOM too. Android does this for
    // an input method's deletion, and the surface's repair lane repaints it from the model.
    const own = announced !== null && (!announced.defaultPrevented || sameEdit(announced, input));
    announced = null;
    if (own || input.isComposing || !TEXT_INPUT.test(input.inputType ?? '')) return;
    if (isFormControlInput(event, pagesLayer)) return;
    deps.around(event, () => readBack(input));
  };
  const readBack = (input: InputEvent): void => {
    const discard = (): void => {
      // Only a refused correction needs a notice. A browser can also send
      // an input event to report a paint repair, without any text to apply.
      const correction =
        input.inputType?.startsWith('insert') &&
        (input.data || input.dataTransfer?.getData('text/plain'));
      deps.repaint(correction ? 'stale-selection' : undefined);
    };
    // When the readback sees nothing, the text that the event names replaces the model
    // selection only if the writer selected a range. A collapsed model selection may
    // be a caret from before the writer's selection. Handle verified run removals separately.
    const fallback = (paragraphId: string, span: HTMLElement | null): void => {
      const text = input.data ?? input.dataTransfer?.getData('text/plain') ?? '';
      const { anchor, head } = deps.selection();
      // Only a range inside one paragraph, of no more words than the text: an extension
      // selects the word that it fixes. A wider range can be the user's earlier selection.
      const range =
        anchor.paragraphId === paragraphId &&
        head.paragraphId === paragraphId &&
        anchor.offset !== head.offset;
      const from = Math.min(anchor.offset, head.offset);
      const to = Math.max(anchor.offset, head.offset);
      const replaced = range ? deps.textOf(anchor.paragraphId).slice(from, to) : '';
      const fits = wordCount(replaced) <= wordCount(text);
      // A refused edit leaves the browser's text on the page, so the paint is rebuilt always.
      // A one-word selection can still be in another w:r (CT_R, §17.3.2.25).
      // Do not replace it if the browser reports a write in a disjoint span.
      const overlaps = span && from < Number(span.dataset.end) && to > Number(span.dataset.start);
      if (!range || !overlaps || !fits || !text || !input.inputType?.startsWith('insert')) {
        return discard();
      }
      deps.type(text);
      deps.repaint();
    };
    const records = mutations?.takeRecords() ?? [];
    const anchor = pagesLayer.ownerDocument.getSelection()?.anchorNode ?? null;
    // Typed text that the model does not hold yet would shift every offset. Drop the write.
    const removed = removedRunRange(deps, anchor, input, records);
    if (deps.typingPending(removed)) return discard();
    if (removed && input.data) {
      // The extension can select and replace w:t (CT_Text, §17.3.3.31) before
      // selectionchange. The model can still hold a caret or a range in a different
      // w:p (CT_P, §17.3.1.22). Only the verified run identifies the replacement.
      deps.setSelection(removed);
      deps.type(input.data);
      return deps.repaint();
    }
    const element = anchor?.nodeType === 1 ? (anchor as Element) : (anchor?.parentElement ?? null);
    const holder = element?.closest<HTMLElement>('[data-paragraph-id]');
    const paragraphId = holder?.dataset.paragraphId;
    if (!paragraphId || !pagesLayer.contains(holder)) {
      if (replaceStrayRun(deps, anchor, input, records)) return;
      // An unknown target cannot authorize an edit in a different w:p
      // (CT_P, ECMA-376 Part 1 §17.3.1.22), even for a one-word selection.
      return discard();
    }
    const modelText = deps.textOf(paragraphId);
    const changes = spanChangesOf(records, paragraphId);
    const painted = deps.paintedText(paragraphId, anchor, changes);
    const change = painted === null ? null : changedMiddle(modelText, painted);
    if (!change)
      return fallback(paragraphId, element?.closest<HTMLElement>('[data-start]') ?? null);
    let { start, end, text } = change;
    // The diff is minimal: `seperate` to `separate` changes one letter. The event names the
    // whole text the writer inserted, so the edit grows to it when it covers the change. Then
    // the caret lands after the fix, and a tracked change shows the whole word.
    // A synthetic `input` from a writer that changed the text nodes names no text. Then the edit
    // grows to whole words, and the caret lands after the fixed word, where the writer put it.
    const grown = input.data
      ? growToNamed(painted!, start, end, text, input.data)
      : growToWords(painted!, start, end, text);
    if (grown) ({ start, end, text } = grown);
    deps.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: end },
    });
    if (text.length > 0) deps.type(text);
    else deps.deleteSelection();
    // The document refused the edit (a locked region, protection): the browser's text goes.
    if (deps.textOf(paragraphId) === modelText) deps.repaint();
  };
  pagesLayer.addEventListener('beforeinput', onBeforeInput, true);
  pagesLayer.addEventListener('input', onInput);
  // An edit always follows a focus of the pages, so a move to another window is seen in time.
  pagesLayer.addEventListener('focus', observe);
  return {
    destroy() {
      mutations?.disconnect();
      mutations = null;
      pagesLayer.removeEventListener('beforeinput', onBeforeInput, true);
      pagesLayer.removeEventListener('input', onInput);
      pagesLayer.removeEventListener('focus', observe);
    },
  };
}

/**
 * Whether an `input` comes from a form control or from content that is not editable text: a
 * picker, a host component in a custom element slot. Tag names, not `instanceof`: the pages can
 * be in another window.
 */
function isFormControlInput(event: Event, pages: HTMLElement): boolean {
  const target = event.target as Element | null;
  if (!target || target.nodeType !== 1) return false;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return true;
  const locked = target.closest('[contenteditable="false"]');
  return locked !== null && pages.contains(locked);
}

/**
 * Whether `input` is the DOM write of the deletion that `before` announced. Only a deletion:
 * the surface's repair lane repaints a prevented deletion that reached the DOM.
 */
function sameEdit(before: Event, input: InputEvent): boolean {
  const announced = before as InputEvent;
  return (
    input.inputType.startsWith('delete') &&
    announced.inputType === input.inputType &&
    (announced.data ?? null) === (input.data ?? null)
  );
}

/** The number of words in `text`. */
function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

/**
 * What the writer did to the painted spans of `paragraphId`, read from the mutation records of
 * its write. A fix across two runs can remove a whole span, and the readback would fill that
 * range from the model: `recie` plus a bold `ve` read back as `receiveve`. Chromium can also
 * write the fix into a copy of a span, range attributes included, beside the original. These
 * are the two cases that a composition snapshot tells the readback about, so the records give
 * the same answers: the ranges of removed spans, and the spans the writer added.
 */
function spanChangesOf(
  records: readonly MutationRecord[],
  paragraphId: string
): ProofingSpanChanges {
  const erased = new Set<string>();
  const added = new Set<Node>();
  const spansIn = (node: Node): HTMLElement[] => {
    if (node.nodeType !== 1) return [];
    const element = node as HTMLElement;
    const inside = [...element.querySelectorAll<HTMLElement>('[data-start]')];
    return element.dataset.start !== undefined ? [element, ...inside] : inside;
  };
  for (const record of records) {
    for (const node of record.addedNodes) for (const span of spansIn(node)) added.add(span);
    // A span the write removed and did not put back. Its parent at the removal must still be
    // on the page: a repaint replaces whole fragments, and says nothing about the writer.
    if (!record.target.isConnected) continue;
    for (const node of record.removedNodes) {
      for (const span of spansIn(node)) {
        if (span.isConnected || span.dataset.paragraphId !== paragraphId) continue;
        const start = span.dataset.start ?? '';
        const end = span.dataset.end ?? '';
        if (!/^\d{1,9}$/.test(start) || !/^\d{1,9}$/.test(end)) continue;
        erased.add(`${Number(start)}:${Number(end)}`);
      }
    }
  }
  return { erased, added: (element) => added.has(element) && element.isConnected };
}

/**
 * Gecko can put a corrected word directly under the pages. No paragraph surrounds it.
 * Match the removal of w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) and its w:r
 * (CT_R, §17.3.2.25) to one painted run before the host checks the selection.
 * A detached span alone does not prove which word the browser replaced.
 */
function removedRunRange(
  deps: UnannouncedInputDeps,
  loose: Node | null,
  input: InputEvent,
  records: readonly MutationRecord[]
): ProofingSelection | undefined {
  if (
    loose?.nodeType !== 3 ||
    loose.parentNode !== deps.pages ||
    !input.data ||
    loose.nodeValue !== input.data ||
    !input.inputType.startsWith('insert')
  )
    return;
  // The initial paint can add pages, and a selection can remove the empty caret.
  // Reject other text or paragraph removals in the same batch.
  const [text, run, insertion] = records.slice(-3);
  if (!text || !run || !insertion) return;
  for (const record of records.slice(0, -3)) {
    for (const node of record.removedNodes) {
      if (
        node.nodeType !== 1 ||
        node.hasChildNodes() ||
        (node as Element).hasAttribute('data-paragraph-id')
      )
        return;
    }
  }
  const span = text.target as HTMLElement;
  const original = text.removedNodes[0];
  if (
    span.nodeType !== 1 ||
    text.addedNodes.length ||
    text.removedNodes.length !== 1 ||
    original?.nodeType !== 3 ||
    run.removedNodes.length !== 1 ||
    run.removedNodes[0] !== span ||
    run.addedNodes.length ||
    run.target.nodeType !== 1 ||
    !deps.pages.contains(run.target) ||
    insertion.target !== deps.pages ||
    insertion.removedNodes.length ||
    insertion.addedNodes.length !== 1 ||
    insertion.addedNodes[0] !== loose
  )
    return;
  const { paragraphId, start, end } = span.dataset ?? {};
  if (
    !paragraphId ||
    (run.target as HTMLElement).dataset?.paragraphId !== paragraphId ||
    !start ||
    !end ||
    !/^\d{1,9}$/.test(start) ||
    !/^\d{1,9}$/.test(end)
  )
    return;
  const from = Number(start);
  const to = Number(end);
  if (
    from >= to ||
    to - from !== original.nodeValue?.length ||
    deps.textOf(paragraphId).slice(from, to) !== original.nodeValue
  )
    return;
  return { anchor: { paragraphId, offset: from }, head: { paragraphId, offset: to } };
}

/**
 * Gecko replaces a whole painted run in two steps. It removes the text node from the run's
 * span, then removes the spans of the line and writes the text as a loose node beside the
 * paragraph fragment, outside every paragraph. The painted-text readback fills a missing span
 * from the model, so it cannot see this. The mutation records can: a text node removed from a
 * span names the model range that the writer replaced. The range must hold exactly the removed
 * text, and the loose node must sit beside a fragment of the same paragraph. Then the event's
 * text replaces the range, the loose node is removed, and the repaint restores the other spans.
 * Else this returns false.
 */
function replaceStrayRun(
  deps: UnannouncedInputDeps,
  loose: Node | null,
  input: InputEvent,
  records: readonly MutationRecord[]
): boolean {
  const text = input.data ?? '';
  if (loose?.nodeType !== 3 || loose.nodeValue !== text || text.length === 0) return false;
  if (!input.inputType.startsWith('insert')) return false;
  const pieces: { paragraphId: string; start: number; text: string }[] = [];
  for (const record of records) {
    const span = record.target as HTMLElement;
    const rawStart = span.dataset?.start ?? '';
    const paragraphId = span.dataset?.paragraphId;
    if (record.target.nodeType !== 1 || !paragraphId || !/^\d{1,9}$/.test(rawStart)) continue;
    const start = Number(rawStart);
    const removed = [...record.removedNodes].filter((node) => node.nodeType === 3);
    if (removed.length === 0) continue;
    pieces.push({ paragraphId, start, text: removed.map((node) => node.nodeValue).join('') });
  }
  const paragraphId = pieces[0]?.paragraphId;
  if (!paragraphId || pieces.some((piece) => piece.paragraphId !== paragraphId)) return false;
  const beside = [loose.nextSibling, loose.previousSibling].some(
    (sibling) =>
      sibling?.nodeType === 1 && (sibling as HTMLElement).dataset.paragraphId === paragraphId
  );
  if (!beside) return false;
  pieces.sort((a, b) => a.start - b.start);
  const start = pieces[0]!.start;
  const removed = pieces.map((piece) => piece.text).join('');
  if (deps.textOf(paragraphId).slice(start, start + removed.length) !== removed) return false;
  loose.parentNode?.removeChild(loose);
  deps.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: start + removed.length },
  });
  const before = deps.textOf(paragraphId);
  deps.type(text);
  if (deps.textOf(paragraphId) === before) deps.repaint();
  return true;
}

/**
 * The model range `[start, end)` and the text that bring `model` to `painted`: the differing
 * middle, after the common prefix and suffix. Null when the two are equal. @internal
 */
export function changedMiddle(
  model: string,
  painted: string
): { start: number; end: number; text: string } | null {
  if (painted === model) return null;
  let prefix = 0;
  const shorter = Math.min(model.length, painted.length);
  while (prefix < shorter && painted[prefix] === model[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < shorter - prefix &&
    painted[painted.length - 1 - suffix] === model[model.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    start: prefix,
    end: model.length - suffix,
    text: painted.slice(prefix, painted.length - suffix),
  };
}

/**
 * The model range and text of the edit grown to `named`, the text the event says the writer
 * inserted, or null when `named` does not cover the change. The painted text is the model text
 * with `[start, end)` replaced by `text`, so offsets before `start` are the same in both, and
 * offsets after the inserted text are shifted by the change in length. @internal
 */
export function growToNamed(
  painted: string,
  start: number,
  end: number,
  text: string,
  named: string
): { start: number; end: number; text: string } | null {
  if (named.length <= text.length) return null;
  const insertedEnd = start + text.length;
  for (let at = Math.max(0, insertedEnd - named.length); at <= start; at++) {
    if (painted.startsWith(named, at)) {
      return { start: at, end: end + (at + named.length - insertedEnd), text: named };
    }
  }
  return null;
}

const WORD_CHAR = /[\p{L}\p{N}\p{M}'\u2019]/u;

/**
 * The model range and text of the edit grown to the bounds of the words it touches. The final
 * text is the same: the grown edit replaces more model text with the same painted text. @internal
 */
export function growToWords(
  painted: string,
  start: number,
  end: number,
  text: string
): { start: number; end: number; text: string } {
  let left = start;
  while (left > 0 && WORD_CHAR.test(painted[left - 1]!)) left -= 1;
  const insertedEnd = start + text.length;
  let right = insertedEnd;
  while (right < painted.length && WORD_CHAR.test(painted[right]!)) right += 1;
  return { start: left, end: end + (right - insertedEnd), text: painted.slice(left, right) };
}
