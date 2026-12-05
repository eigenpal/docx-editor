// The table color popups (cell fill and border color) with real pointer input: a pointerdown on
// any control in the popup keeps the popup open until its click runs, and a pointerdown outside
// the popup closes it. Clear cell fill removes the direct cell shading (ECMA-376 Part 1, 17.4.32
// `shd`, `CT_Shd`, in 17.4.69 `tcPr`), so the cell shows the fill of its table style again.
// The Vue twin is `packages/vue/test/table-color-popup.test.ts`.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorToolbar } from '../src/editor/toolbar/index.ts';
import {
  BAND_FILL,
  BANDED_TABLE_SOURCE,
  DIRECT_FILL,
  paintedCellFill,
  pointerClick,
  savedCellProperties,
} from './table-color-popup-cases.ts';

afterEach(() => {
  cleanup();
});

async function mount() {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={BANDED_TABLE_SOURCE}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      <DocxEditorToolbar preset={false} overflow={false}>
        <DocxEditorToolbar.TableBorderColor />
        <DocxEditorToolbar.TableCellFill />
      </DocxEditorToolbar>
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const editor = instance! as DocxEditorInstance;
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  act(() => {
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 1 },
    });
  });
  return { view, editor };
}

const step = async (dispatch: () => void): Promise<void> => {
  await act(async () => {
    dispatch();
  });
};

async function openPopup(root: Element): Promise<Element> {
  await pointerClick(root.querySelector('.docx-toolbar__colorsplit-caret')!, step);
  const popup = root.querySelector('[role="dialog"]');
  expect(popup).not.toBeNull();
  return popup!;
}

describe('the cell fill popup', () => {
  test('a click on Clear cell fill removes the direct fill and shows the style fill', async () => {
    const { view, editor } = await mount();
    const root = view.container.querySelector('[data-slot="table.cellFill"]')!;
    expect(paintedCellFill(view.container, 'A1')).toBe(DIRECT_FILL);
    const popup = await openPopup(root);
    await pointerClick(popup.querySelector('.docx-toolbar__swatch-clear')!, step);
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(savedCellProperties(await editor.save(), 'A1')).not.toContain('<w:shd');
    expect(paintedCellFill(view.container, 'A1')).toBe(BAND_FILL);
    // Undo restores the direct fill.
    await act(async () => {
      editor.exec({ type: 'undo' });
    });
    expect(savedCellProperties(await editor.save(), 'A1')).toContain(`w:fill="${DIRECT_FILL}"`);
  });

  test('a click on a swatch applies its color', async () => {
    const { view, editor } = await mount();
    const root = view.container.querySelector('[data-slot="table.cellFill"]')!;
    const popup = await openPopup(root);
    await pointerClick(popup.querySelector('[data-pick="#FFFF00"]')!, step);
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(savedCellProperties(await editor.save(), 'A1')).toContain('w:fill="FFFF00"');
  });

  test('a pick gives the focus back through the editor, so the caret stays in the cell', async () => {
    const { view, editor } = await mount();
    const before = editor.surface!.state().selection;
    let focused = 0;
    const focus = editor.focus.bind(editor);
    editor.focus = () => {
      focused += 1;
      return focus();
    };
    const root = view.container.querySelector('[data-slot="table.cellFill"]')!;
    await pointerClick((await openPopup(root)).querySelector('[data-pick="#FFFF00"]')!, step);
    await pointerClick((await openPopup(root)).querySelector('.docx-toolbar__swatch-clear')!, step);
    // A bare focus on the pages layer lets the browser move the selection to the document start.
    expect(focused).toBe(2);
    expect(editor.surface!.state().selection).toEqual(before);
  });

  test('a pointerdown on the hex field keeps the popup open', async () => {
    const { view } = await mount();
    const root = view.container.querySelector('[data-slot="table.cellFill"]')!;
    const popup = await openPopup(root);
    await pointerClick(popup.querySelector('.docx-color-picker__hex input')!, step);
    expect(root.querySelector('[role="dialog"]')).not.toBeNull();
  });

  test('a pointerdown outside the popup closes it', async () => {
    const { view } = await mount();
    const root = view.container.querySelector('[data-slot="table.cellFill"]')!;
    await openPopup(root);
    await pointerClick(view.container.querySelector('.docx-pages')!, step);
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  test('a second click on the caret closes the popup', async () => {
    const { view } = await mount();
    const root = view.container.querySelector('[data-slot="table.cellFill"]')!;
    await openPopup(root);
    await pointerClick(root.querySelector('.docx-toolbar__colorsplit-caret')!, step);
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  test('Escape closes the popup and returns the focus to the caret', async () => {
    const { view } = await mount();
    const root = view.container.querySelector('[data-slot="table.cellFill"]')!;
    const popup = await openPopup(root);
    const swatch = popup.querySelector<HTMLElement>('[data-color-swatch]')!;
    await act(async () => {
      swatch.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
    });
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.docx-toolbar__colorsplit-caret'));
  });
});

describe('the border color popup', () => {
  test('a pointerdown on a swatch keeps the popup open until the click applies it', async () => {
    const { view, editor } = await mount();
    const root = view.container.querySelector('[data-slot="table.borderColor"]')!;
    const popup = await openPopup(root);
    await pointerClick(popup.querySelector('[data-pick="#FF0000"]')!, step);
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(savedCellProperties(await editor.save(), 'A1')).toContain('w:color="FF0000"');
  });
});
