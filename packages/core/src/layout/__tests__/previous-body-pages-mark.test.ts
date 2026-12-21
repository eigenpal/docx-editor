// A resumed body pass does not read the earlier pages to find note-only sheets.
//
// A body pass marks the page list it builds, because it never mints a note sheet. Publication
// carries the mark through wrappers that keep each sheet in place. `previousBodyLayout` then
// returns a marked layout without reading a page. A list without the mark, such as one a notes
// pass published, is still read and loses its note sheets. After each generated edit, Undo,
// and Redo, the retained session must publish exactly the pages that a fresh pass publishes.
import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { TreePackageStore } from '../../store/store/tree-package-store.ts';
import { carryLayoutReadCaches } from '../layout-read-caches.ts';
import { TreeDocumentStore } from '../../store/index.ts';
import type { OoxmlElement, OoxmlPart, TreeDocOp } from '../../store/index.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { createLayoutSession, type LayoutSession } from '../layout-session.ts';
import { previousBodyLayout } from '../previous-body-pages.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type { PageRecord, SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const perPage = 8;

// ECMA-376 Part 1: w:p (CT_P, 17.3.1.22) with w:pageBreakBefore (CT_OnOff, 17.3.1.23) on every
// eighth paragraph, so most page breaks do not depend on font metrics. A w:tbl (CT_Tbl,
// 17.4.37) follows paragraph 2 and paragraph count - 6. With `notes`, the last paragraph cites
// a w:footnote (CT_FtnEdn, 17.11.10) through w:footnoteReference (CT_FtnEdnRef, 17.11.14)
// that is longer than a page, so the notes pass adds note-only sheets after the body.
function documentBytes(
  count: number,
  notes: boolean,
  sections: 'normal' | 'center' | 'several' = 'normal'
): Uint8Array {
  const table = (label: string) =>
    '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    Array.from(
      { length: 2 },
      (_, row) =>
        '<w:tr>' +
        Array.from(
          { length: 2 },
          (_, cell) =>
            '<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>' +
            `<w:p><w:r><w:t>${label} ${row} ${cell}</w:t></w:r></w:p></w:tc>`
        ).join('') +
        '</w:tr>'
    ).join('') +
    '</w:tbl>';
  const body: string[] = [];
  for (let i = 0; i < count; i += 1) {
    // w:sectPr (CT_SectPr, ECMA-376 Part 1 §17.6.18) ends a non-final section.
    const brk =
      sections === 'several' && i === count / 2 - 1
        ? '<w:pPr><w:sectPr/></w:pPr>'
        : i && i % perPage === 0
          ? '<w:pPr><w:pageBreakBefore/></w:pPr>'
          : '';
    const cite = notes && i === count - 1 ? '<w:r><w:footnoteReference w:id="1"/></w:r>' : '';
    body.push(`<w:p>${brk}<w:r><w:t>paragraph ${i}</w:t></w:r>${cite}</w:p>`);
    if (i === 2) body.push(table('early'));
    if (i === count - 6) body.push(table('late'));
  }
  const page =
    '<w:pgSz w:w="4000" w:h="6000"/>' +
    '<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0" w:footer="0"/>' +
    // w:vAlign (CT_VerticalJc, §17.6.23) in the final w:sectPr (CT_SectPr, §17.6.17).
    (sections === 'center' ? '<w:vAlign w:val="center"/>' : '');
  const separator = (type: string, id: number) =>
    `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:r><w:${type}/></w:r></w:p></w:footnote>`;
  const note = Array.from({ length: 80 }, (_, i) => `<w:p><w:r><w:t>note ${i}</w:t></w:r></w:p>`);
  const footnoteType =
    'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (notes ? `<Override PartName="/word/footnotes.xml" ContentType="${footnoteType}"/>` : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        (notes ? `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/>` : '') +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join('')}` +
        `<w:sectPr>${page}</w:sectPr></w:body></w:document>`
    ),
    ...(notes
      ? {
          'word/footnotes.xml': strToU8(
            `<w:footnotes xmlns:w="${W}">${separator('separator', -1)}` +
              `${separator('continuationSeparator', 0)}` +
              `<w:footnote w:id="1">${note.join('')}</w:footnote></w:footnotes>`
          ),
        }
      : {}),
  });
}

const measurer = createFixedMeasurer(5, 12);

function lay(
  part: OoxmlPart,
  footnotesPart: OoxmlPart | null,
  revision: number,
  session?: LayoutSession
): SemanticLayout {
  const footnoteProps = resolveFootnoteProperties(undefined, undefined);
  const endnoteProps = resolveEndnoteProperties(undefined, undefined);
  return layoutSemanticDocument(part, revision, {
    measurer,
    ...(footnotesPart
      ? {
          notes: {
            footnotesPart,
            endnotesPart: null,
            footnotePropsBySection: [footnoteProps],
            endnotePropsBySection: [endnoteProps],
            documentFootnoteProps: footnoteProps,
            documentEndnoteProps: endnoteProps,
            measurer,
            producer: 'previous-body-pages-mark',
          },
        }
      : {}),
    ...(session ? { session } : {}),
    producer: 'previous-body-pages-mark',
  });
}

function blocksOf(part: OoxmlPart): OoxmlElement[] {
  const body = part.root.children.find(
    (child): child is OoxmlElement => child.kind !== 'textValue' && child.localName === 'body'
  );
  const children: readonly OoxmlPart['root']['children'][number][] =
    body && 'children' in body ? body.children : [];
  return children.filter((child): child is OoxmlElement => child.kind !== 'textValue');
}
const paragraphs = (part: OoxmlPart) => blocksOf(part).filter((b) => b.localName === 'p');
const tables = (part: OoxmlPart) => blocksOf(part).filter((b) => b.localName === 'tbl');
function firstCellParagraph(table: OoxmlElement): OoxmlElement {
  const find = (node: OoxmlElement): OoxmlElement | undefined => {
    for (const child of node.children) {
      if (child.kind === 'textValue') continue;
      if (child.localName === 'p') return child;
      const found = find(child);
      if (found) return found;
    }
    return undefined;
  };
  return find(table)!;
}

/** Counts the reads of each slot of `pages` that `previous-body-pages.ts` makes. */
function watchPageReads(pages: readonly PageRecord[]): {
  reads: () => number;
  restore: () => void;
} {
  const slots = pages.map((_, i) => Object.getOwnPropertyDescriptor(pages, i)!);
  let reads = 0;
  slots.forEach((slot, i) =>
    Object.defineProperty(pages, i, {
      configurable: true,
      enumerable: slot.enumerable,
      get() {
        if (new Error().stack?.includes('previous-body-pages.ts')) reads += 1;
        return slot.value;
      },
    })
  );
  return {
    reads: () => reads,
    restore: () => slots.forEach((slot, i) => Object.defineProperty(pages, i, slot)),
  };
}

type Step = { label: string; ops?: (part: OoxmlPart) => TreeDocOp[]; history?: 'undo' | 'redo' };

const steps: readonly Step[] = [
  {
    label: 'suffix text',
    ops: (part) => {
      const list = paragraphs(part);
      return [{ op: 'insertText', paragraphId: list[list.length - 3]!.id, offset: 0, text: 'x ' }];
    },
  },
  { label: 'undo suffix text', history: 'undo' },
  { label: 'redo suffix text', history: 'redo' },
  {
    // ECMA-376 Part 1: w:b (CT_OnOff, 17.3.2.1) on a run of the third-last paragraph.
    label: 'suffix bold',
    ops: (part) => {
      const list = paragraphs(part);
      return [
        {
          op: 'setRunProperties',
          paragraphId: list[list.length - 3]!.id,
          start: 1,
          end: 5,
          properties: [{ localName: 'b' }],
        },
      ];
    },
  },
  { label: 'undo suffix bold', history: 'undo' },
  { label: 'redo suffix bold', history: 'redo' },
  {
    label: 'suffix split',
    ops: (part) => {
      const list = paragraphs(part);
      return [{ op: 'splitParagraph', paragraphId: list[list.length - 2]!.id, offset: 4 }];
    },
  },
  {
    label: 'suffix join',
    ops: (part) => {
      const list = paragraphs(part);
      const [a, b] = [list[list.length - 4]!, list[list.length - 3]!];
      return [{ op: 'joinParagraphs', firstId: a.id, secondId: b.id }];
    },
  },
  { label: 'undo suffix join', history: 'undo' },
  {
    label: 'suffix table cell text',
    ops: (part) => {
      const late = tables(part)[1]!;
      return [{ op: 'insertText', paragraphId: firstCellParagraph(late).id, offset: 0, text: 'y' }];
    },
  },
  {
    label: 'move the early table to the suffix',
    ops: (part) => {
      const list = paragraphs(part);
      return [
        { op: 'moveTable', tableId: tables(part)[0]!.id, beforeBlockId: list[list.length - 3]!.id },
      ];
    },
  },
  { label: 'undo the move', history: 'undo' },
  { label: 'redo the move', history: 'redo' },
  {
    label: 'delete a suffix paragraph',
    ops: (part) => {
      const list = paragraphs(part);
      return [{ op: 'deleteBlock', blockId: list[list.length - 5]!.id }];
    },
  },
  {
    label: 'first paragraph text',
    ops: (part) => [
      { op: 'insertText', paragraphId: paragraphs(part)[0]!.id, offset: 0, text: 'z ' },
    ],
  },
  { label: 'undo first paragraph text', history: 'undo' },
];

describe('a resumed body pass and note-only sheets', () => {
  for (const notes of [false, true]) {
    test(`edits, Undo, and Redo ${notes ? 'with' : 'without'} note-only sheets`, () => {
      const loaded = readOoxmlPackage(documentBytes(256, notes));
      if (!loaded.ok) throw new Error(loaded.reason);
      const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
      const footnotesPart = notes ? resolveNotesPart(loaded.package, 'footnote') : null;
      const store = new TreeDocumentStore(part);
      const session = createLayoutSession();
      let revision = 1;
      const opened = lay(store.part, footnotesPart, revision, session);
      const sheets = (layout: SemanticLayout) =>
        layout.pages.filter((page) => page.noteStream !== undefined).length;
      expect(opened.pages.length).toBeGreaterThanOrEqual(256 / perPage);
      expect(sheets(opened) > 0).toBe(notes);
      const mismatches: string[] = [];
      for (const step of steps) {
        if (step.history) expect(store[step.history]()).not.toBeNull();
        else {
          const result = store.transact((tx) => {
            for (const op of step.ops!(store.part)) tx.apply(op);
          });
          expect(result.ok, step.label).toBe(true);
        }
        revision += 1;
        const previous = session.previous!;
        const watch = watchPageReads(previous.pages);
        let warm: SemanticLayout;
        try {
          warm = lay(store.part, footnotesPart, revision, session);
        } finally {
          watch.restore();
        }
        // A published body list carries the mark. A list with note sheets has to be read.
        if (notes) expect(watch.reads(), step.label).toBeGreaterThan(0);
        else expect(watch.reads(), step.label).toBe(0);
        const fresh = lay(store.part, footnotesPart, revision);
        expect(sheets(warm) > 0, step.label).toBe(notes);
        if (JSON.stringify(warm.pages) !== JSON.stringify(fresh.pages)) mismatches.push(step.label);
      }
      expect(mismatches).toEqual([]);
    }, 120000);
  }

  test('a removed note stops contributing overflow sheets until Undo restores it', () => {
    const loaded = readOoxmlPackage(documentBytes(64, true));
    if (!loaded.ok) throw new Error(loaded.reason);
    const pkg = loaded.package;
    const store = new TreePackageStore(pkg, pkg.parts.get(pkg.mainDocumentPart)!);
    const session = createLayoutSession();
    let revision = 0;
    const check = (withSheets: boolean) => {
      const current = store.currentPackage();
      const part = current.parts.get(current.mainDocumentPart)!;
      const notes = resolveNotesPart(current, 'footnote');
      const warm = lay(part, notes, ++revision, session);
      expect(warm.pages.some((p) => p.noteStream !== undefined)).toBe(withSheets);
      expect(warm.pages).toEqual(lay(part, notes, revision).pages);
      expect(
        previousBodyLayout(session.previous)!.pages.every((p) => p.noteStream === undefined)
      ).toBe(true);
    };
    check(true);
    expect(store.applyLifecycleOp({ op: 'deleteNote', noteKind: 'footnote', noteId: 1 }).ok).toBe(
      true
    );
    check(false);
    store.undo();
    check(true);
    store.redo();
    check(false);
  });

  for (const kind of ['center', 'several'] as const) {
    test(`the retained and published lists keep the body mark with section layout ${kind}`, () => {
      const loaded = readOoxmlPackage(documentBytes(64, false, kind));
      if (!loaded.ok) throw new Error(loaded.reason);
      const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
      const session = createLayoutSession();
      const shown = lay(part, null, 1, session);
      const retained = session.previous!;
      if (kind === 'center') expect(shown.pages).not.toBe(retained.pages);
      // A relabeled list can also have distinct pages before alignment.
      const copy = { ...retained, pages: [...retained.pages] };
      carryLayoutReadCaches(retained, shown, copy);
      for (const layout of [retained, shown, copy]) {
        const watch = watchPageReads(layout.pages);
        try {
          expect(previousBodyLayout(layout)).toBe(layout);
          expect(watch.reads()).toBe(0);
        } finally {
          watch.restore();
        }
      }
    });
  }

  test('a list without the mark is read once, and loses its note sheets', () => {
    for (const notes of [false, true]) {
      const loaded = readOoxmlPackage(documentBytes(64, notes));
      if (!loaded.ok) throw new Error(loaded.reason);
      const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
      const footnotesPart = notes ? resolveNotesPart(loaded.package, 'footnote') : null;
      const published = lay(part, footnotesPart, 1);
      // A copy that no pass built: the cold path reads it.
      const copy: SemanticLayout = { ...published, pages: [...published.pages] };
      const first = watchPageReads(copy.pages);
      const body = previousBodyLayout(copy)!;
      first.restore();
      expect(first.reads()).toBeGreaterThan(0);
      const expected = copy.pages.filter((page) => page.noteStream === undefined).length;
      expect(body.pages.length).toBe(expected);
      expect(body.pages.every((page, index) => page.index === index)).toBe(true);
      expect(body === copy).toBe(!notes);
      // The answer is kept: a second request reads no page.
      const second = watchPageReads(copy.pages);
      expect(previousBodyLayout(copy)).toBe(body);
      second.restore();
      expect(second.reads()).toBe(0);
      // The stripped list is a body list.
      const third = watchPageReads(body.pages);
      expect(previousBodyLayout(body)).toBe(body);
      third.restore();
      expect(third.reads()).toBe(0);
    }
  });
});
