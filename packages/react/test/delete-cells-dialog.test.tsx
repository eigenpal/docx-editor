// The Delete cells dialog: Backspace over a block of selected cells that is neither whole rows
// nor whole columns opens it. OK deletes the chosen rows or columns as one undo step and
// returns the focus to the document; Escape changes nothing; `popups.deleteCells={false}`
// leaves Backspace to clear the cells.

import './dom-setup.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (r: number) => `<w:tr><w:tc>${p(`R${r}C1`)}</w:tc><w:tc>${p(`R${r}C2`)}</w:tc></w:tr>`;
// A last row with one cell across both columns: the first column cannot shift up over it.
const WIDE_ROW = `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p('Wide')}</w:tc></w:tr>`;
const source = (extraRows = '') =>
  zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>` +
        '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
        `${row(1)}${row(2)}${row(3)}${extraRows}</w:tbl>${p('After')}</w:body></w:document>`
    ),
  });

function mount(popups?: { deleteCells?: false }, extraRows = '') {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={source(extraRows)}
      {...(popups ? { popups } : {})}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  const editor = () => instance!;
  const selectFirstColumnOfTwoRows = () =>
    act(() => {
      const surface = editor().surface!;
      const [r1c1, , r2c1] = surface.session.paragraphIds();
      surface.setSelection({
        anchor: { paragraphId: r1c1!, offset: 1 },
        head: { paragraphId: r2c1!, offset: 1 },
      });
    });
  const backspace = () =>
    act(() => {
      fireEvent.keyDown(view.container.querySelector('.docx-pages')!, { key: 'Backspace' });
    });
  const dialog = () =>
    view.container.ownerDocument.querySelector<HTMLDialogElement>(
      '[data-docx-dialog="deleteCells"]'
    );
  return { view, editor, selectFirstColumnOfTwoRows, backspace, dialog };
}

afterEach(cleanup);

describe('Delete cells dialog', () => {
  test('opens with four options, Shift cells left chosen, and OK shifts the cells left', () => {
    const { editor, selectFirstColumnOfTwoRows, backspace, dialog } = mount();
    selectFirstColumnOfTwoRows();
    backspace();
    const panel = dialog();
    expect(panel).not.toBeNull();
    expect(panel!.getAttribute('aria-label')).toBe('Delete cells');
    const radios = [...panel!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((radio) => radio.value)).toEqual([
      'shiftLeft',
      'shiftUp',
      'deleteRows',
      'deleteColumns',
    ]);
    expect(radios.map((radio) => radio.checked)).toEqual([true, false, false, false]);
    expect(
      [...panel!.querySelectorAll('[data-docx-part="field"]')].map((label) => label.textContent)
    ).toEqual(['Shift cells left', 'Shift cells up', 'Delete entire row', 'Delete entire column']);
    act(() => {
      fireEvent.click(panel!.querySelector('[data-docx-part="apply"]')!);
    });
    expect(dialog()).toBeNull();
    expect(editor().findMatches('R1C1')).toHaveLength(0);
    expect(editor().findMatches('R1C2')).toHaveLength(1);
    expect(editor().findMatches('R3C1')).toHaveLength(1);
    act(() => {
      editor().exec({ type: 'undo' });
    });
    expect(editor().findMatches('R1C1')).toHaveLength(1);
  });

  test('an option the editor cannot run shows disabled, with the reason', () => {
    const { selectFirstColumnOfTwoRows, backspace, dialog } = mount(undefined, WIDE_ROW);
    selectFirstColumnOfTwoRows();
    backspace();
    const panel = dialog()!;
    const radios = [...panel.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((radio) => radio.value)).toEqual([
      'shiftLeft',
      'shiftUp',
      'deleteRows',
      'deleteColumns',
    ]);
    expect(radios.map((radio) => radio.disabled)).toEqual([false, true, false, false]);
    expect(radios[0]!.checked).toBe(true);
    const hints = [...panel.querySelectorAll('[data-docx-part="hint"]')];
    expect(hints.map((hint) => hint.textContent)).toEqual([
      'These cells cannot shift, because a merged cell or an uneven row is in the way.',
    ]);
    expect(radios[1]!.getAttribute('aria-describedby')).toBe(hints[0]!.id);
    expect(radios[0]!.hasAttribute('aria-describedby')).toBe(false);
  });

  test('Delete entire row deletes the rows that the block spans', () => {
    const { editor, selectFirstColumnOfTwoRows, backspace, dialog } = mount();
    selectFirstColumnOfTwoRows();
    backspace();
    const panel = dialog()!;
    act(() => {
      fireEvent.click(panel.querySelector('input[value="deleteRows"]')!);
    });
    act(() => {
      fireEvent.click(panel.querySelector('[data-docx-part="apply"]')!);
    });
    expect(editor().findMatches('R1C2')).toHaveLength(0);
    expect(editor().findMatches('R3C1')).toHaveLength(1);
  });

  test('Delete entire column chosen with the keyboard and Enter', () => {
    const { editor, selectFirstColumnOfTwoRows, backspace, dialog } = mount();
    selectFirstColumnOfTwoRows();
    backspace();
    const panel = dialog()!;
    act(() => {
      fireEvent.click(panel.querySelector('input[value="deleteColumns"]')!);
    });
    act(() => {
      fireEvent.keyDown(panel, { key: 'Enter' });
    });
    expect(dialog()).toBeNull();
    expect(editor().findMatches('R3C1')).toHaveLength(0);
    expect(editor().findMatches('R3C2')).toHaveLength(1);
  });

  test('Escape closes the dialog and changes nothing', () => {
    const { editor, selectFirstColumnOfTwoRows, backspace, dialog } = mount();
    selectFirstColumnOfTwoRows();
    backspace();
    act(() => {
      fireEvent.keyDown(dialog()!, { key: 'Escape' });
    });
    expect(dialog()).toBeNull();
    expect(editor().findMatches('R1C1')).toHaveLength(1);
    expect(editor().findMatches('R2C1')).toHaveLength(1);
  });

  test('a disabled popup leaves Backspace to clear the cells', () => {
    const { editor, selectFirstColumnOfTwoRows, backspace, dialog } = mount({
      deleteCells: false,
    });
    selectFirstColumnOfTwoRows();
    backspace();
    expect(dialog()).toBeNull();
    expect(editor().findMatches('R1C1')).toHaveLength(0);
    expect(editor().findMatches('R1C2')).toHaveLength(1);
  });
});
