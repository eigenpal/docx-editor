/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Refresh from the label tab of a generated table of contents (TOC field; ECMA-376 Part 1,
// 17.16.5.68) while another participant has a caret in its rows. The press runs the same
// refresh as the context menu, so both participants converge, and one undo restores the rows.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The two participants did not converge');
}

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const BODY =
  `<w:p>${run('Before')}</w:p>` +
  '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj>' +
  '</w:sdtPr><w:sdtContent>' +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" </w:instrText>' +
  `<w:fldChar w:fldCharType="separate"/></w:r>${run('Entry one')}</w:p>` +
  `<w:p>${run('Entry two')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  '</w:sdtContent></w:sdt>' +
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run('Heading')}</w:p>` +
  `<w:p>${run('After')}</w:p>`;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STYLES = {
  overrides:
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>',
  extraXml: {
    'word/styles.xml':
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Heading1">` +
      '<w:name w:val="heading 1"/></w:style></w:styles>',
  },
};

function press(target: Element): void {
  const init = { bubbles: true, cancelable: true, button: 0 };
  target.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 1 }));
  target.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1 }));
  target.dispatchEvent(new MouseEvent('click', init));
}

test('Refresh from the label tab while the other participant has a caret in a row', async () => {
  const harness = createPeerHarness('toc-label-tab-refresh');
  const views: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
  const mount = (peer: Peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    const view = { editor, container };
    views.push(view);
    return view;
  };
  try {
    const pair = await harness.pair(zipDocument(BODY, STYLES));
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => views.every((view) => !!view.editor.surface));
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    const caretIn = (editor: DocxEditorInstance, peer: Peer, index: number) => {
      const paragraphId = harness.paragraphIdAt(peer, index);
      return editor.exec({
        type: 'setSelection',
        range: { anchor: { paragraphId, offset: 2 }, head: { paragraphId, offset: 2 } },
      }).ok;
    };
    expect(caretIn(left.editor, pair.alice, 1)).toBe(true);
    expect(caretIn(right.editor, pair.bob, 2)).toBe(true);

    // While the relay is paused, Alice presses Refresh. Bob types after the table, and then
    // puts his caret back in a row that the refresh removes.
    pair.pause();
    const refresh = left.container.querySelector('.docx-toc-tab__refresh');
    expect(refresh).not.toBeNull();
    press(refresh!);
    expect(left.editor.surface!.session.bodyText()).not.toContain('Entry one');
    expect(caretIn(right.editor, pair.bob, 5)).toBe(true);
    expect(right.editor.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    expect(caretIn(right.editor, pair.bob, 2)).toBe(true);
    flush();
    pair.resume();
    flush();
    await until(() =>
      views.every((view) => {
        const text = view.editor.surface!.session.bodyText();
        return !text.includes('Entry one') && text.includes('!');
      })
    );
    // The new row names the heading. Bob's caret was in a removed row: his next keystroke
    // lands after the field end, outside the generated rows, and reaches Alice.
    for (const view of views)
      expect(view.editor.surface!.session.bodyText().match(/Heading/g)).toHaveLength(2);
    expect(right.editor.exec({ type: 'insertText', text: '?' }).ok).toBe(true);
    flush();
    await until(() => views.every((view) => view.editor.surface!.session.bodyText().includes('?')));

    // One undo by Alice brings the old rows back on both sides; Bob's text stays.
    expect(left.editor.exec({ type: 'undo' }).ok).toBe(true);
    flush();
    await until(() =>
      views.every((view) => view.editor.surface!.session.bodyText().includes('Entry one'))
    );
    for (const view of views) expect(view.editor.surface!.session.bodyText()).toContain('!');
    const saved = await Promise.all(
      views.map(async (view) => {
        const parts = unzipSync(new Uint8Array(await view.editor.save()));
        return strFromU8(parts['word/document.xml']!);
      })
    );
    expect(saved[0]).toBe(saved[1]);
  } finally {
    for (const view of views) {
      view.editor.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
});
