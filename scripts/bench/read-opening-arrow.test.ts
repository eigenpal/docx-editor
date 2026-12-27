// Follow the registered owner of 'editor.openingArrow' to its live export. Press a real
// arrow key and count the block reads that choose how far to lay out. Reads inside the
// layout pass do not count. An owner that the key does not reach gets no credit, even when
// it returns the same answer in a direct call.
//
// `check:reads` does not run this file by default. Run it when you change the owner or how
// an arrow key continues the opening. This command runs every case:
//   bun test ./scripts/bench/read-opening-arrow.test.ts
import { afterAll, afterEach, beforeAll, expect, mock, test } from 'bun:test';
import { resolve } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { noteDoc } from '../../packages/core/src/editor/__tests__/note-surface-fixture.ts';
import {
  docx,
  paragraph,
} from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import {
  mountPaginatedSurface,
  type PaginatedSurface,
} from '../../packages/core/src/editor/paginated-surface.ts';
import {
  continueProgressiveOpen,
  PROGRESSIVE_OPEN_FIRST_BLOCKS as FIRST,
  progressiveOpenPending,
} from '../../packages/core/src/editor/surface-progressive-open.ts';
import type { PaginatedSurfaceRuntimeOptions } from '../../packages/core/src/editor/surface-runtime-options.ts';
import * as blockLimit from '../../packages/core/src/layout/body-block-limit.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { reads } from './read-registry.ts';

const core = resolve(import.meta.dir, '../../packages/core/src');
const [ownerFile, ownerName] = reads['editor.openingArrow'].owner.split('#') as [string, string];
const ownerPath = resolve(core, ownerFile);
const blocksPath = resolve(core, 'layout/body-block-limit.ts');

// Copy the exports first. A module namespace follows its replacement.
const ownerExports: Record<string, unknown> = { ...(await import(ownerPath)) };
const blockExports = { ...blockLimit };
const owner = ownerExports[ownerName] as (...args: unknown[]) => unknown;

let depth = 0;
let work = { calls: 0, owned: [] as number[], outside: 0 };
// Replace the modules only while a test of this file runs.
beforeAll(() => {
  void mock.module(ownerPath, () => ({
    ...ownerExports,
    [ownerName]: (...args: unknown[]) => {
      work.calls += 1;
      depth += 1;
      try {
        return owner(...args);
      } finally {
        depth -= 1;
      }
    },
  }));
  void mock.module(blocksPath, () => ({
    ...blockExports,
    bodyBlocksOf: (...args: Parameters<typeof blockLimit.bodyBlocksOf>) => {
      const blocks = blockExports.bodyBlocksOf(...args);
      return (
        blocks &&
        new Proxy(blocks, {
          get(target, key, receiver) {
            if (typeof key === 'string' && /^\d+$/.test(key)) {
              if (depth) work.owned.push(Number(key));
              else work.outside += 1;
            }
            return Reflect.get(target, key, receiver);
          },
        })
      );
    },
  }));
});
afterAll(() => {
  void mock.module(ownerPath, () => ownerExports);
  void mock.module(blocksPath, () => blockExports);
});

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

type Arrow = 'ArrowLeft' | 'ArrowRight';
const arrows = [
  ['ArrowLeft', 'ArrowRight', 2],
  ['ArrowRight', 'ArrowLeft', 4],
] as const;

/** Open the document with a caret in the paragraph at `index`, after three characters. */
function open(
  bytes: Uint8Array,
  index: number,
  openingFonts?: PaginatedSurfaceRuntimeOptions['openingFonts']
) {
  const container = document.body.appendChild(document.createElement('div'));
  const options: PaginatedSurfaceRuntimeOptions = { progressiveOpen: true, openingFonts };
  const result = mountPaginatedSurface(container, bytes, options);
  if (!result.ok) throw new Error(result.reason);
  const { surface } = result;
  mounted.push({ surface, container });
  const ids = surface.session.paragraphIds();
  const at = { paragraphId: ids[index]!, offset: 3 };
  surface.setSelection({ anchor: at, head: at });
  // The last block of the first layout, each block through the caret, and the first block
  // that the new layout leaves out. The font check reads that last one.
  const limit = index - FIRST + 3;
  /** Short counts, so that a failure stays readable. Fewer reads than the limit pass. */
  const measure = (action: () => void) => {
    work = { calls: 0, owned: [], outside: 0 };
    action();
    const count = work.owned.length;
    return {
      ownerCalls: work.calls,
      ownerReads: count > limit ? `${count}, over ${limit}` : count ? 'within limit' : 'none',
      repeatedReads: count - new Set(work.owned).size,
      outsideReads: work.outside,
    };
  };
  return {
    surface,
    at,
    count: ids.length,
    measure,
    press: (key: Arrow) =>
      measure(() => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        container.querySelector('.docx-pages')!.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
      }),
    /** How many paragraphs the layout holds, from the first one and in document order. */
    laidOut: () => {
      const order = documentOrder(surface.layout());
      return order.every((id, i) => id === ids[i]) ? order.length : 'wrong order';
    },
  };
}

const ONE_WALK = { ownerCalls: 1, ownerReads: 'within limit', repeatedReads: 0, outsideReads: 0 };
const NO_WORK = { ownerCalls: 0, ownerReads: 'none', repeatedReads: 0, outsideReads: 0 };
const why = (key: Arrow) => `editor.openingArrow: body blocks read in ${ownerName} for ${key}`;
// A w:body (CT_Body, ECMA-376 Part 1, 17.2.2) of w:p (CT_P, ECMA-376 Part 1, 17.3.1.22).
const body = (count: number) => paragraph('Paragraph').repeat(count);

for (const [count, index] of [
  [320, FIRST],
  [320, 150],
  [1024, 150],
] as const)
  for (const [key, back, offset] of arrows)
    test(`opening arrow read limits: ${key} first, paragraph ${index} of ${count}`, () => {
      const { surface, at, press, laidOut } = open(docx(body(count) + '<w:sectPr/>'), index);
      expect(laidOut()).toBe(FIRST);
      expect(press(key), why(key)).toEqual(ONE_WALK);
      expect(surface.state().selection.head).toEqual({ ...at, offset });
      // Layout includes the caret paragraph and the next one.
      expect(laidOut()).toBe(index + 2);
      expect(progressiveOpenPending(surface)).toBe(true);
      // The caret now has its layout. The next key needs no more blocks.
      expect(press(back), why(back)).toEqual(NO_WORK);
      expect(surface.state().selection.head).toEqual(at);
    });

for (const [key, , offset] of arrows)
  test(`opening arrow read limits: ${key} shortens a step that waits for fonts`, () => {
    const { surface, at, measure, press, laidOut } = open(docx(body(320) + '<w:sectPr/>'), 150, {
      ahead: (_next, _timeUp, force) => force,
      waiting: () => null,
      done: () => {},
    });
    // The background step uses the same block list. It must not count as arrow work.
    const waiting = measure(() => expect(continueProgressiveOpen(surface, 10_000)).toBe(false));
    expect(waiting).toMatchObject({ ownerCalls: 0, ownerReads: 'none' });
    expect(waiting.outsideReads).toBeGreaterThan(0);
    expect(press(key), why(key)).toEqual(ONE_WALK);
    expect(surface.state().selection.head).toEqual({ ...at, offset });
    expect(laidOut()).toBe(152);
    expect(progressiveOpenPending(surface)).toBe(true);
  });

test('opening arrow read limits: a later footnote needs the complete layout', () => {
  // w:footnoteReference (CT_FtnEdnRef, ECMA-376 Part 1, 17.11.14) follows the caret.
  const parts = unzipSync(noteDoc());
  const xml = strFromU8(parts['word/document.xml']!);
  parts['word/document.xml'] = strToU8(xml.replace('<w:body>', '<w:body>' + body(320)));
  const { surface, at, count, press, laidOut } = open(zipSync(parts), 150);
  expect(progressiveOpenPending(surface)).toBe(true);
  // The owner declines before it reads a block. The steps that finish the opening read them.
  const result = press('ArrowLeft');
  expect(result).toMatchObject({ ownerCalls: 1, ownerReads: 'none' });
  expect(result.outsideReads).toBeGreaterThan(0);
  expect(surface.state().selection.head).toEqual({ ...at, offset: 2 });
  expect(progressiveOpenPending(surface)).toBe(false);
  expect(laidOut()).toBe(count);
  expect(surface.layout().pages.at(-1)?.footnotes?.notes.length).toBe(1);
});
