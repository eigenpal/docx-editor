import { expect, spyOn } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { drawingBoxRun } from '../../packages/core/src/editor/__tests__/textbox-table-fixture.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { mountPaginatedSurface } from '../../packages/core/src/editor/paginated-surface.ts';
import { textboxScopeOfParagraph } from '../../packages/core/src/editor/review-story-entry.ts';
import {
  PROGRESSIVE_OPEN_FIRST_BLOCKS,
  progressiveOpenPending,
} from '../../packages/core/src/editor/surface-progressive-open.ts';
import type { PaginatedSurfaceRuntimeOptions } from '../../packages/core/src/editor/surface-runtime-options.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import * as stories from '../../packages/core/src/layout/story-roots.ts';
import { textboxDrawingsOnPage } from '../../packages/core/src/layout/textbox-drawing-records.ts';
import type { OoxmlNode } from '../../packages/core/src/store/package/ooxml-tree.ts';
import { checked } from './action-evidence.ts';
import { handlerWitness } from './action-handler-witness.ts';
import { recordProblem, sourceLocations } from './action-triage.ts';
import { reads } from './read-registry.ts';

const INPUT = 'handler:paginated-surface.ts:onBeforeInput';
const TEXT_INPUT = 'handler:surface-input.ts:createBeforeInputHandler';
// Reads of one later paragraph by the edit, its checks, and the layout. Fewer reads pass.
const READS = 27;

/**
 * Record each read of a paragraph from the children of a frozen w:body
 * (CT_Body, ECMA-376 Part 1, 17.2.2) or from a block list that storyBlocks returned. A read
 * counts with or without a cache lookup.
 *
 * The reads that make a private copy or index count. Later loops over that copy or index do
 * not count. Loops over a list that storyBlocks has not returned yet do not count either.
 */
function watchBody(length: number) {
  const freeze = Object.freeze;
  const project = stories.storyBlocks;
  const watched = new WeakSet<object>();
  let blocks: readonly OoxmlNode[] = [];
  let unwatched = 0;
  let seen: Map<OoxmlNode, Error[]> | undefined;
  function watch(list: readonly OoxmlNode[]) {
    if (watched.has(list)) return;
    if (list.length !== length || Object.isFrozen(list)) {
      unwatched++;
      return;
    }
    watched.add(list);
    for (const [index, node] of [...list].entries())
      Object.defineProperty(list, index, {
        enumerable: true,
        configurable: true,
        get() {
          // Format a stack only for a failure.
          if (seen) seen.set(node, [...(seen.get(node) ?? []), new Error()]);
          return node;
        },
      });
  }
  // The parser freezes the children before the body. An edit freezes only the new body.
  Object.freeze = ((value: unknown) => {
    const node = value as OoxmlNode | readonly OoxmlNode[] | null | undefined;
    if (Array.isArray(node)) {
      if (node.length === length && node.at(-1)?.kind === 'paragraph') watch(node);
    } else if (node && 'children' in node && node.kind === 'body') watch(node.children);
    return freeze(value);
  }) as typeof Object.freeze;
  const spy = spyOn(stories, 'storyBlocks').mockImplementation((...args) => {
    const list = project(...args);
    watch(list);
    blocks = list;
    return list;
  });
  return {
    /** The block list that the engine read last. */
    blocks: () => blocks,
    unwatched: () => unwatched,
    measure(run: () => void) {
      const result = (seen = new Map<OoxmlNode, Error[]>());
      try {
        run();
      } finally {
        seen = undefined;
      }
      return result;
    },
    close() {
      Object.freeze = freeze;
      spy.mockRestore();
    },
  };
}

function report(size: number, over: readonly Error[][], total: number) {
  // This row names the owner of the block list. Direct body reads have other owners.
  const { owner } = reads['layout.blocks'];
  const observed = Math.max(...over.map((errors) => errors.length));
  const sites = new Map<string, number>();
  for (const error of over.find((errors) => errors.length === observed)!) {
    const site = sourceLocations([error.stack ?? ''])
      .slice(0, 2)
      .join(' via ');
    sites.set(site, (sites.get(site) ?? 0) + 1);
  }
  const callers = [...sites].sort((a, b) => b[1] - a[1]);
  recordProblem({
    kind: 'limit',
    action: 'first text box key during opening',
    size,
    unit: 'paragraphs',
    read: 'layout.blocks',
    owner,
    counter: 'bodyVisits',
    observed,
    limit: READS,
    // A row holds four callers, which could omit the added one. The message lists them all.
    callers: [],
  });
  return (
    `Unexpected work for the first text box key during opening, with ${size} later paragraphs.\n` +
    `${over.length} of ${total} later paragraphs exceed ${READS} reads. The most is ${observed}.\n` +
    `An extra loop over all of them affects ${total}. An extra lookup affects one.\n` +
    `Reads of one paragraph by source line:\n` +
    callers.map(([site, count]) => `  ${count} x ${site}\n`).join('') +
    'Compare this list with a run on the base to find the added read. ' +
    'To print the list there, set READS to 0 in scripts/bench/action-textbox-opening.ts.\n' +
    `Layout gets its block list from ${owner}. Each listed line reads that list or the body directly.\n` +
    'Reuse an existing scan where possible.\n' +
    // REF and LISTNUM fields: ECMA-376 Part 1, 17.16.5.51 and 17.16.5.33.
    'Do not stop a scan at the displayed pages. Later paragraphs can hold REF targets and LISTNUM fields.\n' +
    'Reproduce with bun run check:reads. See bun run bench:reads --list.'
  );
}

/**
 * Type the first key in the first text box while the pages after it are still opening. Count
 * until flushPendingInput() returns, and exclude later work. The fixture has no REF or
 * LISTNUM fields, so this check does not verify their results.
 *
 * The box holds w:txbxContent (CT_TxbxContent, ECMA-376 Part 1, 20.4.2.38). Each body
 * block is a w:p (CT_P, ECMA-376 Part 1, 17.3.1.22).
 */
export function checkTextboxOpening(size: number) {
  const paragraph = (content: string) => `<w:p>${content}</w:p>`;
  const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
  const box = (value: string) => drawingBoxRun(paragraph(text(value)));
  const length = PROGRESSIVE_OPEN_FIRST_BLOCKS + size;
  const lines = Array.from({ length }, (_, index) => 'Line ' + index);
  const bytes = docx(
    lines
      .map((line, index) =>
        paragraph(text(line) + (index === 0 ? box('Alpha') : index === 40 ? box('Beta') : ''))
      )
      .join('')
  );
  const host = document.body.appendChild(document.createElement('div'));
  host.className = 'docx-editor__scroll-container';
  const witness = handlerWitness('text box opening');
  const watch = watchBody(length);
  let close = () => {};
  try {
    const options: PaginatedSurfaceRuntimeOptions = { progressiveOpen: true };
    const mounted = mountPaginatedSurface(
      host.appendChild(document.createElement('div')),
      bytes,
      options
    );
    if (!mounted.ok) throw new Error(mounted.reason);
    const { surface } = mounted;
    close = () => surface.destroy();
    const children = () => {
      const body = surface.session.part().root.children.find((node) => node.kind === 'body');
      if (body?.kind !== 'body') throw new Error('Expected a document body');
      return body.children;
    };
    const boxes = () =>
      surface
        .publishedLayout()
        .pages.flatMap((page) => textboxDrawingsOnPage(page))
        .map(({ textboxStory }) => {
          const [fragment] = textboxStory.fragments;
          if (fragment?.kind !== 'paragraph') throw new Error('Expected text in the box');
          return {
            id: fragment.paragraphId,
            text: fragment.lines.flatMap((line) => line.spans.map((span) => span.text)).join(''),
          };
        });
    const unpublished = () => {
      const shown = new Set(documentOrder(surface.publishedLayout()));
      return children().filter((node) => !shown.has(node.id));
    };
    const [alpha, beta] = boxes();
    expect([alpha!.text, beta!.text]).toEqual(['Alpha', 'Beta']);
    const scope = textboxScopeOfParagraph(surface.session.part(), alpha!.id)!;
    expect(surface.setActiveScope(scope)).toBe(true);
    const caret = (offset: number) => {
      const point = { paragraphId: alpha!.id, offset };
      return { anchor: point, head: point };
    };
    surface.setSelection(caret(2));
    const before = [...children()];
    const later = unpublished();
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(before).toHaveLength(length);
    expect(later).toEqual(before.slice(-size));

    const event = new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertText',
      data: 'X',
    });
    const type = { read: () => 'insertText' };
    witness.capture(type, 'read');
    Object.defineProperty(event, 'inputType', { get: () => type.read() });
    const work = watch.measure(() => {
      host.querySelector('.docx-pages')!.dispatchEvent(event);
      surface.flushPendingInput();
    });
    const current = { 'body children': children(), 'block list': watch.blocks() };
    const unwatched = watch.unwatched();

    // Check the edit first. A count of a wrong or missing edit proves nothing.
    witness.expect('key', [INPUT, TEXT_INPUT]);
    expect(event.defaultPrevented).toBe(true);
    expect(surface.activeScope()).toEqual(scope);
    expect(surface.state().selection).toEqual(caret(3));
    expect(boxes()).toEqual([{ id: alpha!.id, text: 'AlXpha' }, beta!]);
    expect(progressiveOpenPending(surface)).toBe(true);
    const after = [...children()];
    expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
    expect(after.findIndex((node, index) => index > 0 && node !== before[index])).toBe(-1);
    expect(unpublished()).toEqual(later);
    // Read the saved XML without the engine, then reopen the file.
    const saved = surface.session.save();
    const xml = strFromU8(unzipSync(saved)['word/document.xml']!);
    const texts = lines.flatMap((line, index) =>
      index === 0 ? [line, 'AlXpha'] : index === 40 ? [line, 'Beta'] : [line]
    );
    expect([...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1])).toEqual(
      texts
    );
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: saved,
    });
    try {
      // A drawing takes one object character in the body text.
      const text = reopened.surface!.session.bodyText().replaceAll('\uFFFC', '');
      expect(text).toBe(lines.join('\n'));
      expect(reopened.findMatches('AlXpha')).toHaveLength(1);
    } finally {
      reopened.destroy();
    }

    // Prove that a loop over either current array adds one read of each later paragraph.
    expect(
      unwatched,
      'The observer missed a body or block list, because it was frozen or had a different length'
    ).toBe(0);
    for (const [name, list] of Object.entries(current)) {
      const control = watch.measure(() => {
        for (const node of list) void node;
      });
      expect(
        later.map((node) => control.get(node)?.length ?? 0),
        `A control loop over the ${name} must count one read of each later paragraph`
      ).toEqual(later.map(() => 1));
    }
    // The displayed prefix looks up the first of these paragraphs, and the section list looks up
    // the last one. Such a lookup has a fixed cost, so limit only the paragraphs between them.
    const between = later.slice(1, -1).map((node) => work.get(node) ?? []);
    const over = between.filter((errors) => errors.length > READS);
    if (over.length) throw new Error(report(size, over, between.length));
    if (process.env.npm_lifecycle_event === 'check:reads') {
      const most = Math.max(...between.map((errors) => errors.length));
      console.warn(
        `[advisory] text box opening · ${size} later paragraphs · most reads of one ${most}/${READS} · bun run check:reads`
      );
    }
    checked('textbox-opening-' + size, [INPUT], witness.proof(INPUT));
  } finally {
    witness.restore();
    watch.close();
    close();
    host.remove();
  }
}
