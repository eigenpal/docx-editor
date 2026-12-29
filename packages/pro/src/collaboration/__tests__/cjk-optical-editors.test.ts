/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { readOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { layoutSemanticDocument } from '../../../../core/src/layout/semantic-layout.ts';
import { buildStyleCascadeTable } from '../../../../core/src/layout/style-cascade.ts';
import { NO_THEME_FONTS } from '../../../../core/src/layout/run-style.ts';
import { linesOf, type TextMeasurer } from '../../../../core/src/layout/semantic-records.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, REL, R, type Peer } from './document-peer-support.ts';

const measurer: TextMeasurer = {
  measure(value, style) {
    const natural =
      [...value].reduce((sum, char) => sum + (/[A-Za-z0-9]/u.test(char) ? 7 : 12), 0) -
      (value.match(/AV/gu)?.length ?? 0) * 4;
    return (natural * style.horizontalScalePercent) / 100 + value.length * style.characterSpacingPt;
  },
  lineMetrics: () => ({ height: 16, baseline: 12 }),
  hasResolvedFont: () => true,
  inkBounds: (char) =>
    char === '（'
      ? { left: 8, right: 10 }
      : char === '）'
        ? { left: 2, right: 4 }
        : { left: 0.6, right: 11.4 },
  textOutline: () => ({ path: null, ink: { left: 0.4, right: 9.7, top: -10, bottom: 2 } }),
};
async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The two editor sessions did not converge');
}

// Reproject each actual editor save through the deterministic measurement port.
// The real editors below still own commands, collaboration, history, cursors, and save.
function projection(pkg: OoxmlPackage, available = 52, port = measurer) {
  const main = pkg.parts.get(pkg.mainDocumentPart)!;
  const cascade = buildStyleCascadeTable(
    pkg.parts.get('/word/styles.xml')!.root,
    { ...NO_THEME_FONTS, eastAsianFontTableFaces: ['test cjk'] },
    pkg.parts.get('/word/settings.xml')!.root
  );
  return linesOf(
    layoutSemanticDocument(main, 0, {
      measurer: port,
      styleCascade: cascade,
      geometry: {
        width: available + 20,
        height: 500,
        margin: { top: 10, bottom: 10, left: 10, right: 10 },
      },
    })
  ).map((line) => ({
    text: line.spans.map((span) => span.text).join(''),
    spans: line.spans.map((span) => ({
      text: span.text,
      start: span.range.start,
      end: span.range.end,
      box: span.box,
      style: span.style,
    })),
  }));
}

// Compatibility mode 15 (`w:compatSetting` `compatibilityMode`) fits only justified lines. No
// declared mode is a legacy mode: a left-aligned line fits like a justified one.
// A line with authored tracking (`w:rPr/w:spacing`, ECMA-376 Part 1 §17.3.2.35) fits beside digits;
// a typed Latin letter stops that fit, and its undo restores it.
const FITTED_LINES: Record<string, string> = {
  '甲）AV（乙末': '甲）AV（乙',
  '1甲）乙丙末': '1甲）乙丙',
};
test.each([
  ['甲）AV（乙末', 'both', 15, 0],
  ['甲）AV（乙≥丙末', 'both', 15, 0],
  ['甲）AV（乙末', 'both', null, 0],
  ['甲）AV（乙末', 'left', null, 0],
  ['1甲）乙丙末', 'both', 15, 4],
  ['1甲）乙丙末', 'left', null, 4],
] as const)(
  'mixed optical geometry follows two-editor edits and cold save: %s (%s, mode %p, tracking %p)',
  async (text, jc, mode, tracking) => {
    const fittedLine = FITTED_LINES[text];
    const harness = createPeerHarness('local-cjk-optical');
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
      const pair = await harness.pair(
        zipDocument(
          `<w:p><w:pPr><w:jc w:val="${jc}"/><w:overflowPunct w:val="0"/><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/>${tracking ? `<w:spacing w:val="${tracking}"/>` : ''}<w:kern w:val="2"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`,
          {
            documentRels: `<Relationships xmlns="${REL}"><Relationship Id="styles" Type="${R}/styles" Target="styles.xml"/><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
            extraXml: {
              'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
              'word/settings.xml': `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="compressPunctuation"/>${mode === null ? '' : `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat>`}</w:settings>`,
            },
          }
        )
      );
      const left = mount(pair.alice),
        right = mount(pair.bob);
      await until(() => views.every((view) => !!view.editor.surface));
      const sessions = views.map((view) => view.editor.surface!.session);
      const id = harness.paragraphIdAt(pair.alice, 0);
      const select = (editor: DocxEditorInstance, start: number, end = start) =>
        editor.exec({
          type: 'setSelection',
          range: {
            anchor: { paragraphId: id, offset: start },
            head: { paragraphId: id, offset: end },
          },
        });
      const flush = () => {
        pair.alice.room.session.flushPendingJournals();
        pair.bob.room.session.flushPendingJournals();
      };
      const shared = async (expected: string) => {
        flush();
        await until(() =>
          views.every((view) => view.editor.surface!.session.bodyText() === expected)
        );
        const leftBytes = new Uint8Array(await left.editor.save());
        const rightBytes = new Uint8Array(await right.editor.save());
        const leftPackage = readOoxmlPackage(leftBytes),
          rightPackage = readOoxmlPackage(rightBytes);
        if (!leftPackage.ok) throw Error(leftPackage.reason);
        if (!rightPackage.ok) throw Error(rightPackage.reason);
        const a = projection(leftPackage.package),
          b = projection(rightPackage.package);
        expect(strFromU8(unzipSync(leftBytes)['word/document.xml']!)).toBe(
          strFromU8(unzipSync(rightBytes)['word/document.xml']!)
        );
        expect(a).toEqual(b);
        expect(a.map((line) => line.text).join('')).toBe(expected);
        for (const line of a)
          for (const span of line.spans)
            expect(span.text).toBe(expected.slice(span.start, span.end));
        views.forEach((view, index) => expect(view.editor.surface!.session).toBe(sessions[index]));
        return a;
      };
      const initial = await shared(text);
      if (fittedLine) expect(initial[0]!.text).toBe(fittedLine);
      else {
        const symbol = initial.flatMap((line) => line.spans).find((span) => span.text === '≥');
        expect(symbol).toBeDefined();
        expect(symbol!.box.width).toBe(12);
        expect(symbol!.style.characterSpacingPt).toBe(0);
      }
      pair.pause();
      select(left.editor, 0);
      select(right.editor, text.length);
      expect(left.editor.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
      expect(right.editor.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
      flush();
      pair.resume();
      const typed = await shared('A' + text + 'B');
      // The letter keeps the whole tracked line natural.
      if (tracking)
        for (const span of typed.flatMap((line) => line.spans))
          expect(span.style.characterSpacingPt).toBe(tracking / 20);
      expect(left.editor.exec({ type: 'undo' }).ok).toBe(true);
      const undone = await shared(text + 'B');
      // Both peers still fit the mixed line after a concurrent edit and its undo.
      if (fittedLine) {
        expect(undone[0]!.text).toBe(fittedLine);
        expect(undone[0]!.spans.some((span) => span.style.characterSpacingPt < 0)).toBe(true);
      }
      expect(left.editor.exec({ type: 'redo' }).ok).toBe(true);
      await shared('A' + text + 'B');
      select(right.editor, 3);
      applyAwarenessUpdate(
        pair.alice.awareness,
        encodeAwarenessUpdate(pair.bob.awareness, [pair.bob.awareness.clientID]),
        'test-provider'
      );
      const caret = left.container.querySelector<HTMLElement>('.docx-remote-caret');
      expect(caret).not.toBeNull();
      expect(Number.isFinite(parseFloat(caret!.style.left))).toBe(true);
      expect(parseFloat(caret!.style.height)).toBeGreaterThan(0);
      pair.pause();
      select(left.editor, 1, 2);
      select(right.editor, text.length + 2);
      expect(left.editor.exec({ type: 'deleteText' }).ok).toBe(true);
      expect(right.editor.exec({ type: 'insertText', text: 'C' }).ok).toBe(true);
      flush();
      pair.resume();
      const finalText = 'A' + text.slice(1) + 'BC';
      const finalProjection = await shared(finalText);
      const bytes = new Uint8Array(await left.editor.save());
      const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
      // The fitted spacing never reaches the document: only the authored value is saved.
      expect(new Set([...xml.matchAll(/<w:spacing w:val="([^"]*)"/g)].map((m) => m[1]))).toEqual(
        new Set(tracking ? [String(tracking)] : [])
      );
      const loaded = readOoxmlPackage(bytes);
      if (!loaded.ok) throw Error(loaded.reason);
      expect(projection(loaded.package)).toEqual(finalProjection);
      const container = document.createElement('div');
      document.body.append(container);
      const cold = createDocxEditor({ container, document: bytes });
      try {
        await until(() => !!cold.surface);
        expect(cold.surface!.session.bodyText()).toBe(finalText);
        expect(cold.snapshot().canUndo).toBe(false);
      } finally {
        cold.destroy();
        container.remove();
      }
    } finally {
      for (const view of views) {
        view.editor.destroy();
        view.container.remove();
      }
      harness.cleanup();
    }
  },
  10000
);

// Each space is half an em wide with `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, ECMA-376
// Part 1 §17.15.3.3), and each full-width comma has a blank right half.
const spacedMeasurer: TextMeasurer = {
  ...measurer,
  measure: (value, style) =>
    [...value].reduce((sum, char) => sum + (char === ' ' ? 0.278 : 1), 0) * style.fontSizePt +
    value.length * style.characterSpacingPt,
  inkBounds: (char, { fontSizePt }) =>
    char === '，'
      ? { left: 0.08 * fontSizePt, right: 0.34 * fontSizePt }
      : { left: 0.05 * fontSizePt, right: 0.95 * fontSizePt },
};
/** The first line of a save at `available` points, and where its final comma starts. */
function finalComma(bytes: Uint8Array, available: number) {
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw Error(loaded.reason);
  const [line] = projection(loaded.package, available, spacedMeasurer);
  const { text, box } = line!.spans[line!.spans.length - 1]!;
  expect(text.endsWith('，')).toBe(true);
  const x = box.x + (text.lastIndexOf('，') * box.width) / text.length;
  return { text: line!.text, x: +(x - line!.spans[0]!.box.x).toFixed(4) };
}

test('a comma after spaces hangs its blank half through two-editor edits and cold save', async () => {
  const text = '草木草木草木  秋，荷雪';
  const marked = '草木草木草木，竹田  秋，荷雪';
  const harness = createPeerHarness('local-cjk-blank-half');
  const views: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
  const mount = (source: Uint8Array, peer?: Peer) => {
    peer?.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: source,
      ...(peer ? { modules: [collaborationModule({ session: peer.room.session })] } : {}),
    });
    views.push({ editor, container });
    return editor;
  };
  try {
    const pair = await harness.pair(
      zipDocument(
        `<w:p><w:pPr><w:kinsoku/><w:overflowPunct/><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:rFonts w:hint="eastAsia" w:ascii="Test Latin" w:hAnsi="Test Latin" w:eastAsia="Test CJK"/><w:sz w:val="32"/><w:lang w:eastAsia="zh-CN"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`,
        {
          documentRels: `<Relationships xmlns="${REL}"><Relationship Id="styles" Type="${R}/styles" Target="styles.xml"/><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
          extraXml: {
            'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Test CJK"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
            'word/settings.xml': `<w:settings xmlns:w="${W}"><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:balanceSingleByteDoubleByteWidth/><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
          },
        }
      )
    );
    const left = mount(pair.alice.room.document, pair.alice);
    const right = mount(pair.bob.room.document, pair.bob);
    await until(() => !!left.surface && !!right.surface);
    const id = harness.paragraphIdAt(pair.alice, 0);
    const type = (editor: DocxEditorInstance, offset: number, inserted: string) => {
      const at = { paragraphId: id, offset };
      editor.exec({ type: 'setSelection', range: { anchor: at, head: at } });
      expect(editor.exec({ type: 'insertText', text: inserted }).ok).toBe(true);
    };
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    /** Both saves hold `expected`, and the final comma starts 8 pt before the margin in each. */
    const shared = async (expected: string, natural: number) => {
      flush();
      await until(() =>
        [left, right].every((editor) => editor.surface!.session.bodyText() === expected)
      );
      const saves: Uint8Array[] = [];
      for (const editor of [left, right]) saves.push(new Uint8Array(await editor.save()));
      const [a, b] = saves.map((bytes) => strFromU8(unzipSync(bytes)['word/document.xml']!));
      expect(a!).toBe(b!);
      // The stretched geometry never reaches the document.
      expect(a!).not.toContain('<w:spacing');
      const line = expected.slice(0, expected.lastIndexOf('，') + 1);
      for (const bytes of saves)
        for (const width of [natural + 10, natural + 15])
          expect(finalComma(bytes, width)).toEqual({ text: line, x: width - 8 });
      return saves[0]!;
    };
    await shared(text, 128);
    // One participant adds an earlier comma while the other types after the line.
    pair.pause();
    type(left, 6, '，竹田');
    type(right, text.length, '末');
    flush();
    pair.resume();
    await shared(`${marked}末`, 176);
    expect(left.exec({ type: 'undo' }).ok).toBe(true);
    await shared(`${text}末`, 128);
    expect(left.exec({ type: 'redo' }).ok).toBe(true);
    const bytes = await shared(`${marked}末`, 176);
    const cold = mount(bytes);
    await until(() => !!cold.surface);
    expect(cold.surface!.session.bodyText()).toBe(`${marked}末`);
    const reopened = new Uint8Array(await cold.save());
    expect(finalComma(reopened, 190)).toEqual({ text: '草木草木草木，竹田  秋，', x: 182 });
  } finally {
    for (const view of views) {
      view.editor.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
}, 10000);
