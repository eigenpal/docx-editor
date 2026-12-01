/* eslint-disable react-hooks/rules-of-hooks -- Vue composables in defineComponent setup */
// The Vue twin of the banner label tests in `packages/react/test/notes-chrome.test.tsx`.

import './dom-setup.ts';
import { afterEach, expect, test } from 'bun:test';
import { createApp, defineComponent, h, type ShallowRef } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '../src/components/DocxEditor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { useNoteScopeState, type ActiveNoteScope } from '../src/editor/useNoteScopeState';
import { flush } from './helpers/fixtures';
import {
  eachPageNoteSource,
  measureWith,
  MOVING_NOTE,
} from '../../core/src/editor/__tests__/note-display-mark-relayout.fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** One footnote whose `w:id` differs from the number the pages show. */
function source(reference: string, id: number): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:r><w:t>Body</w:t></w:r>` +
        `<w:r>${reference}</w:r></w:p>` +
        `<w:sectPr><w:footnotePr><w:numFmt w:val="lowerRoman"/><w:numStart w:val="3"/></w:footnotePr></w:sectPr>` +
        `</w:body></w:document>`
    ),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">` +
        `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
        `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/><w:t>Note.</w:t></w:r></w:p></w:footnote>` +
        `</w:footnotes>`
    ),
  });
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  let instance: DocxEditorInstance | null = null;
  const app = createApp({
    render: () =>
      h(DocxEditor, {
        document: bytes,
        onReady: (editor: unknown) => {
          instance = editor as DocxEditorInstance;
        },
      }),
  });
  app.mount(container);
  cleanups.push(() => {
    app.unmount();
    container.remove();
  });
  await flush();
  return { container, editor: () => instance! };
}

const title = (container: HTMLElement) =>
  container.querySelector('[data-testid="docx-notes-banner"] .docx-context-bar__title')
    ?.textContent;

test('the banner names the note by its displayed mark, not its w:id', async () => {
  const { container, editor } = await mount(source('<w:footnoteReference w:id="5737"/>', 5737));
  expect(editor().getNoteDisplayMark('footnote:5737')).toBe('iii');
  editor().setActiveScope({ kind: 'note', id: 'footnote:5737' });
  await flush();
  expect(title(container)).toBe('Footnote iii');
});

test('the banner names a note with a custom mark by its kind alone', async () => {
  const { container, editor } = await mount(
    source('<w:footnoteReference w:customMarkFollows="1" w:id="4"/><w:t>*</w:t>', 4)
  );
  expect(editor().getNoteDisplayMark('footnote:4')).toBeNull();
  editor().setActiveScope({ kind: 'note', id: 'footnote:4' });
  await flush();
  expect(title(container)).toBe('Footnote');
});

test('the banner follows a relayout that renumbers the open note without an edit', async () => {
  // Notes restart on each page (numRestart, ECMA-376 Part 1, 17.11.19): new font metrics move
  // the note to page 2, where it is the first note, with no revision and no caret move.
  const { container, editor } = await mount(eachPageNoteSource());
  measureWith(editor(), 3);
  editor().setActiveScope({ kind: 'note', id: MOVING_NOTE });
  await flush();
  expect(title(container)).toBe('Footnote 2');
  measureWith(editor(), 6);
  await flush();
  expect(title(container)).toBe('Footnote 1');
});

test('useNoteScopeState reports the displayed mark and follows a relayout', async () => {
  let state: ShallowRef<ActiveNoteScope | null> | null = null;
  const Probe = defineComponent({
    setup() {
      state = useNoteScopeState();
      return () => null;
    },
  });
  const container = document.createElement('div');
  document.body.append(container);
  let instance: DocxEditorInstance | null = null;
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: eachPageNoteSource(),
          onReady: (editor: unknown) => {
            instance = editor as DocxEditorInstance;
          },
        },
        {
          default: () =>
            h(DocxEditorViewport, null, { default: () => [h(Probe), h(DocxEditorContent)] }),
        }
      ),
  });
  app.mount(container);
  cleanups.push(() => {
    app.unmount();
    container.remove();
  });
  await flush();
  const editor = instance! as DocxEditorInstance;
  const current = () => (state as ShallowRef<ActiveNoteScope | null> | null)?.value;
  expect(current()).toBeNull();
  // `getNoteDisplayMark` lays out pending input first. An update must never take that path.
  const flushingRead = editor.getNoteDisplayMark.bind(editor);
  let flushingReads = 0;
  editor.getNoteDisplayMark = (scopeId) => (flushingReads++, flushingRead(scopeId));
  measureWith(editor, 3);
  editor.setActiveScope({ kind: 'note', id: MOVING_NOTE });
  await flush();
  const first = current();
  expect(first).toEqual({ kind: 'note', id: MOVING_NOTE, displayMark: '2' });
  editor.setZoom(1.1);
  await flush();
  expect(current()).toBe(first);
  measureWith(editor, 6);
  await flush();
  expect(current()).toEqual({ kind: 'note', id: MOVING_NOTE, displayMark: '1' });
  expect(flushingReads).toBe(0);
});
