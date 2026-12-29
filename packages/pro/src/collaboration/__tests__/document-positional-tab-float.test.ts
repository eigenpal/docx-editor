/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text at a right positional tab (`w:ptab`, CT_PTab, ECMA-376 Part 1, 17.3.3.23) ends beside a
// floating picture (`wp:wrapSquare`, CT_WrapSquare, 20.4.2.17) at the same place for every
// participant, and follows the picture when one of them moves or deletes it.
import { unzipSync, zipSync } from 'fflate';
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { linesOf } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('positional-tab-float-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const EMU = 12_700;
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';

/** A Letter page with 72 pt margins and a picture `pictureX` pt from the left edge of the page. */
function tabDocument(pictureX = 470, text = '12'): Uint8Array {
  const [cx, cy] = [65.5 * EMU, 72 * EMU];
  const picture =
    `<w:r><w:drawing><wp:anchor xmlns:wp="${DML}/wordprocessingDrawing" distT="0" distB="0" distL="${9 * EMU}" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${pictureX * EMU}</wp:posOffset></wp:positionH>` +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Picture"/>` +
    `<a:graphic xmlns:a="${DML}/main"><a:graphicData uri="${DML}/picture"><pic:pic xmlns:pic="${DML}/picture">` +
    '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
    `<pic:blipFill><a:blip xmlns:r="${REL}" r:embed="rImage"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
  const entries = unzipSync(
    zipDocument(
      `<w:p>${picture}<w:r><w:t>Anchor</w:t></w:r></w:p>` +
        '<w:p><w:r><w:t>Name</w:t></w:r>' +
        '<w:r><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/></w:r>' +
        `<w:r><w:t>${text}</w:t></w:r></w:p>` +
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
        'w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>',
      {
        overrides: '<Default Extension="png" ContentType="image/png"/>',
        documentRels:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rImage" Type="${REL}/image" Target="media/image1.png"/></Relationships>`,
      }
    )
  );
  entries['word/media/image1.png'] = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
  return zipSync(entries);
}

function open(document_: Uint8Array, modules: Parameters<typeof createDocxEditor>[0]['modules']) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: document_,
    modules,
  });
  editors.push(editor);
  return editor;
}

/** The text of each line, and where the line with the tab ends from the left edge of the page. */
function tabLine(editor: Editor) {
  const layout = editor.surface!.layout();
  const page = layout.pages[0]!;
  const lines = linesOf(layout);
  const spans = lines.find((line) => line.spans.some((span) => span.text === '\t'))!.spans;
  return {
    texts: lines.map((line) => line.spans.map((span) => span.text).join('')),
    end:
      page.contentBox.x -
      page.box.x +
      Math.max(...spans.map((span) => span.box.x + span.box.width)),
  };
}

/**
 * The width of the tab, and the text after it on each side of the picture at `pictureX`: where
 * the first part ends and the second part starts, from the left edge of the page.
 */
function partsAroundPicture(editor: Editor, pictureX: number) {
  const layout = editor.surface!.layout();
  const page = layout.pages[0]!;
  const left = page.contentBox.x - page.box.x;
  const { spans } = linesOf(layout).find((line) => line.spans.some((span) => span.text === '\t'))!;
  const at = spans.findIndex((span) => span.text === '\t');
  const shown = spans.slice(at + 1).filter((span) => span.text.trim());
  const before = shown.filter((span) => left + span.box.x < pictureX);
  const after = shown.filter((span) => left + span.box.x >= pictureX);
  return {
    tabWidth: spans[at]!.box.width,
    firstText: before.map((span) => span.text).join(''),
    firstEnd: left + Math.max(...before.map((span) => span.box.x + span.box.width)),
    secondStart: left + Math.min(...after.map((span) => span.box.x)),
  };
}

async function pair(document_ = tabDocument()) {
  const peers = await harness.pair(document_);
  const mount = (peer: typeof peers.alice) => {
    peer.detach();
    return open(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  };
  const alice = mount(peers.alice);
  const bob = mount(peers.bob);
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both peers hold the same document. Returns their editors and one with the saved file. */
  function settled(): readonly Editor[] {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    return [alice, bob, open(alice.surface!.session.save(), [])];
  }
  /** Both peers, and the saved file, show `text` on one line that ends at `end`. */
  function converged(text: string, end: number) {
    for (const editor of settled()) {
      const line = tabLine(editor);
      expect(line.texts).toEqual(['Anchor', text]);
      expect(line.end).toBeCloseTo(end, 2);
    }
  }
  /** Both peers, and the saved file, show `text` on one line on both sides of the picture. */
  function convergedAround(text: string, pictureX: number) {
    const parts = settled().map((editor) => {
      expect(tabLine(editor).texts).toEqual(['Anchor', text]);
      return partsAroundPicture(editor, pictureX);
    });
    for (const part of parts) {
      expect(part).toEqual(parts[0]!);
      expect(part.tabWidth).toBeGreaterThan(0);
      expect(part.firstText.startsWith('Edges')).toBe(true);
      // The wrap distance is 9 pt on the left, and the picture is 65.5 pt wide.
      expect(part.firstEnd).toBeCloseTo(pictureX - 9, 2);
      expect(part.secondStart).toBeCloseTo(pictureX + 65.5, 2);
    }
  }
  const resume = () => {
    flush();
    peers.resume();
  };
  return { alice, bob, converged, convergedAround, pause: peers.pause, resume };
}

function selectPicture(editor: Editor) {
  const record = editor.surface!.layout().pages[0]!.anchoredDrawings![0]!;
  expect(editor.surface!.selectDrawing(record.drawingNodeId, record.anchorParagraphId)).toBe(true);
}

/** Type after `last`, the text at the end of the paragraph with the tab. */
function typeAfterNumber(editor: Editor, text: string, last = '12') {
  const point = {
    paragraphId: editor.surface!.session.paragraphIds()[1]!,
    offset: `Name${last}`.length,
  };
  editor.surface!.setSelection({ anchor: point, head: point });
  expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
}

test('a picture move and concurrent typing keep the text at the picture', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  converged('Name\t12', 461);
  pause();
  selectPicture(alice);
  expect(alice.exec({ type: 'setImagePosition', horizontalEmu: 450 * EMU }).ok).toBe(true);
  typeAfterNumber(bob, ' of 40');
  resume();
  converged('Name\t12 of 40', 441);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged('Name\t12 of 40', 461);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged('Name\t12 of 40', 441);
});

test('text on both sides of a picture follows a move during typing', async () => {
  const text = 'Edges of the square and the frame around it';
  const { alice, bob, convergedAround, pause, resume } = await pair(tabDocument(257, text));
  convergedAround(`Name\t${text}`, 257);
  pause();
  selectPicture(alice);
  expect(alice.exec({ type: 'setImagePosition', horizontalEmu: 277 * EMU }).ok).toBe(true);
  typeAfterNumber(bob, ' too', text);
  resume();
  convergedAround(`Name\t${text} too`, 277);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  convergedAround(`Name\t${text} too`, 257);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  convergedAround(`Name\t${text} too`, 277);
});

test('a picture delete during typing returns the text to the margin', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  pause();
  selectPicture(alice);
  expect(alice.exec({ type: 'deleteImage' }).ok).toBe(true);
  typeAfterNumber(bob, ' of 40');
  resume();
  converged('Name\t12 of 40', 540);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged('Name\t12 of 40', 461);
});
