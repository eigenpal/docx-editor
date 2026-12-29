/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A space before a closing mark in Latin text (`w:t`, CT_Text, ECMA-376 Part 1 §17.3.3.31) can
// end a line by the run's `w:lang/@w:eastAsia` (CT_Language, §17.3.2.20) or with `w:kinsoku` off
// (CT_OnOff, §17.3.1.16). The break is derived layout: nothing new is shared. Both editors, and
// each reopened file, keep the same text, lines, offsets, and remote carets.
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { linesOf, sha256FontBytes } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('closing-mark-language', { offlineEditing: true });
interface View {
  readonly editor: DocxEditorInstance;
  readonly container: HTMLElement;
}
const views: View[] = [];
afterEach(() => {
  for (const { editor, container } of views.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

const LABEL = 'H00 Alpha application ';
const MARKED = ',including End';
const WRAPPED = [LABEL, MARKED];

const bytes = new Uint8Array(
  readFileSync(new URL('../../../../fonts/assets/LiberationSans-Regular.ttf', import.meta.url))
);
const fonts = {
  sources: [
    {
      id: 'liberation-sans',
      bytes,
      hash: sha256FontBytes(bytes),
      faceIndex: 0,
      request: { family: 'Liberation Sans', weight: 400, style: 'normal' as const },
    },
  ],
};

const run = (text: string, language: string) =>
  '<w:r><w:rPr><w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans"/>' +
  `<w:sz w:val="22"/>${language}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ENGLISH = '<w:lang w:val="en-US" w:eastAsia="en-US"/>';
/** 127 pt lines hold the label, but not the mark and the word after it. */
const SECTION =
  '<w:sectPr><w:pgSz w:w="3540" w:h="9000"/>' +
  '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>';

async function until(check: () => boolean, what: string) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error(`Timed out: ${what}`);
}

async function open(document: Uint8Array, peer?: Peer): Promise<View> {
  peer?.detach();
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const editor = createDocxEditor({
    container,
    document,
    fonts,
    modules: peer ? [collaborationModule({ session: peer.room.session })] : [],
  });
  const view = { editor, container };
  views.push(view);
  await until(
    () =>
      !!editor.surface &&
      !editor.fontMeasurement().resolving &&
      editor.fontMeasurement().measurer === 'shaped',
    'font shaping'
  );
  return view;
}

/** The lines the editor itself laid out, with their model offsets and boxes. */
const geometry = ({ editor }: View) =>
  linesOf(editor.surface!.layout()).map((line) => ({
    text: line.spans.map((span) => span.text).join(''),
    start: line.range.start,
    end: line.range.end,
    box: line.box,
    spans: line.spans.map((span) => [span.text, span.range.start, span.range.end, span.box]),
  }));
const lineTexts = (view: View) => geometry(view).map((line) => line.text);

test.each([
  ['an English w:eastAsia', '', ENGLISH],
  ['w:kinsoku off', '<w:kinsoku w:val="0"/>', ''],
])(
  'two editors open a line with a closing mark: %s',
  async (_name, pPr, language) => {
    const pair = await harness.pair(
      zipDocument(`<w:p><w:pPr>${pPr}</w:pPr>${run(LABEL + MARKED, language)}</w:p>${SECTION}`)
    );
    const alice = await open(pair.alice.room.document, pair.alice);
    const bob = await open(pair.bob.room.document, pair.bob);

    const select = ({ editor }: View, start: number, end = start) => {
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      const range = {
        anchor: { paragraphId, offset: start },
        head: { paragraphId, offset: end },
      };
      expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
    };
    const exec = ({ editor }: View, command: Parameters<DocxEditorInstance['exec']>[0]) =>
      expect(editor.exec(command).ok).toBe(true);
    /** Both editors lay out exactly `expected`, and the model offsets count every character. */
    const shared = async (expected: readonly string[]) => {
      const text = expected.join('');
      for (const peer of [pair.alice, pair.bob]) peer.room.session.flushPendingJournals();
      await until(
        () => [alice, bob].every((view) => lineTexts(view).join('') === text),
        JSON.stringify(text)
      );
      const lines = geometry(alice);
      expect(lines.map((line) => line.text)).toEqual([...expected]);
      expect(geometry(bob)).toEqual(lines);
      for (const line of lines) expect(text.slice(line.start, line.end)).toBe(line.text);
      return lines;
    };
    /** Where Alice sees Bob's caret. */
    const remoteCaret = (offset: number) => {
      applyAwarenessUpdate(
        pair.alice.awareness,
        encodeAwarenessUpdate(pair.bob.awareness, [pair.bob.awareness.clientID]),
        'test-provider'
      );
      const [remote] = pair.alice.room.session.remoteSelections();
      expect(remote!.head.offset).toBe(offset);
      const painted = [...alice.container.querySelectorAll<HTMLElement>('.docx-remote-caret')];
      expect(painted).toHaveLength(1);
      return { left: parseFloat(painted[0]!.style.left), top: parseFloat(painted[0]!.style.top) };
    };

    const before = await shared(WRAPPED);
    // Bob's caret after the mark is on the second line, right of the line start.
    select(bob, 0);
    const lineStart = remoteCaret(0);
    select(bob, LABEL.length + 1);
    const afterMark = remoteCaret(LABEL.length + 1);
    expect(afterMark.top).toBeGreaterThan(lineStart.top);
    expect(afterMark.left).toBeGreaterThan(lineStart.left);

    // Alice types in the label while Bob deletes the space, which joins the mark to its word.
    pair.pause();
    select(alice, 0);
    exec(alice, { type: 'insertText', text: 'B' });
    select(bob, LABEL.length - 1, LABEL.length);
    exec(bob, { type: 'deleteText' });
    pair.resume();
    const joined = ['BH00 Alpha ', 'application,including End'];
    await shared(joined);
    exec(bob, { type: 'undo' });
    await shared([`B${LABEL}`, MARKED]);
    exec(bob, { type: 'redo' });
    await shared(joined);
    exec(bob, { type: 'undo' });
    exec(alice, { type: 'undo' });
    expect(await shared(WRAPPED)).toEqual(before);

    for (const { editor } of [alice, bob])
      expect(geometry(await open(new Uint8Array(await editor.save())))).toEqual(before);
  },
  15_000
);
