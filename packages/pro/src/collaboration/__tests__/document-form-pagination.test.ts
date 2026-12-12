/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, REL, OD } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const page =
  '<w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/>';
const p = (text: string, height = 14) =>
  `<w:p><w:pPr><w:spacing w:after="0" w:before="0" w:line="${height * 20}" w:lineRule="exact"/></w:pPr><w:r><w:t>${text.replaceAll('\n', '</w:t><w:br/><w:t>')}</w:t></w:r></w:p>`;

// The 145 pt body holds the float and the 84 pt line, then the anchor opens page two.
// The next section opens with two lines that must move together to page three.
const body =
  p('Earlier', 84) +
  '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:tblpY="601"/><w:tblW w:w="4800" w:type="dxa"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="1120" w:hRule="exact"/></w:trPr>' +
  `<w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>` +
  p('Anchor') +
  p('Before', 112) +
  `<w:p><w:pPr><w:sectPr>${page}</w:sectPr></w:pPr></w:p>` +
  p('First\nSecond') +
  p('End', 112) +
  '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
  '<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:w w:val="99"/></w:rPr><w:t>Scaled</w:t></w:r></w:p>' +
  `<w:sectPr><w:type w:val="continuous"/>${page}</w:sectPr>`;

test('two editors keep the same page breaks after concurrent edits and reopen', async () => {
  await checkPeers(body, 11, [['Earlier'], ['Anchor'], ['First'], ['Scaled']]);
});

test('two editors keep table cells and kept paragraphs aligned after edits', async () => {
  const rule = (side: string) => `<w:${side} w:val="single" w:sz="8"/>`;
  const cell = (text: string) =>
    `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="2350"/></w:tcPr>${p(text).replace('<w:r>', '<w:r><w:rPr><w:b/><w:i/></w:rPr>')}</w:tc>`;
  const form =
    p('Lead', 70) +
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:tblpY="21"/><w:tblW w:w="4800" w:type="dxa"/>' +
    `<w:tblBorders>${rule('left')}${rule('right')}</w:tblBorders></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="800"/></w:trPr>' +
    `<w:tc><w:tcPr><w:hideMark/></w:tcPr>${p('Cell\n')}</w:tc></w:tr></w:tbl>` +
    p('Anchor', 28).replace('<w:pPr>', '<w:pPr><w:keepNext/>') +
    p('Follow', 28) +
    '<w:tbl><w:tblPr><w:tblW w:w="4700" w:type="dxa"/><w:tblInd w:w="200" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2350"/><w:gridCol w:w="2350"/></w:tblGrid>' +
    `<w:tr>${cell('Field')}${cell('_'.repeat(45))}</w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [
    ['Lead', 'Cell'],
    ['Anchor', 'Follow', 'Field'],
  ]);
});

async function checkPeers(body: string, mode: number, labels: string[][]) {
  const harness = createPeerHarness('form-pagination-' + mode, { offlineEditing: true });
  const peers = await harness.pair(
    zipDocument(body, {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="s" Type="${OD}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat>${mode === 11 ? '<w:splitPgBreakAndParaMark/>' : ''}<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`,
      },
    })
  );
  const editors = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return createDocxEditor({
      fonts: [],
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  });
  type Editor = ReturnType<typeof createDocxEditor>;
  const [alice, bob] = editors as [Editor, Editor];
  const sync = () => {
    for (const peer of [peers.alice, peers.bob]) peer.room.session.flushPendingJournals();
  };
  type Page = ReturnType<NonNullable<Editor['surface']>['layout']>['pages'][number];
  const blocks = (page: Page) =>
    page.fragments.flatMap((f) =>
      f.kind === 'table'
        ? [f, ...f.rows.flatMap((row) => row.cells.flatMap((cell) => cell.blocks))]
        : [f]
    );
  const geometry = (editor: Editor) =>
    editor
      .surface!.layout()
      .pages.map((page) =>
        blocks(page).map((fragment) =>
          fragment.kind === 'paragraph'
            ? fragment.lines.map((line) => [line.box, line.spans.map((span) => span.text).join('')])
            : fragment.box
        )
      );
  const converge = async () => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    expect(geometry(alice)).toEqual(geometry(bob));
    const cold = createDocxEditor({
      fonts: [],
      container: document.createElement('div'),
      document: await alice.save(),
    });
    try {
      expect(geometry(cold)).toEqual(geometry(alice));
    } finally {
      cold.destroy();
    }
  };
  try {
    await converge();
    const pages = alice.surface!.layout().pages;
    expect(pages).toHaveLength(labels.length);
    expect(pages[0]!.fragments.some((f) => f.kind === 'table')).toBe(true);
    for (const [index, names] of labels.entries())
      for (const text of names) {
        const fragment = blocks(pages[index]!).find(
          (f) => f.kind === 'paragraph' && f.lines.some((l) => l.spans.some((s) => s.text === text))
        );
        if (fragment?.kind !== 'paragraph') throw Error('Missing ' + text);
        const paragraphId = fragment.paragraphId;
        const select = (editor: Editor, offset: number, end = offset) =>
          editor.surface!.setSelection({
            anchor: { paragraphId, offset },
            head: { paragraphId, offset: end },
          });
        select(alice, 1, 3);
        applyAwarenessUpdate(
          peers.bob.awareness,
          encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
          'test'
        );
        const remote = peers.bob.room.session.remoteSelections()[0]!;
        for (const side of ['anchor', 'head'] as const) {
          const local = caretAt(alice.surface!.layout(), alice.surface!.state().selection[side]);
          expect(local).toBeTruthy();
          expect(
            caretAt(bob.surface!.layout(), {
              paragraphId: remote[side].nodeId,
              offset: remote[side].offset,
            })
          ).toEqual(local);
        }
        peers.pause();
        select(bob, 2);
        expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
        expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
        sync();
        peers.resume();
        await converge();
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        await converge();
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        await converge();
      }
  } finally {
    editors.forEach((e) => e.destroy());
    harness.cleanup();
  }
}
