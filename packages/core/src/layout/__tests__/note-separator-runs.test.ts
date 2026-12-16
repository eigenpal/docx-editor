// The separator story that each note area draws: per end-note run, for footnotes placed at
// the end, for footnotes moved whole, and for authored separator stories of different heights.
//
// separator (CT_Empty; ECMA-376 Part 1, 17.11.23) separates the body from the notes.
// continuationSeparator (CT_Empty; 17.11.1) separates it from notes "which began on a previous
// page". Footnote placement is pos (CT_FtnPos, ST_FtnPos; 17.11.21), and endnote placement is
// pos (CT_EdnPos, ST_EdnPos; 17.11.22) in the document-wide endnotePr (17.11.4).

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
import type { PageRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

type Kind = 'footnote' | 'endnote';

/**
 * One note of `lines` lines. A kept note is one paragraph whose lines break at `w:br` under
 * `w:keepLines` (17.3.1.14), so it never splits and moves whole when it does not fit.
 */
interface NoteSpec {
  readonly kind: Kind;
  readonly lines: number;
  readonly keepLines?: boolean;
}

interface SectionSpec {
  /** Body paragraphs of one line each. The last one cites the notes. */
  readonly bodyLines: number;
  /** The notes the last paragraph cites, with the line count of each. */
  readonly notes: readonly NoteSpec[];
  /** Body paragraphs after the one that cites the notes. */
  readonly trailingLines?: number;
  /** The section starts on the page where the one before it ends. */
  readonly continuous?: boolean;
  /** Put the final citation inside a table and leave the section mark in the next paragraph. */
  readonly closingTable?: boolean;
  readonly markText?: string;
}

interface DocSpec {
  readonly sections: readonly SectionSpec[];
  readonly footnotePos?: 'pageBottom' | 'sectEnd' | 'docEnd';
  readonly endnotePos?: 'sectEnd' | 'docEnd';
  readonly compatibilityMode?: number;
  /** Lines of text in the separator story and the continuation separator story. */
  readonly separatorLines?: number;
  readonly continuationSeparatorLines?: number;
}

function story(kind: Kind, type: 'separator' | 'continuationSeparator', lines: number): string {
  const mark = `<w:p><w:r><w:${type}/></w:r></w:p>`;
  const text = Array.from(
    { length: lines },
    (_, i) => `<w:p><w:r><w:t>${type} ${i}</w:t></w:r></w:p>`
  ).join('');
  return `<w:${kind} w:type="${type}" w:id="${type === 'separator' ? -1 : 0}">${lines > 0 ? text : mark}</w:${kind}>`;
}

function layoutOf(spec: DocSpec) {
  let nextId = 1;
  const stories: Record<Kind, string[]> = { footnote: [], endnote: [] };
  const sectPr = (continuous: boolean) =>
    `<w:sectPr>${continuous ? '<w:type w:val="continuous"/>' : ''}` +
    `<w:pgSz w:w="12240" w:h="7200"/>` +
    `<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>`;
  const body = spec.sections
    .map((section, n) => {
      const lines = Array.from(
        { length: section.bodyLines - 1 },
        (_, i) => `<w:p><w:r><w:t>S${n} line ${i}</w:t></w:r></w:p>`
      ).join('');
      const refs = section.notes
        .map(({ kind, lines: noteLines, keepLines }) => {
          const id = nextId++;
          const text = (i: number) => `${i === 0 ? `<w:${kind}Ref/>` : ''}<w:t>N${id} ${i}</w:t>`;
          const lineTexts = Array.from({ length: noteLines }, (_, i) => text(i));
          const paragraphs = keepLines
            ? `<w:p><w:pPr><w:keepLines/></w:pPr><w:r>${lineTexts.join('<w:br/>')}</w:r></w:p>`
            : lineTexts.map((line) => `<w:p><w:r>${line}</w:r></w:p>`).join('');
          stories[kind].push(`<w:${kind} w:id="${id}">${paragraphs}</w:${kind}>`);
          return `<w:${kind}Reference w:id="${id}"/>`;
        })
        .join('');
      const last = n === spec.sections.length - 1;
      const next = spec.sections[n + 1];
      const pPr = last ? '' : `<w:pPr>${sectPr(next?.continuous ?? false)}</w:pPr>`;
      const trailing = Array.from(
        { length: section.trailingLines ?? 0 },
        (_, i) => `<w:p><w:r><w:t>S${n} after ${i}</w:t></w:r></w:p>`
      ).join('');
      if (section.closingTable)
        return (
          lines +
          '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
          `<w:tr><w:tc><w:p><w:r><w:t>Cell</w:t>${refs}</w:r></w:p></w:tc></w:tr></w:tbl>` +
          `<w:p>${pPr}${section.markText ? `<w:r><w:t>${section.markText}</w:t></w:r>` : ''}</w:p>`
        );
      if (trailing && pPr) throw new Error('trailing lines only in the last section');
      return `${lines}<w:p>${pPr}<w:r><w:t>S${n} cites</w:t>${refs}</w:r></w:p>${trailing}`;
    })
    .join('');
  const notesPart = (kind: Kind) =>
    `<w:${kind}s xmlns:w="${W}">` +
    story(kind, 'separator', spec.separatorLines ?? 0) +
    story(kind, 'continuationSeparator', spec.continuationSeparatorLines ?? 0) +
    stories[kind].join('') +
    `</w:${kind}s>`;
  const lastContinuous = spec.sections.at(-1)?.continuous ?? false;
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/>` +
        `<Override PartName="/word/endnotes.xml" ContentType="${WML}.endnotes+xml"/>` +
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
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}${sectPr(lastContinuous)}</w:body></w:document>`
    ),
    'word/footnotes.xml': strToU8(notesPart('footnote')),
    'word/endnotes.xml': strToU8(notesPart('endnote')),
  });
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  const footnoteProps = resolveFootnoteProperties({ pos: spec.footnotePos ?? 'pageBottom' });
  // The endnote position is document-wide (endnotePr, 17.11.4): a section-level one is ignored.
  const endnoteProps = resolveEndnoteProperties(undefined, { pos: spec.endnotePos ?? 'docEnd' });
  const mode = spec.compatibilityMode;
  const notes: NotesLayoutInput = {
    footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
    endnotesPart: resolveNotesPart(loaded.package, 'endnote'),
    footnotePropsBySection: spec.sections.map(() => footnoteProps),
    endnotePropsBySection: spec.sections.map(() => endnoteProps),
    documentFootnoteProps: footnoteProps,
    documentEndnoteProps: endnoteProps,
    measurer: createFixedMeasurer(),
    producer: 'note-separator-runs',
    ...(mode !== undefined ? { compatibilityMode: mode } : {}),
  };
  return layoutSemanticDocument(part, 1, {
    measurer: notes.measurer,
    notes,
    producer: 'note-separator-runs',
    ...(mode !== undefined ? { compatibilityMode: mode } : {}),
  });
}

/** The pages that hold notes in the area of `area`, with their separator kinds from the top. */
function separatorsByPage(pages: readonly PageRecord[], area: 'footnotes' | 'endnotes') {
  return pages
    .filter((page) => (page[area]?.notes.length ?? 0) > 0)
    .map((page) => [
      page.index,
      [page[area]!.separator, ...(page[area]!.laterSeparators ?? [])].map((sep) => sep?.kind),
    ]);
}

/** The scope ids of the notes on each page of the area. */
function notesByPage(pages: readonly PageRecord[], area: 'footnotes' | 'endnotes') {
  return new Map(
    pages
      .filter((page) => (page[area]?.notes.length ?? 0) > 0)
      .map((page) => [page.index, page[area]!.notes.map((note) => note.scopeId)])
  );
}

function bodyBottom(page: PageRecord): number {
  return Math.max(...page.fragments.map((fragment) => fragment.box.y + fragment.box.height));
}

function bodyLineCount(page: PageRecord): number {
  let count = 0;
  for (const fragment of page.fragments) {
    if (fragment.kind === 'paragraph') count += fragment.lines.length;
  }
  return count;
}

describe('end-note runs', () => {
  test('section endnotes follow the table when a legacy closing paragraph contains only its mark', () => {
    const firstPage = (mode: number, markText = '', endnotePos: 'sectEnd' | 'docEnd' = 'sectEnd') =>
      layoutOf({
        sections: [
          { bodyLines: 1, notes: [{ kind: 'endnote', lines: 1 }], closingTable: true, markText },
          { bodyLines: 1, notes: [] },
        ],
        compatibilityMode: mode,
        endnotePos,
      }).pages[0]!;
    for (const mode of [11, 12, 14]) {
      const first = firstPage(mode);
      const table = first.fragments[0]!;
      expect(table.kind).toBe('table');
      expect(first.fragments.at(-1)?.outOfFlow).toBe(true);
      expect(first.endnotes?.box.y).toBeCloseTo(
        first.contentBox.y + table.box.y + table.box.height,
        5
      );
    }
    for (const first of [firstPage(15), firstPage(14, 'Text'), firstPage(14, '', 'docEnd')]) {
      expect(first.fragments.at(-1)?.outOfFlow).not.toBe(true);
    }
  });

  // Each section's run draws the separator on its first page and the continuation separator
  // on every later page of the run, in every compatibility mode.
  test('two sectEnd runs that split each start with the separator', () => {
    for (const mode of [undefined, 14, 15]) {
      const layout = layoutOf({
        sections: [
          { bodyLines: 12, notes: [{ kind: 'endnote', lines: 20 }] },
          { bodyLines: 12, notes: [{ kind: 'endnote', lines: 20 }] },
        ],
        endnotePos: 'sectEnd',
        compatibilityMode: mode,
      });
      const byPage = notesByPage(layout.pages, 'endnotes');
      const runOf = (scopeId: string) =>
        separatorsByPage(layout.pages, 'endnotes').filter(([index]) =>
          byPage.get(index as number)!.includes(scopeId)
        );
      for (const scopeId of ['endnote:1', 'endnote:2']) {
        const run = runOf(scopeId);
        expect(run.length).toBeGreaterThan(1);
        expect(run.map(([, kinds]) => kinds)).toEqual([
          ['separator'],
          ...run.slice(1).map(() => ['continuationSeparator']),
        ]);
      }
    }
  });

  test('a run after one that fills whole overflow pages keeps its notes', () => {
    // Both sections end on page 0. The first run fills page 1 and continues on page 2, so the
    // second run starts below it on page 2 and continues on a new page.
    for (const mode of [undefined, 14, 15]) {
      const layout = layoutOf({
        sections: [
          { bodyLines: 10, notes: [{ kind: 'endnote', lines: 60 }] },
          { bodyLines: 2, notes: [{ kind: 'endnote', lines: 22 }], continuous: true },
        ],
        endnotePos: 'sectEnd',
        compatibilityMode: mode,
      });
      const byPage = notesByPage(layout.pages, 'endnotes');
      const pagesOf = (scopeId: string) =>
        [...byPage].filter(([, ids]) => ids.includes(scopeId)).map(([index]) => index);
      const second = pagesOf('endnote:2');
      expect(pagesOf('endnote:1').length).toBeGreaterThan(2);
      expect(second.length).toBeGreaterThan(1);
      expect(second[0]).toBe(pagesOf('endnote:1').at(-1));
      const kinds = new Map(separatorsByPage(layout.pages, 'endnotes'));
      // The second run opens below the first run's last piece with its own separator.
      expect(kinds.get(second[0]!)).toEqual(['continuationSeparator', 'separator']);
      for (const index of second.slice(1)) {
        expect(kinds.get(index)).toEqual(['continuationSeparator']);
      }
    }
  });

  test('two runs that end on one page keep both separators, each above its own notes', () => {
    const layout = layoutOf({
      sections: [
        { bodyLines: 2, notes: [{ kind: 'endnote', lines: 2 }] },
        { bodyLines: 2, notes: [{ kind: 'endnote', lines: 2 }], continuous: true },
      ],
      endnotePos: 'sectEnd',
    });
    expect(separatorsByPage(layout.pages, 'endnotes')).toEqual([[0, ['separator', 'separator']]]);
    const area = layout.pages[0]!.endnotes!;
    const [first, second] = area.notes as [
      (typeof area.notes)[number],
      (typeof area.notes)[number],
    ];
    const later = area.laterSeparators![0]!;
    // The first separator stays at the top of the area, above the first run's note.
    expect(area.separator!.box.y).toBeGreaterThanOrEqual(area.box.y - 0.001);
    expect(area.separator!.box.y + area.separator!.box.height).toBeLessThanOrEqual(
      first.box.y + 0.001
    );
    // The second separator sits between the two runs.
    expect(later.box.y).toBeGreaterThanOrEqual(first.box.y + first.box.height - 0.001);
    expect(later.box.y + later.box.height).toBeLessThanOrEqual(second.box.y + 0.001);
    expect(area.box.y + area.box.height).toBeGreaterThanOrEqual(
      second.box.y + second.box.height - 0.001
    );
  });
});

describe('footnotes placed at the end of the document or section', () => {
  // They go through the end-note placement and keep the rule of that placement in every
  // compatibility mode: the continuation separator on a page after one that placed notes of
  // the run, and the separator again after a page with no room.
  test('a continuation page draws the continuation separator in every mode', () => {
    for (const pos of ['docEnd', 'sectEnd'] as const) {
      for (const mode of [undefined, 14, 15]) {
        const layout = layoutOf({
          sections: [{ bodyLines: 12, notes: [{ kind: 'footnote', lines: 20 }] }],
          footnotePos: pos,
          compatibilityMode: mode,
        });
        const pages = separatorsByPage(layout.pages, 'endnotes');
        expect(pages.length).toBeGreaterThan(1);
        expect(pages[0]![1]).toEqual(['separator']);
        for (const [, kinds] of pages.slice(1)) expect(kinds).toEqual(['continuationSeparator']);
      }
    }
  });

  test('a page where a footnote opens whole after placed notes draws the continuation separator', () => {
    for (const mode of [undefined, 14, 15]) {
      // The first footnote fills the rest of page 0; the second one opens whole on page 1.
      const layout = layoutOf({
        sections: [
          {
            bodyLines: 12,
            notes: [
              { kind: 'footnote', lines: 7 },
              { kind: 'footnote', lines: 3, keepLines: true },
            ],
          },
        ],
        footnotePos: 'docEnd',
        compatibilityMode: mode,
      });
      const byPage = notesByPage(layout.pages, 'endnotes');
      expect(byPage.get(0)).toEqual(['footnote:1']);
      expect(byPage.get(1)).toEqual(['footnote:2']);
      expect(separatorsByPage(layout.pages, 'endnotes')).toEqual([
        [0, ['separator']],
        [1, ['continuationSeparator']],
      ]);
    }
  });
});

describe('a footnote moved whole to the next page', () => {
  // A page that takes a carried footnote draws the continuation separator before mode 15, also
  // when the footnote moved whole. From mode 15 on it draws the separator.
  test('draws the separator kind of the compatibility mode', () => {
    for (const [mode, kind] of [
      [undefined, 'continuationSeparator'],
      [12, 'continuationSeparator'],
      [14, 'continuationSeparator'],
      [15, 'separator'],
    ] as const) {
      // The first footnote ends on page 0, and the kept second one has no room there.
      const layout = layoutOf({
        sections: [
          {
            bodyLines: 1,
            notes: [
              { kind: 'footnote', lines: 20 },
              { kind: 'footnote', lines: 3, keepLines: true },
            ],
          },
        ],
        compatibilityMode: mode,
      });
      expect(notesByPage(layout.pages, 'footnotes')).toEqual(
        new Map([
          [0, ['footnote:1']],
          [1, ['footnote:2']],
        ])
      );
      expect(layout.pages[1]!.footnotes!.notes[0]!.continuation).toBeUndefined();
      expect(separatorsByPage(layout.pages, 'footnotes')).toEqual([
        [0, ['separator']],
        [1, [kind]],
      ]);
    }
  });
});

describe('authored separator stories of different heights', () => {
  // The continuation page draws the separator from mode 15 on and the continuation separator
  // before it. The chosen story sets the height of the area and the room left for the body.
  test('the continuation page takes the height of the story it draws', () => {
    const results = [14, 15].map((mode) => {
      const layout = layoutOf({
        sections: [{ bodyLines: 10, trailingLines: 30, notes: [{ kind: 'footnote', lines: 18 }] }],
        compatibilityMode: mode,
        separatorLines: 1,
        continuationSeparatorLines: 4,
      });
      const page = layout.pages.find((candidate) =>
        candidate.footnotes?.notes.some((note) => note.continuation === true)
      )!;
      expect(page).toBeDefined();
      const area = page.footnotes!;
      const notesHeight = area.notes.reduce((sum, note) => sum + note.box.height, 0);
      // The area holds the separator story and the notes, and the body ends above it.
      expect(area.box.height).toBeCloseTo(area.separator!.box.height + notesHeight, 3);
      expect(bodyBottom(page)).toBeLessThanOrEqual(area.box.y + 0.001);
      return { page, area, notesHeight };
    });
    const [legacy, modern] = results as [(typeof results)[number], (typeof results)[number]];
    expect(legacy.area.separator!.kind).toBe('continuationSeparator');
    expect(modern.area.separator!.kind).toBe('separator');
    // One line of separator story against four.
    expect(legacy.area.separator!.box.height).toBeCloseTo(4 * modern.area.separator!.box.height, 3);
    // The same carried lines, so the three extra lines of the continuation separator story
    // come out of the body on the continuation page.
    expect(legacy.notesHeight).toBeCloseTo(modern.notesHeight, 3);
    expect(bodyLineCount(modern.page) - bodyLineCount(legacy.page)).toBe(3);
  });
});
