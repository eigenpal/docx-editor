/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A refresh of a generated table of contents (TOC field; ECMA-376 Part 1, 17.16.5.68) that
// moves the headings it lists writes the rows and then several page-number passes. Both
// participants converge, and one undo by the author brings back the cached rows on both sides.
import { expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { detectBodyTocs, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The two participants did not converge');
}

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
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const BODY =
  '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj>' +
  '</w:sdtPr><w:sdtContent>' +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" </w:instrText>' +
  `<w:fldChar w:fldCharType="separate"/></w:r>${run('Cached entry')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  '</w:sdtContent></w:sdt>' +
  Array.from({ length: 70 }, (_, at) => {
    // Cross the single-digit boundary as the table grows (w:pageBreakBefore, CT_OnOff, §17.3.1.23).
    const page = at > 0 && at % 4 === 0 ? '<w:pageBreakBefore/>' : '';
    return (
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/>${page}</w:pPr>${run(`Chapter ${at + 1}`)}</w:p>` +
      `<w:p>${run('Text')}</w:p>`
    );
  }).join('');

test('one undo of a long refresh restores the cached rows for both participants', async () => {
  const harness = createPeerHarness('toc-refresh-undo');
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
    views.push({ editor, container });
    return editor;
  };
  try {
    const pair = await harness.pair(zipDocument(BODY, STYLES));
    const alice = mount(pair.alice);
    mount(pair.bob);
    await until(() => views.every((view) => !!view.editor.surface));
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    const text = (view: (typeof views)[number]) => view.editor.surface!.session.bodyText();

    expect(alice.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
    flush();
    await until(() => views.every((view) => !text(view).includes('Cached entry')));
    expect(text(views[1]!)).toBe(text(views[0]!));
    // Both peers can agree on damaged fields. Read the cached numbers before a save can repair them.
    for (const { editor } of views) {
      const part = editor.surface!.session.part();
      expect(detectBodyTocs(part)[0]!.resultParagraphIds).toHaveLength(70);
      const numbers = [...serializeOoxmlPart(part).matchAll(/<w:t>(\d+)<\/w:t>/g)].map((m) =>
        Number(m[1])
      );
      expect(numbers[0]).toBeGreaterThan(1);
      expect(numbers).toEqual(
        Array.from({ length: 70 }, (_, at) => numbers[0]! + Math.floor(at / 4))
      );
    }

    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    flush();
    await until(() => views.every((view) => text(view).includes('Cached entry')));
    expect(text(views[1]!)).toBe(text(views[0]!));
  } finally {
    for (const view of views) {
      view.editor.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
});
