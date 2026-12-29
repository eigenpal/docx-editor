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
import { createPeerHarness, R, REL, W, zipDocument, type Peer } from './document-peer-support.ts';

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
    spans: line.spans.map(
      (span) => [span.text, span.range.start, span.range.end, span.box] as const
    ),
  }));
const lineTexts = (view: View) => geometry(view).map((line) => line.text);
/** From the start of the first span to the end of the last, in points. */
const extent = (line: ReturnType<typeof geometry>[number]) => {
  const first = line.spans[0]![3];
  const last = line.spans.at(-1)![3];
  return last.x + last.width - first.x;
};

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

/** Two editors on one document, each attached to its own session of the same room. */
async function connect(document: Uint8Array) {
  const pair = await harness.pair(document);
  const alice = await open(pair.alice.room.document, pair.alice);
  const bob = await open(pair.bob.room.document, pair.bob);
  /**
   * Both editors lay out exactly `expected`, with the same offsets and boxes. `separator` stands
   * between two lines in the body text: a line feed when each line is a paragraph.
   */
  const shared = async (expected: readonly string[], separator = '') => {
    const text = expected.join('');
    for (const peer of [pair.alice, pair.bob]) peer.room.session.flushPendingJournals();
    await until(
      () => [alice, bob].every((view) => lineTexts(view).join('') === text),
      JSON.stringify(text)
    );
    const lines = geometry(alice);
    expect(lines.map((line) => line.text)).toEqual([...expected]);
    expect(geometry(bob)).toEqual(lines);
    for (const { editor } of [alice, bob])
      expect(editor.surface!.session.bodyText()).toBe(expected.join(separator));
    return lines;
  };
  /** Each saved file keeps the hint and opens to the same lines and boxes. */
  const reopensTo = async (lines: ReturnType<typeof geometry>) => {
    for (const { editor } of [alice, bob])
      expect(geometry(await open(new Uint8Array(await editor.save())))).toEqual(lines);
  };
  return { pair, alice, bob, shared, reopensTo };
}

test.each([
  ['in one run', run(SOURCE, HINT)],
  ['across runs', run('•', HINT) + run('Applications') + run('•', HINT) + run('Community')],
])(
  'two editors keep each hinted bullet beside its label %s',
  async (_name, runs) => {
    const { pair, alice, bob, shared, reopensTo } = await connect(
      zipDocument(`<w:p>${runs}</w:p>${SECTION}`)
    );

    const WRAPPED = ['•Applications', '•Community'];
    const before = await shared(WRAPPED);
    // The em is room for the fit only: the first line is as wide as its measured glyphs.
    expect(extent(before[0]!)).toBeLessThan(59);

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
    await reopensTo(before);
  },
  15_000
);

/**
 * `body` in a document that states compatibility mode 15 (`w:compatSetting`, CT_CompatSetting,
 * §17.15.3.4). In that mode the text after a right tab stop at the text edge ends at the edge.
 */
const modern = (body: string) =>
  zipDocument(body + SECTION, {
    overrides:
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
    documentRels:
      `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rId1" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
    extraXml: {
      'word/settings.xml':
        `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
        'w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
    },
  });

test.each([
  {
    // `w:tab` in `w:tabs` (CT_TabStop, §17.3.1.37; ST_TabJc, §17.18.84). The stop is at the end
    // of the 71 pt text column, so the label ends there and the em finds no room past it.
    name: 'after a right tab stop at the text edge',
    body:
      '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="1420"/></w:tabs></w:pPr>' +
      `${run('Name</w:t><w:tab/><w:t>•Item', HINT)}</w:p>`,
    lines: ['Name\t•Item'],
    insert: { at: 'Name'.length, text: 's' },
    merged: ['Names\t•Items'],
    undone: ['Name\t•Items'],
    ends: 71,
  },
  {
    // `w:tblW` of type `auto` (CT_TblWidth, §17.4.63) and no `w:tcW` (§17.4.71): the text sets
    // the column width. A second bullet needs a second em. The last line is the paragraph below.
    name: 'in an auto-width table cell',
    body:
      '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="200"/></w:tblGrid>' +
      `<w:tr><w:tc><w:p>${run('• Item', HINT)}</w:p></w:tc></w:tr></w:tbl><w:p/>`,
    lines: ['• Item', ''],
    insert: { at: 1, text: '•' },
    merged: ['•• Items', ''],
    undone: ['• Items', ''],
    ends: undefined,
  },
])(
  'two editors keep a hinted bullet and its label on one line $name',
  async ({ body, lines, insert, merged, undone, ends }) => {
    const { pair, alice, bob, shared, reopensTo } = await connect(modern(body));
    const laidOut = async (expected: readonly string[]) => {
      const now = await shared(expected, '\n');
      // Only the measured advances set where the label starts, so it ends at the stop.
      if (ends !== undefined) expect(extent(now[0]!)).toBeCloseTo(ends, 1);
      return now;
    };
    const before = await laidOut(lines);

    // Alice types before the label while Bob types after it. Both edits change the fit.
    pair.pause();
    select(alice, insert.at);
    exec(alice, { type: 'insertText', text: insert.text });
    select(bob, lines[0]!.length);
    exec(bob, { type: 'insertText', text: 's' });
    pair.resume();
    const after = await laidOut(merged);
    await reopensTo(after);

    exec(alice, { type: 'undo' });
    await laidOut(undone);
    exec(alice, { type: 'redo' });
    expect(await laidOut(merged)).toEqual(after);
    exec(alice, { type: 'undo' });
    exec(bob, { type: 'undo' });
    expect(await laidOut(lines)).toEqual(before);
    await reopensTo(before);
  },
  15_000
);
