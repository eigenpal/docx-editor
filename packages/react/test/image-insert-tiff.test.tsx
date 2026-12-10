// Inserting a TIFF picture: the async preflight converts it to PNG at the TIFF resolution, the
// picker accepts it, the document stores a PNG part, and a second insert during the conversion
// is refused. The Vue twins are in `packages/vue/test/image-authoring.test.ts` and
// `packages/vue/test/image-insert-refusal.test.ts`.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { unzipSync } from 'fflate';
import { validateRasterHeader, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorToolbar } from '../src/editor/toolbar/index.ts';
import { normalizeImageBytes, prepareImageBytes } from '../src/editor/images/normalizeImageFile.ts';
import { baselineRgbTiff, extentOnlyTiff } from '../../core/src/store/__tests__/tiff-test-bytes.ts';
import { decodePort } from '../../core/src/editor/__tests__/drawing-image-paste-fixture.ts';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);

afterEach(cleanup);

async function mount() {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document="blank"
      imageDecodePort={decodePort}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      <DocxEditorToolbar />
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  for (let attempt = 0; attempt < 50 && !instance?.surface; attempt++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
  if (!instance) throw new Error('editor did not mount');
  return { view, editor: instance as DocxEditorInstance };
}

describe('TIFF picture insert', () => {
  test('converts a TIFF to PNG and sizes it from the TIFF resolution', async () => {
    const tiff = baselineRgbTiff(288, 144, true, { x: [144, 1], y: [144, 1], unit: 2 });
    // The synchronous preflight still refuses a TIFF: only the async one converts.
    const refused = normalizeImageBytes(tiff);
    expect(refused.ok ? null : refused.reasonKey).toBe('imageInsert.errors.unsupportedFormat');
    const prepared = await prepareImageBytes(tiff);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.mime).toBe('image/png');
    expect(validateRasterHeader(prepared.bytes, 'image/png')).toMatchObject({
      pixelWidth: 288,
      pixelHeight: 144,
    });
    // PNG stores density in whole pixels per metre, so 144 DPI reads back within 0.01 pt.
    expect(prepared.widthPoints).toBeCloseTo(144, 1);
    expect(prepared.heightPoints).toBeCloseTo(72, 1);
  });

  test('a TIFF with no resolution sizes at 96 DPI', async () => {
    const prepared = await prepareImageBytes(baselineRgbTiff(96, 48));
    expect(prepared.ok && [prepared.widthPoints, prepared.heightPoints]).toEqual([72, 36]);
  });

  test('a TIFF larger than the default encoded limit converts, because the PNG is stored', async () => {
    // 3000 × 3800 uncompressed RGB is about 34 MB, over the 32 MB default for stored pictures.
    const tiff = baselineRgbTiff(3000, 3800, true, { x: [300, 1], y: [300, 1], unit: 2 });
    expect(tiff.byteLength).toBeGreaterThan(32 * 1024 * 1024);
    const prepared = await prepareImageBytes(tiff);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.mime).toBe('image/png');
    expect(prepared.bytes.byteLength).toBeLessThan(32 * 1024 * 1024);
    expect(prepared.widthPoints).toBeCloseTo(720, 0);
  });

  test('refuses a TIFF that is too large or unreadable', async () => {
    const big = await prepareImageBytes(extentOnlyTiff(20_000, 20_000));
    expect(big.ok ? null : big.reasonKey).toBe('imageInsert.errors.oversize');
    const broken = await prepareImageBytes(extentOnlyTiff(4, 4));
    expect(broken.ok ? null : broken.reasonKey).toBe('imageInsert.errors.invalidSignature');
  });

  test('other formats pass through the async preflight unchanged', async () => {
    const prepared = await prepareImageBytes(PNG_1X1);
    expect(prepared.ok && prepared.bytes).toBe(PNG_1X1);
    const svg = await prepareImageBytes(new TextEncoder().encode('<svg/>'));
    expect(svg.ok).toBe(false);
  });

  test('a second insert while a TIFF converts is refused, and the first lands', async () => {
    const { view, editor } = await mount();
    const input = view.container.querySelector('.docx-image-insert__input') as HTMLInputElement;
    const tiff = new File([new Uint8Array(baselineRgbTiff(16, 8))], 'scan.tif', {
      type: 'image/tiff',
    });
    const png = new File([PNG_1X1], 'pixel.png', { type: 'image/png' });
    await act(async () => {
      fireEvent.change(input, { target: { files: [tiff] } });
      fireEvent.change(input, { target: { files: [png] } });
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(within(view.container).getByRole('alertdialog').textContent).toContain(
      'Another picture is still being inserted.'
    );
    const parts = unzipSync(new Uint8Array(await editor.save()));
    const media = Object.keys(parts).filter((name) => name.startsWith('word/media/'));
    const sizes = media.map((name) => validateRasterHeader(parts[name]!, 'image/png'));
    expect(sizes.filter((header) => header?.pixelWidth === 16)).toHaveLength(1);
    expect(sizes.filter((header) => header?.pixelWidth === 1)).toHaveLength(0);
  });

  test('TIFF file input inserts the picture as a PNG part', async () => {
    const { view, editor } = await mount();
    const beforeRevision = editor.surface!.session.packageRevision();
    const input = view.container.querySelector('.docx-image-insert__input') as HTMLInputElement;
    expect(input.accept).toContain('image/tiff');
    const file = new File([new Uint8Array(baselineRgbTiff(16, 8))], 'scan.tif', {
      type: 'image/tiff',
    });
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    // Scoped to this editor: the dialog renders in place, and other files may leave one in the body.
    expect(within(view.container).queryByRole('alertdialog')).toBeNull();
    expect(editor.surface!.session.packageRevision()).toBeGreaterThan(beforeRevision);
    const parts = unzipSync(new Uint8Array(await editor.save()));
    const media = Object.keys(parts).filter((name) => name.startsWith('word/media/'));
    expect(media.some((name) => name.endsWith('.png'))).toBe(true);
    expect(media.some((name) => /\.tiff?$/.test(name))).toBe(false);
    const inserted = media
      .map((name) => parts[name]!)
      .find((bytes) => {
        const header = validateRasterHeader(bytes, 'image/png');
        return header?.pixelWidth === 16 && header.pixelHeight === 8;
      });
    expect(inserted).toBeDefined();
  });
});
