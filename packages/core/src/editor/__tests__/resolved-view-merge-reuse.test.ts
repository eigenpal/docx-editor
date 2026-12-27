// An edit keeps the merged paragraphs that it does not change.
//
// A tracked paragraph mark (w:ins or w:del in w:pPr/w:rPr, CT_TrackChange, ECMA-376 Part 1
// §§17.13.5.20 and 17.13.5.15) joins its paragraph to the next one in a resolved view. The
// Original view joins inserted marks and the Proposed view joins deleted marks. An edit to
// one group must not break the other groups into lines again, and every result must equal
// the saved document opened again.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createFixedMeasurer, type SemanticLayout } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { paragraphTextOf } from '../../store/store/tree-op-apply.ts';
import { measuredParagraphTestRecorder } from '../../layout/paragraph-break-request.ts';
import type { BlockFragmentRecord, SourceRange } from '../../layout/semantic-records.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx } from './paginated-surface-fixtures.ts';

type View = 'original' | 'proposed';
const MARK = { original: 'ins', proposed: 'del' } as const;
const VIEWS: readonly View[] = ['original', 'proposed'];
const SECTION =
  '<w:sectPr><w:pgSz w:w="12240" w:h="8000"/><w:pgMar w:top="720" w:bottom="720" ' +
  'w:left="1440" w:right="1440" w:header="300" w:footer="300" w:gutter="0"/></w:sectPr>';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string, mark = '', author = 'Ada') =>
  `<w:p>${mark ? `<w:pPr><w:rPr><w:${mark} w:id="1" w:author="${author}"/></w:rPr></w:pPr>` : ''}${content}</w:p>`;
const text = (value: string, mark = '', author = 'Ada') => p(run(value), mark, author);
const group = (name: string, mark: string, parts = 4) =>
  Array.from({ length: parts }, (_, i) =>
    text(`${name} part ${i} has several words of text. `, mark)
  ).join('') + text(`${name} ends here.`);
const tableRows = (...rows: string[][]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>' +
  `${'<w:gridCol w:w="4000"/>'.repeat(rows[0]!.length)}</w:tblGrid>${rows
    .map(
      (cells) =>
        `<w:tr>${cells
          .map((cell) => `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${cell}</w:tc>`)
          .join('')}</w:tr>`
    )
    .join('')}</w:tbl>`;
const table = (...cells: string[]) => tableRows(cells);

/**
 * Groups in the body, with cells and nested cells that also hold groups. The last row of each
 * table moves when the row above grows. Its joined text belongs to a paragraph that is not the
 * last one of the group.
 */
const report = (groups: number, mark: string) =>
  text('Opening paragraph.') +
  Array.from(
    { length: groups },
    (_, g) =>
      group(`Group ${g}`, mark) +
      (g % 4 === 3
        ? tableRows(
            [
              group(`Cell ${g}`, mark, 2) + table(group(`Nested ${g}`, mark, 2)) + '<w:p/>',
              group(`Beside ${g}`, mark, 2),
            ],
            [text(`Moved ${g}`, mark) + '<w:p/>', text(`Next to ${g}`)]
          ) + text(`After table ${g}.`)
        : '')
  ).join('') +
  text('Closing paragraph.');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** A body with one footnote, and a header. Both stories hold `paragraphs`. */
function storiesDocx(paragraphs: string): Uint8Array {
  const part = (root: string, content: string) =>
    strToU8(`<w:${root} xmlns:w="${W}" xmlns:r="${R}">${content}</w:${root}>`);
  const rels = (entries: string) =>
    strToU8(`<Relationships xmlns="${PACKAGE}/relationships">${entries}</Relationships>`);
  const override = (name: string, kind: string) =>
    `<Override PartName="/word/${name}.xml" ContentType="${TYPE}.${kind}+xml"/>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${PACKAGE}/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        override('document', 'document.main') +
        override('header1', 'header') +
        override('footnotes', 'footnotes') +
        '</Types>'
    ),
    '_rels/.rels': rels(
      `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/>`
    ),
    'word/_rels/document.xml.rels': rels(
      `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rIdN" Type="${R}/footnotes" Target="footnotes.xml"/>`
    ),
    'word/header1.xml': part('hdr', paragraphs),
    'word/footnotes.xml': part('footnotes', `<w:footnote w:id="2">${paragraphs}</w:footnote>`),
    'word/document.xml': part(
      'document',
      `<w:body>${p(`${run('Body')}<w:r><w:footnoteReference w:id="2"/></w:r>`)}` +
        SECTION.replace(
          '<w:sectPr>',
          '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/>'
        ) +
        '</w:body>'
    ),
  });
}

function open(bytes: Uint8Array, view: View) {
  const container = document.body.appendChild(document.createElement('div'));
  const opened = mountPaginatedSurface(container, bytes, {
    revisionDisplayMode: view,
    measurer: createFixedMeasurer(6, 14),
  });
  if (!opened.ok) throw new Error(opened.reason);
  opened.surface.layout();
  return {
    surface: opened.surface,
    close() {
      opened.surface.destroy();
      container.remove();
    },
  };
}

function withSurface(body: string, view: View, check: (surface: PaginatedSurface) => void) {
  const { surface, close } = open(docx(body + SECTION), view);
  try {
    check(surface);
  } finally {
    close();
  }
}

/**
 * Every box, text, and source range in layout order. A saved copy has other node ids, so a
 * range names its paragraph by the position in the document, with UTF-16 offsets.
 */
function geometry(surface: PaginatedSurface) {
  const layout: SemanticLayout = surface.layout();
  const positions = new Map(surface.session.paragraphIds().map((id, index) => [id, index]));
  const source = (range: SourceRange) => [positions.get(range.paragraphId), range.start, range.end];
  const blocks = (list: readonly BlockFragmentRecord[]): unknown[] =>
    list.map((block) =>
      block.kind === 'paragraph'
        ? [
            block.box,
            block.lines.map((line) => [
              line.box,
              source(line.range),
              line.spans.map((span) => [span.text, span.box, source(span.range)]),
            ]),
          ]
        : [block.box, block.rows.map((row) => row.cells.map((c) => [c.box, blocks(c.blocks)]))]
    );
  return layout.pages.map((page) => blocks(page.fragments));
}

function expectSameAsReopened(surface: PaginatedSurface, view: View) {
  const saved = open(writeOoxmlPackage(surface.session.currentPackage()), view);
  try {
    expect(geometry(surface)).toEqual(geometry(saved.surface));
  } finally {
    saved.close();
  }
}

const shown = (surface: PaginatedSurface) => JSON.stringify(geometry(surface));

/** The text of each line of the body paragraphs. */
const bodyLines = (surface: PaginatedSurface) =>
  surface
    .layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((block) => (block.kind === 'paragraph' ? block.lines : []))
    .map((line) => line.spans.map((span) => span.text).join(''));

function caret(surface: PaginatedSurface, needle: string, offset = 2) {
  const id = surface.session
    .paragraphIds()
    .find((candidate) => paragraphTextOf(surface.session.part(), candidate)?.startsWith(needle));
  if (!id) throw new Error(`no paragraph starts with ${needle}`);
  const at = { paragraphId: id, offset };
  surface.setSelection({ anchor: at, head: at });
}

/** The paragraphs that `edit` broke into lines, and the pages that it kept. */
function work(surface: PaginatedSurface, edit: () => void) {
  const before = surface.layout().pages;
  const recorder = measuredParagraphTestRecorder();
  try {
    edit();
    const pages = surface.layout().pages;
    return {
      broken: recorder.paragraphIds.length,
      moved: pages.filter((page) => !before.includes(page)).length,
    };
  } finally {
    recorder.dispose();
  }
}

describe.each(VIEWS)('typing in the %s view', (view) => {
  // The larger document has four times the groups. The work must not grow with it.
  test.each([4, 16])('breaks one paragraph again with %i groups', (groups) => {
    withSurface(report(groups, MARK[view]), view, (surface) => {
      const places = [
        'Group 0 part 1',
        `Group ${groups / 2} part 0`,
        `Group ${groups - 1} ends`,
        'Cell 3 part 1',
        'Nested 3 part 1',
        'Closing',
      ];
      for (const place of places) {
        caret(surface, place);
        surface.type('a');
        const typed = work(surface, () => surface.type('b'));
        expect([place, typed.broken]).toEqual([place, 1]);
        expect(typed.moved).toBeLessThanOrEqual(2);
      }
      expectSameAsReopened(surface, view);
    });
  });

  test('a split, a join, Undo, and Redo equal the saved document', () => {
    withSurface(report(4, MARK[view]), view, (surface) => {
      const steps: (() => void)[] = [
        () => {
          caret(surface, 'Group 1 part 1', 5);
          surface.splitParagraph();
        },
        () => surface.type('c'),
        () => {
          caret(surface, 'Group 2 part 0', 0);
          surface.deleteBackward();
        },
        () => surface.undo(),
        () => surface.undo(),
        () => surface.redo(),
        () => {
          caret(surface, 'Beside 3 part 1', 3);
          surface.splitParagraph();
        },
        () => surface.undo(),
      ];
      for (const step of steps) {
        step();
        expectSameAsReopened(surface, view);
      }
    });
  });

  test('each member of a group changes the merged line', () => {
    withSurface(
      text('one ', MARK[view]) + text('two ', MARK[view]) + text('three') + text('End.'),
      view,
      (surface) => {
        for (const [needle, line] of [
          ['one', 'onAe two three'],
          ['two', 'onAe twAo three'],
          ['three', 'onAe twAo thAree'],
        ] as const) {
          caret(surface, needle);
          surface.type('A');
          expect(bodyLines(surface)).toEqual([line, 'End.']);
          expectSameAsReopened(surface, view);
        }
      }
    );
  });

  test('switching views and hiding an author shows the right groups', () => {
    const other = view === 'original' ? 'proposed' : 'original';
    // A mark that is inserted and then deleted joins in both views.
    const both =
      '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="Ada"/><w:del w:id="2" w:author="Bob"/>' +
      `</w:rPr></w:pPr>${run('Both ')}</w:p>`;
    const body =
      both + text('views.') + text('Hidden ', MARK[view], 'Bob') + text('mark.') + text('End.');
    // Hiding an author accepts the author's changes, so an inserted mark stays.
    const joined = ['Both views.', 'Hidden mark.', 'End.'];
    const hidden = view === 'original' ? ['Both views.', 'Hidden ', 'mark.', 'End.'] : joined;
    withSurface(body, view, (surface) => {
      const first = shown(surface);
      expect(bodyLines(surface)).toEqual(joined);
      for (let round = 0; round < 2; round += 1) {
        surface.setRevisionDisplayMode(other);
        expectSameAsReopened(surface, other);
        surface.setRevisionDisplayMode('all-markup');
        surface.setRevisionDisplayMode(view);
        expect(shown(surface)).toBe(first);
        surface.setRevisionAuthorVisible('Bob', false);
        expect(bodyLines(surface)).toEqual(hidden);
        surface.setRevisionAuthorVisible('Bob', true);
        expect(shown(surface)).toBe(first);
      }
    });
  });

  test.each([
    ['header', { kind: 'headerFooter', rId: 'rIdH' }, { kind: 'headerFooter', rId: 'rIdH' }],
    ['footnote', { kind: 'note', id: 'footnote:2' }, { kind: 'notesPart', noteKind: 'footnote' }],
  ] as const)('an edit in a %s reaches its joined line', (story, scope, storyScope) => {
    const linesIn = (surface: PaginatedSurface) => {
      const page = surface.layout().pages[0]!;
      const blocks =
        story === 'header'
          ? (page.header?.fragments ?? [])
          : (page.footnotes?.notes.flatMap((note) => note.fragments) ?? []);
      return blocks
        .flatMap((block) => (block.kind === 'paragraph' ? block.lines : []))
        .map((line) => line.spans.map((span) => span.text).join(''));
    };
    const mark = MARK[view];
    const { surface, close } = open(
      storiesDocx(text('one ', mark) + text('two') + text('three ', mark) + text('four')),
      view
    );
    try {
      const start = linesIn(surface);
      expect(start.join('|')).toContain('one two');
      expect(surface.setActiveScope(scope)).toBe(true);
      const paragraphId = surface.session.paragraphIdsIn(storyScope)[0]!;
      const at = { paragraphId, offset: 1 };
      surface.setSelection({ anchor: at, head: at });
      surface.type('X');
      const typed = start.map((line) => line.replace('one two', 'oXne two'));
      expect(linesIn(surface)).toEqual(typed);
      const saved = open(writeOoxmlPackage(surface.session.currentPackage()), view);
      try {
        expect(linesIn(saved.surface)).toEqual(typed);
      } finally {
        saved.close();
      }
      surface.undo();
      expect(linesIn(surface)).toEqual(start);
    } finally {
      close();
    }
  });

  // REF (ECMA-376 Part 1 §17.16.5.51) shows the text of a bookmark. A table cell collects
  // fields per paragraph, so an unchanged group can hold a field with a new value. These cases
  // have one editor. A collaboration session keys line breaks by content, not by node.
  const reference = (mark: string) =>
    p(
      `${run('See ')}<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        '<w:r><w:instrText xml:space="preserve"> REF Mark </w:instrText></w:r>' +
        `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('target')}` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>${run(' now. ')}`,
      mark
    ) + text('Rest.');
  const target = p(
    `<w:bookmarkStart w:id="9" w:name="Mark"/>${run('target')}<w:bookmarkEnd w:id="9"/>`
  );
  test.each([
    ['body', (inner: string) => inner],
    ['table cell', (inner: string) => table(inner)],
    ['nested table cell', (inner: string) => table(table(inner) + '<w:p/>')],
  ] as const)('a field in an absorbed paragraph follows its bookmark in a %s', (_name, place) => {
    withSurface(
      text('Lead.') + place(target + reference(MARK[view])) + text('End.'),
      view,
      (surface) => {
        caret(surface, 'target', 3);
        surface.type('X');
        surface.layout();
        surface.type('Y');
        const line = shown(surface);
        expect(line.match(/tarXYget/g)).toHaveLength(2);
      }
    );
  });
});
