/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, type BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { paragraphTextOf, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
type MountedEditor = ReturnType<typeof createDocxEditor>;
const harness = createPeerHarness('layout-continuation', { offlineEditing: true });
const editors: MountedEditor[] = [];
afterEach(() => {
  for (const e of editors) e.destroy();
  editors.length = 0;
  harness.cleanup();
});
const p = (text: string, h = 14, extra = '', before = 0) =>
  `<w:p><w:pPr><w:spacing w:before="${before * 20}" w:after="0" w:line="${h * 20}" w:lineRule="exact"/>${extra}</w:pPr>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
const sect = (c = 1) =>
  `<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="6000" w:h="4000"/><w:pgMar w:top="200" w:bottom="200" w:left="200" w:right="200"/><w:cols w:num="${c}" w:space="200"/></w:sectPr>`;
function cachedPictureDocument() {
  const field = (result: string) =>
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText> INCLUDEPICTURE "https://example.invalid/image.png" </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    result +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const picture =
    '<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:shape type="#_x0000_t75" style="width:48pt;height:36pt"><v:imagedata r:id="image" r:href="externalSource"/></v:shape></w:pict></w:r>';
  const bytes = zipDocument(
    '<w:p>' + field(field(picture)) + '<w:r><w:t>TARGET</w:t></w:r></w:p>' + sect(),
    {
      overrides: '<Default Extension="png" ContentType="image/png"/>',
      documentRels:
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="image" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image.png"/><Relationship Id="externalSource" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.invalid/image.png" TargetMode="External"/></Relationships>',
    }
  );
  return zipSync({
    ...unzipSync(bytes),
    'word/media/image.png': Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
      ),
      (c) => c.charCodeAt(0)
    ),
  });
}
/**
 * One square-wrapped picture (CT_WrapSquare, ECMA-376 Part 1 §20.4.2.17) and then a page break
 * (CT_Br, §17.3.3.1), with 80pt left on the page. The 20pt line and the 40pt picture fit there,
 * but not with the 50pt space after (CT_Spacing, §17.3.1.33).
 */
function pictureBreakDocument() {
  const picture =
    '<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>1016000</wp:posOffset></wp:positionV><wp:extent cx="508000" cy="508000"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Picture"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="508000" cy="508000"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
  const bytes = zipDocument(
    p('LEAD', 100) +
      p('', 20)
        .replace('w:after="0"', 'w:after="1000"')
        .replace('</w:p>', picture + '<w:r><w:br w:type="page"/></w:r></w:p>') +
      p('TARGET') +
      sect(),
    {
      overrides:
        '<Default Extension="png" ContentType="image/png"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels:
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="image" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image.png"/><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
      extraXml: {
        'word/settings.xml':
          '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
      },
    }
  );
  return zipSync({
    ...unzipSync(bytes),
    'word/media/image.png': unzipSync(cachedPictureDocument())['word/media/image.png']!,
  });
}
const fixtures = [
  { name: 'cached field picture', bytes: cachedPictureDocument() },
  { name: 'floating picture and then a page break', bytes: pictureBreakDocument() },
  {
    name: 'footer frame',
    bytes: zipDocument(
      p('TARGET') +
        '<w:sectPr><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="14000" w:h="16840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:footer="720"/></w:sectPr>',
      {
        overrides:
          '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>',
        documentRels:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="footer" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>',
        extraXml: {
          'word/footer1.xml':
            '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:framePr w:w="3000" w:h="155" w:hRule="exact" w:wrap="around" w:vAnchor="text" w:hAnchor="page" w:x="6000" w:y="-40"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p></w:ftr>',
        },
      }
    ),
  },
  {
    name: 'column continuation',
    bytes: zipDocument(
      Array.from({ length: 14 }, (_, i) => p('B' + i, 30)).join('') +
        p('', 1, sect(2)) +
        p('TARGET', 70) +
        sect()
    ),
  },
  {
    // Lines of 195, 195, 184, and 195 twips in balanced columns (w:cols, CT_Columns, ECMA-376
    // Part 1 §17.6.4) before a continuous section (w:type, CT_SectType, §17.6.22).
    name: 'column balance in line steps',
    bytes: zipDocument(
      p('S0', 9.75) +
        p('S1', 9.75) +
        p('S2', 9.2) +
        p('S3', 9.75) +
        p('', 1, sect(2)) +
        p('TARGET') +
        sect()
    ),
  },
  {
    name: 'unbalanced column continuation',
    bytes: zipDocument(
      Array.from({ length: 18 }, (_, i) => p('B' + i, 30)).join('') +
        p('', 1, sect(2)) +
        p('TARGET', 70) +
        sect(),
      {
        overrides:
          '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
        documentRels:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
        extraXml: {
          'word/settings.xml':
            '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:noColumnBalance/></w:compat></w:settings>',
        },
      }
    ),
  },
  {
    name: 'lines without font leading',
    bytes: zipDocument(
      p('LEAD') +
        p('TARGET').replace(/<w:spacing[^>]*>/, '<w:spacing w:before="0" w:after="0"/>') +
        sect(),
      {
        overrides:
          '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
        documentRels:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
        extraXml: {
          'word/settings.xml':
            '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:noLeading/></w:compat></w:settings>',
        },
      }
    ),
  },
  {
    name: 'page top without its minimum line height',
    bytes: zipDocument(
      p('TARGET', 40)
        .replace('"exact"', '"atLeast"')
        .replace('</w:t>', '</w:t><w:br/><w:t>SECOND</w:t>') + sect(),
      {
        overrides:
          '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
        documentRels:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
        extraXml: {
          'word/settings.xml':
            '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:suppressSpacingAtTopOfPage/></w:compat></w:settings>',
        },
      }
    ),
  },
  {
    // `w:line="0"` with `atLeast` (CT_Spacing, ECMA-376 Part 1 §17.3.1.33) stays off the grid
    // (CT_DocGrid, §17.6.5) in body text and, with adjustLineHeightInTable, in cells.
    name: 'zero minimum line height on a line grid',
    bytes: zipDocument(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
        p('CELL', 0).replace('"exact"', '"atLeast"') +
        '</w:tc></w:tr></w:tbl>' +
        p('GRID', 12).replace('"exact"', '"auto"') +
        p('TARGET', 0).replace('"exact"', '"atLeast"') +
        sect().replace('</w:sectPr>', '<w:docGrid w:type="lines" w:linePitch="800"/></w:sectPr>'),
      {
        overrides:
          '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
        documentRels:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
        extraXml: {
          'word/settings.xml':
            '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:adjustLineHeightInTable/></w:compat></w:settings>',
        },
      }
    ),
  },
  {
    // The paragraph mark (CT_ParaRPr, ECMA-376 Part 1 §17.3.1.29) sizes the line of a lone page
    // break (CT_Br, §17.3.3.1), so the line needs more than the 20pt left on the page.
    name: 'page break with a larger paragraph mark',
    bytes: zipDocument(
      p('LEAD', 160) +
        '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:rPr><w:sz w:val="56"/></w:rPr></w:pPr><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:br w:type="page"/></w:r></w:p>' +
        p('TARGET') +
        sect()
    ),
  },
  {
    name: 'column spacing',
    bytes: zipDocument(
      p('PREFIX', 50, sect()) + p('LEFT', 110) + p('TARGET', 20, '', 13) + sect(2)
    ),
  },
  {
    name: 'column widow retreat',
    bytes: zipDocument(
      p('PREFIX', 50, sect()) +
        p('LEFT', 110) +
        p('TARGET', 20, '<w:widowControl/>').replace('</w:t>', '</w:t><w:br/><w:t>SECOND</w:t>') +
        sect(2)
    ),
  },
  {
    name: 'empty run beside table',
    bytes: zipDocument(
      p('LEAD') +
        '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="86"/><w:tblW w:w="9360" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="2000" w:hRule="exact"/></w:trPr><w:tc>' +
        p('Cell') +
        '</w:tc></w:tr></w:tbl>' +
        p('').replace('</w:p>', '<w:r/></w:p>') +
        p('TARGET')
    ),
  },
];
function geometry(editor: MountedEditor) {
  const walk = (block: BlockFragmentRecord): unknown => {
    if (block.kind === 'paragraph')
      return {
        kind: block.kind,
        box: block.box,
        clip: block.clipToBox,
        lines: block.lines.map((line) => ({
          box: line.box,
          baseline: line.baseline,
          text: line.spans.map((span) => span.text).join(''),
          drawings: line.drawings?.map((drawing) => ({
            x: drawing.x,
            y: drawing.y,
            width: drawing.width,
            height: drawing.height,
            start: drawing.start,
            resource: drawing.resource.kind,
          })),
        })),
      };
    return {
      kind: block.kind,
      box: block.box,
      rows: block.rows.map((row) => ({
        box: row.box,
        cells: row.cells.map((cell) => ({ box: cell.box, blocks: cell.blocks.map(walk) })),
      })),
    };
  };
  return editor.surface!.layout().pages.map((page) => ({
    box: page.contentBox,
    fragments: page.fragments.map(walk),
    footer: page.footer && { box: page.footer.box, fragments: page.footer.fragments.map(walk) },
  }));
}
test.each(fixtures)(
  '$name synchronizes edits, history, caret, reconnect, and save/reopen',
  async ({ name, bytes }) => {
    const peers = await harness.pair(bytes);
    const mounted = [peers.alice, peers.bob].map((peer) => {
      peer.detach();
      const e = createDocxEditor({
        container: document.createElement('div'),
        document: peer.room.document,
        modules: [collaborationModule({ session: peer.room.session })],
      });
      editors.push(e);
      return e;
    });
    const a = mounted[0]!,
      b = mounted[1]!;
    const sync = () => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
    };
    const check = () => {
      sync();
      expect(packageFingerprint(a.surface!.session.currentPackage())).toBe(
        packageFingerprint(b.surface!.session.currentPackage())
      );
      expect(geometry(a)).toEqual(geometry(b));
      if (name === 'lines without font leading')
        for (const e of [a, b])
          for (const block of e.surface!.layout().pages[0]!.fragments)
            if (block.kind === 'paragraph')
              for (const line of block.lines)
                for (const span of line.spans) expect(span.style.noLeading).toBe(true);
      if (name === 'zero minimum line height on a line grid')
        for (const e of [a, b]) {
          const [table, grid, target] = e.surface!.layout().pages[0]!.fragments;
          const cell = table?.kind === 'table' ? table.rows[0]!.cells[0]!.blocks[0] : undefined;
          if (cell?.kind !== 'paragraph' || grid?.kind !== 'paragraph')
            throw new Error('Missing cell or grid paragraph');
          if (target?.kind !== 'paragraph') throw new Error('Missing target paragraph');
          expect(cell.lines[0]!.box.height).toBeLessThan(40);
          expect(grid.lines[0]!.box.height).toBe(40);
          expect(target.lines[0]!.box.height).toBeLessThan(40);
        }
      if (name === 'page top without its minimum line height')
        for (const e of [a, b]) {
          const [block] = e.surface!.layout().pages[0]!.fragments;
          if (block?.kind !== 'paragraph') throw new Error('Missing first paragraph');
          const [first, second] = block.lines;
          expect(first!.box.height).toBeLessThan(20);
          expect(second!.box.y - first!.box.y).toBeCloseTo(first!.box.height, 6);
          expect(second!.box.height).toBe(40);
        }
    };
    const select = (e: MountedEditor, offset = 0) => {
      const ids = e.surface!.session.paragraphIds();
      const id = ids.at(name === 'empty run beside table' ? -2 : -1)!;
      e.surface!.setSelection({
        anchor: { paragraphId: id, offset },
        head: { paragraphId: id, offset },
      });
      return id;
    };
    check();
    const pictureCount = (e: MountedEditor) =>
      e
        .surface!.layout()
        .pages.reduce(
          (n, page) =>
            n +
            page.fragments.reduce(
              (m, f) =>
                m +
                (f.kind === 'paragraph'
                  ? f.lines.reduce((k, l) => k + (l.drawings?.length ?? 0), 0)
                  : 0),
              0
            ),
          0
        );
    if (name === 'cached field picture') expect(pictureCount(a)).toBe(1);
    if (name === 'footer frame') {
      const page = a.surface!.layout().pages[0]!;
      const frame = page.footer!.fragments[0]!;
      expect(frame.kind).toBe('paragraph');
      if (frame.kind === 'paragraph') expect(frame.clipToBox).toBe(true);
      expect(frame.box.x + page.contentBox.x).toBeCloseTo(300, 6);
    }
    if (name === 'empty run beside table') {
      const paragraphs = a
        .surface!.layout()
        .pages[0]!.fragments.filter((block) => block.kind === 'paragraph');
      const table = a
        .surface!.layout()
        .pages[0]!.fragments.find((block) => block.kind === 'table')!;
      expect(paragraphs[1]!.box.y).toBeCloseTo(table.box.y + table.box.height, 6);
      expect(paragraphs[2]!.box.y).toBeCloseTo(paragraphs[1]!.box.y + paragraphs[1]!.box.height, 6);
    }
    if (name === 'column spacing' || name === 'column widow retreat') {
      const blocks = a.surface!.layout().pages[0]!.fragments;
      const target = blocks.find(
        (block) =>
          block.kind === 'paragraph' &&
          block.lines.some((line) => line.spans.some((span) => span.text === 'TARGET'))
      );
      expect(target?.kind).toBe('paragraph');
      if (target?.kind === 'paragraph') {
        expect(target.spacing.before).toBe(name === 'column spacing' ? 13 : 0);
        expect(target.lines[0]!.box.y).toBeCloseTo(name === 'column spacing' ? 63 : 50, 6);
        expect(target.box.x).toBeGreaterThan(0);
      }
    }
    if (name === 'column continuation') {
      const pages = a.surface!.layout().pages;
      expect(pages).toHaveLength(2);
      const blocks = pages.at(-1)!.fragments;
      const target = blocks.find(
        (block) =>
          block.kind === 'paragraph' &&
          block.lines.some((line) => line.spans.some((span) => span.text === 'TARGET'))
      )!;
      expect(target).toBeDefined();
      for (const block of blocks) {
        if (block.kind === 'paragraph' && !block.outOfFlow && block !== target)
          expect(block.box.y + block.box.height).toBeLessThanOrEqual(target.box.y + 1e-6);
      }
    }
    if (name === 'unbalanced column continuation') {
      const pages = a.surface!.layout().pages;
      expect(pages).toHaveLength(3);
      const preceding = pages[1]!.fragments.filter((block) => block.kind === 'paragraph');
      expect(preceding.some((block) => block.box.y + block.box.height === 180)).toBe(true);
      const target = pages[2]!.fragments.find(
        (block) =>
          block.kind === 'paragraph' &&
          block.lines.some((line) => line.spans.some((span) => span.text === 'TARGET'))
      );
      expect(target?.box.y).toBe(0);
    }
    /** Every editor puts `left` and `right` in the two columns, and the last section at `top`. */
    const expectColumns = (left: string[], right: string[], top: number) => {
      for (const e of [a, b]) {
        const blocks = e
          .surface!.layout()
          .pages[0]!.fragments.filter((block) => block.kind === 'paragraph' && !block.outOfFlow);
        const target = blocks.pop()!;
        const texts = (second: boolean) =>
          blocks.flatMap((block) =>
            block.kind === 'paragraph' && block.box.x > 0 === second
              ? [block.lines.flatMap((line) => line.spans.map((span) => span.text)).join('')]
              : []
          );
        expect([texts(false), texts(true)]).toEqual([left, right]);
        expect(target.box.y).toBeCloseTo(top, 6);
      }
    };
    const steps = name === 'column balance in line steps';
    if (steps) expectColumns(['S0', 'S1', 'S2'], ['S3'], 28.7);
    const aid = select(a),
      bid = select(b);
    peers.pause();
    a.surface!.type('Alice');
    b.surface!.type('Bob');
    sync();
    peers.resume();
    check();
    expect(a.findMatches('Alice')).toHaveLength(1);
    expect(a.findMatches('Bob')).toHaveLength(1);
    expect(a.exec({ type: 'undo' }).ok).toBe(true);
    check();
    expect(a.exec({ type: 'redo' }).ok).toBe(true);
    check();
    select(a, 1);
    select(b, 0);
    peers.pause();
    a.surface!.deleteBackward();
    b.surface!.type('Concurrent');
    sync();
    peers.resume();
    check();
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'layout-test'
    );
    const remote = peers.bob.room.session.remoteSelections()[0];
    expect(remote).toBeDefined();
    const ac = caretAt(a.surface!.layout(), { paragraphId: aid, offset: remote!.head.offset });
    const bc = caretAt(b.surface!.layout(), { paragraphId: bid, offset: remote!.head.offset });
    expect(ac).not.toBeNull();
    expect(bc).toEqual(ac);
    const late = await harness.join(peers.alice, 'late');
    expect(saveReopenDigest(late.store.currentPackage())).toEqual(
      saveReopenDigest(a.surface!.session.currentPackage())
    );
    const pictureBreak = name === 'floating picture and then a page break';
    if (pictureBreak)
      for (const e of [a, b])
        expect(e.surface!.layout().pages.map((page) => page.anchoredDrawings?.length ?? 0)).toEqual(
          [0, 1, 0]
        );
    if (pictureBreak || name === 'page break with a larger paragraph mark') {
      // The break follows the picture, which takes one position.
      const at = pictureBreak ? 1 : 0;
      const pages = () => [a, b].map((e) => e.surface!.layout().pages.length);
      expect(pages()).toEqual([3, 3]);
      const selectBreak = (e: MountedEditor, from: number, to: number) => {
        const paragraphId = e.surface!.session.paragraphIds()[1]!;
        e.surface!.setSelection({
          anchor: { paragraphId, offset: from },
          head: { paragraphId, offset: to },
        });
      };
      // One participant deletes the break while the other types beside it.
      peers.pause();
      selectBreak(a, at, at + 1);
      expect(a.exec({ type: 'deleteText' }).ok).toBe(true);
      selectBreak(b, at + 1, at + 1);
      b.surface!.type('Beside');
      sync();
      peers.resume();
      check();
      expect(a.findMatches('Beside')).toHaveLength(1);
      // The typed line fits below LEAD, and TARGET follows it on the second page.
      expect(pages()).toEqual([2, 2]);
      expect(b.exec({ type: 'undo' }).ok).toBe(true);
      check();
      expect(a.exec({ type: 'undo' }).ok).toBe(true);
      check();
      expect(pages()).toEqual([3, 3]);
    }
    if (steps) {
      const selectText = (e: MountedEditor, at: number, from: number, to: number) => {
        const paragraphId = e.surface!.session.paragraphIds()[at]!;
        e.surface!.setSelection({
          anchor: { paragraphId, offset: from },
          head: { paragraphId, offset: to },
        });
      };
      // One participant adds a line to the first column while the other deletes in the second.
      peers.pause();
      selectText(a, 0, 2, 2);
      a.surface!.splitParagraph();
      selectText(b, 3, 1, 2);
      expect(b.exec({ type: 'deleteText' }).ok).toBe(true);
      sync();
      peers.resume();
      check();
      expectColumns(['S0', '', 'S1'], ['S2', 'S'], 29.25);
      expect(b.exec({ type: 'undo' }).ok).toBe(true);
      check();
      expect(a.exec({ type: 'undo' }).ok).toBe(true);
      check();
      expectColumns(['S0', 'S1', 'S2'], ['S3'], 28.7);
      expect(a.exec({ type: 'redo' }).ok).toBe(true);
      check();
      expectColumns(['S0', '', 'S1'], ['S2', 'S3'], 29.25);
    }
    if (name === 'cached field picture') {
      const part = a.surface!.session.currentPackage().parts.get('/word/document.xml')!;
      const text = paragraphTextOf(part, aid);
      if (text === null) throw new Error('Missing picture paragraph');
      const offset = text.indexOf('\uFFFC');
      expect(offset).toBeGreaterThanOrEqual(0);
      peers.pause();
      select(a, offset + 1);
      a.surface!.deleteBackward();
      select(b, offset + 1);
      b.surface!.type('After');
      sync();
      peers.resume();
      check();
      expect(pictureCount(a)).toBe(0);
      expect(a.exec({ type: 'undo' }).ok).toBe(true);
      check();
      expect(pictureCount(a)).toBe(1);
    }
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: writeOoxmlPackage(a.surface!.session.currentPackage()),
    });
    editors.push(cold);
    // A fresh load decodes its pictures, and an editor that already resolved a picture shows
    // that result at once. Compare after both settle, so the check is of geometry, not timing.
    const pending = (e: MountedEditor) =>
      JSON.stringify(geometry(e)).includes('"resource":"pending"');
    for (let turn = 0; turn < 50 && (pending(cold) || pending(a)); turn++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(geometry(cold)).toEqual(geometry(a));
  }
);
