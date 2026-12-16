import './dom-setup.ts';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { h } from 'vue';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { flush, mountEditorTree } from './helpers/mount';
import { PICKER_SOURCE } from './helpers/picker-document';
import { POPUP_ESCAPE_SOURCE } from './helpers/popup-escape-document';
async function update(action: () => unknown = () => {}) {
  action();
  await flush();
}
async function mount(source: Uint8Array = PICKER_SOURCE) {
  const view = mountEditorTree(
    () =>
      h(
        DocxEditorToolbar,
        { preset: false, overflow: false },
        {
          default: () => [
            h(DocxEditorToolbar.FontFamily),
            h(DocxEditorToolbar.StylePicker),
            h(DocxEditorToolbar.Zoom),
            h(DocxEditorToolbar.FontSize),
            h(DocxEditorToolbar.FontColor),
            h(DocxEditorToolbar.Highlight),
          ],
        }
      ),
    source
  );
  await flush();
  return view;
}

afterEach(() => {
  unmount?.();
  unmount = undefined;
});
let unmount: (() => void) | undefined;

test('the font picker checks installed fonts after mount and cancels pending work', async () => {
  const host = document.defaultView!;
  const request = Object.getOwnPropertyDescriptor(host, 'requestIdleCallback');
  const cancel = Object.getOwnPropertyDescriptor(host, 'cancelIdleCallback');
  const pending = new Map<number, () => void>();
  let id = 0;
  Object.defineProperties(host, {
    requestIdleCallback: {
      configurable: true,
      value: (run: () => void) => {
        pending.set(++id, run);
        return id;
      },
    },
    cancelIdleCallback: { configurable: true, value: (token: number) => pending.delete(token) },
  });
  try {
    const view = await mount();
    unmount = view.unmount;
    const read = spyOn(view.editor(), 'getAvailableFonts');
    try {
      expect(pending.size).toBe(1);
      for (const run of pending.values()) run();
      expect(read).toHaveBeenCalledTimes(1);
      expect(view.container.querySelector('.docx-toolbar__font-options')).toBeNull();
    } finally {
      read.mockRestore();
    }
    unmount();
    unmount = undefined;
    expect(pending.size).toBe(0);
  } finally {
    if (request) Object.defineProperty(host, 'requestIdleCallback', request);
    else Reflect.deleteProperty(host, 'requestIdleCallback');
    if (cancel) Object.defineProperty(host, 'cancelIdleCallback', cancel);
    else Reflect.deleteProperty(host, 'cancelIdleCallback');
  }
});

for (const slot of ['font.family', 'styles.style', 'zoom.level']) {
  test(`${slot}: named options support arrows, Escape, and focus return`, async () => {
    const view = await mount();
    unmount = view.unmount;
    const root = view.container.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
    const trigger = root.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
    expect(trigger.disabled).toBe(false);
    const visible = trigger.textContent!.replace('▾', '').trim();
    const name = trigger.getAttribute('aria-label') ?? trigger.textContent!;
    expect(name).toContain(visible);
    await update(() => {
      trigger.focus();
      trigger.click();
    });
    const list = root.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(list).not.toBeNull();
    expect(list.getAttribute('aria-label')?.length).toBeGreaterThan(0);
    const options = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.length).toBeGreaterThan(1);
    expect(options.every((option) => option.tabIndex === -1)).toBe(true);
    await update(() =>
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      )
    );
    expect(document.activeElement).toBe(options[0]);
    await update(() =>
      options[0]!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })
      )
    );
    expect(document.activeElement).toBe(options.at(-1)!);
    await update(() =>
      options
        .at(-1)!
        .dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        )
    );
    expect(root.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
}

test('font size links its open list and color pickers return focus on Escape', async () => {
  const view = await mount();
  unmount = view.unmount;
  const size = view.container.querySelector<HTMLInputElement>('[data-slot="font.size"] input')!;
  await update(() => size.focus());
  const list = view.container.querySelector('[data-slot="font.size"] [role="listbox"]')!;
  expect(size.getAttribute('aria-controls')).toBe(list.id);
  expect(list.id.length).toBeGreaterThan(0);
  for (const slot of ['text.color', 'text.highlight']) {
    const root = view.container.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
    const trigger = root.querySelector<HTMLButtonElement>('[aria-haspopup]')!;
    await update(() => {
      trigger.focus();
      trigger.click();
    });
    const dialog = root.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    // A hex code is left-to-right text in every interface language (#2434).
    if (slot === 'text.color')
      expect(dialog.querySelector('.docx-toolbar__swatch-hex')?.getAttribute('dir')).toBe('ltr');
    const option = dialog.querySelector<HTMLButtonElement>('button')!;
    await update(() => {
      option.focus();
      option.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
    });
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await update(() => trigger.click());
    const swatch = root.querySelector<HTMLButtonElement>('[role="dialog"] button')!;
    await update(() => {
      swatch.focus();
      swatch.click();
    });
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(view.container.querySelector('.docx-pages'));
  }
});

test('Escape closes a picker opened by a click while focus stays in the pages', async () => {
  const view = await mount();
  unmount = view.unmount;
  const pages = view.container.querySelector<HTMLElement>('.docx-pages')!;
  for (const slot of ['font.family', 'styles.style', 'zoom.level']) {
    const root = view.container.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
    const trigger = root.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
    // Toolbar mousedown is prevented, so the caret keeps focus in the pages.
    await update(() => {
      pages.focus();
      trigger.click();
    });
    expect(root.querySelector('[role="listbox"]')).not.toBeNull();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await update(() => pages.dispatchEvent(escape));
    expect(root.querySelector('[role="listbox"]')).toBeNull();
    // The key came from this editor, so the surface does not also act on it.
    expect(escape.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(pages);
  }
  // Escape in another field, such as a dialog or the find bar, still reaches that field.
  const field = document.createElement('input');
  view.container.append(field);
  let fieldSawEscape = false;
  field.addEventListener('keydown', () => {
    fieldSawEscape = true;
  });
  const root = view.container.querySelector<HTMLElement>('[data-slot="font.family"]')!;
  await update(() => root.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click());
  expect(root.querySelector('[role="listbox"]')).not.toBeNull();
  const fieldEscape = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  await update(() => {
    field.focus();
    field.dispatchEvent(fieldEscape);
  });
  expect(fieldSawEscape).toBe(true);
  // A key from outside the editor is left alone: the picker closes, the key goes on.
  expect(fieldEscape.defaultPrevented).toBe(false);
  expect(root.querySelector('[role="listbox"]')).toBeNull();
  field.remove();
});

test('Escape closes a picker before the header scope or the format painter', async () => {
  const view = await mount(POPUP_ESCAPE_SOURCE);
  unmount = view.unmount;
  const editor = view.editor;
  const pages = view.container.querySelector<HTMLElement>('.docx-pages')!;
  const root = view.container.querySelector<HTMLElement>('[data-slot="font.family"]')!;
  const trigger = root.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
  const escape = async (): Promise<KeyboardEvent> => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await update(() => pages.dispatchEvent(event));
    return event;
  };

  expect(editor().exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);
  await update(() => {
    pages.focus();
    trigger.click();
  });
  expect(root.querySelector('[role="listbox"]')).not.toBeNull();
  expect((await escape()).defaultPrevented).toBe(true);
  expect(root.querySelector('[role="listbox"]')).toBeNull();
  expect(editor().surface!.activeScope().kind).toBe('headerFooter');
  // With no picker open, the next Escape reaches the surface and leaves the header.
  await escape();
  expect(editor().surface!.activeScope().kind).toBe('body');

  expect(editor().surface!.formatPainter.press()).toBe(true);
  await update(() => trigger.click());
  expect(root.querySelector('[role="listbox"]')).not.toBeNull();
  await escape();
  expect(root.querySelector('[role="listbox"]')).toBeNull();
  expect(editor().surface!.formatPainter.state().mode).not.toBe('off');
  await escape();
  expect(editor().surface!.formatPainter.state().mode).toBe('off');
});

for (const slot of [
  'font.family',
  'styles.style',
  'zoom.level',
  'font.size',
  'text.color',
  'text.highlight',
]) {
  test(`${slot}: canceled surface presses dismiss the popup, and inside presses keep it open`, async () => {
    const view = await mount();
    unmount = view.unmount;
    const root = view.container.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
    const trigger = root.querySelector<HTMLElement>('[aria-haspopup]')!;
    await update(() => {
      trigger.focus();
      if (slot !== 'font.size') trigger.click();
    });
    const popup = () => root.querySelector<HTMLElement>('[role="listbox"], [role="dialog"]');
    expect(popup() !== null).toBe(true);
    const item = popup()!.querySelector<HTMLElement>('button, [role="option"]')!;
    await update(() => item.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    expect(popup() !== null).toBe(true);
    const target = document.createElement('span');
    view.container.querySelector('.docx-pages')!.append(target);
    target.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true });
    await update(() => target.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(popup() === null).toBe(true);
  });
}
