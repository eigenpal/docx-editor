// A small table opened for suggesting, and reads of its saved cells.
import { expect } from 'bun:test';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import type { EditorCommand } from '../../contracts/editor.ts';
import { collectReviewItems, reviewItemKey, revisionItemsOf } from '../../store/index.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';

export const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
export const WIDTH = '<w:tcW w:w="2000" w:type="dxa"/>';
export const SAVED_WIDTH = '<w:tcW w:type="dxa" w:w="2000"/>';
export const SHD = '<w:shd w:val="clear" w:color="auto" w:fill="AABBCC"/>';
export const tc = (text: string, tcPr = WIDTH) =>
  `<w:tc>${tcPr && `<w:tcPr>${tcPr}</w:tcPr>`}${p(text)}</w:tc>`;
export const tr = (cells: string, trPr = '') =>
  `<w:tr>${trPr && `<w:trPr>${trPr}</w:trPr>`}${cells}</w:tr>`;
export const table = (...rows: string[]) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `${rows.join('')}</w:tbl>`;
export const mark = (name: string, author: string, id = 90) =>
  `<w:${name} w:id="${id}" w:author="${author}" w:date="2026-01-01T00:00:00Z"/>`;
export const PLAIN = table(tr(tc('a1') + tc('a2')), tr(tc('b1') + tc('b2')));

/** Mounts tables for suggesting; `cleanup` closes them after each test. */
export function suggestingTables() {
  const cleanups: (() => void)[] = [];
  return {
    cleanup: () => cleanups.splice(0).forEach((cleanup) => cleanup()),
    /** Opens a table; `edit` changes the parts of the file before that. */
    open(body = PLAIN, edit?: (parts: Record<string, Uint8Array>) => void) {
      const parts = unzipSync(docx(p('before') + body + p('after')));
      edit?.(parts);
      const container = document.createElement('div');
      document.body.append(container);
      const editor = createDocxEditor({
        container,
        document: zipSync(parts),
        author: 'Writer',
        modules: [
          {
            id: 'review',
            review: {
              displayModes: ['all-markup', 'proposed', 'original'],
              collectReviewItems,
              revisionItemsOfParagraph: () => [],
            },
          },
        ],
      });
      cleanups.push(() => {
        editor.destroy();
        container.remove();
      });
      if (!editor.surface) throw new Error('surface failed to mount');
      editor.surface.setEditingMode('suggest');
      return editor;
    },
  };
}

export async function tableXml(editor: DocxEditorInstance): Promise<string> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return /<w:tbl>.*<\/w:tbl>/s.exec(xml)![0];
}

/** Each cell's properties, by the cell's text. */
export async function cells(editor: DocxEditorInstance): Promise<Record<string, string>> {
  const xml = await tableXml(editor);
  return Object.fromEntries(
    [...xml.matchAll(/<w:tc>(?:<w:tcPr>(.*?)<\/w:tcPr>(?=<w:p\b)|<w:tcPr\/>)?(.*?)<\/w:tc>/gs)].map(
      ([, tcPr, content]) => [
        /<w:(?:t|delText)(?: [^>]*)?>([^<]*)</.exec(content!)?.[1] ?? '',
        tcPr ?? '',
      ]
    )
  );
}

export const select = (editor: DocxEditorInstance, from: [number, number], to = from) =>
  selectCellRectangle(
    editor.surface!,
    { row: from[0], column: from[1] },
    { row: to[0], column: to[1] }
  );

export const cards = (editor: DocxEditorInstance) =>
  revisionItemsOf(editor.surface!.session.part());

export const fill = (hex: string | null): EditorCommand => ({
  type: 'setCellFill',
  color: hex === null ? null : { kind: 'hex', value: hex },
});

/** Runs a command that the editor also reports as available. */
export const run = (editor: DocxEditorInstance, command: EditorCommand) => {
  expect(editor.can(command)).toEqual({ ok: true });
  expect(editor.exec(command).ok).toBe(true);
};

/** Accepts or rejects the one suggestion of a kind, by its card. */
export const decide = (
  editor: DocxEditorInstance,
  action: 'accept' | 'reject',
  kind: 'format' | 'structural'
) => {
  const found = cards(editor).filter(
    (card) => (card.revisionKind === 'format') === (kind === 'format')
  );
  expect(found).toHaveLength(1);
  const key = reviewItemKey(found[0]!);
  expect(
    action === 'accept' ? editor.acceptReviewItem(key) : editor.rejectReviewItem(key)
  ).toMatchObject({ ok: true });
};
