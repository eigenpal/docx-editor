/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, type SemanticLayout } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, R, REL } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('header-framed-table-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const paragraph = (text: string, frame = '') =>
  `<w:p><w:pPr>${frame}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>` +
  `${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
// Each paragraph of the table and the empty one after it state one w:framePr (CT_FramePr,
// ECMA-376 Part 1 §17.3.1.11). The table has no w:tblpPr (CT_TblPPr, §17.4.57).
const FRAME =
  '<w:framePr w:w="5000" w:h="2400" w:hRule="exact" w:hSpace="180" w:wrap="around" ' +
  'w:vAnchor="page" w:hAnchor="text" w:x="4000" w:y="-70"/>';
const cell = (width: number, text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${paragraph(text, FRAME)}</w:tc>`;
const HEADER =
  `<w:hdr xmlns:w="${W}"><w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="fixed"/>` +
  '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr><w:trPr><w:trHeight w:val="2000"/></w:trPr>${cell(1000, 'One')}${cell(3000, 'Two')}</w:tr></w:tbl>` +
  `${paragraph('', FRAME)}${paragraph('')}${paragraph('')}</w:hdr>`;

const fixture = (mode: number) =>
  zipDocument(
    paragraph('Alpha beta gamma') +
      paragraph('Second line') +
      '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/>' +
      '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" ' +
      'w:bottom="1440" w:header="1440" w:footer="720"/></w:sectPr>',
    {
      overrides:
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rIdHeader" Type="${R}/header" Target="header1.xml"/><Relationship Id="rIdSettings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/header1.xml': HEADER,
        'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/></w:compat></w:settings>`,
      },
    }
  );

const geometry = (layout: SemanticLayout) =>
  layout.pages.map((page) => ({
    content: page.contentBox,
    body: page.fragments,
    header: page.header?.fragments,
  }));
const savedGeometry = (layout: SemanticLayout) =>
  JSON.parse(
    JSON.stringify(geometry(layout), (key, value) =>
      key === 'id' || key.endsWith('Id') ? undefined : value
    )
  );

test.each([14, 15])(
  'two editors keep a framed header table at its place in mode %i',
  async (mode) => {
    const peers = await harness.pair(fixture(mode));
    const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
      peer.detach();
      const editor = createDocxEditor({
        container: document.createElement('div'),
        document: peer.room.document,
        modules: [collaborationModule({ session: peer.room.session })],
      });
      editors.push(editor);
      return editor;
    }) as [Editor, Editor];
    const surface = (editor: Editor) => editor.surface!;
    const header = (editor: Editor) => surface(editor).layout().pages[0]!.header!;
    const headerTable = (editor: Editor) => {
      const table = header(editor).fragments[0]!;
      if (table.kind !== 'table') throw new Error('Missing header table');
      return table;
    };
    const cellParagraph = (editor: Editor, index: number) => {
      const block = headerTable(editor).rows[0]!.cells[index]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw new Error('Missing cell paragraph');
      return block;
    };
    const cellText = (editor: Editor, index: number) =>
      cellParagraph(editor, index)
        .lines.flatMap((line) => line.spans.map((span) => span.text))
        .join('');
    const flush = () => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
    };
    /** Both editors agree, also after a save, and the header has `lines` ordinary lines. */
    const converge = (lines = 2) => {
      flush();
      const left = surface(alice).session.currentPackage();
      const right = surface(bob).session.currentPackage();
      expect(packageFingerprint(left)).toBe(packageFingerprint(right));
      expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
      expect(geometry(surface(alice).layout())).toEqual(geometry(surface(bob).layout()));
      for (const editor of [alice, bob]) {
        const { box } = headerTable(editor);
        expect(header(editor).box.x + box.x).toBeCloseTo(72 + 200, 5);
        expect(header(editor).box.y + box.y).toBeCloseTo(0, 5);
        expect(surface(editor).layout().pages[0]!.contentBox.y).toBeCloseTo(72 + lines * 12, 5);
      }
      const reopened = createDocxEditor({
        container: document.createElement('div'),
        document: writeOoxmlPackage(left),
      });
      try {
        expect(savedGeometry(surface(reopened).layout())).toEqual(
          savedGeometry(surface(alice).layout())
        );
      } finally {
        reopened.destroy();
      }
    };
    const select = (editor: Editor, paragraphId: string, offset: number, head = offset) =>
      surface(editor).setSelection({
        anchor: { paragraphId, offset },
        head: { paragraphId, offset: head },
      });
    const enterHeader = (editor: Editor) =>
      surface(editor).setActiveScope({ kind: 'headerFooter', rId: 'rIdHeader' });

    converge();
    const original = packageFingerprint(surface(alice).session.currentPackage());

    // Text typed in a framed cell reaches the other editor, with its caret.
    enterHeader(alice);
    select(alice, cellParagraph(alice, 0).paragraphId, 3);
    surface(alice).type('!');
    converge();
    expect(cellText(bob, 0)).toBe('One!');
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const remote = peers.bob.room.session.remoteSelections()[0]!;
    const caret = caretAt(surface(bob).layout(), {
      paragraphId: remote.head.nodeId,
      offset: remote.head.offset,
    });
    expect(caret).not.toBeNull();
    expect(caret).toEqual(caretAt(surface(alice).layout(), surface(alice).state().selection.head));

    let count = 0;
    while (packageFingerprint(surface(alice).session.currentPackage()) !== original) {
      expect(count++).toBeLessThan(10);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
    }
    for (let index = 0; index < count; index++) {
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converge();
    }

    // Offline: one editor deletes text that the other edits, and adds an ordinary header line.
    peers.pause();
    enterHeader(bob);
    select(alice, cellParagraph(alice, 1).paragraphId, 0, 2);
    surface(alice).deleteBackward();
    select(bob, cellParagraph(bob, 1).paragraphId, 1);
    surface(bob).type('Z');
    const last = header(bob).fragments.at(-1)!;
    if (last.kind !== 'paragraph') throw new Error('Missing header paragraph');
    select(bob, last.paragraphId, 0);
    surface(bob).splitParagraph();
    flush();
    peers.resume();
    converge(3);
    expect(cellText(alice, 1)).toBe('Zo');
  }
);
