/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A line can end after a zero-width non-joiner (U+200C) between Latin words. The character is
// run text (`w:t`, CT_Text, ECMA-376 Part 1 §17.3.3.31), in one run or in a run of its own
// (`w:r`, CT_R, §17.3.2.25). ECMA-376 defines no break for it, so the break is derived layout.
// Both editors keep the character, its UTF-16 offset, and the same lines and remote carets.
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { linesOf, sha256FontBytes } from '@docx-editor.dev/core/layout';
import { strFromU8, unzipSync } from 'fflate';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('zero-width-non-joiner', { offlineEditing: true });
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

const ZWNJ = '\u200c';
const LEFT = 'Field Applications';
const SOURCE = `${LEFT}${ZWNJ}Community end.`;
/** The offset before the character, and the offset after it, where the second line starts. */
const BEFORE = LEFT.length;
const AFTER = BEFORE + 1;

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

const run = (text: string, props = '') =>
  '<w:r><w:rPr><w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans"/>' +
  `<w:sz w:val="20"/>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
/** 120 pt lines: each word fits on a line, and so does "ApplicationsCommunity". */
const SECTION =
  '<w:sectPr><w:pgSz w:w="3400" w:h="9000"/>' +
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

const savedXml = async ({ editor }: View) =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);

const place = ({ style }: HTMLElement) => ({
  left: parseFloat(style.left),
  top: parseFloat(style.top),
  width: parseFloat(style.width),
});

test.each([
  ['in one run', run(SOURCE)],
  [
    'in a run of its own',
    run(LEFT) + run(ZWNJ, '<w:u w:val="single"/>') + run(SOURCE.slice(AFTER)),
  ],
])(
  'two editors wrap Latin text after U+200C %s',
  async (_name, runs) => {
    const pair = await harness.pair(zipDocument(`<w:p>${runs}</w:p>${SECTION}`));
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
      for (const { editor } of [alice, bob]) expect(editor.surface!.session.bodyText()).toBe(text);
      return lines;
    };
    /** Alice's view of Bob's selection: the offsets, and what her editor paints for them. */
    const bobAsAliceSees = (selector: string) => {
      applyAwarenessUpdate(
        pair.alice.awareness,
        encodeAwarenessUpdate(pair.bob.awareness, [pair.bob.awareness.clientID]),
        'test-provider'
      );
      const [remote] = pair.alice.room.session.remoteSelections();
      return {
        offsets: [remote!.anchor.offset, remote!.head.offset],
        painted: [...alice.container.querySelectorAll<HTMLElement>(selector)].map(place),
      };
    };
    const remoteCaret = (offset: number) => {
      const { offsets, painted } = bobAsAliceSees('.docx-remote-caret');
      expect(offsets).toEqual([offset, offset]);
      expect(painted).toHaveLength(1);
      return painted[0]!;
    };

    const WRAPPED = [`${LEFT}${ZWNJ}`, 'Community end.'];
    const before = await shared(WRAPPED);
    expect(before.map(({ start, end }) => [start, end])).toEqual([
      [0, AFTER],
      [AFTER, SOURCE.length],
    ]);

    // Bob's caret crosses the break in one offset: from the end of one line to the next line.
    select(bob, 0);
    const lineStart = remoteCaret(0);
    select(bob, BEFORE);
    const atEnd = remoteCaret(BEFORE);
    expect(atEnd.top).toBe(lineStart.top);
    expect(atEnd.left).toBeGreaterThan(lineStart.left);
    select(bob, AFTER);
    const atStart = remoteCaret(AFTER);
    expect(atStart.top).toBeGreaterThan(lineStart.top);
    expect(atStart.left).toBe(lineStart.left);
    // A selection over the break paints on both lines and meets the same two places.
    select(bob, BEFORE - 4, AFTER + 4);
    const { offsets, painted } = bobAsAliceSees('.docx-remote-selection-rect');
    expect(offsets).toEqual([BEFORE - 4, AFTER + 4]);
    expect(painted.map(({ top }) => top)).toEqual([atEnd.top, atStart.top]);
    expect(painted[0]!.left + painted[0]!.width).toBeCloseTo(atEnd.left, 3);
    expect(painted[1]!.left).toBeCloseTo(atStart.left, 3);

    // Both type at the break at the same time, one on each side of the character.
    pair.pause();
    select(alice, BEFORE);
    exec(alice, { type: 'insertText', text: 'x' });
    select(bob, AFTER);
    exec(bob, { type: 'insertText', text: '2' });
    pair.resume();
    await shared([`${LEFT}x${ZWNJ}`, '2Community end.']);
    // Alice's letter moves Bob's caret by one offset. It stays after his digit on the second line.
    const typed = remoteCaret(AFTER + 2);
    expect(typed.top).toBe(atStart.top);
    expect(typed.left).toBeGreaterThan(atStart.left);
    exec(alice, { type: 'undo' });
    exec(bob, { type: 'undo' });
    expect(await shared(WRAPPED)).toEqual(before);

    // Alice deletes the character while Bob types directly after it. One word is left, so it
    // moves whole to the second line, and Bob's caret moves with it.
    pair.pause();
    select(alice, BEFORE, AFTER);
    exec(alice, { type: 'deleteText' });
    select(bob, AFTER);
    exec(bob, { type: 'insertText', text: '2' });
    pair.resume();
    const JOINED = ['Field ', 'Applications2Community ', 'end.'];
    await shared(JOINED);
    const inWord = remoteCaret(AFTER);
    expect(inWord.top).toBe(atStart.top);
    expect(inWord.left).toBeGreaterThan(typed.left);
    exec(alice, { type: 'undo' });
    await shared([`${LEFT}${ZWNJ}`, '2Community end.']);
    expect(remoteCaret(AFTER + 1)).toEqual(typed);
    exec(alice, { type: 'redo' });
    await shared(JOINED);
    expect(remoteCaret(AFTER)).toEqual(inWord);
    exec(alice, { type: 'undo' });
    const final = await shared([`${LEFT}${ZWNJ}`, '2Community end.']);

    // Each saved file holds the character and opens to the same lines and boxes.
    for (const view of [alice, bob]) {
      const xml = await savedXml(view);
      const text = [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/gu)].map((match) => match[1]);
      expect(text.join('')).toBe(`${LEFT}${ZWNJ}2Community end.`);
      expect(geometry(await open(new Uint8Array(await view.editor.save())))).toEqual(final);
    }
  },
  15_000
);
