// Opening w:body (CT_Body, ECMA-376 Part 1 §17.2.2) with the caret in a later
// w:p (CT_P, §17.3.1.22). Compare the next edit with a complete layout.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { documentOrder } from '../../layout/document-order.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import type { PaginatedSurfaceRuntimeOptions } from '../surface-runtime-options.ts';
import {
  completeProgressiveOpen,
  openingPrefix,
  continueProgressiveOpen,
  progressiveOpenPending,
} from '../surface-progressive-open.ts';
import { noteDoc } from './note-surface-fixture.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

const mounted: PaginatedSurface[] = [];
afterEach(() => {
  for (const surface of mounted.splice(0)) surface.destroy();
});

function open(
  bytes: Uint8Array,
  progressiveOpen: boolean,
  openingFonts?: PaginatedSurfaceRuntimeOptions['openingFonts']
) {
  const options: PaginatedSurfaceRuntimeOptions = { progressiveOpen, openingFonts };
  const host = document.createElement('div');
  host.className = 'docx-editor__scroll-container';
  const result = mountPaginatedSurface(
    host.appendChild(document.createElement('div')),
    bytes,
    options
  );
  if (!result.ok) throw new Error(result.reason);
  mounted.push(result.surface);
  return result.surface;
}

function source(withNotes: 'none' | 'unused' | 'active') {
  const body = Array.from({ length: 640 }, (_, i) => paragraph('Paragraph ' + i)).join('');
  if (withNotes === 'none') return docx(body + '<w:sectPr/>');
  // Keep the notes part in both documents. Only w:footnoteReference
  // (CT_FtnEdnRef, §17.11.14) makes page space depend on a note.
  const parts = unzipSync(noteDoc());
  const xml = strFromU8(parts['word/document.xml']!);
  const marker =
    withNotes === 'active' ? '<w:p><w:r><w:footnoteReference w:id="1"/></w:r></w:p>' : '';
  parts['word/document.xml'] = strToU8(
    xml.replace(/<w:body>.*?<w:sectPr/s, '<w:body>' + body + marker + '<w:sectPr')
  );
  return zipSync(parts);
}

function place(surface: PaginatedSurface, paragraph: number) {
  const at = { paragraphId: surface.session.paragraphIds()[paragraph]!, offset: 3 };
  surface.setSelection({ anchor: at, head: at });
  return at;
}

function snapshot(surface: PaginatedSurface) {
  return {
    selection: surface.state().selection,
    xml: serializeOoxmlPart(surface.session.part()),
    pages: surface
      .layout()
      .pages.map((page) =>
        page.fragments.map((f) => [
          f.kind === 'paragraph' ? f.paragraphId : f.kind,
          f.box.x,
          f.box.y,
          f.box.height,
        ])
      ),
  };
}

for (const notes of ['none', 'unused'] as const) {
  test(
    'the caret page appears before the next key without finishing the document, notes ' + notes,
    () => {
      const bytes = source(notes);
      const surface = open(bytes, true);
      const at = place(surface, 150);
      expect(documentOrder(surface.layout())).not.toContain(at.paragraphId);
      surface.type('a');
      surface.flushPendingInput();
      expect(progressiveOpenPending(surface)).toBe(true);
      expect(continueProgressiveOpen(surface, 10000)).toBe(false);
      const shown = documentOrder(surface.layout());
      expect(shown).toContain(at.paragraphId);
      expect(shown.length).toBeLessThan(180);
      surface.type('b');
      surface.flushPendingInput();
      expect(progressiveOpenPending(surface)).toBe(true);
      completeProgressiveOpen(surface);
      const reference = open(bytes, false);
      place(reference, 150);
      reference.type('a');
      reference.flushPendingInput();
      reference.type('b');
      reference.flushPendingInput();
      expect(snapshot(surface)).toEqual(snapshot(reference));
      surface.undo();
      reference.undo();
      expect(snapshot(surface)).toEqual(snapshot(reference));
      surface.redo();
      reference.redo();
      expect(snapshot(surface)).toEqual(snapshot(reference));
    },
    30000
  );
}

test('a later note keeps the normal pass even before the reference appears', () => {
  const bytes = source('active');
  const surface = open(bytes, true);
  const at = place(surface, 150);
  expect(documentOrder(surface.layout())).not.toContain(at.paragraphId);
  expect(continueProgressiveOpen(surface, 10_000)).toBe(true);
  expect(surface.layout().pages.at(-1)?.footnotes?.notes.length).toBe(1);
  const reference = open(bytes, false);
  place(reference, 150);
  expect(snapshot(surface)).toEqual(snapshot(reference));
});

test('moving back during font discovery cancels an early publication', () => {
  let wait = true;
  const surface = open(source('none'), true, {
    ahead: () => !wait,
    waiting: () => null,
    done: () => {},
  });
  const far = place(surface, 150);
  expect(continueProgressiveOpen(surface, 10_000)).toBe(false);
  expect(documentOrder(surface.layout())).not.toContain(far.paragraphId);
  const near = place(surface, 2);
  wait = false;
  expect(continueProgressiveOpen(surface, 10_000)).toBe(true);
  expect(surface.state().selection.head).toEqual(near);
});

test('an explicit full read finishes even with a caret beyond the opening pages', () => {
  const surface = open(source('none'), true);
  const at = place(surface, 150);
  expect(completeProgressiveOpen(surface)).toBe(true);
  expect(progressiveOpenPending(surface)).toBe(false);
  expect(surface.state().selection.head).toEqual(at);
  expect(documentOrder(surface.layout()).length).toBe(640);
});

for (const count of [512, 8192]) {
  test('the pass reads only up to the caret in ' + count + ' blocks', () => {
    const seen: number[] = [];
    const read = (index: number) => {
      seen.push(index);
      return { id: String(index), kind: 'paragraph', children: [] };
    };
    expect(openingPrefix(64, count, read, '150')).toEqual({ limit: 151, caret: '150' });
    expect(seen).toEqual(Array.from({ length: 87 }, (_, i) => 64 + i));
  });
}

test('a caret in the last paragraph does not add another turn', () => {
  const surface = open(source('none'), true);
  const at = place(surface, 639);
  expect(continueProgressiveOpen(surface, 10_000)).toBe(true);
  expect(surface.state().selection.head).toEqual(at);
});

test('the first matches keep the minimum size without reading the whole step', () => {
  const block = (i: number) => ({ id: String(i) });
  expect(openingPrefix(64, 500, block, '64')).toEqual({ limit: 80, caret: '64' });
  expect(openingPrefix(64, 74, block, '64')).toEqual({ limit: 74 });
  expect(openingPrefix(64, 8192, block, '6000')).toEqual({ limit: 4160 });
  expect(openingPrefix(64, 512, block, '12')).toEqual({ limit: 512 });
});
