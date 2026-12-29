/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants edit around a page break (`w:br`, CT_Br, ECMA-376 Part 1, 17.3.3.1) that has
// text after it. That text and the next paragraph share the larger of their gaps (`w:spacing`,
// CT_Spacing, ECMA-376 Part 1, 17.3.1.33). Each check lays out both replicas from their packages.

import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { createFixedMeasurer, layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { loadPackage, packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;

const measurer = createFixedMeasurer(6, 14);
const spacing = (before: number, after: number) =>
  `<w:pPr><w:spacing w:before="${before * 20}" w:after="${after * 20}" w:line="400" w:lineRule="exact"/></w:pPr>`;
// `HEAD` is at offsets 0 to 4, the break at 4 to 5, and `MORE` at 5 to 9.
const BODY_XML =
  `<w:p>${spacing(0, 5)}<w:r><w:t>HEAD</w:t><w:br w:type="page"/><w:t>MORE</w:t></w:r></w:p>` +
  `<w:p>${spacing(13, 0)}<w:r><w:t>NEXT</w:t></w:r></w:p>` +
  '<w:sectPr><w:pgSz w:w="6000" w:h="4000"/><w:pgMar w:top="200" w:bottom="200" w:left="200" w:right="200" w:header="0" w:footer="0"/></w:sectPr>';
const END_OF_MORE = 9;

const harness = createPeerHarness(
  'break-paragraph-spacing',
  { offlineEditing: true },
  { alice: 1, bob: 2 }
);
const editors: Editor[] = [];
let now = 1_800_000_000_000;

/** Move past the undo capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
  setSystemTime();
});

/** The text, applied space before, and first line top of each paragraph on the second page. */
function secondPage(pkg: OoxmlPackage) {
  const layout = layoutSemanticDocument(pkg.parts.get(pkg.mainDocumentPart)!, 1, { measurer });
  expect(layout.pages).toHaveLength(2);
  return layout.pages[1]!.fragments.flatMap((fragment) =>
    fragment.kind === 'paragraph'
      ? [
          {
            text: fragment.lines.flatMap((line) => line.spans.map((span) => span.text)).join(''),
            before: fragment.spacing.before,
            top: fragment.lines[0]!.box.y,
          },
        ]
      : []
  );
}

async function peers() {
  const pair = await harness.pair(zipDocument(BODY_XML));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  /** Both replicas hold one document, with `more` and then `NEXT` on the second page. */
  const expectBoth = (more: string, before: number, top: number) => {
    flush();
    const packages = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
    expect(packageFingerprint(packages[0]!)).toBe(packageFingerprint(packages[1]!));
    for (const pkg of packages)
      expect(secondPage(pkg)).toEqual([
        { text: more, before: 0, top: 0 },
        { text: 'NEXT', before, top },
      ]);
  };
  return { pair, alice, bob, flush, expectBoth };
}

function caret(editor: Editor, paragraph: number, offset: number): void {
  const position = { paragraphId: editor.surface!.session.paragraphIds()[paragraph]!, offset };
  editor.surface!.setSelection({ anchor: position, head: position });
}

test.each([
  ['connected', false],
  ['apart', true],
] as const)(
  'typing after the break and a spacing edit on the next paragraph share one gap (%s)',
  async (_name, apart) => {
    const { pair, alice, bob, flush, expectBoth } = await peers();
    expectBoth('MORE', 8, 33);
    later();
    if (apart) pair.pause();
    caret(alice, 0, END_OF_MORE);
    alice.surface!.type('X');
    flush();
    caret(bob, 1, 0);
    bob.surface!.setParagraphProperty('spacing', { before: '340' }, { mergeAttributes: true });
    flush();
    if (apart) pair.resume();
    expectBoth('MOREX', 12, 37);

    later();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expectBoth('MOREX', 8, 33);
    later();
    expect(bob.exec({ type: 'redo' }).ok).toBe(true);
    expectBoth('MOREX', 12, 37);

    // A participant who joins later and a reopened file have the same gap.
    const expected = secondPage(alice.surface!.session.currentPackage());
    const carol = await harness.join(pair.bob, 'carol');
    expect(secondPage(harness.packageOf(carol))).toEqual(expected);
    const saved = writeOoxmlPackage(alice.surface!.session.currentPackage());
    expect(secondPage(loadPackage(saved))).toEqual(expected);
  }
);

test('a deletion after the break and a spacing edit on the same paragraph converge', async () => {
  const { pair, alice, bob, flush, expectBoth } = await peers();
  later();
  pair.pause();
  caret(alice, 0, END_OF_MORE);
  alice.surface!.deleteBackward();
  caret(bob, 0, 0);
  bob.surface!.setParagraphProperty('spacing', { after: '360' }, { mergeAttributes: true });
  flush();
  pair.resume();
  // The space after, 18pt, is now the larger one, so the next paragraph adds nothing.
  expectBoth('MOR', 0, 38);

  later();
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth('MOR', 8, 33);
  later();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth('MORE', 8, 33);
});
