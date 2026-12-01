// Footnote-drain vs sectEnd/docEnd endnote ownership regressions.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type { NotesLayoutInput } from '../note-pagination.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

describe('footnote drain vs endnote placement', () => {
  test('long footnote drain + sectEnd keeps endnotes off drain pages without overlap', () => {
    // Short page + long pageBottom footnote forces drain sheets; same section also has
    // a long sectEnd endnote that must not treat drain pages as free body hosts.
    const noteParas = Array.from(
      { length: 80 },
      (_, i) => `<w:p><w:r><w:t>Footnote drain ${i} ${'x'.repeat(80)}</w:t></w:r></w:p>`
    ).join('');
    const endParas = Array.from(
      { length: 40 },
      (_, i) => `<w:p><w:r><w:t>Sect endnote ${i} ${'z'.repeat(60)}</w:t></w:r></w:p>`
    ).join('');
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
          '<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
          `<Relationship Id="rIdEn" Type="${R}/endnotes" Target="endnotes.xml"/>` +
          '</Relationships>'
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
          `<w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/>` +
          `<w:endnoteReference w:id="1"/></w:r></w:p>` +
          `<w:sectPr><w:pgSz w:w="12240" w:h="7200"/>` +
          `<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>` +
          `<w:endnotePr><w:pos w:val="sectEnd"/></w:endnotePr>` +
          `</w:sectPr>` +
          '</w:body></w:document>'
      ),
      'word/footnotes.xml': strToU8(
        `<w:footnotes xmlns:w="${W}">` +
          `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:id="1">${noteParas}</w:footnote>` +
          '</w:footnotes>'
      ),
      'word/endnotes.xml': strToU8(
        `<w:endnotes xmlns:w="${W}">` +
          `<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>` +
          `<w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>` +
          `<w:endnote w:id="1">${endParas}</w:endnote>` +
          '</w:endnotes>'
      ),
    });
    const loaded = readOoxmlPackage(bytes);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.reason);
    const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
    const documentFootnoteProps = resolveFootnoteProperties(undefined, undefined);
    const sectEnd = resolveEndnoteProperties(undefined, { pos: 'sectEnd' });
    const notes: NotesLayoutInput = {
      footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
      endnotesPart: resolveNotesPart(loaded.package, 'endnote'),
      footnotePropsBySection: [documentFootnoteProps],
      endnotePropsBySection: [sectEnd],
      documentFootnoteProps,
      documentEndnoteProps: sectEnd,
      measurer: createFixedMeasurer(),
      producer: 'note-drain-sectend',
    };
    const layout = layoutSemanticDocument(part, 1, {
      measurer: notes.measurer,
      notes,
      producer: 'note-drain-sectend',
    });

    const drainPages = layout.pages.filter((page) => page.noteStream === 'footnote-drain');
    expect(drainPages.length).toBeGreaterThan(0);
    for (const page of drainPages) {
      expect(page.endnotes).toBeUndefined();
      expect((page.footnotes?.notes.length ?? 0) > 0).toBe(true);
    }

    const pagesWithEndnotes = layout.pages.filter((page) => (page.endnotes?.notes.length ?? 0) > 0);
    expect(pagesWithEndnotes.length).toBeGreaterThan(0);
    const lastDrainIndex = Math.max(...drainPages.map((p) => p.index));
    const firstEndnoteAfterDrain = pagesWithEndnotes.filter((p) => p.index > lastDrainIndex);
    // Overflow endnote sheets (if any) must sit after the drain run; shared last-body host
    // may only use room above footnotes.
    for (const page of pagesWithEndnotes) {
      if (page.noteStream === 'footnote-drain') {
        throw new Error('endnotes must not land on footnote-drain pages');
      }
      if (page.footnotes && page.endnotes) {
        expect(page.endnotes.box.y + page.endnotes.box.height).toBeLessThanOrEqual(
          page.footnotes.box.y + 0.05
        );
      }
    }
    expect(
      firstEndnoteAfterDrain.length +
        pagesWithEndnotes.filter((p) => p.index < Math.min(...drainPages.map((d) => d.index)))
          .length
    ).toBeGreaterThan(0);
  });

  test('long footnote drain + docEnd does not start on the final drain page', () => {
    const noteParas = Array.from(
      { length: 80 },
      (_, i) => `<w:p><w:r><w:t>Footnote drain ${i} ${'x'.repeat(80)}</w:t></w:r></w:p>`
    ).join('');
    const endParas = Array.from(
      { length: 40 },
      (_, i) => `<w:p><w:r><w:t>Doc endnote ${i} ${'z'.repeat(60)}</w:t></w:r></w:p>`
    ).join('');
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
          '<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
          `<Relationship Id="rIdEn" Type="${R}/endnotes" Target="endnotes.xml"/>` +
          '</Relationships>'
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
          `<w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/>` +
          `<w:endnoteReference w:id="1"/></w:r></w:p>` +
          `<w:sectPr><w:pgSz w:w="12240" w:h="7200"/>` +
          `<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>` +
          `<w:endnotePr><w:pos w:val="docEnd"/></w:endnotePr>` +
          `</w:sectPr>` +
          '</w:body></w:document>'
      ),
      'word/footnotes.xml': strToU8(
        `<w:footnotes xmlns:w="${W}">` +
          `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:id="1">${noteParas}</w:footnote>` +
          '</w:footnotes>'
      ),
      'word/endnotes.xml': strToU8(
        `<w:endnotes xmlns:w="${W}">` +
          `<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>` +
          `<w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>` +
          `<w:endnote w:id="1">${endParas}</w:endnote>` +
          '</w:endnotes>'
      ),
    });
    const loaded = readOoxmlPackage(bytes);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.reason);
    const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
    const documentFootnoteProps = resolveFootnoteProperties(undefined, undefined);
    const docEnd = resolveEndnoteProperties({ pos: 'docEnd' });
    const notes: NotesLayoutInput = {
      footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
      endnotesPart: resolveNotesPart(loaded.package, 'endnote'),
      footnotePropsBySection: [documentFootnoteProps],
      endnotePropsBySection: [docEnd],
      documentFootnoteProps,
      documentEndnoteProps: docEnd,
      measurer: createFixedMeasurer(),
      producer: 'note-drain-docend',
    };
    const layout = layoutSemanticDocument(part, 1, {
      measurer: notes.measurer,
      notes,
      producer: 'note-drain-docend',
    });

    const drainPages = layout.pages.filter((page) => page.noteStream === 'footnote-drain');
    expect(drainPages.length).toBeGreaterThan(0);
    const lastDrain = drainPages.reduce((a, b) => (a.index > b.index ? a : b));
    expect(lastDrain.endnotes).toBeUndefined();

    for (const page of layout.pages) {
      if (page.noteStream === 'footnote-drain') {
        expect(page.endnotes).toBeUndefined();
      }
      if (page.footnotes && page.endnotes) {
        expect(page.endnotes.box.y + page.endnotes.box.height).toBeLessThanOrEqual(
          page.footnotes.box.y + 0.05
        );
      }
    }

    const pagesWithEndnotes = layout.pages.filter((page) => (page.endnotes?.notes.length ?? 0) > 0);
    expect(pagesWithEndnotes.length).toBeGreaterThan(0);
    // Placement must not begin on the final drain sheet.
    const firstEndnoteIndex = Math.min(...pagesWithEndnotes.map((p) => p.index));
    expect(firstEndnoteIndex).not.toBe(lastDrain.index);
  });

  test('endnote and footnote boxes never overlap on a shared page', () => {
    // Enough body slack that both can share the last body page — still no overlap.
    const fnParas = Array.from(
      { length: 8 },
      (_, i) => `<w:p><w:r><w:t>FN ${i} ${'f'.repeat(40)}</w:t></w:r></w:p>`
    ).join('');
    const enParas = Array.from(
      { length: 8 },
      (_, i) => `<w:p><w:r><w:t>EN ${i} ${'e'.repeat(40)}</w:t></w:r></w:p>`
    ).join('');
    const bodyParas = Array.from(
      { length: 6 },
      (_, i) => `<w:p><w:r><w:t>Para ${i} ${'body '.repeat(20)}</w:t></w:r></w:p>`
    ).join('');
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
          '<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
          `<Relationship Id="rIdEn" Type="${R}/endnotes" Target="endnotes.xml"/>` +
          '</Relationships>'
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
          bodyParas +
          `<w:p><w:r><w:t>Refs</w:t><w:footnoteReference w:id="1"/>` +
          `<w:endnoteReference w:id="1"/></w:r></w:p>` +
          `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>` +
          `<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>` +
          `<w:endnotePr><w:pos w:val="sectEnd"/></w:endnotePr>` +
          `</w:sectPr>` +
          '</w:body></w:document>'
      ),
      'word/footnotes.xml': strToU8(
        `<w:footnotes xmlns:w="${W}">` +
          `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:id="1">${fnParas}</w:footnote>` +
          '</w:footnotes>'
      ),
      'word/endnotes.xml': strToU8(
        `<w:endnotes xmlns:w="${W}">` +
          `<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>` +
          `<w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>` +
          `<w:endnote w:id="1">${enParas}</w:endnote>` +
          '</w:endnotes>'
      ),
    });
    const loaded = readOoxmlPackage(bytes);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.reason);
    const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
    const documentFootnoteProps = resolveFootnoteProperties(undefined, undefined);
    const sectEnd = resolveEndnoteProperties(undefined, { pos: 'sectEnd' });
    const notes: NotesLayoutInput = {
      footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
      endnotesPart: resolveNotesPart(loaded.package, 'endnote'),
      footnotePropsBySection: [documentFootnoteProps],
      endnotePropsBySection: [sectEnd],
      documentFootnoteProps,
      documentEndnoteProps: sectEnd,
      measurer: createFixedMeasurer(),
      producer: 'note-no-overlap',
    };
    const layout = layoutSemanticDocument(part, 1, {
      measurer: notes.measurer,
      notes,
      producer: 'note-no-overlap',
    });
    let shared = 0;
    for (const page of layout.pages) {
      if (!page.footnotes || !page.endnotes) continue;
      shared += 1;
      expect(page.endnotes.box.y + page.endnotes.box.height).toBeLessThanOrEqual(
        page.footnotes.box.y + 0.05
      );
    }
    expect(shared).toBeGreaterThan(0);
  });

  test('multi-section sectEnd with section-0 footnote drain stays before section 1 body', () => {
    // Section 0 ends with a long footnote (document-end drain) + sectEnd endnotes.
    // Section 1 body must remain free of section-0 endnotes; drain sheets stay endnote-free.
    const s0Body = Array.from(
      { length: 12 },
      (_, i) => `<w:p><w:r><w:t>S0 para ${i} ${'body '.repeat(30)}</w:t></w:r></w:p>`
    ).join('');
    const s1Body = Array.from(
      { length: 12 },
      (_, i) => `<w:p><w:r><w:t>S1 para ${i} ${'next '.repeat(30)}</w:t></w:r></w:p>`
    ).join('');
    const fnParas = Array.from(
      { length: 80 },
      (_, i) => `<w:p><w:r><w:t>FN drain ${i} ${'x'.repeat(80)}</w:t></w:r></w:p>`
    ).join('');
    const enParas = Array.from(
      { length: 30 },
      (_, i) => `<w:p><w:r><w:t>S0 endnote ${i} ${'z'.repeat(50)}</w:t></w:r></w:p>`
    ).join('');
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
          '<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>' +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
          `<Relationship Id="rIdEn" Type="${R}/endnotes" Target="endnotes.xml"/>` +
          '</Relationships>'
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
          s0Body +
          `<w:p><w:r><w:t>S0 refs</w:t><w:footnoteReference w:id="1"/>` +
          `<w:endnoteReference w:id="1"/></w:r></w:p>` +
          `<w:p><w:pPr><w:sectPr>` +
          `<w:pgSz w:w="12240" w:h="7200"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>` +
          `<w:endnotePr><w:pos w:val="sectEnd"/></w:endnotePr>` +
          `</w:sectPr></w:pPr><w:r><w:t>S0 end</w:t></w:r></w:p>` +
          s1Body +
          `<w:sectPr><w:pgSz w:w="12240" w:h="7200"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>` +
          `<w:endnotePr><w:pos w:val="sectEnd"/></w:endnotePr></w:sectPr>` +
          '</w:body></w:document>'
      ),
      'word/footnotes.xml': strToU8(
        `<w:footnotes xmlns:w="${W}">` +
          `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
          `<w:footnote w:id="1">${fnParas}</w:footnote>` +
          '</w:footnotes>'
      ),
      'word/endnotes.xml': strToU8(
        `<w:endnotes xmlns:w="${W}">` +
          `<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>` +
          `<w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>` +
          `<w:endnote w:id="1">${enParas}</w:endnote>` +
          '</w:endnotes>'
      ),
    });
    const loaded = readOoxmlPackage(bytes);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error(loaded.reason);
    const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
    const documentFootnoteProps = resolveFootnoteProperties(undefined, undefined);
    const sectEnd = resolveEndnoteProperties(undefined, { pos: 'sectEnd' });
    const notes: NotesLayoutInput = {
      footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
      endnotesPart: resolveNotesPart(loaded.package, 'endnote'),
      footnotePropsBySection: [documentFootnoteProps, documentFootnoteProps],
      endnotePropsBySection: [sectEnd, sectEnd],
      documentFootnoteProps,
      documentEndnoteProps: sectEnd,
      measurer: createFixedMeasurer(),
      producer: 'note-drain-multisection',
    };
    const layout = layoutSemanticDocument(part, 1, {
      measurer: notes.measurer,
      notes,
      producer: 'note-drain-multisection',
    });

    const textOf = (page: (typeof layout.pages)[number]): string => {
      const parts: string[] = [];
      for (const fragment of page.fragments) {
        if (fragment.kind !== 'paragraph') continue;
        for (const line of fragment.lines) {
          for (const span of line.spans) parts.push(span.text);
        }
      }
      return parts.join('');
    };

    const s1Pages = layout.pages.filter((page) => textOf(page).includes('S1 para'));
    expect(s1Pages.length).toBeGreaterThan(0);
    const firstS1Index = Math.min(...s1Pages.map((p) => p.index));
    for (const page of s1Pages) {
      expect(page.endnotes).toBeUndefined();
    }
    for (const page of layout.pages.filter((p) => p.noteStream === 'footnote-drain')) {
      expect(page.endnotes).toBeUndefined();
    }
    const pagesWithEndnotes = layout.pages.filter((page) => (page.endnotes?.notes.length ?? 0) > 0);
    expect(pagesWithEndnotes.length).toBeGreaterThan(0);
    for (const page of pagesWithEndnotes) {
      expect(page.index).toBeLessThan(firstS1Index);
      if (page.footnotes) {
        expect(page.endnotes!.box.y + page.endnotes!.box.height).toBeLessThanOrEqual(
          page.footnotes.box.y + 0.05
        );
      }
    }
  });
});

/** One note: its line count, and whether its reference shows its own mark. */
interface NoteSpec {
  readonly lines: number;
  readonly customMark?: boolean;
}

/**
 * One section whose body ends `bodyLines` single-line paragraphs down a 288pt column. Its last
 * paragraph cites one note of `kind` per spec, with ids 7, 8, and so on. Endnotes go to the
 * document end. A custom mark (`w:customMarkFollows`) replaces the automatic number with the
 * text after the reference. Returns the laid-out pages.
 */
function carriedNotePages(
  kind: 'footnote' | 'endnote',
  bodyLines: number,
  specs: readonly NoteSpec[]
) {
  const body = Array.from(
    { length: bodyLines - 1 },
    (_, i) => `<w:p><w:r><w:t>Line ${i}</w:t></w:r></w:p>`
  ).join('');
  const references = specs
    .map((spec, n) =>
      spec.customMark
        ? `<w:${kind}Reference w:customMarkFollows="1" w:id="${7 + n}"/><w:t>*</w:t>`
        : `<w:${kind}Reference w:id="${7 + n}"/>`
    )
    .join('');
  const stories = specs
    .map((spec, n) => {
      const paragraphs = Array.from({ length: spec.lines }, (_, i) => {
        const opening = i > 0 ? '' : spec.customMark ? '<w:t>*</w:t>' : `<w:${kind}Ref/>`;
        return `<w:p><w:r>${opening}<w:t>Note line ${i}</w:t></w:r></w:p>`;
      }).join('');
      return `<w:${kind} w:id="${7 + n}">${paragraphs}</w:${kind}>`;
    })
    .join('');
  const partName = `${kind}s`;
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        `<Override PartName="/word/${partName}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${partName}+xml"/>` +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rIdNotes" Type="${R}/${partName}" Target="${partName}.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}` +
        `<w:p><w:r><w:t>Cited</w:t>${references}</w:r></w:p>` +
        `<w:sectPr><w:pgSz w:w="12240" w:h="7200"/>` +
        `<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>` +
        '</w:body></w:document>'
    ),
    [`word/${partName}.xml`]: strToU8(
      `<w:${partName} xmlns:w="${W}">` +
        `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>` +
        `<w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>` +
        stories +
        `</w:${partName}>`
    ),
  });
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  const footnoteProps = resolveFootnoteProperties(undefined, undefined);
  const endnoteProps = resolveEndnoteProperties(undefined, undefined);
  const notes: NotesLayoutInput = {
    footnotesPart: kind === 'footnote' ? resolveNotesPart(loaded.package, 'footnote') : null,
    endnotesPart: kind === 'endnote' ? resolveNotesPart(loaded.package, 'endnote') : null,
    footnotePropsBySection: [footnoteProps],
    endnotePropsBySection: [endnoteProps],
    documentFootnoteProps: footnoteProps,
    documentEndnoteProps: endnoteProps,
    measurer: createFixedMeasurer(),
    producer: 'note-carried-whole',
  };
  const layout = layoutSemanticDocument(part, 1, {
    measurer: notes.measurer,
    notes,
    producer: 'note-carried-whole',
  });
  return layout.pages;
}

/** Each placed piece of a note with its page; see {@link carriedNotePages}. */
function carriedNoteLayout(
  kind: 'footnote' | 'endnote',
  bodyLines: number,
  specs: readonly NoteSpec[]
) {
  return carriedNotePages(kind, bodyLines, specs).flatMap((page) =>
    ((kind === 'footnote' ? page.footnotes : page.endnotes)?.notes ?? []).map((note) => ({
      page: page.index,
      note,
    }))
  );
}

/** The separator kind of each page's note area, by page index; pages with no area are left out. */
function separatorKinds(
  kind: 'footnote' | 'endnote',
  bodyLines: number,
  specs: readonly NoteSpec[]
): Record<number, string | undefined> {
  const kinds: Record<number, string | undefined> = {};
  for (const page of carriedNotePages(kind, bodyLines, specs)) {
    const area = kind === 'footnote' ? page.footnotes : page.endnotes;
    if (area) kinds[page.index] = area.separator?.kind;
  }
  return kinds;
}

/**
 * The pieces of one note in page order. Exactly the first piece opens the note: it shows the
 * mark (null for a custom mark) and is not a continuation. Every later piece continues it.
 */
function expectOneOpening(
  placed: ReturnType<typeof carriedNoteLayout>,
  scopeId: string,
  mark: string | null
) {
  const pieces = placed.filter(({ note }) => note.scopeId === scopeId);
  expect(pieces.length).toBeGreaterThan(0);
  expect(pieces.filter(({ note }) => note.continuation !== true)).toHaveLength(1);
  const [first, ...rest] = pieces as [(typeof pieces)[number], ...typeof pieces];
  expect(first.note.mark).toBe(mark);
  expect(first.note.continuation).toBeUndefined();
  for (const { note } of rest) {
    expect(note.mark).toBeNull();
    expect(note.continuation).toBe(true);
  }
  return pieces;
}

// The endnote mark (endnoteRef, ECMA-376 Part 1, 17.11.6) repeats the number of its reference
// (endnoteReference, CT_FtnEdnRef, 17.11.7) at the start of the note (endnote, CT_FtnEdn,
// 17.11.2). It belongs to the page that opens the note, wherever that page is.
describe('an endnote carried to the next page', () => {
  test('keeps its mark when no line fits on the last body page', () => {
    const placed = carriedNoteLayout('endnote', 21, [{ lines: 3 }]);
    expect(placed).toHaveLength(1);
    const [{ page, note }] = placed as [(typeof placed)[number]];
    expect(page).toBe(1);
    expect(note.scopeId).toBe('endnote:7');
    expect(note.mark).toBe('i');
    expect(note.continuation).toBeUndefined();
    expect(note.fragments.length).toBe(3);
  });

  test('marks only its first piece when it splits', () => {
    const placed = carriedNoteLayout('endnote', 12, [{ lines: 12 }]);
    expect(placed.length).toBeGreaterThan(1);
    expect(placed[0]!.page).toBe(0);
    expectOneOpening(placed, 'endnote:7', 'i');
  });

  test('keeps its mark when it carries whole and then splits', () => {
    const pieces = expectOneOpening(
      carriedNoteLayout('endnote', 21, [{ lines: 30 }]),
      'endnote:7',
      'i'
    );
    expect(pieces.map(({ page }) => page)).toEqual([1, 2]);
  });

  test('keeps its mark when it carries over two pages before a line fits', () => {
    // The first endnote fills the rest of page 0 and all of pages 1 and 2, so the second one
    // places no line until page 3, and then splits onto page 4.
    const placed = carriedNoteLayout('endnote', 12, [{ lines: 60 }, { lines: 30 }]);
    expect(
      placed.filter(({ note }) => note.scopeId === 'endnote:7').map(({ page }) => page)
    ).toEqual([0, 1, 2, 3]);
    const pieces = expectOneOpening(placed, 'endnote:8', 'ii');
    expect(pieces.map(({ page }) => page)).toEqual([3, 4]);
  });

  // A custom mark (customMarkFollows, ST_OnOff, on endnoteReference, 17.11.7) shows no
  // automatic number, so the opening piece has no mark. It is still not a continuation.
  test('with a custom mark opens on its first piece when it carries whole', () => {
    const placed = carriedNoteLayout('endnote', 21, [{ lines: 3, customMark: true }]);
    expect(placed).toHaveLength(1);
    expectOneOpening(placed, 'endnote:7', null);
  });

  test('with a custom mark opens on its first piece after two carries and a split', () => {
    const placed = carriedNoteLayout('endnote', 12, [
      { lines: 60 },
      { lines: 30, customMark: true },
    ]);
    const pieces = expectOneOpening(placed, 'endnote:8', null);
    expect(pieces.map(({ page }) => page)).toEqual([3, 4]);
  });
});

// The same holds for a footnote (footnoteReference, CT_FtnEdnRef, 17.11.14) that a longer
// footnote pushes whole off the page of its reference.
describe('a footnote carried to the next page', () => {
  test('keeps its mark on its first piece', () => {
    const placed = carriedNoteLayout('footnote', 1, [{ lines: 60 }, { lines: 3 }]);
    const pieces = expectOneOpening(placed, 'footnote:8', '2');
    expect(pieces[0]!.page).toBeGreaterThan(0);
  });

  test('with a custom mark opens on its first piece', () => {
    const placed = carriedNoteLayout('footnote', 1, [
      { lines: 60 },
      { lines: 3, customMark: true },
    ]);
    const pieces = expectOneOpening(placed, 'footnote:8', null);
    expect(pieces[0]!.page).toBeGreaterThan(0);
  });
});

// The continuation separator (continuationSeparator, ECMA-376 Part 1, 17.11.1; the
// `continuationSeparator` value of ST_FtnEdn, 17.18.33) separates the body from notes that
// began on a previous page. A page whose notes all open on it uses the separator (separator,
// 17.11.23), also when a note moved there whole from the page of its reference.
describe('the separator above notes on the next page', () => {
  test('is the separator when an endnote moves there whole', () => {
    expect(separatorKinds('endnote', 21, [{ lines: 3 }])).toEqual({ 1: 'separator' });
  });

  test('is the separator where a moved endnote opens, and continues after it splits', () => {
    expect(separatorKinds('endnote', 21, [{ lines: 30 }])).toEqual({
      1: 'separator',
      2: 'continuationSeparator',
    });
  });

  test('is the separator when the next endnote did not fit and opens there', () => {
    expect(separatorKinds('endnote', 12, [{ lines: 9 }, { lines: 3 }])).toEqual({
      0: 'separator',
      1: 'separator',
    });
  });

  test('continues where an endnote that split goes on', () => {
    expect(separatorKinds('endnote', 12, [{ lines: 10 }, { lines: 3 }])).toEqual({
      0: 'separator',
      1: 'continuationSeparator',
    });
  });

  test('is the separator when a footnote moves there whole', () => {
    expect(separatorKinds('footnote', 1, [{ lines: 20 }, { lines: 3 }])).toEqual({
      0: 'separator',
      1: 'separator',
    });
  });

  test('continues where a footnote that split goes on', () => {
    expect(separatorKinds('footnote', 1, [{ lines: 22 }, { lines: 3 }])).toEqual({
      0: 'separator',
      1: 'continuationSeparator',
    });
  });
});
