// The table color popups (cell fill and border color) with real pointer input: a pointerdown on
// any control in the popup keeps the popup open until its click runs, and a pointerdown outside
// the popup closes it. Clear cell fill removes the direct cell shading (ECMA-376 Part 1, 17.4.32
// `shd`, `CT_Shd`, in 17.4.69 `tcPr`), so the cell shows the fill of its table style again.
// The React twin is `packages/react/test/table-color-popup.test.tsx`.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { h } from 'vue';
import { DocxEditorToolbar } from '../src/editor/toolbar/DocxEditorToolbar';
import { ToolbarTableBorderColor, ToolbarTableCellFill } from '../src/editor/toolbar/TableControls';
import { flush } from './helpers/fixtures';
import { mountEditorTree, type MountedEditor } from './helpers/mount';
import {
  BAND_FILL,
  BANDED_TABLE_SOURCE,
  DIRECT_FILL,
  paintedCellFill,
  pointerClick,
  savedCellProperties,
} from '../../react/test/table-color-popup-cases.ts';

let mounted: MountedEditor | undefined;

afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
});

async function mount(): Promise<MountedEditor> {
  mounted = mountEditorTree(
    () =>
      h(DocxEditorToolbar, { preset: false, overflow: false }, () => [
        h(ToolbarTableBorderColor),
        h(ToolbarTableCellFill),
      ]),
    BANDED_TABLE_SOURCE
  );
  await flush();
  const editor = mounted.editor();
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 1 },
    head: { paragraphId, offset: 1 },
  });
  await flush();
  return mounted;
}

const step = async (dispatch: () => void): Promise<void> => {
  dispatch();
  const { nextTick } = await import('vue');
  await nextTick();
};

async function openPopup(root: Element): Promise<Element> {
  await pointerClick(root.querySelector('.docx-toolbar__colorsplit-caret')!, step);
  await flush();
  const popup = root.querySelector('[role="dialog"]');
  expect(popup).not.toBeNull();
  return popup!;
}

describe('the cell fill popup', () => {
  test('a click on Clear cell fill removes the direct fill and shows the style fill', async () => {
    const { container, editor } = await mount();
    const root = container.querySelector('[data-slot="table.cellFill"]')!;
    expect(paintedCellFill(container, 'A1')).toBe(DIRECT_FILL);
    const popup = await openPopup(root);
    await pointerClick(popup.querySelector('.docx-toolbar__swatch-clear')!, step);
    await flush();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(savedCellProperties(await editor().save(), 'A1')).not.toContain('<w:shd');
    expect(paintedCellFill(container, 'A1')).toBe(BAND_FILL);
    // Undo restores the direct fill.
    editor().exec({ type: 'undo' });
    await flush();
    expect(savedCellProperties(await editor().save(), 'A1')).toContain(`w:fill="${DIRECT_FILL}"`);
  });

  test('a click on a swatch applies its color', async () => {
    const { container, editor } = await mount();
    const root = container.querySelector('[data-slot="table.cellFill"]')!;
    const popup = await openPopup(root);
    await pointerClick(popup.querySelector('[data-pick="#FFFF00"]')!, step);
    await flush();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(savedCellProperties(await editor().save(), 'A1')).toContain('w:fill="FFFF00"');
  });

  test('a pick gives the focus back through the editor, so the caret stays in the cell', async () => {
    const { container, editor } = await mount();
    const before = editor().surface!.state().selection;
    let focused = 0;
    const instance = editor();
    const focus = instance.focus.bind(instance);
    instance.focus = () => {
      focused += 1;
      return focus();
    };
    const root = container.querySelector('[data-slot="table.cellFill"]')!;
    await pointerClick((await openPopup(root)).querySelector('[data-pick="#FFFF00"]')!, step);
    await flush();
    await pointerClick((await openPopup(root)).querySelector('.docx-toolbar__swatch-clear')!, step);
    await flush();
    // A bare focus on the pages layer lets the browser move the selection to the document start.
    expect(focused).toBe(2);
    expect(instance.surface!.state().selection).toEqual(before);
  });

  test('a pointerdown on the hex field keeps the popup open', async () => {
    const { container } = await mount();
    const root = container.querySelector('[data-slot="table.cellFill"]')!;
    const popup = await openPopup(root);
    await pointerClick(popup.querySelector('.docx-color-picker__hex input')!, step);
    await flush();
    expect(root.querySelector('[role="dialog"]')).not.toBeNull();
  });

  test('a pointerdown outside the popup closes it', async () => {
    const { container } = await mount();
    const root = container.querySelector('[data-slot="table.cellFill"]')!;
    await openPopup(root);
    await pointerClick(container.querySelector('.docx-pages')!, step);
    await flush();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  test('a second click on the caret closes the popup', async () => {
    const { container } = await mount();
    const root = container.querySelector('[data-slot="table.cellFill"]')!;
    await openPopup(root);
    await pointerClick(root.querySelector('.docx-toolbar__colorsplit-caret')!, step);
    await flush();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  test('Escape closes the popup and returns the focus to the caret', async () => {
    const { container } = await mount();
    const root = container.querySelector('[data-slot="table.cellFill"]')!;
    const popup = await openPopup(root);
    popup
      .querySelector('[data-color-swatch]')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
    await flush();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('.docx-toolbar__colorsplit-caret'));
  });
});

describe('the border color popup', () => {
  test('a pointerdown on a swatch keeps the popup open until the click applies it', async () => {
    const { container, editor } = await mount();
    const root = container.querySelector('[data-slot="table.borderColor"]')!;
    const popup = await openPopup(root);
    await pointerClick(popup.querySelector('[data-pick="#FF0000"]')!, step);
    await flush();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(savedCellProperties(await editor().save(), 'A1')).toContain('w:color="FF0000"');
  });
});
