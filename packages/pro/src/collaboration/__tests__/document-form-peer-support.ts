/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { updateSurfaceMeasurement } from '../../../../core/src/editor/surface-measurement.ts';
import { hyphenationPatternsLoading } from '../../../../core/src/layout/hyphenation/hyphenation-languages.ts';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { expect } from 'bun:test';
import { unzipSync, zipSync } from 'fflate';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  caretAt,
  type BlockFragmentRecord,
  type FontConfiguration,
  type PageRecord,
  type TableFragmentRecord,
  type TextMeasurer,
} from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, REL, R } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

interface FormOptions {
  fonts?: FontConfiguration;
  measurer?: TextMeasurer;
  checkTable?: (table: TableFragmentRecord, page: PageRecord) => void;
  centered?: boolean;
  clippedSpaces?: boolean;
  dotted?: boolean;
  decimal?: boolean;
  checkbox?: boolean;
  pictures?:
    | 'edge'
    | 'frame'
    | 'square'
    | 'cell'
    | 'cellMargin'
    | 'cellPage'
    | 'above'
    | 'cellTop'
    | 'rule'
    | 'beside';
  fontTable?: boolean | string;
  theme?: string;
  styles?: string;
  settings?: string;
  hyphenate?: boolean;
  footer?: string;
  footnotes?: string;
  endnotes?: string;
  footnotePage?: 0 | 1;
  footnoteInContinuation?: boolean;
  numbering?: string;
  balanced?: boolean;
  fixedParagraphSpacing?: boolean;
  keepWholeTables?: boolean;
  reference?: boolean;
}

export async function checkPeers(
  body: string,
  mode: number,
  labels: string[][],
  {
    pictures,
    fontTable,
    theme,
    styles,
    settings,
    hyphenate,
    footer,
    footnotes,
    endnotes,
    footnotePage = 1,
    footnoteInContinuation = false,
    numbering,
    balanced,
    fixedParagraphSpacing,
    keepWholeTables,
    reference,
    checkbox,
    checkTable,
    fonts,
    measurer,
    centered,
    clippedSpaces,
    dotted,
    decimal,
  }: FormOptions = {}
) {
  const harness = createPeerHarness('form-pagination-' + mode, { offlineEditing: true });
  const parts = ['settings'];
  if (pictures || fontTable === true || styles) parts.push('styles');
  if (fontTable) parts.push('fontTable');
  if (theme) parts.push('theme');
  if (footer) parts.push('footer');
  if (footnotes) parts.push('footnotes');
  if (endnotes) parts.push('endnotes');
  if (numbering) parts.push('numbering');
  const source = zipDocument(body, {
    overrides:
      parts
        .map((name) =>
          name === 'theme'
            ? '<Override PartName="/word/theme.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
            : `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml"/>`
        )
        .join('') + (pictures ? '<Default Extension="png" ContentType="image/png"/>' : ''),
    documentRels:
      `<Relationships xmlns="${REL}">` +
      parts
        .map((name) => `<Relationship Id="${name}" Type="${R}/${name}" Target="${name}.xml"/>`)
        .join('') +
      (pictures ? `<Relationship Id="pic" Type="${R}/image" Target="media/image.png"/>` : '') +
      '</Relationships>',
    extraXml: {
      ...(styles ? { 'word/styles.xml': styles } : {}),
      ...(footer ? { 'word/footer.xml': footer } : {}),
      ...(numbering ? { 'word/numbering.xml': numbering } : {}),
      ...(footnotes ? { 'word/footnotes.xml': footnotes } : {}),
      ...(endnotes ? { 'word/endnotes.xml': endnotes } : {}),
      ...(theme ? { 'word/theme.xml': theme } : {}),
      ...(typeof fontTable === 'string' ? { 'word/fontTable.xml': fontTable } : {}),
      ...(fontTable === true
        ? {
            'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Document Face" w:hAnsi="Document Face"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
            'word/fontTable.xml': `<w:fonts xmlns:w="${W}"><w:font w:name="Unlisted"><w:family w:val="modern"/><w:pitch w:val="variable"/></w:font></w:fonts>`,
          }
        : {}),
      ...(pictures
        ? {
            'word/styles.xml': `<w:styles xmlns:w="${W}"><w:style w:type="character" w:styleId="Hide"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>`,
          }
        : {}),
      'word/settings.xml':
        `<w:settings xmlns:w="${W}">${settings ?? ''}` +
        (hyphenate ? '<w:autoHyphenation/>' : '') +
        '<w:compat>' +
        (balanced ? '<w:balanceSingleByteDoubleByteWidth/>' : '') +
        (fixedParagraphSpacing ? '<w:doNotUseHTMLParagraphAutoSpacing/>' : '') +
        (keepWholeTables ? '<w:doNotBreakWrappedTables/>' : '') +
        (mode === 11 ? '<w:splitPgBreakAndParaMark/>' : '') +
        `<w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/></w:compat></w:settings>`,
    },
  });
  const peers = await harness.pair(
    pictures
      ? zipSync({
          ...unzipSync(source),
          'word/media/image.png': Uint8Array.from(
            atob(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='
            ),
            (c) => c.charCodeAt(0)
          ),
        })
      : source
  );
  const hosts = [document.createElement('div'), document.createElement('div')];
  const editors = [peers.alice, peers.bob].map((peer, index) => {
    peer.detach();
    return createDocxEditor({
      fonts: [],
      container: hosts[index]!,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  });
  type Editor = ReturnType<typeof createDocxEditor>;
  if (measurer)
    for (const editor of editors) updateSurfaceMeasurement(editor.surface!, { measurer });
  const [alice, bob] = editors as [Editor, Editor];
  const sync = () => {
    for (const peer of [peers.alice, peers.bob]) peer.room.session.flushPendingJournals();
  };
  const descendants = (block: BlockFragmentRecord): BlockFragmentRecord[] =>
    block.kind === 'table'
      ? [
          block,
          ...block.rows.flatMap((row) =>
            row.cells.flatMap((cell) => cell.blocks.flatMap(descendants))
          ),
        ]
      : [block];
  const blocks = (page: PageRecord) => page.fragments.flatMap(descendants);
  const geometry = (editor: Editor) =>
    editor
      .surface!.layout()
      .pages.map((page) => [
        page.contentBox,
        page.footnotes?.notes.map((note) => [note.noteId, note.fragments.map((f) => f.box)]),
        page.endnotes?.notes.map((note) => [note.noteId, note.fragments.map((f) => f.box)]),
        page.footer?.fragments.map((f) =>
          f.kind === 'paragraph' ? f.lines.map((l) => l.spans.map((s) => [s.text, s.box])) : f.box
        ),
        page.anchoredDrawings?.map((d) => [d.x, d.y]),
        blocks(page).map((fragment) =>
          fragment.kind === 'paragraph'
            ? fragment.lines.map((line) => [
                line.box,
                line.baseline,
                line.drawings?.map((d) => [d.x, d.y]),
                line.spans.map((span) => span.text).join(''),
              ])
            : fragment.box
        ),
      ]);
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
      if (fonts) await cold.setFonts(fonts);
      if (measurer) updateSurfaceMeasurement(cold.surface!, { measurer });
      expect(geometry(cold)).toEqual(geometry(alice));
      if (checkTable) {
        for (const editor of [alice, bob, cold]) {
          const first = editor.surface!.layout().pages[0]!;
          const table = first.fragments.find((f) => f.kind === 'table');
          if (!table) throw new Error('Missing first-page table');
          checkTable(table, first);
        }
      }
    } finally {
      cold.destroy();
    }
  };
  try {
    if (fonts) await Promise.all(editors.map((editor) => editor.setFonts(fonts)));
    if (hyphenate) {
      for (const editor of editors) editor.surface!.layout();
      await hyphenationPatternsLoading();
      // The provider queues a layout update for each editor after it loads.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await converge();
    if (checkbox) {
      const box = (host: HTMLElement) => host.querySelector('[data-docx-form-checkbox]');
      const checked = () => hosts.map((host) => box(host)?.getAttribute('aria-checked'));
      expect(checked()).toEqual(['false', 'false']);
      box(hosts[0]!)!.dispatchEvent(
        new PointerEvent('pointerdown', {
          button: 0,
          pointerId: 1,
          pointerType: 'mouse',
          bubbles: true,
          cancelable: true,
        })
      );
      await converge();
      expect(checked()).toEqual(['true', 'true']);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      await converge();
      expect(checked()).toEqual(['false', 'false']);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      await converge();
      expect(checked()).toEqual(['true', 'true']);
    }
    let pages = alice.surface!.layout().pages;
    if (balanced && footer) {
      const first = pages[0]!.footer?.fragments[0];
      if (first?.kind !== 'paragraph') throw Error('Missing footer');
      const spans = first.lines[0]!.spans;
      expect(spans.map((span) => span.text).join('')).toBe('Page 1 of 1');
      expect(
        spans.filter((span) => span.text === ' ' && span.style.characterSpacingPt !== 0)
      ).toHaveLength(2);
    } else if (footer) {
      // A 240 pt line holds the 39 letters and one digit. With two digits
      // the footer takes a second line, leaving space for nine body lines.
      expect(pages).toHaveLength(11);
      expect(pages[0]!.contentBox.height).toBe(132);
      const paragraphs = pages[0]!.fragments.filter((f) => f.kind === 'paragraph');
      alice.surface!.setSelection({
        anchor: { paragraphId: paragraphs[1]!.paragraphId, offset: 0 },
        head: { paragraphId: paragraphs[6]!.paragraphId, offset: 0 },
      });
      expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
      await converge();
      expect(alice.surface!.layout().pages).toHaveLength(9);
      expect(alice.surface!.layout().pages[0]!.contentBox.height).toBe(145);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      await converge();
      expect(alice.surface!.layout().pages).toHaveLength(pages.length);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      await converge();
      pages = alice.surface!.layout().pages;
      expect(pages).toHaveLength(9);
    } else expect(pages).toHaveLength(labels.length);
    if (reference) {
      const last = pages[0]!.fragments.at(-1)!;
      expect(
        last.kind === 'paragraph' && last.lines.flatMap((l) => l.spans.map((s) => s.text)).join('')
      ).toBe('After ');
    }
    if (footnotes) {
      expect(pages).toHaveLength(2);
      expect(pages[1 - footnotePage]!.footnotes?.notes ?? []).toHaveLength(0);
      expect(pages[footnotePage]!.footnotes?.notes.map((note) => note.noteId)).toEqual([1]);
      const table = pages[footnotePage]!.fragments.find((f) => f.kind === 'table')!;
      expect(table.rows[0]!.isContinuation === true).toBe(footnoteInContinuation);
    }
    if (clippedSpaces) {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table')!;
      const field = table.rows[0]!.cells[0]!.blocks[0]!;
      if (field.kind !== 'paragraph') throw new Error('Missing label');
      const first = field.lines[0]!;
      const edge = first.box.x + first.box.width;
      const word = first.spans.find((span) => span.text.trim() === 'name')!;
      for (const span of first.spans.slice(first.spans.indexOf(word) + 1)) {
        expect(span.box.x).toBeCloseTo(edge, 2);
        expect(span.box.width).toBe(0);
      }
    }
    if (dotted) {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table')!;
      const cell = table.rows[0]!.cells[0]!;
      const field = cell.blocks[0]!;
      if (field.kind !== 'paragraph') throw new Error('Missing label');
      expect(field.lines[0]!.box.x - cell.box.x).toBe(0.5);
      expect(field.lines[0]!.box.width).toBe(72);
      expect(field.lines).toHaveLength(1);
    }
    if (decimal) {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table')!;
      const field = table.rows[0]!.cells[0]!.blocks[0]!;
      if (field.kind !== 'paragraph') throw new Error('Missing number');
      expect(
        field.lines.map((l) =>
          l.spans
            .map((s) => s.text)
            .join('')
            .trim()
        )
      ).toEqual(['Code', '.136']);
    }
    if (pictures === 'edge') {
      const [, picture, after] = pages[0]!.fragments.filter((f) => f.kind === 'paragraph');
      expect(picture!.lines).toHaveLength(2);
      expect(picture!.lines[0]!.drawings).toHaveLength(1);
      expect(picture!.lines[1]!.spans.map((span) => span.text).join('')).toBe('\t\t');
      expect(after!.box.y).toBeCloseTo(picture!.box.y + picture!.box.height, 2);
    } else if (pictures === 'above') {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table')!;
      const [, mark, after] = pages[0]!.fragments.filter((f) => f.kind === 'paragraph');
      expect(pages[0]!.anchoredDrawings![0]!.y).toBeCloseTo(15, 2);
      expect(mark!.lines[0]!.box.y).toBeCloseTo(table.box.y + table.box.height + 3, 2);
      expect(after!.box.y).toBeCloseTo(mark!.box.y + mark!.box.height, 2);
    } else if (pictures === 'beside') {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table');
      const after = pages[0]!.fragments.find(
        (f) =>
          f.kind === 'paragraph' && f.lines.some((l) => l.spans.some((s) => s.text === 'After'))
      );
      if (!table || after?.kind !== 'paragraph') throw new Error('Missing block');
      expect(after.box.y).toBeLessThan(table.box.y + table.box.height);
      expect(pages[0]!.anchoredDrawings).toHaveLength(1);
    } else if (pictures === 'rule') {
      const images = pages[0]!.fragments.flatMap((f) =>
        f.kind === 'paragraph' ? f.lines.flatMap((l) => l.drawings ?? []) : []
      );
      expect(images).toHaveLength(1);
      expect(images[0]!.x).toBeCloseTo((pages[0]!.contentBox.width - 100) / 2, 2);
    } else if (pictures === 'cellPage') {
      expect(pages[0]!.anchoredDrawings ?? []).toHaveLength(0);
      expect(pages[1]!.anchoredDrawings).toHaveLength(1);
      const picture = pages[1]!.anchoredDrawings![0]!;
      expect(picture.y).toBeCloseTo(8, 2);
      const after = pages[1]!.fragments.find((f) => f.kind === 'paragraph');
      expect(after?.box.y).toBeGreaterThanOrEqual(picture.y + picture.height);
    } else if (pictures === 'cellTop') {
      const paragraphs = blocks(pages[0]!).flatMap((f) => (f.kind === 'paragraph' ? f.lines : []));
      const span = (label: string) =>
        paragraphs.flatMap((line) => line.spans).find((s) => s.text === label)!;
      expect(span('Label').box.x).toBeGreaterThanOrEqual(22);
      expect(span('After').box.y).toBeGreaterThanOrEqual(60);
    } else if (pictures === 'cell' || pictures === 'cellMargin') {
      if (pictures === 'cellMargin') {
        const after = pages[0]!.fragments.find((f) => f.kind === 'paragraph');
        expect(after?.box.y).toBeGreaterThan(34);
      }
      expect(pages[0]!.anchoredDrawings).toHaveLength(1);
      expect(pages[0]!.anchoredDrawings![0]!.y).toBeCloseTo(14, 2);
    } else if (pictures) {
      expect(pages[0]!.anchoredDrawings).toHaveLength(2);
      if (pictures === 'square')
        expect(pages[0]!.anchoredDrawings!.map((d) => d.x).sort((a, b) => a - b)).toEqual([2, 24]);
      else
        expect(
          pages[0]!.fragments.some(
            (f) => f.kind === 'paragraph' && f.lines.some((l) => l.drawings?.length)
          )
        ).toBe(true);
    } else if (centered) {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table');
      expect(table?.box.y).toBeCloseTo((145 - 20) / 2);
    } else if (!footer) expect(pages[0]!.fragments.some((f) => f.kind === 'table')).toBe(true);
    if (hyphenate) {
      for (const editor of editors) {
        const rendered = editor.surface!.layout().pages;
        const story = footnotes
          ? rendered[1]!.footnotes!.notes.flatMap((note) => note.fragments)
          : blocks(rendered[0]!);
        expect(
          story.some(
            (f) =>
              f.kind === 'paragraph' &&
              f.lines.some((line) => line.spans.at(-1)?.optionalHyphenBreak)
          )
        ).toBe(true);
      }
    }
    for (const [index, names] of labels.entries())
      for (const text of names) {
        // A line can contain text from both sides of a style separator.
        const span = blocks(pages[index]!)
          .flatMap((f) => (f.kind === 'paragraph' ? f.lines : []))
          .flatMap((line) => line.spans)
          .find((span) => span.text === text);
        if (!span) throw Error('Missing ' + text);
        const paragraphId = span.range.paragraphId;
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

export const picture = (id: number, anchor: boolean) => {
  const type = anchor ? 'anchor' : 'inline';
  const offset = anchor
    ? '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>25400</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>12700</wp:posOffset></wp:positionV>'
    : '';
  const flags = anchor
    ? ' simplePos="0" relativeHeight="3" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1"'
    : '';
  return (
    `<w:r>${anchor ? '' : '<w:rPr><w:position w:val="-12"/></w:rPr>'}<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<wp:${type}${flags}>${offset}<wp:extent cx="254000" cy="254000"/>${anchor ? '<wp:wrapNone/>' : ''}<wp:docPr id="${id}" name="Picture"/>` +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="pic"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="254000" cy="254000"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>' +
    `</pic:pic></a:graphicData></a:graphic></wp:${type}></w:drawing></w:r>`
  );
};
