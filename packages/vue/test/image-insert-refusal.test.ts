// The Vue twin of the React refusal tests in `image-authoring.test.tsx`: a file that is not a
// supported picture shows an editor dialog, never a page-blocking browser alert, and
// `popups.imageInsertError` replaces or hides it.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { h, nextTick } from 'vue';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { unzipSync } from 'fflate';
import { validateRasterHeader } from '@docx-editor.dev/core/editor';
import { mountEditorTree } from './helpers/mount';
import { baselineRgbTiff } from '../../core/src/store/__tests__/tiff-test-bytes.ts';
import { decodePort } from '../../core/src/editor/__tests__/drawing-image-paste-fixture.ts';

async function flush(): Promise<void> {
  await nextTick();
  for (let i = 0; i < 10; i++) await new Promise((r) => queueMicrotask(r));
  await new Promise((r) => setTimeout(r, 50));
}

afterEach(() => {
  document.body.innerHTML = '';
});

async function chooseNonImage(container: HTMLElement): Promise<void> {
  const input = container.querySelector('.docx-image-insert__input') as HTMLInputElement;
  const file = new File([new TextEncoder().encode('PK not a picture')], 'report.docx');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change'));
  await flush();
}

const refusalDialog = () => document.querySelector('[data-docx-dialog="imageInsertError"]');

describe('picture refusal (Vue)', () => {
  test('a refused file shows an editor dialog, never a browser alert', async () => {
    const original = window.alert;
    let alerted = false;
    window.alert = () => {
      alerted = true;
    };
    try {
      const view = mountEditorTree(() => h(DocxEditorToolbar));
      await flush();
      await chooseNonImage(view.container);
      expect(alerted).toBe(false);
      const dialog = refusalDialog()!;
      expect(dialog.getAttribute('role')).toBe('alertdialog');
      expect(dialog.textContent).toContain(
        'The file is not a supported PNG, JPEG, GIF, or TIFF image.'
      );
      const close = [...dialog.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Close'
      )!;
      close.click();
      await flush();
      expect(refusalDialog()).toBeNull();
    } finally {
      window.alert = original;
    }
  });

  test('an unreadable file shows a refusal without an unhandled rejection', async () => {
    const view = mountEditorTree(() => h(DocxEditorToolbar));
    await flush();
    const before = view.editor().getDocumentHandle().revision;
    const file = new File([], 'unreadable.png', { type: 'image/png' });
    file.arrayBuffer = async () => {
      throw new Error('read failed');
    };
    const input = view.container.querySelector('.docx-image-insert__input')!;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await flush();
    expect(view.container.querySelector('[data-docx-dialog="imageInsertError"]')).not.toBeNull();
    expect(view.editor().getDocumentHandle().revision).toBe(before);
    view.unmount();
  });

  test('popups.imageInsertError replaces the refusal dialog, and false shows nothing', async () => {
    const custom = mountEditorTree(() => h(DocxEditorToolbar), undefined, undefined, undefined, {
      popups: {
        imageInsertError: ({ message }: { message: string }) =>
          h('p', { 'data-testid': 'own-refusal' }, message),
      },
    });
    await flush();
    await chooseNonImage(custom.container);
    expect(document.querySelector('[data-testid="own-refusal"]')?.textContent).toContain(
      'PNG, JPEG, GIF, or TIFF'
    );
    expect(refusalDialog()).toBeNull();
    document.body.innerHTML = '';
    const silent = mountEditorTree(() => h(DocxEditorToolbar), undefined, undefined, undefined, {
      popups: { imageInsertError: false },
    });
    await flush();
    await chooseNonImage(silent.container);
    expect(refusalDialog()).toBeNull();
  });

  test('a TIFF file inserts as a PNG part with no refusal', async () => {
    const view = mountEditorTree(() => h(DocxEditorToolbar), undefined, undefined, undefined, {
      imageDecodePort: decodePort,
    });
    await flush();
    const before = view.editor().getDocumentHandle().revision;
    const input = view.container.querySelector('.docx-image-insert__input') as HTMLInputElement;
    expect(input.accept).toContain('image/tiff');
    const file = new File([new Uint8Array(baselineRgbTiff(16, 8))], 'scan.tif', {
      type: 'image/tiff',
    });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await flush();
    expect(refusalDialog()).toBeNull();
    expect(view.editor().getDocumentHandle().revision).not.toBe(before);
    const parts = unzipSync(new Uint8Array(await view.editor().save()));
    const media = Object.keys(parts).filter((name) => name.startsWith('word/media/'));
    expect(media.some((name) => /\.tiff?$/.test(name))).toBe(false);
    const inserted = media.find((name) => {
      const header = validateRasterHeader(parts[name]!, 'image/png');
      return header?.pixelWidth === 16 && header.pixelHeight === 8;
    });
    expect(inserted).toBeDefined();
    view.unmount();
  });

  test('a second insert while a TIFF converts is refused with its own reason', async () => {
    const view = mountEditorTree(() => h(DocxEditorToolbar), undefined, undefined, undefined, {
      imageDecodePort: decodePort,
    });
    await flush();
    const input = view.container.querySelector('.docx-image-insert__input') as HTMLInputElement;
    const choose = (file: File) => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      input.dispatchEvent(new Event('change'));
    };
    choose(new File([new Uint8Array(baselineRgbTiff(16, 8))], 'scan.tif', { type: 'image/tiff' }));
    choose(new File([new Uint8Array(baselineRgbTiff(4, 4))], 'small.tif', { type: 'image/tiff' }));
    await flush();
    expect(refusalDialog()?.textContent).toContain('Another picture is still being inserted.');
    const parts = unzipSync(new Uint8Array(await view.editor().save()));
    const widths = Object.keys(parts)
      .filter((name) => name.startsWith('word/media/'))
      .map((name) => validateRasterHeader(parts[name]!, 'image/png')?.pixelWidth);
    expect(widths).toEqual([16]);
    view.unmount();
  });
});
