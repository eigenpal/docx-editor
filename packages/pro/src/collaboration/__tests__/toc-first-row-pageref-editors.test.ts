/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The first TOC row shares its paragraph with the TOC field start (ECMA-376 Part 1,
// §17.16.5.68). Its PAGEREF (§17.16.5.45) is a field like every other row's, so a peer's page
// break moves its page number in both editors, concurrent edits converge, and undo restores it.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instr = (code: string) =>
  `<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>`;
const t = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const row = (index: number) =>
  `<w:hyperlink w:anchor="_Toc${index}">${t(`Row${index}`)}<w:r><w:tab/></w:r>` +
  `${fld('begin')}${instr(`PAGEREF _Toc${index} \\h`)}${fld('separate')}${t('1')}${fld('end')}</w:hyperlink>`;
const heading = (index: number) =>
  `<w:p><w:bookmarkStart w:id="${index}" w:name="_Toc${index}"/>${t(`Head${index}`)}` +
  `<w:bookmarkEnd w:id="${index}"/></w:p>`;
const source = zipDocument(
  `<w:p>${fld('begin')}${instr('TOC \\o "1-3" \\h')}${fld('separate')}${row(1)}</w:p>` +
    `<w:p>${row(2)}</w:p><w:p>${row(3)}${fld('end')}</w:p>` +
    heading(1) +
    heading(2) +
    heading(3)
);

async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Collaborative editors did not converge');
}

/** The painted text of each TOC row, in order. */
function rowTexts(editor: DocxEditorInstance): string[] {
  return editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) =>
        fragment.kind === 'paragraph'
          ? [fragment.lines.flatMap((line) => line.spans.map((span) => span.text)).join('')]
          : []
      )
    )
    .filter((text) => text.startsWith('Row'));
}

test('two editors move the first TOC row page number with a peer page break', async () => {
  const harness = createPeerHarness('toc-first-row-pageref');
  const opened: { container: HTMLElement; editor: DocxEditorInstance }[] = [];
  try {
    const pair = await harness.pair(source);
    const open = (peer: typeof pair.alice) => {
      peer.detach();
      const container = document.createElement('div');
      document.body.append(container);
      const editor = createDocxEditor({
        container,
        document: peer.room.document,
        modules: [collaborationModule({ session: peer.room.session })],
      });
      opened.push({ container, editor });
      return editor;
    };
    const left = open(pair.alice);
    const right = open(pair.bob);
    await until(() => !!left.surface && !!right.surface);
    const onPage = (page: string) => ['Row1\t' + page, 'Row2\t' + page, 'Row3\t' + page];
    for (const editor of [left, right]) expect(rowTexts(editor)).toEqual(onPage('1'));

    // Bob breaks the page before the first heading while Alice types in the last heading.
    const first = harness.paragraphIdAt(pair.bob, 3);
    const last = harness.paragraphIdAt(pair.alice, 5);
    pair.pause();
    const at = (paragraphId: string, offset: number) => ({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset },
    });
    expect(right.exec({ type: 'setSelection', range: at(first, 0) }).ok).toBe(true);
    expect(right.exec({ type: 'insertBreak', kind: 'page' }).ok).toBe(true);
    expect(left.exec({ type: 'setSelection', range: at(last, 5) }).ok).toBe(true);
    expect(left.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    pair.resume();
    await until(() =>
      [left, right].every(
        (editor) =>
          rowTexts(editor).join() === onPage('2').join() &&
          editor.surface!.session.bodyText().includes('Head3!')
      )
    );
    const xmlOf = async (editor: DocxEditorInstance) =>
      strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(await xmlOf(left)).toBe(await xmlOf(right));

    // The save wrote the painted page, 2, into every row's stored result. A field shows its
    // stored text when that text changed since the latch was set, unless the new text is the
    // number the field already shows. So the rows keep their latch, whether or not an editor
    // lays out between the save and the undo.
    // Bob's undo takes the break back: every row, the first included, returns to page 1.
    expect(right.exec({ type: 'undo' }).ok).toBe(true);
    await until(() =>
      [left, right].every((editor) => rowTexts(editor).join() === onPage('1').join())
    );
    const undone = await xmlOf(left);
    expect(undone).toBe(await xmlOf(right));
    expect(undone.match(/fldCharType="separate"\/><\/w:r><w:r><w:t>1<\/w:t>/g)?.length).toBe(3);
    expect(left.surface!.session.bodyText()).toContain('Head3!');
  } finally {
    for (const { editor, container } of opened) {
      editor.destroy();
      container.remove();
    }
    harness.cleanup();
  }
}, 15_000);
