/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `w:textAlignment="center"` (CT_TextAlignment, ECMA-376 Part 1, 17.3.1.39) centers text on a
// taller inline picture (`wp:inline`, CT_Inline, 20.4.2.8). The move is local layout: both
// editors must derive it from the shared document, and the document must not store it.
import { afterEach, expect, test } from 'bun:test';
import { unzipSync, zipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { serializeOoxmlPart, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { updateSurfaceMeasurement } from '../../../../core/src/editor/surface-measurement.ts';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { createFixedMeasurer } from '../../../../core/src/layout/fixed-measurer.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, R, REL, W } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('picture-text-alignment-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const PICTURE_PT = 60;
/** A square picture, in a run with the properties `rPr`. */
function picture(heightPt: number, rPr = ''): string {
  const size = `cx="${heightPt * 12_700}" cy="${heightPt * 12_700}"`;
  return (
    `<w:r>${rPr}<w:drawing><wp:inline xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent ${size}/><wp:docPr id="1" name="Picture"/>` +
    `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture">` +
    `<pic:pic xmlns:pic="${DML}/picture"><pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
  );
}

// Explicit single spacing (`w:spacing`, CT_Spacing, 17.3.1.33; ST_LineSpacingRule `auto`,
// 17.18.48) keeps extra line spacing out of the exact line heights below.
function documentBytes(
  image = picture(PICTURE_PT),
  rPr = '',
  extra: { overrides: string; relationship: string; extraXml?: Record<string, string> } = {
    overrides: '',
    relationship: '',
  }
): Uint8Array {
  const entries = unzipSync(
    zipDocument(
      '<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:textAlignment w:val="center"/></w:pPr>' +
        `<w:r>${rPr}<w:t>A</w:t></w:r>${image}<w:r>${rPr}<w:t>B</w:t></w:r></w:p>` +
        '<w:p><w:r><w:t>Tail</w:t></w:r></w:p>',
      {
        overrides: `<Default Extension="png" ContentType="image/png"/>${extra.overrides}`,
        documentRels: `<Relationships xmlns="${REL}"><Relationship Id="image" Type="${R}/image" Target="media/image1.png"/>${extra.relationship}</Relationships>`,
        extraXml: extra.extraXml ?? {},
      }
    )
  );
  entries['word/media/image1.png'] = Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='
    ),
    (c) => c.charCodeAt(0)
  );
  return zipSync(entries);
}

/** The first line of the picture's paragraph, without source addresses. */
function lineOf(editor: Editor) {
  const block = editor.surface!.layout().pages[0]!.fragments[0]!;
  if (block.kind !== 'paragraph') throw Error('Missing picture paragraph');
  const line = block.lines[0]!;
  return {
    paragraphId: block.paragraphId,
    text: line.spans.map((span) => span.text).join(''),
    rises: [...new Set(line.spans.map((span) => span.style.baselineShiftPt))],
    height: line.box.height,
    pictures: (line.drawings ?? []).length,
    pictureTops: (line.drawings ?? []).map((drawing) => drawing.y),
  };
}

test('centered text beside a picture converges through typing, history, and deletion', async () => {
  const peers = await harness.pair(documentBytes());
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
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const { paragraphId } = lineOf(alice);
  const select = (editor: Editor, offset: number, head = offset) =>
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: head },
    });
  const converge = (text: string, pictures: number) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    // The document keeps the alignment and never the derived position.
    const xml = serializeOoxmlPart(left.parts.get('/word/document.xml')!);
    expect(xml).toContain('<w:textAlignment w:val="center"/>');
    expect(xml).not.toContain('w:position');

    const line = lineOf(alice);
    expect(lineOf(bob)).toEqual(line);
    expect(line.text).toBe(text);
    expect(line.pictures).toBe(pictures);
    expect(line.rises).toHaveLength(1);
    if (pictures > 0) {
      expect(line.height).toBeCloseTo(PICTURE_PT, 5);
      expect(line.rises[0]).toBeGreaterThan(0);
    } else {
      expect(line.height).toBeLessThan(PICTURE_PT);
      expect(line.rises[0]).toBe(0);
    }
    for (const offset of [0, 1])
      expect(caretAt(bob.surface!.layout(), { paragraphId, offset })).toEqual(
        caretAt(alice.surface!.layout(), { paragraphId, offset })
      );

    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: writeOoxmlPackage(left),
    });
    try {
      expect({ ...lineOf(reopened), paragraphId }).toEqual(line);
    } finally {
      reopened.destroy();
    }
  };
  converge('AB', 1);

  select(alice, 3);
  alice.surface!.type('C');
  converge('ABC', 1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge('AB', 1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge('ABC', 1);

  // One participant deletes the picture while the other types beside it.
  peers.pause();
  select(alice, 1, 2);
  alice.surface!.deleteBackward();
  select(bob, 4);
  bob.surface!.type('Z');
  flush();
  peers.resume();
  converge('ABCZ', 0);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge('ABCZ', 1);
});

// In compatibility mode 15 (`w:compatSetting`, CT_CompatSetting, 17.15.3.4), the font of the run
// that holds the picture (`w:sz`, CT_HpsMeasure, 17.3.2.38) also sets the height of the line.
test('both editors keep the font height of a short picture run through concurrent edits', async () => {
  const size = (points: number) => `<w:rPr><w:sz w:val="${points * 2}"/></w:rPr>`;
  // 8pt text beside a 9pt picture in a 12pt run.
  const peers = await harness.pair(
    documentBytes(picture(9, size(12)), size(8), {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      relationship: `<Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/>`,
      extraXml: {
        'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="15"/></w:compat></w:settings>`,
      },
    })
  );
  // A font box as high as its size, with its baseline at 0.8 of that height.
  const measurer = createFixedMeasurer(6, 11);
  const open = (options: Partial<Parameters<typeof createDocxEditor>[0]>) => {
    const editor = createDocxEditor({
      fonts: [],
      container: document.createElement('div'),
      ...options,
    } as Parameters<typeof createDocxEditor>[0]);
    editors.push(editor);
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
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const { paragraphId } = lineOf(alice);
  const select = (editor: Editor, offset: number, head = offset) =>
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: head },
    });
  const converge = async (text: string, pictures: number) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    // The document never stores the derived position.
    expect(serializeOoxmlPart(left.parts.get('/word/document.xml')!)).not.toContain('w:position');

    const line = lineOf(alice);
    expect(lineOf(bob)).toEqual(line);
    expect(line.text).toBe(text);
    expect(line.pictures).toBe(pictures);
    expect(line.rises).toHaveLength(1);
    // The picture ends the 12pt line. The text has a 6.4pt ascent and a 1.6pt descent, so its
    // middle is 2.4pt above its baseline, and the middle of the picture is 4.5pt up.
    expect(line.height).toBeCloseTo(pictures > 0 ? 12 : 8, 5);
    expect(line.rises[0]).toBeCloseTo(pictures > 0 ? 2.1 : 0, 5);
    if (pictures > 0) expect(line.pictureTops[0]).toBeCloseTo(3, 5);
    for (const offset of [0, 1])
      expect(caretAt(bob.surface!.layout(), { paragraphId, offset })).toEqual(
        caretAt(alice.surface!.layout(), { paragraphId, offset })
      );

    const reopened = open({ document: await alice.save() });
    expect({ ...lineOf(reopened), paragraphId }).toEqual(line);
  };
  await converge('AB', 1);

  select(alice, 3);
  alice.surface!.type('C');
  await converge('ABC', 1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge('AB', 1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge('ABC', 1);

  // One participant deletes the picture while the other types beside it.
  peers.pause();
  select(alice, 1, 2);
  alice.surface!.deleteBackward();
  select(bob, 4);
  bob.surface!.type('Z');
  flush();
  peers.resume();
  await converge('ABCZ', 0);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge('ABCZ', 1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge('ABCZ', 0);
});
