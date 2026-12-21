// Arrow movement in a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) beyond the
// published prefix of w:body (CT_Body, §17.2.2).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { documentOrder } from '../../layout/document-order.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import type { PaginatedSurfaceRuntimeOptions } from '../surface-runtime-options.ts';
import {
  completeProgressiveOpen,
  continueProgressiveOpen,
  nextPrefixLimit,
  progressiveOpenPending,
} from '../surface-progressive-open.ts';
import { noteDoc } from './note-surface-fixture.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

const mounted: PaginatedSurface[] = [];
afterEach(() => {
  for (const surface of mounted.splice(0)) surface.destroy();
});

function open(bytes: Uint8Array, openingFonts?: PaginatedSurfaceRuntimeOptions['openingFonts']) {
  const view = document.createElement('div');
  view.className = 'docx-editor__scroll-container';
  const options: PaginatedSurfaceRuntimeOptions = { progressiveOpen: true, openingFonts };
  const result = mountPaginatedSurface(
    view.appendChild(document.createElement('div')),
    bytes,
    options
  );
  if (!result.ok) throw new Error(result.reason);
  mounted.push(result.surface);
  return result.surface;
}

function place(surface: PaginatedSurface, index: number, offset = 3) {
  const at = { paragraphId: surface.session.paragraphIds()[index]!, offset };
  surface.setSelection({ anchor: at, head: at });
  return at;
}

const body = paragraph('Paragraph').repeat(320);

for (const count of [320, 8_001]) {
  test(`one prefix walk reaches the caret and does not inspect later blocks (${count})`, () => {
    const reads: number[] = [];
    const through = nextPrefixLimit(
      64,
      count,
      (index) => {
        reads.push(index);
        return { id: String(index) };
      },
      { paragraphId: '150', published: false }
    );
    expect(through).toBe(152);
    expect(reads).toEqual(Array.from({ length: 88 }, (_, i) => i + 63));
  });
}

test('the next step places the following paragraph when the caret ends a maximum size step', () => {
  const cut = { paragraphId: '4159', published: false };
  const block = (index: number) => ({ id: String(index) });
  const first = nextPrefixLimit(64, 8001, block, cut);
  expect(first).toBe(4160);
  expect(nextPrefixLimit(first, 8001, block, cut)).toBe(4161);
});

test('Left can shorten a pending font request and a later read still publishes all pages', () => {
  const calls: unknown[] = [];
  let done = 0;
  const surface = open(docx(body + '<w:sectPr/>'), {
    ahead: (next, _timeUp, force) => {
      calls.push(next);
      return force;
    },
    waiting: () => null,
    done: () => {
      done++;
    },
  });
  expect(continueProgressiveOpen(surface, 10_000)).toBe(false);
  const at = place(surface, 150);
  const ids = surface.session.paragraphIds();
  expect(documentOrder(surface.layout())).not.toContain(at.paragraphId);
  surface.navigate('left');
  expect(progressiveOpenPending(surface)).toBe(true);
  expect(surface.state().selection.head).toEqual({ ...at, offset: 2 });
  expect(documentOrder(surface.layout())).toEqual(ids.slice(0, 152));
  expect(calls).toEqual([null, expect.objectContaining({ id: ids[152] })]);
  expect(done).toBe(0);
  surface.navigate('right');
  expect(surface.state().selection.head).toEqual(at);
  expect(calls).toHaveLength(2);
  expect(completeProgressiveOpen(surface)).toBe(true);
  expect(progressiveOpenPending(surface)).toBe(false);
  expect(done).toBe(1);
  expect(documentOrder(surface.layout())).toEqual(ids);
});

test('Right crosses the edge of each published prefix', () => {
  const surface = open(docx(body + '<w:sectPr/>'));
  const ids = surface.session.paragraphIds();
  for (const index of [150, 151, 152]) {
    place(surface, index, 'Paragraph'.length);
    surface.navigate('right');
    expect(progressiveOpenPending(surface)).toBe(true);
    expect(documentOrder(surface.layout()).at(-1)).toBe(ids[index + 1]);
    expect(surface.state().selection.head).toEqual({ paragraphId: ids[index + 1], offset: 0 });
  }
});

test('a later footnote keeps a complete layout for arrow movement', () => {
  // w:footnoteReference (CT_FtnEdnRef, §17.11.14) can change the space for body text.
  const parts = unzipSync(noteDoc());
  const xml = strFromU8(parts['word/document.xml']!);
  parts['word/document.xml'] = strToU8(xml.replace('<w:body>', '<w:body>' + body));
  const surface = open(zipSync(parts));
  const at = place(surface, 150);
  expect(progressiveOpenPending(surface)).toBe(true);
  surface.navigate('left');
  expect(surface.state().selection.head).toEqual({ ...at, offset: 2 });
  expect(progressiveOpenPending(surface)).toBe(false);
  expect(surface.layout().pages.at(-1)?.footnotes?.notes.length).toBe(1);
});

test('a move from the final paragraph finishes the opening', () => {
  const surface = open(docx(body + '<w:sectPr/>'));
  const at = place(surface, 319);
  surface.navigate('left');
  expect(surface.state().selection.head).toEqual({ ...at, offset: 2 });
  expect(progressiveOpenPending(surface)).toBe(false);
});
