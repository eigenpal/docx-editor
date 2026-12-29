/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// With balanced widths, a justified line of Korean-language text keeps its full-width marks one em
// wide, also where the document lets marks compress. The character that does not fit starts the
// next line. The markup:
// - `w:balanceSingleByteDoubleByteWidth`: CT_OnOff, ECMA-376 Part 1, 17.15.3.3 and 17.17.4
// - `w:characterSpacingControl`: CT_CharacterSpacing and ST_CharacterSpacing,
//   ECMA-376 Part 1, 17.15.1.18 and 17.18.7
// - `w:jc` `both`: CT_Jc and ST_Jc, ECMA-376 Part 1, 17.3.1.13 and 17.18.44
// - `w:lang` `w:eastAsia`: CT_Language, ECMA-376 Part 1, 17.3.2.20
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { readOoxmlPackage } from '@docx-editor.dev/core/store';
import { NO_THEME_FONTS } from '../../../../core/src/layout/run-style.ts';
import { caretAt } from '../../../../core/src/layout/semantic-interaction.ts';
import { layoutSemanticDocument } from '../../../../core/src/layout/semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../../../../core/src/layout/semantic-records.ts';
import { buildStyleCascadeTable } from '../../../../core/src/layout/style-cascade.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, R, REL, W } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('korean-balanced-punctuation-room', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const TEXT = '山水天地。竹石风';
const EM = 14;
// Seven characters fit. The eighth needs 7 pt more, which is the blank half of the full stop.
const MEASURE = 7.5 * EM;
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

function source(balanced = true): Uint8Array {
  return zipDocument(
    '<w:p><w:pPr><w:overflowPunct w:val="0"/><w:jc w:val="both"/></w:pPr><w:r><w:rPr>' +
      '<w:rFonts w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>' +
      `<w:sz w:val="${EM * 2}"/><w:lang w:eastAsia="ko-KR"/></w:rPr><w:t>${TEXT}</w:t></w:r></w:p>`,
    {
      overrides:
        `<Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${CT}.settings+xml"/>`,
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="styles" Type="${R}/styles" Target="styles.xml"/>` +
        `<Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        // Marks compress only when the run defaults name an East Asian face.
        'word/styles.xml':
          `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
          '<w:rFonts w:eastAsia="Test CJK"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>',
        'word/settings.xml':
          `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="compressPunctuation"/>` +
          `<w:compat>${balanced ? '<w:balanceSingleByteDoubleByteWidth/>' : ''}` +
          '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>' +
          '</w:compat></w:settings>',
      },
    }
  );
}

// Every character is one em wide, and the full stop has a blank right half.
const measurer: TextMeasurer = {
  measure: (text, style) => text.length * (style.fontSizePt + style.characterSpacingPt),
  lineMetrics: () => ({ height: 16, baseline: 12 }),
  hasResolvedFont: () => true,
  inkBounds: (text, { fontSizePt }) =>
    text === '。'
      ? { left: 0.07 * fontSizePt, right: 0.38 * fontSizePt }
      : { left: 0.05 * fontSizePt, right: 0.95 * fontSizePt },
};

/**
 * Lay out an editor's save with fixed ink, because an editor accepts no injected measurer. The
 * real editors own the edits, history, cursors, and save.
 */
function layoutOf(bytes: Uint8Array) {
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  const { parts, mainDocumentPart } = loaded.package;
  return layoutSemanticDocument(parts.get(mainDocumentPart)!, 0, {
    measurer,
    styleCascade: buildStyleCascadeTable(
      parts.get('/word/styles.xml')!.root,
      { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
      parts.get('/word/settings.xml')!.root
    ),
    geometry: {
      width: MEASURE + 20,
      height: 500,
      margin: { top: 10, bottom: 10, left: 10, right: 10 },
    },
  });
}

/** Each line's characters, with their positions from the line start and their widths. */
function placedLines(bytes: Uint8Array) {
  return linesOf(layoutOf(bytes)).map((line) =>
    line.spans.flatMap((span) => {
      const width = span.box.width / span.text.length;
      const start = span.box.x - line.spans[0]!.box.x;
      return [...span.text].map((char, index) => ({ char, x: start + index * width, width }));
    })
  );
}

/** The save breaks into exactly these lines, and every character keeps its em. */
function expectNaturalLines(bytes: Uint8Array, expected: readonly string[]) {
  const lines = placedLines(bytes);
  expect(lines.map((line) => line.map(({ char }) => char).join(''))).toEqual([...expected]);
  for (const line of lines)
    for (const [index, { x, width }] of line.entries()) {
      expect(x).toBeCloseTo(index * EM, 6);
      expect(width).toBeCloseTo(EM, 6);
    }
}

function select(editor: DocxEditorInstance, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

test('without balanced widths, the same line compresses its full stop', () => {
  const lines = placedLines(source(false));
  expect(lines.map((line) => line.map(({ char }) => char).join(''))).toEqual([TEXT]);
  expect(lines[0]!.find(({ char }) => char === '。')!.width).toBeCloseTo(EM / 2, 6);
});

test('Korean marks keep balanced widths through two-editor edits, history, and save', async () => {
  const peers = await harness.pair(source());
  const views = [document.createElement('div'), document.createElement('div')];
  const [alice, bob] = [peers.alice, peers.bob].map((peer, index) => {
    peer.detach();
    const editor = createDocxEditor({
      container: views[index]!,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [DocxEditorInstance, DocxEditorInstance];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  /** Both editors hold the text of these lines, and both saves lay out as these lines. */
  const converged = async (expected: readonly string[]) => {
    flush();
    const saves: Uint8Array[] = [];
    for (const editor of [alice, bob]) {
      expect(editor.surface!.session.bodyText()).toBe(expected.join(''));
      saves.push(new Uint8Array(await editor.save()));
    }
    const [a, b] = saves.map((bytes) => strFromU8(unzipSync(bytes)['word/document.xml']!));
    expect(a!).toBe(b!);
    // The balanced geometry never reaches the document.
    expect(a!).not.toContain('<w:spacing');
    for (const bytes of saves) expectNaturalLines(bytes, expected);
    return saves[1]!;
  };
  /** Alice selects the full stop. Bob sees that range, one em wide in his own save. */
  const remoteMark = (bobSave: Uint8Array, offset: number) => {
    select(alice, offset, offset + 1);
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const { anchor, head } = peers.bob.room.session.remoteSelections()[0]!;
    const paragraphId = bob.surface!.session.paragraphIds()[0]!;
    expect([anchor.nodeId, head.nodeId]).toEqual([paragraphId, paragraphId]);
    expect(bob.surface!.session.bodyText().slice(anchor.offset, head.offset)).toBe('。');
    expect(views[1]!.querySelectorAll('.docx-remote-selection-rect').length).toBeGreaterThan(0);
    const layout = layoutOf(bobSave);
    const line = linesOf(layout)[0]!;
    for (const end of [anchor.offset, head.offset]) {
      const caret = caretAt(layout, { paragraphId: line.range.paragraphId, offset: end });
      expect(caret!.lineId).toBe(line.id);
      expect(caret!.x - line.spans[0]!.box.x).toBeCloseTo(end * EM, 6);
    }
  };

  const original = ['山水天地。竹石', '风'];
  remoteMark(await converged(original), 4);

  // An ordinary edit moves the full stop and one more character.
  select(alice, 0);
  expect(alice.exec({ type: 'insertText', text: '云' }).ok).toBe(true);
  await converged(['云山水天地。竹', '石风']);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converged(original);

  // Alice deletes the character before the full stop while Bob types after it.
  peers.pause();
  select(alice, 3, 4);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, 5);
  expect(bob.exec({ type: 'insertText', text: '末' }).ok).toBe(true);
  flush();
  expect(alice.surface!.session.bodyText()).toBe('山水天。竹石风');
  expect(bob.surface!.session.bodyText()).toBe('山水天地。末竹石风');
  peers.resume();
  const merged = ['山水天。末竹石', '风'];
  remoteMark(await converged(merged), 3);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converged(['山水天地。末竹', '石风']);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  const saved = await converged(merged);

  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: saved,
  });
  editors.push(reopened);
  expect(reopened.surface!.session.bodyText()).toBe(merged.join(''));
  expectNaturalLines(new Uint8Array(await reopened.save()), merged);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  await converged(original);
});
