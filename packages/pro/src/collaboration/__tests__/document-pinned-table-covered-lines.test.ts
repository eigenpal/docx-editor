/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { updateSurfaceMeasurement } from '../../../../core/src/editor/surface-measurement.ts';
import { createFixedMeasurer } from '../../../../core/src/layout/fixed-measurer.ts';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, REL, R } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

// ECMA-376 Part 1, w:tblpPr (CT_TblPPr, §17.4.57) with w:vertAnchor="page" (ST_VAnchor,
// §17.18.100). The body is 415.3pt tall and the first four rows, 276pt, fit below two lines.
const paragraph = (text: string, line = 784) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="exact"/></w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (_: unknown, index: number) =>
  `<w:tr><w:trPr><w:trHeight w:hRule="atLeast" w:val="${index === 0 ? 600 : 1640}"/></w:trPr>` +
  `<w:tc>${paragraph(`Row${index}`, 280)}</w:tc></w:tr>`;
const tenRows = Array.from({ length: 10 }, row).join('');
const bodyOf = (
  before: string,
  rows: string,
  position = 'w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="3168"'
) =>
  before +
  `<w:tbl><w:tblPr><w:tblpPr ${position}/>` +
  '<w:tblW w:w="9360" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
  rows +
  '</w:tbl>' +
  paragraph('After', 280) +
  '<w:sectPr><w:pgSz w:w="12240" w:h="11906"/>' +
  '<w:pgMar w:left="1440" w:right="1440" w:top="1800" w:bottom="1800"/></w:sectPr>';

type Editor = ReturnType<typeof createDocxEditor>;

/** Body lines and table fragments as `[page, label, top]`. */
const placed = (editor: Editor) =>
  editor
    .surface!.layout()
    .pages.flatMap((page, index) =>
      page.fragments.flatMap((fragment) =>
        fragment.kind === 'table'
          ? [[index, `${fragment.rows.length} rows`, Math.round(fragment.box.y * 100) / 100]]
          : fragment.lines.map((line) => [
              index,
              line.spans.map((span) => span.text).join(''),
              Math.round(line.box.y * 100) / 100,
            ])
      )
    );

/** The paragraph of a table cell with a span of exactly `text`. */
const cellText = (editor: Editor, text: string) => {
  for (const page of editor.surface!.layout().pages)
    for (const table of page.fragments)
      if (table.kind === 'table')
        for (const block of table.rows.flatMap((at) => at.cells.flatMap((cell) => cell.blocks)))
          if (
            block.kind === 'paragraph' &&
            block.lines.some((line) => line.spans.some((span) => span.text === text))
          )
            return block.paragraphId;
  throw new Error(`Missing ${text}`);
};

async function pairEditors(name: string, body: string, mode = 14) {
  const harness = createPeerHarness(name, { offlineEditing: true });
  const peers = await harness.pair(
    zipDocument(body, {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/></w:compat></w:settings>`,
      },
    })
  );
  const measurer = createFixedMeasurer(6, 12);
  const open = (options: Partial<Parameters<typeof createDocxEditor>[0]>) => {
    const editor = createDocxEditor({
      fonts: [],
      container: document.createElement('div'),
      ...options,
    } as Parameters<typeof createDocxEditor>[0]);
    updateSurfaceMeasurement(editor.surface!, { measurer });
    return editor;
  };
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return open({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];

  /** Both editors and a reopened copy show the same places. */
  const converge = async () => {
    for (const peer of [peers.alice, peers.bob]) peer.room.session.flushPendingJournals();
    const [left, right] = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
    expect(packageFingerprint(left!)).toBe(packageFingerprint(right!));
    expect(saveReopenDigest(left!)).toEqual(saveReopenDigest(right!));
    expect(placed(bob)).toEqual(placed(alice));
    const reopened = open({ document: await alice.save() });
    try {
      expect(placed(reopened)).toEqual(placed(alice));
    } finally {
      reopened.destroy();
    }
    return placed(alice);
  };
  const put = (editor: Editor, label: string, offset: number) => {
    const fragment = editor
      .surface!.layout()
      .pages.flatMap((page) => page.fragments)
      .find(
        (block) =>
          block.kind === 'paragraph' &&
          block.lines.some((line) => line.spans.some((span) => span.text.startsWith(label)))
      );
    if (fragment?.kind !== 'paragraph') throw new Error(`Missing ${label}`);
    const at = { paragraphId: fragment.paragraphId, offset };
    editor.surface!.setSelection({ anchor: at, head: at });
  };

  const close = () => {
    alice.destroy();
    bob.destroy();
    harness.cleanup();
  };
  return { alice, bob, converge, put, close };
}

test('both editors move covered lines below a breaking table and follow concurrent edits', async () => {
  const { alice, bob, converge, put, close } = await pairEditors(
    'pinned-table-covered-lines',
    bodyOf(paragraph('First') + paragraph('Second'), tenRows)
  );
  try {
    const moved = [
      [0, 'First', 0],
      [0, 'Second', 344.35],
      [0, '1 rows', 68.35],
    ];
    expect((await converge()).slice(0, 3)).toEqual(moved);

    // One more line leaves no room below the first part, while the other editor types.
    put(alice, 'Second', 6);
    put(bob, 'First', 5);
    expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    const kept = await converge();
    expect(kept.slice(0, 3)).toEqual([
      [0, 'First!', 0],
      [0, 'Second', 39.2],
      [0, '', 78.4],
    ]);
    expect(kept[3]![0]).toBe(1);

    const back = [[0, 'First!', 0], ...moved.slice(1)];
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect((await converge()).slice(0, 3)).toEqual(back);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect(await converge()).toEqual(kept);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect((await converge()).slice(0, 3)).toEqual(back);

    // One editor deletes the moved line while the other types in it.
    put(alice, 'Second', 0);
    const at = alice.surface!.state().selection!.anchor;
    alice.surface!.setSelection({ anchor: at, head: { ...at, offset: 6 } });
    put(bob, 'Second', 6);
    expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: '?' }).ok).toBe(true);
    expect((await converge())[1]).toEqual([0, '?', 344.35]);
  } finally {
    close();
  }
});

// w:trHeight (CT_Height, §17.4.80) with w:hRule="atLeast" (ST_HeightRule, §17.18.37). Three
// rows take 242pt. The 55.7pt below them hold lines of the fourth row, but not its 106pt.
test('both editors keep covered lines on the page while the next row changes', async () => {
  const lineCounts = [1, 1, 8, 6, 4, 4, 4, 4];
  const rows = [30, 84, 128, 106, 82, 82, 82, 82].map((height, index) => {
    const lines = Array.from({ length: lineCounts[index]! }, (_, line) =>
      paragraph(`R${index}L${line}`, 320)
    );
    return (
      `<w:tr><w:trPr><w:trHeight w:hRule="atLeast" w:val="${height * 20}"/></w:trPr>` +
      `<w:tc>${lines.join('')}</w:tc></w:tr>`
    );
  });
  const { alice, bob, converge, put, close } = await pairEditors(
    'pinned-table-next-row-minimum',
    bodyOf(paragraph('First') + paragraph('Second') + paragraph('Third'), rows.join(''))
  );
  const expected = (first: string, second: string) => [
    [0, first, 0],
    [0, second, 310.35],
    [0, 'Third', 349.55],
    [0, '1 rows', 68.35],
  ];
  try {
    expect((await converge()).slice(0, 4)).toEqual(expected('First', 'Second'));

    // One editor adds a line to the fourth row while the other types in the covered line.
    const at = { paragraphId: cellText(alice, 'R3L2'), offset: 2 };
    alice.surface!.setSelection({ anchor: at, head: at });
    put(bob, 'Second', 6);
    expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    expect((await converge()).slice(0, 4)).toEqual(expected('First', 'Second!'));
    cellText(bob, 'R3');
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect((await converge()).slice(0, 4)).toEqual(expected('First', 'Second!'));
    cellText(bob, 'R3L2');
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect((await converge()).slice(0, 4)).toEqual(expected('First', 'Second!'));

    // One editor deletes text of the fourth row while the other types in it.
    const typed = { paragraphId: cellText(bob, 'R3L0'), offset: 4 };
    alice.surface!.setSelection({ anchor: { ...typed, offset: 0 }, head: typed });
    bob.surface!.setSelection({ anchor: typed, head: typed });
    expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: '?' }).ok).toBe(true);
    expect((await converge()).slice(0, 4)).toEqual(expected('First', 'Second!'));
    cellText(alice, '?');
  } finally {
    close();
  }
});

// w:cantSplit (CT_OnOff, §17.4.6). The 100pt first row fits below the text. The 364pt second row
// does not, but a fresh page holds it. It must not start on top of the moved lines.
test('both editors keep a w:cantSplit row off the moved lines through concurrent edits', async () => {
  const rows = [
    `<w:tr><w:tc>${paragraph('R0L0', 2000)}</w:tc></w:tr>`,
    '<w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc>' +
      Array.from({ length: 26 }, (_, line) => paragraph(`R1L${line}`, 280)).join('') +
      '</w:tc></w:tr>',
  ];
  const { alice, bob, converge, put, close } = await pairEditors(
    'pinned-table-kept-next-row',
    bodyOf(paragraph('First') + paragraph('Second'), rows.join(''))
  );
  const expected = (...added: (string | number)[][]) => [
    [0, 'First', 0],
    [0, 'Second', 168.35],
    ...added,
    [0, '1 rows', 68.35],
    [1, '1 rows', 0],
    [1, 'After', 364],
  ];
  const split = expected([0, '', 207.55]);
  try {
    expect(await converge()).toEqual(expected());

    // One editor splits the moved line while the other types in the kept row.
    put(alice, 'Second', 6);
    const typed = { paragraphId: cellText(bob, 'R1L0'), offset: 4 };
    bob.surface!.setSelection({ anchor: typed, head: typed });
    expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    expect(await converge()).toEqual(split);
    cellText(alice, 'R1L0!');
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(await converge()).toEqual(expected());
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect(await converge()).toEqual(split);

    // One editor deletes text of the kept row while the other types in it.
    const end = { ...typed, offset: 5 };
    alice.surface!.setSelection({ anchor: { ...typed, offset: 0 }, head: end });
    bob.surface!.setSelection({ anchor: end, head: end });
    expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: '?' }).ok).toBe(true);
    expect(await converge()).toEqual(split);
    cellText(alice, '?');
  } finally {
    close();
  }
});

// w:tblpYSpec="bottom" (ST_YAlign, §22.9.2.20) with w:vertAnchor="margin", in mode 15. The room
// below the text holds the 280pt first row and lines of the w:cantSplit (CT_OnOff, §17.4.6)
// second row. The table starts where those lines end at the 415.3pt body bottom.
test('both editors align a breaking table to the bottom margin with lines of a kept row', async () => {
  const rows = [20, 10, 10].map((count, index) => {
    const lines = Array.from({ length: count }, (_, line) => paragraph(`R${index}L${line}`, 280));
    return `<w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc>${lines.join('')}</w:tc></w:tr>`;
  });
  const { alice, bob, converge, put, close } = await pairEditors(
    'pinned-table-bottom-alignment',
    bodyOf(
      paragraph('First'),
      rows.join(''),
      'w:vertAnchor="margin" w:horzAnchor="margin" w:tblpYSpec="bottom"'
    ),
    15
  );
  const tableTop = async () => (await converge()).find(([, label]) => /rows$/.test(`${label}`));
  try {
    // One 39.2pt line leaves 376.1pt: 280pt and six 14pt lines.
    const one = [0, '2 rows', 51.3];
    // Two lines leave 336.9pt: 280pt and four lines.
    const two = [0, '2 rows', 79.3];
    expect(await tableTop()).toEqual(one);

    // One editor splits the text above the table while the other types in the kept row.
    put(alice, 'First', 5);
    const typed = { paragraphId: cellText(bob, 'R1L0'), offset: 4 };
    bob.surface!.setSelection({ anchor: typed, head: typed });
    expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    expect(await tableTop()).toEqual(two);
    cellText(alice, 'R1L0!');
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(await tableTop()).toEqual(one);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect(await tableTop()).toEqual(two);

    // One editor deletes text of the kept row while the other types in it.
    const end = { ...typed, offset: 5 };
    alice.surface!.setSelection({ anchor: { ...typed, offset: 0 }, head: end });
    bob.surface!.setSelection({ anchor: end, head: end });
    expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: '?' }).ok).toBe(true);
    expect(await tableTop()).toEqual(two);
    cellText(alice, '?');
  } finally {
    close();
  }
});
