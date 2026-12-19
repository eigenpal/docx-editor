// A whole tracked table is one review decision with the edits beside it (#2944).
//
// A paste of a paragraph and a table in suggesting mode writes inserted text, an inserted
// paragraph mark (w:pPr/w:rPr/w:ins, ECMA-376 Part 1 §17.13.5.20) and inserted rows
// (w:trPr/w:ins, §17.13.5.17). They are next to each other, by one author, in one command, so
// the review queue lists one item and one rejection restores the original text. Rejecting the
// mark alone joined the original paragraph into the new table's first cell, and rejecting the
// table then removed that text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { docx as docxOf } from './table-command-plan-fixtures.ts';
import {
  collectReviewItems,
  findNode,
  revisionItemsOf,
  serializeOoxmlPart,
  type ReviewRevisionItem,
} from '@docx-editor.dev/core/store';
import { docx, picture, run, text as textRun } from './embedded-object-fixtures.ts';
import type { EditorModule } from '../../contracts/modules.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const ANN = 'w:author="Ann" w:date="2026-01-02T03:04:00Z"';
const BOB = 'w:author="Bob" w:date="2026-01-02T03:04:00Z"';
const THREE =
  '<w:p><w:r><w:t>First</w:t></w:r></w:p><w:p><w:r><w:t>Second</w:t></w:r></w:p><w:p><w:r><w:t>Third</w:t></w:r></w:p>';

/** Full review derivations since the last reset. Typing must not add any. */
let fullReads = 0;

/** The engine's own review derivation, wired as a module (core may not import pro). */
function reviewModule(): EditorModule {
  return {
    id: 'review',
    review: {
      displayModes: ['all-markup', 'proposed', 'original'],
      collectReviewItems: (input) => {
        fullReads++;
        return collectReviewItems(input);
      },
      revisionItemsOfParagraph: (part, paragraphId) => {
        const paragraph = findNode(part, paragraphId);
        if (!paragraph || paragraph.kind !== 'paragraph') return [];
        return revisionItemsOf({
          id: part.id,
          name: part.name,
          contentType: part.contentType,
          root: paragraph,
        });
      },
    },
  };
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const container of mounted.splice(0)) container.remove();
});

function mount(body: string | Uint8Array, author = 'Ann'): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  mounted.push(container);
  const editor = createDocxEditor({
    container,
    document: typeof body === 'string' ? docxOf(body) : body,
    author,
    fonts: [],
    modules: [reviewModule()],
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

/** Suggest a paste at the end of the second paragraph. */
function pasteAfterSecond(editor: DocxEditorInstance, html: string): void {
  const surface = editor.surface!;
  expect(editor.setEditingMode('suggesting').ok).toBe(true);
  const point = { paragraphId: surface.session.paragraphIds()[1]!, offset: 'Second'.length };
  surface.setSelection({ anchor: point, head: point });
  expect(editor.exec({ type: 'paste', html, text: 'fallback' })).toMatchObject({ ok: true });
}

function revisions(editor: DocxEditorInstance): ReviewRevisionItem[] {
  return editor
    .getReviewItems({ placement: false })
    .flatMap((placement) => (placement.item.kind === 'revision' ? [placement.item] : []));
}

const revisionShape = (of: DocxEditorInstance) =>
  revisions(of).map((item) => [
    item.text,
    item.revisionKind,
    item.ranges.map(({ start, end }) => [start.offset, end.offset]),
  ]);

/** Each key keeps the same table decisions. The saved queue must confirm the live preview. */
async function editBesideTable(
  editor: DocxEditorInstance,
  paragraphId: string,
  end: number,
  action: 'type' | 'delete',
  unchanged = false
) {
  const tableItems = () => revisions(editor).filter((item) => item.structuralChanges);
  const initial = tableItems();
  const ids = initial.map((item) => item.id);
  const point = (offset: number) => ({ paragraphId, offset });
  const surface = editor.surface!;
  surface.setSelection({ anchor: point(end), head: point(end) });
  fullReads = 0;
  for (const [i, text] of [...'xyzabc'].entries()) {
    if (action === 'delete')
      surface.setSelection({ anchor: point(end - i - 1), head: point(end - i) });
    expect(
      editor.exec(action === 'delete' ? { type: 'deleteText' } : { type: 'insertText', text }).ok
    ).toBe(true);
    const current = tableItems();
    if (unchanged) expect(current).toEqual(initial);
    else expect(current.map((item) => item.id)).toEqual(ids);
  }
  expect(fullReads).toBe(0);
  const reopened = mount(new Uint8Array(await editor.save()));
  expect(revisionShape(editor)).toEqual(revisionShape(reopened));
}

function keys(editor: DocxEditorInstance): string[] {
  return editor
    .getReviewItems({ placement: false })
    .filter((placement) => placement.item.kind === 'revision')
    .map((placement) => placement.key);
}

/** Body XML without paragraph identities, so two states compare by content. */
function bodyXml(editor: DocxEditorInstance): string {
  return serializeOoxmlPart(editor.surface!.session.part())
    .replace(/ w14:(?:paraId|textId)="[^"]*"/g, '')
    .replace(/^.*<w:body>/s, '');
}

const TABLE_HTML = '<table><tbody><tr><td>Cell</td></tr></tbody></table>';

const table = (row: string, cellMark = '', cellText = 'Cell') =>
  '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
  `<w:tr>${row ? `<w:trPr>${row}</w:trPr>` : ''}<w:tc><w:p>${cellMark ? `<w:pPr><w:rPr>${cellMark}</w:rPr></w:pPr>` : ''}<w:r><w:t>${cellText}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;

describe('a pasted table in suggesting mode', () => {
  test('a paragraph and a table are one item, and one rejection restores the text', () => {
    const editor = mount(THREE);
    const original = bodyXml(editor);
    pasteAfterSecond(editor, `<p>A sentence.</p>${TABLE_HTML}`);

    const items = revisions(editor);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      revisionKind: 'insert',
      structuralChanges: ['rowInsert'],
      text: 'A sentence.\nCell',
      author: 'Ann',
      readOnly: false,
    });

    expect(editor.rejectReviewItem(keys(editor)[0]!)).toMatchObject({ ok: true });
    expect(revisions(editor)).toHaveLength(0);
    expect(bodyXml(editor)).toBe(original);

    // One undo step brings the whole paste back, still as one item.
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(revisions(editor)).toHaveLength(1);
    expect(editor.surface!.session.bodyText()).toContain('A sentence.');
  });

  test('a table and a paragraph are one item, and one rejection restores the text', () => {
    const editor = mount(THREE);
    const original = bodyXml(editor);
    pasteAfterSecond(editor, `${TABLE_HTML}<p>After.</p>`);

    const items = revisions(editor);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      revisionKind: 'insert',
      structuralChanges: ['rowInsert'],
      text: 'Cell\nAfter.',
    });

    expect(editor.rejectReviewItem(keys(editor)[0]!)).toMatchObject({ ok: true });
    expect(bodyXml(editor)).toBe(original);
  });

  test('accepting the item keeps the table and the text, with no revision left', () => {
    const editor = mount(THREE);
    pasteAfterSecond(editor, `<p>A sentence.</p>${TABLE_HTML}`);
    expect(editor.acceptReviewItem(keys(editor)[0]!)).toMatchObject({ ok: true });
    expect(revisions(editor)).toHaveLength(0);
    const xml = bodyXml(editor);
    expect(xml).not.toMatch(/<w:(?:ins|del)\b/);
    expect(xml).toContain('<w:tbl>');
    expect(editor.surface!.session.bodyText().split('\n')).toEqual([
      'First',
      'SecondA sentence.',
      'Cell',
      '',
      'Third',
    ]);
  });

  test('typing into the pasted table keeps one item, as a fresh read lists it', async () => {
    const editor = mount(THREE);
    pasteAfterSecond(editor, `${TABLE_HTML}<p>After.</p>`);
    const surface = editor.surface!;
    const cell = surface.session.paragraphIds()[2]!;
    surface.setSelection({
      anchor: { paragraphId: cell, offset: 4 },
      head: { paragraphId: cell, offset: 4 },
    });
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    expect(revisions(editor)).toHaveLength(1);
    expect(revisions(editor)[0]!.text).toBe('CellX\nAfter.');

    const reopened = mount(new Uint8Array(await editor.save()));
    expect(revisions(reopened).map((item) => item.text)).toEqual(['CellX\nAfter.']);
  });
});

describe('a tracked table beside tracked text in a file', () => {
  const mark = (attrs: string, kind = 'ins') =>
    `<w:pPr><w:rPr><w:${kind} w:id="1" ${attrs}/></w:rPr></w:pPr>`;

  for (const action of ['accept', 'reject'] as const)
    test(`${action} the table after typing separates the mark from a locked change`, async () => {
      const editor = mount(
        `<w:p>${mark(ANN)}<w:ins w:id="2" ${ANN}>` +
          '<w:sdt><w:sdtPr><w:id w:val="1000"/><w:lock w:val="sdtContentLocked"/></w:sdtPr>' +
          `<w:sdtContent>${textRun('Lock')}</w:sdtContent></w:sdt></w:ins></w:p>` +
          table(`<w:ins w:id="4" ${ANN}/>`) +
          `<w:p>${textRun('Trailing')}</w:p>`,
        'Bob'
      );
      expect(keys(editor)).toHaveLength(2);
      const surface = editor.surface!;
      const end = { paragraphId: surface.session.paragraphIds()[0]!, offset: 4 };
      surface.setSelection({ anchor: end, head: end });
      expect(editor.exec({ type: 'insertText', text: 'Y' }).ok).toBe(true);
      const live = revisionShape(editor);
      expect(live).toEqual(revisionShape(mount(new Uint8Array(await editor.save()))));
      const key = keys(editor)[1]!;
      const result =
        action === 'accept' ? editor.acceptReviewItem(key) : editor.rejectReviewItem(key);
      expect(result.ok).toBe(true);
      expect(revisions(editor).map((item) => item.text)).toEqual(['Lock']);
      expect(bodyXml(editor).includes('Cell')).toBe(action === 'accept');
    });

  test('another author keeps the table a separate item', () => {
    const editor = mount(
      `<w:p>${mark(ANN)}<w:r><w:t>Second</w:t></w:r></w:p>` +
        table(`<w:ins w:id="2" ${BOB}/>`, `<w:ins w:id="3" ${BOB}/>`) +
        '<w:p><w:r><w:t>Third</w:t></w:r></w:p>'
    );
    expect(revisions(editor).map((item) => item.revisionKind)).toEqual([
      'paragraphMark',
      'structural',
    ]);
  });

  test('an untracked mark before the table keeps the text a separate item', () => {
    const editor = mount(
      `<w:p><w:ins w:id="1" ${ANN}><w:r><w:t>Second</w:t></w:r></w:ins></w:p>` +
        table(`<w:ins w:id="2" ${ANN}/>`, `<w:ins w:id="3" ${ANN}/>`) +
        '<w:p><w:r><w:t>Third</w:t></w:r></w:p>'
    );
    expect(revisions(editor).map((item) => item.revisionKind)).toEqual(['insert', 'structural']);
  });

  test('untracked text at the start of the next paragraph keeps the table a separate item', () => {
    const editor = mount(
      '<w:p><w:r><w:t>Second</w:t></w:r></w:p>' +
        table(`<w:ins w:id="2" ${ANN}/>`, `<w:ins w:id="3" ${ANN}/>`) +
        `<w:p><w:r><w:t>Third</w:t></w:r><w:ins w:id="4" ${ANN}><w:r><w:t>!</w:t></w:r></w:ins></w:p>`
    );
    expect(revisions(editor).map((item) => item.revisionKind)).toEqual(['structural', 'insert']);
  });

  test('a table with an untracked row stays a separate item', () => {
    const tableWithKeptRow =
      '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Kept</w:t></w:r></w:p></w:tc></w:tr>' +
      `<w:tr><w:trPr><w:ins w:id="2" ${ANN}/></w:trPr><w:tc><w:p><w:pPr><w:rPr><w:ins w:id="3" ${ANN}/></w:rPr></w:pPr><w:r><w:t>New</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const editor = mount(
      `<w:p>${mark(ANN)}<w:r><w:t>Second</w:t></w:r></w:p>` +
        tableWithKeptRow +
        '<w:p><w:r><w:t>Third</w:t></w:r></w:p>'
    );
    expect(revisions(editor).map((item) => item.revisionKind)).toEqual([
      'paragraphMark',
      'structural',
    ]);
  });

  test('a deleted sentence, its mark, the table and the next words are one deletion', () => {
    const del = (id: number, text: string) =>
      `<w:del w:id="${id}" ${ANN}><w:r><w:delText>${text}</w:delText></w:r></w:del>`;
    const editor = mount(
      '<w:p><w:r><w:t>First</w:t></w:r></w:p>' +
        `<w:p>${mark(ANN, 'del')}<w:r><w:t>Sec</w:t></w:r>${del(2, 'ond')}</w:p>` +
        table(`<w:del w:id="3" ${ANN}/>`, `<w:del w:id="4" ${ANN}/>`, '').replace(
          '<w:r><w:t></w:t></w:r>',
          del(5, 'Cell')
        ) +
        `<w:p>${del(6, 'Th')}<w:r><w:t>ird</w:t></w:r></w:p>`
    );
    const original = bodyXml(editor);
    const items = revisions(editor);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ revisionKind: 'delete', structuralChanges: ['rowDelete'] });

    expect(editor.rejectReviewItem(keys(editor)[0]!)).toMatchObject({ ok: true });
    expect(revisions(editor)).toHaveLength(0);
    expect(bodyXml(editor)).not.toMatch(/<w:(?:ins|del)\b/);
    expect(editor.surface!.session.bodyText().split('\n')).toEqual([
      'First',
      'Second',
      'Cell',
      'Third',
    ]);

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(bodyXml(editor)).toBe(original);
    expect(editor.acceptReviewItem(keys(editor)[0]!)).toMatchObject({ ok: true });
    expect(bodyXml(editor)).not.toContain('<w:tbl>');
    expect(editor.surface!.session.bodyText().split('\n')).toEqual(['First', 'Secird']);
  });
});

describe('around a pasted table', () => {
  test('two adjacent tables are one item, and one rejection restores the text', () => {
    const editor = mount(THREE);
    const original = bodyXml(editor);
    pasteAfterSecond(editor, `<p>A</p>${TABLE_HTML}<hr/>${TABLE_HTML}<p>B</p>`);
    const tables = (bodyXml(editor).match(/<w:tbl>/g) ?? []).length;
    expect(tables).toBe(2);
    expect(revisions(editor)).toHaveLength(1);
    expect(editor.rejectReviewItem(keys(editor)[0]!)).toMatchObject({ ok: true });
    expect(bodyXml(editor)).toBe(original);
  });

  for (const html of [`<p>A sentence.</p>${TABLE_HTML}`, `${TABLE_HTML}<p>After.</p>`]) {
    test(`a paste over selected words rejects as one replacement: ${html.slice(0, 12)}`, () => {
      const editor = mount(THREE);
      const surface = editor.surface!;
      expect(editor.setEditingMode('suggesting').ok).toBe(true);
      const paragraphId = surface.session.paragraphIds()[1]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 2 },
        head: { paragraphId, offset: 'Second'.length },
      });
      expect(editor.exec({ type: 'paste', html, text: 'fallback' })).toMatchObject({ ok: true });
      const paired = editor.getReviewItems({ placement: false });
      expect(paired).toHaveLength(1);
      expect(paired[0]!.item).toMatchObject({ revisionKind: 'replace', replacedText: 'cond' });
      expect(editor.rejectReviewItem(paired[0]!.key)).toMatchObject({ ok: true });
      // The struck words come back as their own run.
      expect(bodyXml(editor)).not.toMatch(/<w:(?:ins|del|tbl)\b/);
      expect(editor.surface!.session.bodyText().split('\n')).toEqual(['First', 'Second', 'Third']);
    });
  }

  test('typing at the start of the paragraph after the table keeps the live list exact', async () => {
    const editor = mount(THREE);
    const original = bodyXml(editor);
    pasteAfterSecond(editor, `<p>A sentence.</p>${TABLE_HTML}`);
    const surface = editor.surface!;
    // First, Second…, the cell, then the paragraph after the table.
    const after = surface.session.paragraphIds()[3]!;
    surface.setSelection({
      anchor: { paragraphId: after, offset: 0 },
      head: { paragraphId: after, offset: 0 },
    });
    expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);

    const reopened = mount(new Uint8Array(await editor.save()));
    expect(keys(editor)).toHaveLength(1);
    expect(revisions(editor).map((item) => item.text)).toEqual(
      revisions(reopened).map((item) => item.text)
    );
    expect(editor.rejectReviewItem(keys(editor)[0]!)).toMatchObject({ ok: true });
    expect(bodyXml(editor)).toBe(original);
  });

  test('typing in a joined item or after it keeps the incremental review paths', async () => {
    const editor = mount(THREE);
    pasteAfterSecond(editor, `<p>A sentence.</p>${TABLE_HTML}`);
    const surface = editor.surface!;
    const ids = surface.session.paragraphIds();
    const sentence = ids[1]!;
    const cell = ids[2]!;
    const last = ids[ids.length - 1]!;
    const typeAt = (paragraphId: string, offset: number) => {
      surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
      for (const text of ['x', 'y', 'z']) {
        expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
        // The review queue is read after each key, as the review pane does.
        revisions(editor);
      }
    };
    const sentenceEnd = surface.session.bodyText().split('\n')[1]!.length;
    const lastEnd = surface.session.bodyText().split('\n').at(-1)!.length;
    revisions(editor);
    fullReads = 0;
    typeAt(cell, 'Cell'.length);
    typeAt(sentence, sentenceEnd);
    typeAt(last, lastEnd);
    expect(fullReads).toBe(0);

    const reopened = mount(new Uint8Array(await editor.save()));
    expect(revisions(editor).map((item) => item.text)).toEqual(
      revisions(reopened).map((item) => item.text)
    );
    expect(keys(editor)).toHaveLength(2);
  });

  // Two rows whose texts repeat, then text by the same author after the table: one item whose
  // preview holds the changed line twice, or a long run of one letter.
  for (const [label, cells, at] of [
    [
      'repeated lines',
      [
        '<w:r><w:t>Foo</w:t></w:r><w:r><w:br/></w:r>',
        '<w:r><w:t>Foo</w:t></w:r><w:r><w:br/></w:r>',
      ],
      1,
    ],
    [
      'repeated letters',
      [`<w:r><w:t>${'a'.repeat(2000)}</w:t></w:r>`, `<w:r><w:t>${'a'.repeat(1000)}</w:t></w:r>`],
      1,
    ],
  ] as const)
    test(`typing in a joined table with ${label} keeps the preview a fresh read lists`, async () => {
      const row = (id: number, cell: string) =>
        `<w:tr><w:trPr><w:ins w:id="${id}" ${ANN}/></w:trPr><w:tc><w:p>${cell}</w:p></w:tc></w:tr>`;
      const editor = mount(
        '<w:p><w:r><w:t>Second</w:t></w:r></w:p>' +
          '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
          row(2, cells[0]) +
          row(3, cells[1]) +
          '</w:tbl>' +
          `<w:p><w:ins w:id="4" ${ANN}><w:r><w:t>After</w:t></w:r></w:ins></w:p>`
      );
      expect(keys(editor)).toHaveLength(1);
      const surface = editor.surface!;
      const second = surface.session.paragraphIds()[2]!;
      surface.setSelection({
        anchor: { paragraphId: second, offset: at },
        head: { paragraphId: second, offset: at },
      });
      expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(revisions(editor).map((item) => item.text)).toEqual(
        revisions(reopened).map((item) => item.text)
      );
    });

  const trackedRow = (id: number, cell: string) =>
    '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
    `<w:tr><w:trPr><w:ins w:id="${id}" ${ANN}/></w:trPr><w:tc><w:p>${cell}</w:p></w:tc></w:tr></w:tbl>`;

  test('typing in a cell that ends with a break keeps the incremental review path', async () => {
    const editor = mount(
      '<w:p><w:r><w:t>Second</w:t></w:r></w:p>' +
        trackedRow(2, '<w:r><w:t>Foo</w:t></w:r><w:r><w:br/></w:r>') +
        `<w:p><w:ins w:id="4" ${ANN}><w:r><w:t>After</w:t></w:r></w:ins></w:p>`
    );
    expect(keys(editor)).toHaveLength(1);
    const surface = editor.surface!;
    const cell = surface.session.paragraphIds()[1]!;
    surface.setSelection({
      anchor: { paragraphId: cell, offset: 1 },
      head: { paragraphId: cell, offset: 1 },
    });
    fullReads = 0;
    for (const text of ['x', 'y', 'z']) {
      expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
      revisions(editor);
    }
    expect(fullReads).toBe(0);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(revisions(editor).map((item) => item.text)).toEqual(
      revisions(reopened).map((item) => item.text)
    );
  });

  test('deleting text before a tracked field result after the table keeps the live list exact', async () => {
    const editor = mount(
      '<w:p><w:r><w:t>Second</w:t></w:r></w:p>' +
        trackedRow(2, '<w:r><w:t>Cell</w:t></w:r>') +
        '<w:p><w:r><w:t>A</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        `<w:ins w:id="4" ${ANN}><w:r><w:t>1</w:t></w:r></w:ins>` +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    );
    const surface = editor.surface!;
    const after = surface.session.paragraphIds()[2]!;
    surface.setSelection({
      anchor: { paragraphId: after, offset: 0 },
      head: { paragraphId: after, offset: 1 },
    });
    expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
    const reopened = mount(new Uint8Array(await editor.save()));
    const shape = (of: DocxEditorInstance) =>
      revisions(of).map((item) => [item.revisionKind, item.text]);
    expect(shape(editor)).toEqual(shape(reopened));
    // Unchanged field characters keep the field result apart from the table.
    expect(keys(editor)).toHaveLength(2);
    for (const key of keys(editor))
      expect(editor.rejectReviewItem(key)).toMatchObject({ ok: true });
  });

  test('rejecting the table keeps tracked field parts that unchanged field characters split', () => {
    const editor = mount(
      '<w:p><w:r><w:t>Second</w:t></w:r></w:p>' +
        trackedRow(2, '<w:r><w:t>Cell</w:t></w:r>') +
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        `<w:ins w:id="5" ${ANN}><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r></w:ins>` +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        `<w:ins w:id="4" ${ANN}><w:r><w:t>1</w:t></w:r></w:ins>` +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    );
    const table = revisions(editor).findIndex((item) => item.revisionKind === 'structural');
    expect(table).toBeGreaterThanOrEqual(0);
    expect(revisions(editor).length).toBeGreaterThan(1);
    expect(editor.rejectReviewItem(keys(editor)[table]!)).toMatchObject({ ok: true });
    const xml = bodyXml(editor);
    expect(xml).toContain('<w:t>1</w:t>');
    expect(xml).toContain('PAGE');
    expect(xml).not.toContain('Cell');
  });

  test('typing after a tracked field result after the table keeps the incremental review path', async () => {
    const editor = mount(
      '<w:p><w:r><w:t>Second</w:t></w:r></w:p>' +
        trackedRow(2, '<w:r><w:t>Cell</w:t></w:r>') +
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        `<w:ins w:id="4" ${ANN}><w:r><w:t>1</w:t></w:r></w:ins>` +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t> of pages</w:t></w:r></w:p>'
    );
    const surface = editor.surface!;
    const id = surface.session.paragraphIds()[2]!;
    const end = surface.session.bodyText().split('\n')[2]!.length;
    surface.setSelection({
      anchor: { paragraphId: id, offset: end },
      head: { paragraphId: id, offset: end },
    });
    revisions(editor);
    fullReads = 0;
    for (const text of 'abcdef') {
      expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
      revisions(editor);
    }
    expect(fullReads).toBe(0);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(revisions(editor).map((item) => item.text)).toEqual(
      revisions(reopened).map((item) => item.text)
    );
  });

  test("typing after a field in a paragraph that starts with another author's insertion keeps the incremental review path", async () => {
    const editor = mount(
      '<w:p><w:r><w:t>Second</w:t></w:r></w:p>' +
        trackedRow(2, '<w:r><w:t>Cell</w:t></w:r>') +
        `<w:p><w:ins w:id="6" ${BOB}><w:r><w:t>Lead </w:t></w:r></w:ins>` +
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t> of pages</w:t></w:r></w:p>'
    );
    expect(editor.setEditingMode('suggesting').ok).toBe(true);
    const surface = editor.surface!;
    const id = surface.session.paragraphIds()[2]!;
    const end = surface.session.bodyText().split('\n')[2]!.length;
    surface.setSelection({
      anchor: { paragraphId: id, offset: end },
      head: { paragraphId: id, offset: end },
    });
    revisions(editor);
    fullReads = 0;
    for (const text of 'abcdef') {
      expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
      revisions(editor);
    }
    expect(fullReads).toBe(0);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(revisions(editor).map((item) => item.text)).toEqual(
      revisions(reopened).map((item) => item.text)
    );
  });

  test('a pasted table, an empty paragraph and text are one item, and one rejection restores the text', () => {
    const editor = mount(THREE);
    const original = bodyXml(editor);
    pasteAfterSecond(editor, `${TABLE_HTML}<p></p><p>next</p>`);
    expect(keys(editor)).toHaveLength(1);
    expect(editor.rejectReviewItem(keys(editor)[0]!)).toMatchObject({ ok: true });
    expect(keys(editor)).toHaveLength(0);
    expect(bodyXml(editor)).toBe(original);
  });

  test('one revision identity on both sides of a table stays apart from it', () => {
    const editor = mount(
      `<w:p><w:pPr><w:rPr><w:ins w:id="5" ${ANN}/></w:rPr></w:pPr><w:ins w:id="1" ${ANN}><w:r><w:t>Before</w:t></w:r></w:ins></w:p>` +
        trackedRow(2, '<w:r><w:t>Cell</w:t></w:r>') +
        `<w:p><w:ins w:id="1" ${ANN}><w:r><w:t>After</w:t></w:r></w:ins></w:p>`
    );
    // Every preview lists its text in document order.
    const order = ['Before', 'Cell', 'After'];
    for (const { text } of revisions(editor)) {
      const shown = order.filter((word) => text.includes(word));
      const places = shown.map((word) => text.indexOf(word));
      expect(places).toEqual([...places].sort((a, b) => a - b));
    }
  });

  test('typing repeated text in a joined table keeps the incremental review path', async () => {
    const tbl =
      '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
      `<w:tr><w:trPr><w:ins w:id="2" ${ANN}/></w:trPr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc></w:tr>` +
      `<w:tr><w:trPr><w:ins w:id="3" ${ANN}/></w:trPr><w:tc><w:p><w:r><w:t>123456789</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const editor = mount(
      '<w:p><w:r><w:t>Second</w:t></w:r></w:p>' +
        tbl +
        `<w:p><w:ins w:id="4" ${ANN}><w:r><w:t>After</w:t></w:r></w:ins></w:p>`
    );
    expect(keys(editor)).toHaveLength(1);
    const surface = editor.surface!;
    const cell = surface.session.paragraphIds()[1]!;
    surface.setSelection({
      anchor: { paragraphId: cell, offset: 1 },
      head: { paragraphId: cell, offset: 1 },
    });
    revisions(editor);
    fullReads = 0;
    for (const text of '23456789') {
      expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
      revisions(editor);
    }
    expect(fullReads).toBe(0);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(revisions(editor).map((item) => item.text)).toEqual(
      revisions(reopened).map((item) => item.text)
    );
    expect(revisions(editor)[0]!.text).toBe('123456789\n123456789\nAfter');
  });

  test('a nested table inserted alone in an unchanged cell keeps its own card', () => {
    const nested =
      '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
      `<w:tr><w:trPr><w:ins w:id="7" ${ANN}/></w:trPr><w:tc><w:p><w:r><w:t>Inner</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const editor = mount(
      '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
        '<w:tr><w:tc>' +
        `<w:p><w:pPr><w:rPr><w:ins w:id="5" ${ANN}/></w:rPr></w:pPr><w:r><w:t>Text</w:t></w:r>` +
        `<w:ins w:id="6" ${ANN}><w:r><w:t> suffix</w:t></w:r></w:ins></w:p>` +
        nested +
        '<w:p/></w:tc></w:tr></w:tbl><w:p/>'
    );
    // The row's card shows none of its text, so the text before it does not take it in.
    expect(revisions(editor).map((item) => item.revisionKind)).toEqual(['insert', 'structural']);
  });

  test('rejecting a pasted table with a nested table restores the original text', () => {
    const editor = mount(THREE);
    const original = bodyXml(editor);
    pasteAfterSecond(
      editor,
      '<p>A</p><table><tr><td>Cell<table><tr><td>Nest</td></tr></table>Tail</td></tr></table>'
    );
    // Reject each item from the first, as a reviewer working down the list does.
    for (let left = 5; keys(editor).length > 0 && left > 0; left--)
      expect(editor.rejectReviewItem(keys(editor)[0]!)).toMatchObject({ ok: true });
    expect(keys(editor)).toHaveLength(0);
    expect(bodyXml(editor)).toBe(original);
  });

  // Typing after a reply, and before the pasted text, keeps the incremental review paths. A
  // first key that writes a new insertion beside a decision that spans paragraphs reads the
  // queue once; the keys after it extend that insertion in place.
  for (const [label, prepare, paragraph, offset, reads] of [
    [
      'in the cell after a reply',
      (editor: DocxEditorInstance) =>
        expect(editor.replyToReviewItem(keys(editor)[0]!, 'Why?')).toMatchObject({ ok: true }),
      2,
      'Cell'.length,
      0,
    ],
    [
      'in the pasted text after a reply',
      (editor: DocxEditorInstance) =>
        expect(editor.replyToReviewItem(keys(editor)[0]!, 'Why?')).toMatchObject({ ok: true }),
      1,
      'SecondA'.length,
      0,
    ],
    ['before the pasted text', () => {}, 1, 'Second'.length, 1],
  ] as const)
    test(`typing ${label} keeps the incremental review path`, async () => {
      const editor = mount(THREE);
      pasteAfterSecond(editor, `<p>A</p>${TABLE_HTML}`);
      prepare(editor);
      const surface = editor.surface!;
      const id = surface.session.paragraphIds()[paragraph]!;
      surface.setSelection({
        anchor: { paragraphId: id, offset },
        head: { paragraphId: id, offset },
      });
      revisions(editor);
      fullReads = 0;
      for (const text of 'xyz') {
        expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
        revisions(editor);
      }
      expect(fullReads).toBe(reads);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(revisions(editor).map((item) => item.text)).toEqual(
        revisions(reopened).map((item) => item.text)
      );
    });

  for (const [label, html] of [
    ['repeated pasted text', `<p>${'x'.repeat(18)}</p>${TABLE_HTML}`],
    ['two pasted paragraphs', `<p>XXX</p><p>YYY</p>${TABLE_HTML}`],
  ] as const)
    test(`typing before ${label} reads the queue only for the first key`, async () => {
      const editor = mount(THREE);
      pasteAfterSecond(editor, html);
      const surface = editor.surface!;
      const id = surface.session.paragraphIds()[1]!;
      const offset = 'Second'.length;
      surface.setSelection({
        anchor: { paragraphId: id, offset },
        head: { paragraphId: id, offset },
      });
      revisions(editor);
      fullReads = 0;
      for (let key = 0; key < 6; key++) {
        expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
        revisions(editor);
      }
      expect(fullReads).toBe(1);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(revisions(editor).map((item) => item.text)).toEqual(
        revisions(reopened).map((item) => item.text)
      );
    });

  // Text after the pasted table: a line break (w:br, CT_Br, ECMA-376 Part 1 §17.3.3.1) in the
  // joined insertion, or a separate insertion in a link (w:hyperlink, CT_Hyperlink, §17.16.22).
  for (const [label, html, start, offset] of [
    ['a pasted line break', `${TABLE_HTML}<p>ABC<br>DEF</p>`, 'ABC', 1],
    ['a pasted link', `${TABLE_HTML}<p><a href="https://example.com/">Link</a></p>`, 'Link', 2],
    [
      'a link after pasted text',
      `${TABLE_HTML}<p>ABC<a href="https://example.com/">Link</a></p>`,
      'ABC',
      5,
    ],
    [
      'a cell that ends with a pasted break',
      '<table><tbody><tr><td>Cell<br></td></tr></tbody></table><p>After</p>',
      'Cell',
      5,
    ],
  ] as const)
    test(`typing in ${label} keeps the incremental review path`, async () => {
      const editor = mount(THREE);
      pasteAfterSecond(editor, html);
      const surface = editor.surface!;
      const lines = surface.session.bodyText().split('\n');
      const id = surface.session.paragraphIds()[lines.findIndex((line) => line.startsWith(start))]!;
      surface.setSelection({
        anchor: { paragraphId: id, offset },
        head: { paragraphId: id, offset },
      });
      revisions(editor);
      fullReads = 0;
      for (const text of 'uvwxyz') {
        expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
        revisions(editor);
      }
      expect(fullReads).toBe(0);
      const reopened = mount(new Uint8Array(await editor.save()));
      expect(revisions(editor).map((item) => item.text)).toEqual(
        revisions(reopened).map((item) => item.text)
      );
    });

  // A comment inside the pasted insertion puts its range markers (w:commentRangeStart and
  // w:commentRangeEnd, CT_MarkupRange, ECMA-376 Part 1 §§17.13.4.4, 17.13.4.3) in the w:ins.
  for (const [label, html, from, to, caret] of [
    ['plain text', '<p>Text here</p>', 1, 4, 2],
    ['bold text', '<p><b>Bold</b>text</p>', 0, 2, 1],
    ['a line break', '<p>A<br>B</p>', 1, 2, 2],
  ] as const)
    test(`typing in pasted ${label} with a comment inside it keeps the incremental review path`, async () => {
      const editor = mount(THREE);
      pasteAfterSecond(editor, `${TABLE_HTML}${html}`);
      const surface = editor.surface!;
      // First, Second, the cell, the pasted paragraph, Third.
      const id = surface.session.paragraphIds()[3]!;
      surface.setSelection({
        anchor: { paragraphId: id, offset: from },
        head: { paragraphId: id, offset: to },
      });
      expect(editor.exec({ type: 'addComment', text: 'Why?' })).toMatchObject({ ok: true });
      surface.setSelection({
        anchor: { paragraphId: id, offset: caret },
        head: { paragraphId: id, offset: caret },
      });
      revisions(editor);
      fullReads = 0;
      for (const text of 'xyzabc') {
        expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
        revisions(editor);
      }
      expect(fullReads).toBe(0);
      const reopened = mount(new Uint8Array(await editor.save()));
      const shape = (of: DocxEditorInstance) =>
        of
          .getReviewItems({ placement: false })
          .map(({ item }) => [
            item.kind,
            item.kind === 'revision' ? item.text : item.range?.end.offset,
          ]);
      expect(shape(editor)).toEqual(shape(reopened));
    });

  // Two independent decisions can share the same paragraph. One owns its first
  // w:ins and the other owns the last w:ins and paragraph mark (§§17.13.5.18, 17.13.5.20).
  for (const withPicture of [false, true])
    for (const action of ['delete', 'type'] as const)
      test(`suggest ${action} between separate pasted tables (picture ${withPicture}) without a full review read`, async () => {
        const editor = mount(
          docx([], {
            bare: true,
            paragraphs:
              '<w:p>' +
              textRun('Original') +
              (withPicture ? run(picture) : '') +
              textRun('Remaining') +
              '</w:p><w:p/>',
          })
        );
        const surface = editor.surface!;
        expect(editor.setEditingMode('suggesting').ok).toBe(true);
        const select = (from: number, to = from) => {
          const paragraphId = surface.session.paragraphIds().at(-2)!;
          surface.setSelection({
            anchor: { paragraphId, offset: from },
            head: { paragraphId, offset: to },
          });
        };
        select(0);
        const paste = (html: string) =>
          expect(editor.exec({ type: 'paste', html, text: 'fallback' }).ok).toBe(true);
        paste(`${TABLE_HTML}<p>FirstSentence</p>`);
        select('FirstSentenceOriginalRemaining'.length + Number(withPicture));
        paste(`<p>LastSentence</p>${TABLE_HTML}`);
        const both = revisions(editor);
        expect(both.map((item) => item.text)).toEqual([
          'Cell\nFirstSentence',
          'LastSentence\nCell',
        ]);
        const paragraphId = both[0]!.ranges.at(-1)!.end.paragraphId;
        await editBesideTable(editor, paragraphId, 'FirstSentenceOrigina'.length, action);
      });

  // The paragraph before the table owns an inserted mark (w:ins, CT_TrackChange,
  // ECMA-376 Part 1 §17.13.5.20). Its offsets can change while the sites stay together.
  for (const withPicture of [false, true])
    for (const inside of [false, true])
      for (const action of ['delete', 'type'] as const)
        test(`suggest ${action} in ${inside ? 'pasted' : 'original'} text before a table (picture ${withPicture}) without reading the full queue`, async () => {
          const editor = mount(
            docx([], {
              bare: true,
              paragraphs:
                '<w:p>' + (withPicture ? run(picture) : '') + textRun('Original') + '</w:p><w:p/>',
            })
          );
          const surface = editor.surface!;
          expect(editor.setEditingMode('suggesting').ok).toBe(true);
          const paragraphId = surface.session.paragraphIds()[1]!;
          const select = (from: number, to = from) =>
            surface.setSelection({
              anchor: { paragraphId, offset: from },
              head: { paragraphId, offset: to },
            });
          const start = 'Original'.length + Number(withPicture);
          select(start);
          const html = `<p>StartWithMore</p>${TABLE_HTML}`;
          expect(editor.exec({ type: 'paste', html, text: 'StartWithMore\nCell' }).ok).toBe(true);
          const joined = revisions(editor)[0]!;
          expect(joined.text).toBe('StartWithMore\nCell');
          const end = start + (inside ? 8 : -1);
          await editBesideTable(editor, paragraphId, end, action);
        });

  // The leading w:ins stays with the row when a new w:del or w:ins changes later text
  // (CT_RunTrackChange, ECMA-376 Part 1 §§17.13.5.14, 17.13.5.18). An intervening
  // w:drawing (CT_Drawing, §17.3.3.9) occupies one position in this paragraph.
  for (const [location, inside, extra] of [
    ['after', false, ''],
    ['inside', true, ''],
    ['inside adjacent', true, 'Extra'],
  ] as const)
    for (const withPicture of [false, true])
      for (const action of ['delete', 'type'] as const)
        test(`suggest ${action} ${location} joined text (picture ${withPicture}) without reading the full queue`, async () => {
          const editor = mount(
            docx([], {
              bare: true,
              paragraphs:
                table(`<w:ins w:id="1" ${ANN}/>`) +
                `<w:p><w:ins w:id="2" ${ANN}>${textRun('StartWithMore')}</w:ins>` +
                (extra ? `<w:ins w:id="3" ${ANN}>${textRun(extra)}</w:ins>` : '') +
                (withPicture ? run(picture) : '') +
                textRun('Remaining') +
                '</w:p>',
            })
          );
          const surface = editor.surface!;
          expect(editor.setEditingMode('suggesting').ok).toBe(true);
          const paragraphId = surface.session.paragraphIds()[2]!;
          const end = inside ? 8 : 'StartWithMoreRemaining'.length + Number(withPicture);
          expect(revisions(editor)[0]!.text).toBe('Cell\nStartWithMore' + extra);
          await editBesideTable(editor, paragraphId, end, action, !inside);
        });

  const wrappedRow = (lock: string) => (row: string) =>
    `<w:sdt><w:sdtPr><w:id w:val="1000"/>${lock}</w:sdtPr><w:sdtContent>${row}</w:sdtContent></w:sdt>`;
  for (const [label, wrap, cells] of [
    ['a row control', wrappedRow(''), ['Cell\nCell']],
    ['a locked row', wrappedRow('<w:lock w:val="sdtContentLocked"/>'), ['Cell\nCell']],
    [
      'a bookmark between rows',
      (row: string) =>
        `<w:bookmarkStart w:id="40" w:name="Chapter"/>${row}<w:bookmarkEnd w:id="40"/>`,
      ['Cell', 'Cell'],
    ],
  ] as const)
    test(`editing after ${label} keeps the local review path`, async () => {
      const row = (id: number) =>
        `<w:tr><w:trPr><w:ins w:id="${id}" ${ANN}/></w:trPr><w:tc><w:p>${textRun('Cell')}</w:p></w:tc></w:tr>`;
      const editor = mount(
        '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
          row(1) +
          wrap(row(2)) +
          '</w:tbl>' +
          `<w:p><w:ins w:id="3" ${ANN}>${textRun('StartWithMore')}</w:ins>${textRun('Remaining')}</w:p>`
      );
      expect(editor.setEditingMode('suggesting').ok).toBe(true);
      expect(revisions(editor).map((item) => item.text)).toEqual([...cells, 'StartWithMore']);
      const last = editor.surface!.session.paragraphIds().at(-1)!;
      await editBesideTable(editor, last, 'StartWithMoreRemaining'.length, 'delete', true);
    });

  test('a reply to a table-first paste answers that item', () => {
    const editor = mount(THREE);
    pasteAfterSecond(editor, `${TABLE_HTML}<p>After.</p>`);
    const key = keys(editor)[0]!;
    expect(editor.replyToReviewItem(key, 'Why this table?')).toMatchObject({ ok: true });
    const revision = revisions(editor)[0]!;
    expect(revision.replyIds).toHaveLength(1);
  });

  const lead = {
    'a locked content control': (inner: string) =>
      `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`,
    'a hyperlink': (inner: string) => `<w:hyperlink w:anchor="target">${inner}</w:hyperlink>`,
  };
  for (const [name, wrap] of Object.entries(lead)) {
    test(`an insertion inside ${name} after the table stays a separate item`, () => {
      const editor = mount(
        '<w:p><w:r><w:t>Second</w:t></w:r></w:p>' +
          table(`<w:ins w:id="2" ${ANN}/>`, `<w:ins w:id="3" ${ANN}/>`) +
          `<w:p>${wrap(`<w:ins w:id="4" ${ANN}><w:r><w:t>Lead</w:t></w:r></w:ins>`)}<w:r><w:t> rest</w:t></w:r></w:p>`
      );
      expect(revisions(editor).map((item) => item.revisionKind)).toEqual(['structural', 'insert']);
    });
  }
});
