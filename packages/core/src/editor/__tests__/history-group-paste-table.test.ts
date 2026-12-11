// `paste`, `pasteWithoutFormatting` and `insertTable` join an open history group.
//
// Inserting content in the middle of a paragraph is a split followed by a paste or a table.
// Grouped, the whole insertion is one undo step: one undo restores the document before the
// split, and one redo applies the split and every insertion again. Each paste lane (plain
// text, internal fragment, external HTML) and each story (body, table cell, header, footer,
// note, text box, list paragraph) commits through one transaction, so each joins the group.
//
// The grouped writes add `w:p` (CT_P, ECMA-376 Part 1 17.3.1.22) and `w:tbl` (CT_Tbl,
// 17.4.37) to the body, a cell `w:tc` (CT_Tc, 17.4.65), `w:hdr` and `w:ftr` (CT_HdrFtr,
// 17.10.4, 17.10.3), notes (CT_FtnEdn, 17.11.10, 17.11.2) and `w:txbxContent`
// (CT_TxbxContent, 20.4.2.38). A suggested paste is an `w:ins` (CT_RunTrackChange, 17.13.5.18).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { EditorCommand, HistoryGroup } from '../../contracts/editor.ts';
import { STORY_KINDS } from './story-parity-contract.ts';
import { PROBE } from './story-parity-fixture.ts';
import { caretIn, openStory, savedParts } from './story-parity-harness.ts';
import { textboxDocx } from './textbox-editing-fixture.ts';
import { stubReviewModule } from './review-test-module.ts';
import { wholeTableCellSelection } from '../../layout/semantic-cell-selection.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const TABLE_DOC =
  paragraph('Before table') +
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${paragraph('Cell text')}</w:tc></w:tr>` +
  '</w:tbl>' +
  paragraph('After table');

const HTML_PARAGRAPHS = '<p>Pasted one</p><p>Pasted two</p>';
const HTML_TABLE = '<table><tr><td>H1</td><td>H2</td></tr></table>';

/** The saved text parts, so undo is compared with the document as it was saved before. */
async function saved(editor: DocxEditorInstance): Promise<Map<string, string>> {
  const parts = new Map<string, string>();
  const { unzipSync, strFromU8 } = await import('fflate');
  const zip = unzipSync(new Uint8Array(await editor.save()));
  for (const [name, bytes] of Object.entries(zip)) {
    if (name.endsWith('.xml') || name.endsWith('.rels')) parts.set(name, strFromU8(bytes));
  }
  return parts;
}

function caret(editor: DocxEditorInstance, paragraphId: string, offset: number): void {
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

/**
 * Run `commands` in one group, then check: each command joined it, one undo restores the
 * saved document, and one redo restores the grouped result.
 */
async function expectOneUndoStep(
  editor: DocxEditorInstance,
  commands: readonly EditorCommand[],
  expectText: (text: string) => void
): Promise<void> {
  const before = await saved(editor);
  const group: HistoryGroup = editor.beginHistoryGroup();
  const kinds: string[] = [];
  for (const command of commands) {
    const result = editor.exec(command, { historyGroup: group });
    expect(result, `${command.type} in a group`).toMatchObject({ ok: true, changed: true });
    kinds.push(result.ok ? (result.history?.kind ?? 'missing') : 'refused');
  }
  group.end();
  expect(kinds).toEqual(commands.map((_, index) => (index === 0 ? 'started' : 'extended')));
  const after = await saved(editor);
  expectText([...after.values()].join('\n'));

  expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
  expect(await saved(editor)).toEqual(before);
  expect(editor.snapshot().canUndo).toBe(false);

  expect(editor.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
  expect(await saved(editor)).toEqual(after);
  expect(editor.snapshot().canRedo).toBe(false);
}

function withDocument(
  bytes: Uint8Array,
  run: (editor: DocxEditorInstance) => Promise<void>
): Promise<void> {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: bytes,
    author: 'Grouping',
    modules: [stubReviewModule()],
  });
  return run(editor).finally(() => {
    editor.destroy();
    container.remove();
    document.getSelection()?.removeAllRanges();
  });
}

const SPLIT: EditorCommand = { type: 'splitParagraph' };
const PLAIN: EditorCommand = { type: 'paste', text: 'Plain line' };
const MULTILINE: EditorCommand = { type: 'paste', text: 'Line one\nLine two' };
const RICH: EditorCommand = {
  type: 'paste',
  text: 'Pasted one\nPasted two',
  html: HTML_PARAGRAPHS,
};
const RICH_TABLE: EditorCommand = { type: 'paste', text: 'H1\tH2', html: HTML_TABLE };
const TABLE: EditorCommand = { type: 'insertTable', rows: 2, cols: 2 };

describe('paste and table insertion join a history group', () => {
  test('split then plain paste in the body is one undo step', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      await expectOneUndoStep(editor, [SPLIT, PLAIN], (text) =>
        expect(text).toContain('Plain line')
      );
    }));

  test('split then multi-paragraph plain paste is one undo step', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      await expectOneUndoStep(editor, [SPLIT, MULTILINE], (text) =>
        expect(text).toContain('Line two')
      );
    }));

  test('split then rich HTML paste lands through the fragment lane in one undo step', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      await expectOneUndoStep(editor, [SPLIT, RICH], (text) => {
        expect(text).toContain('Pasted one');
        expect(text).toContain('Pasted two');
      });
    }));

  test('split then an HTML table paste is one undo step', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      await expectOneUndoStep(editor, [SPLIT, RICH_TABLE], (text) =>
        expect(text).toContain('<w:tbl>')
      );
    }));

  test('split, paste and table insertion are one undo step', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      await expectOneUndoStep(editor, [SPLIT, RICH, TABLE], (text) => {
        expect(text).toContain('Pasted two');
        expect(text.match(/<w:tc>/g)?.length).toBe(4);
      });
    }));

  test('split then table insertion is one undo step', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      await expectOneUndoStep(editor, [SPLIT, TABLE], (text) =>
        expect(text.match(/<w:tc>/g)?.length).toBe(4)
      );
    }));

  test('a table cell takes split, rich paste and a nested table in one undo step', () =>
    withDocument(docx(TABLE_DOC), async (editor) => {
      const cell = editor.findMatches('Cell text')[0]!.blockId;
      caret(editor, cell, 4);
      await expectOneUndoStep(editor, [SPLIT, RICH, TABLE], (text) => {
        expect(text).toContain('Pasted two');
        expect(text.match(/<w:tbl>/g)?.length).toBe(2);
      });
    }));

  test('a paste over a selected range replaces it inside the group', () =>
    withDocument(docx(paragraph('Alpha beta gamma')), async (editor) => {
      const id = editor.surface!.session.paragraphIds()[0]!;
      caret(editor, id, 5);
      const before = await saved(editor);
      const group = editor.beginHistoryGroup();
      expect(editor.exec(SPLIT, { historyGroup: group })).toMatchObject({ ok: true });
      const tail = editor.surface!.state().selection.head.paragraphId;
      editor.surface!.setSelection({
        anchor: { paragraphId: tail, offset: 1 },
        head: { paragraphId: tail, offset: 5 },
      });
      expect(editor.exec(RICH, { historyGroup: group })).toMatchObject({
        ok: true,
        history: { kind: 'extended' },
      });
      group.end();
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await saved(editor)).toEqual(before);
    }));

  test('pasteWithoutFormatting joins the group', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      await expectOneUndoStep(
        editor,
        [SPLIT, { type: 'pasteWithoutFormatting', text: 'Plain only' }],
        (text) => expect(text).toContain('Plain only')
      );
    }));

  test('a paste into a text box joins the group', () =>
    withDocument(textboxDocx(), async (editor) => {
      const match = editor.findMatches('boxed needle')[0]!;
      expect(editor.surface!.setActiveScope(match.scope!)).toBe(true);
      caret(editor, match.blockId, 5);
      await expectOneUndoStep(editor, [SPLIT, RICH], (text) =>
        expect(text).toContain('Pasted two')
      );
    }));

  test('a suggested paste is one tracked group with the split', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      await expectOneUndoStep(editor, [SPLIT, RICH], (text) => {
        expect(text).toContain('<w:ins ');
        expect(text).toContain('Pasted two');
      });
    }));
});

describe('every story groups a split with a paste', () => {
  for (const story of STORY_KINDS) {
    for (const [name, probe] of [
      ['plain paragraph', PROBE.plain],
      ['list paragraph', PROBE.numbered],
    ] as const) {
      test(`${story}: ${name}`, async () => {
        const open = openStory(story);
        try {
          caretIn(open, probe);
          const before = await savedParts(open);
          const group = open.editor.beginHistoryGroup();
          expect(open.editor.exec(SPLIT, { historyGroup: group })).toMatchObject({
            ok: true,
            history: { kind: 'started' },
          });
          expect(open.editor.exec(RICH, { historyGroup: group })).toMatchObject({
            ok: true,
            changed: true,
            history: { kind: 'extended' },
          });
          group.end();
          const after = await savedParts(open);
          expect([...after.values()].join('\n')).toContain('Pasted two');
          expect(open.editor.exec({ type: 'undo' }).ok).toBe(true);
          expect(await savedParts(open)).toEqual(before);
          expect(open.editor.exec({ type: 'redo' }).ok).toBe(true);
          expect(await savedParts(open)).toEqual(after);
        } finally {
          open.destroy();
        }
      });
    }
  }

  for (const story of STORY_KINDS) {
    test(`${story}: split and table insertion are one undo step`, async () => {
      const open = openStory(story);
      try {
        caretIn(open, PROBE.plain);
        const before = await savedParts(open);
        const group = open.editor.beginHistoryGroup();
        expect(open.editor.exec(SPLIT, { historyGroup: group }).ok).toBe(true);
        expect(open.editor.exec(TABLE, { historyGroup: group })).toMatchObject({
          ok: true,
          changed: true,
          history: { kind: 'extended' },
        });
        group.end();
        const after = await savedParts(open);
        expect([...after.values()].join('\n').match(/<w:tc>/g)?.length).toBe(4);
        expect(open.editor.exec({ type: 'undo' }).ok).toBe(true);
        expect(await savedParts(open)).toEqual(before);
        expect(open.editor.exec({ type: 'redo' }).ok).toBe(true);
        expect(await savedParts(open)).toEqual(after);
      } finally {
        open.destroy();
      }
    });
  }
});

describe('every paste lane joins the group', () => {
  // A paste into field codes keeps only the text: the fragment lane refuses, lands nothing,
  // and hands the group to the plain lane.
  const FIELD =
    '<w:p><w:r><w:t>A</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve">IF 1 = 1 "</w:instrText></w:r></w:p>' +
    '<w:p><w:r><w:instrText>Inside</w:instrText></w:r></w:p>' +
    '<w:p><w:r><w:instrText xml:space="preserve">" ""</w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>R</w:t></w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';

  test('a refused fragment lane falls back to plain text inside the group', () =>
    withDocument(docx(paragraph('Head text') + FIELD), async (editor) => {
      const ids = editor.surface!.session.paragraphIds();
      const before = await saved(editor);
      const group = editor.beginHistoryGroup();
      editor.surface!.setSelection({
        anchor: { paragraphId: ids[0]!, offset: 0 },
        head: { paragraphId: ids[0]!, offset: 4 },
      });
      expect(
        editor.exec({ type: 'toggleMark', mark: 'bold' }, { historyGroup: group })
      ).toMatchObject({ ok: true, history: { kind: 'started' } });
      caret(editor, ids[2]!, 0);
      expect(
        editor.exec({ type: 'paste', text: 'P', html: '<p>P</p>' }, { historyGroup: group })
      ).toMatchObject({ ok: true, changed: true, history: { kind: 'extended' } });
      group.end();
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await saved(editor)).toEqual(before);
      expect(editor.snapshot().canUndo).toBe(false);
    }));

  test('HTML with a picture and a list lands in the group', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      const before = await saved(editor);
      const html =
        '<p>x<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" width="10" height="10"></p>' +
        '<ul><li>L1</li><li>L2</li></ul>';
      const group = editor.beginHistoryGroup();
      expect(editor.exec(SPLIT, { historyGroup: group }).ok).toBe(true);
      expect(
        editor.exec({ type: 'paste', text: 'x\nL1\nL2', html }, { historyGroup: group })
      ).toMatchObject({ ok: true, history: { kind: 'extended' } });
      group.end();
      const after = await saved(editor);
      expect(after.get('word/document.xml')).toContain('<w:drawing>');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      // The main story is compared: an undone list paste keeps its numbering part on main too.
      expect((await saved(editor)).get('word/document.xml')).toBe(before.get('word/document.xml'));
      expect(editor.snapshot().canUndo).toBe(false);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(await saved(editor)).toEqual(after);
    }));

  test('a paste with a text box selected goes into the box inside the group', () =>
    withDocument(textboxDocx(), async (editor) => {
      const body = editor.findMatches('body')[0]!;
      caret(editor, body.blockId, 2);
      const before = await saved(editor);
      const group = editor.beginHistoryGroup();
      expect(editor.exec(SPLIT, { historyGroup: group }).ok).toBe(true);
      editor.selectMatch(editor.findMatches('boxed needle')[0]!);
      expect(editor.exec(PLAIN, { historyGroup: group })).toMatchObject({
        ok: true,
        history: { kind: 'extended' },
      });
      group.end();
      expect(editor.findMatches('Plain line')[0]?.scope?.kind).toBe('frame');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await saved(editor)).toEqual(before);
    }));

  test('a paste over a cell selection joins the group', () =>
    withDocument(docx(TABLE_DOC), async (editor) => {
      const surface = editor.surface!;
      caret(editor, surface.session.paragraphIds()[0]!, 6);
      const before = await saved(editor);
      const group = editor.beginHistoryGroup();
      expect(editor.exec(SPLIT, { historyGroup: group }).ok).toBe(true);
      const fragment = surface.layout().pages[0]!.fragments.find((entry) => entry.kind === 'table');
      surface.setCellSelection(
        wholeTableCellSelection(surface.layout(), (fragment as { tableId: string }).tableId)
      );
      expect(surface.state().cellSelection).not.toBeNull();
      expect(editor.exec(PLAIN, { historyGroup: group })).toMatchObject({
        ok: true,
        history: { kind: 'extended' },
      });
      group.end();
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await saved(editor)).toEqual(before);
    }));
});

describe('undo puts the caret where the group started', () => {
  const orders: readonly (readonly EditorCommand[])[] = [
    [SPLIT, RICH],
    [RICH, SPLIT],
    [RICH, RICH],
    [PLAIN, TABLE],
    [TABLE, RICH],
    // Controls: groups that were already groupable keep the caret where they started.
    [SPLIT, { type: 'replaceText', text: 'Gamma' }],
    [SPLIT, SPLIT, { type: 'replaceText', text: 'Gamma' }],
  ];
  for (const commands of orders) {
    test(commands.map((command) => command.type).join(' then '), () =>
      withDocument(docx(paragraph('Alpha beta')), async (editor) => {
        const id = editor.surface!.session.paragraphIds()[0]!;
        caret(editor, id, 5);
        const group = editor.beginHistoryGroup();
        for (const command of commands) {
          expect(editor.exec(command, { historyGroup: group }).ok).toBe(true);
        }
        group.end();
        expect(editor.exec({ type: 'undo' }).ok).toBe(true);
        expect(editor.surface!.state().selection).toEqual({
          anchor: { paragraphId: id, offset: 5 },
          head: { paragraphId: id, offset: 5 },
        });
      })
    );
  }
});

describe('grouping keeps its boundaries', () => {
  test('ungrouped paste and table insertion stay separate undo steps', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      const before = await saved(editor);
      expect(editor.exec(SPLIT).ok).toBe(true);
      const split = await saved(editor);
      expect(editor.exec(RICH).ok).toBe(true);
      const pasted = await saved(editor);
      expect(editor.exec(TABLE).ok).toBe(true);
      editor.exec({ type: 'undo' });
      expect(await saved(editor)).toEqual(pasted);
      editor.exec({ type: 'undo' });
      expect(await saved(editor)).toEqual(split);
      editor.exec({ type: 'undo' });
      expect(await saved(editor)).toEqual(before);
    }));

  test('an ungrouped paste between grouped frames closes the group', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      const group = editor.beginHistoryGroup();
      expect(editor.exec(SPLIT, { historyGroup: group }).ok).toBe(true);
      expect(editor.exec(PLAIN).ok).toBe(true);
      expect(editor.exec(RICH, { historyGroup: group })).toMatchObject({
        ok: true,
        history: { kind: 'split' },
      });
      group.end();
    }));

  test('a refused paste writes nothing and leaves the group open', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      const before = await saved(editor);
      const group = editor.beginHistoryGroup();
      expect(editor.exec(SPLIT, { historyGroup: group }).ok).toBe(true);
      const split = await saved(editor);
      // Empty payload: refused by the command gate before anything runs.
      expect(editor.exec({ type: 'paste', text: '' }, { historyGroup: group })).toMatchObject({
        ok: false,
        code: 'invalidArgs',
      });
      expect(await saved(editor)).toEqual(split);
      expect(editor.exec(PLAIN, { historyGroup: group })).toMatchObject({
        ok: true,
        history: { kind: 'extended' },
      });
      group.end();
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await saved(editor)).toEqual(before);
    }));

  test('can() answers a grouped paste and table insertion like exec', () =>
    withDocument(docx(paragraph('Alpha beta')), async (editor) => {
      caret(editor, editor.surface!.session.paragraphIds()[0]!, 5);
      const group = editor.beginHistoryGroup();
      expect(editor.can(PLAIN, { historyGroup: group })).toEqual({ ok: true });
      expect(editor.can(TABLE, { historyGroup: group })).toEqual({ ok: true });
      group.end();
      expect(editor.can(PLAIN, { historyGroup: group })).toMatchObject({
        ok: false,
        code: 'unsupported',
      });
    }));
});
