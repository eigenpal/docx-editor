/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A line can end before a symbol with the East Asian font hint (`w:hint` on `w:rFonts`, CT_Fonts,
// ECMA-376 Part 1 §17.3.2.26; ST_Hint, §17.18.41) that stands between two Latin labels, and after
// it. ECMA-376 defines no break for it, so the break is derived layout: nothing new is shared.
// Both editors, and each reopened file, keep the same lines, offsets, and boxes.
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { linesOf, sha256FontBytes } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('hinted-symbol-label', { offlineEditing: true });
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

/** The second bullet stands between two labels. The hint is on the runs that hold a bullet. */
const SOURCE = '•Applications•Community';
const SECOND = '•Applications'.length;
const HINT = ' w:hint="eastAsia"';
const run = (text: string, hint = '') =>
  `<w:r><w:rPr><w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans"${hint}/>` +
  `<w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r>`;
/**
 * A hinted bullet reserves one em, 10 pt, while its glyph is about 3.5 pt wide. 71 pt lines hold
 * a bullet and one label. The second bullet needs about 74 pt with its em, 61 pt without it.
 */
const SECTION =
  '<w:sectPr><w:pgSz w:w="2420" w:h="9000"/>' +
  '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>';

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
  ['in one run', run(SOURCE, HINT)],
  ['across runs', run('•', HINT) + run('Applications') + run('•', HINT) + run('Community')],
])(
  'two editors keep each hinted bullet beside its label %s',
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
    /** Both editors lay out exactly `expected`, with the same offsets and boxes. */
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
      for (const { editor } of [alice, bob]) expect(editor.surface!.session.bodyText()).toBe(text);
      return lines;
    };

    const WRAPPED = ['•Applications', '•Community'];
    const before = await shared(WRAPPED);
    // The em is room for the fit only: the first line is as wide as its measured glyphs.
    const boxes = before[0]!.spans.map((span) => span[3] as { x: number; width: number });
    expect(boxes.at(-1)!.x + boxes.at(-1)!.width - boxes[0]!.x).toBeLessThan(59);

    // Alice shortens the first label while Bob types after the second. The bullet fits on the
    // first line now, so only the label after it wraps.
    pair.pause();
    select(alice, SECOND - 1, SECOND);
    exec(alice, { type: 'deleteText' });
    select(bob, SOURCE.length);
    exec(bob, { type: 'insertText', text: 'i' });
    pair.resume();
    await shared(['•Application•', 'Communityi']);
    exec(alice, { type: 'undo' });
    await shared(['•Applications', '•Communityi']);
    exec(alice, { type: 'redo' });
    await shared(['•Application•', 'Communityi']);
    exec(alice, { type: 'undo' });
    exec(bob, { type: 'undo' });
    expect(await shared(WRAPPED)).toEqual(before);

    // Each saved file keeps the hint and opens to the same lines and boxes.
    for (const { editor } of [alice, bob])
      expect(geometry(await open(new Uint8Array(await editor.save())))).toEqual(before);
  },
  15_000
);
