// Caret keys and typing on the focused picture overlay — parity with the React adapter. An
// inline picture is one position in its paragraph, so an arrow key leaves it for the caret
// beside it. A selected picture is an object: a typed character, Enter, and an input method
// key leave it selected and change nothing.

import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { createApp, h } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance, ImageDecodePort } from '@docx-editor.dev/core/editor';
import {
  resolveImageResourceLimits,
  selectedDrawingOverlayTargetOf,
  validateRasterHeader,
} from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { flush } from './helpers/fixtures.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);

function inlinePictureDocument(): Uint8Array {
  const drawing =
    '<wp:inline distT="0" distB="0" distL="0" distR="0">' +
    '<wp:extent cx="914400" cy="914400"/>' +
    '<wp:docPr id="1" name="green" descr="Green square"/>' +
    '<wp:cNvGraphicFramePr/>' +
    `<a:graphic xmlns:a="${A}"><a:graphicData uri="${PIC}">` +
    `<pic:pic xmlns:pic="${PIC}"><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rIdImage"><a:stretch><a:fillRect/></a:stretch></a:blip></pic:blipFill>' +
    '<pic:spPr><a:xfrm rot="0"><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>' +
    '</pic:pic></a:graphicData></a:graphic></wp:inline>';
  const body =
    `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
    `<w:body><w:p><w:r><w:t>before</w:t></w:r><w:r><w:drawing>${drawing}</w:drawing></w:r><w:r><w:t>after</w:t></w:r></w:p></w:body></w:document>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="png" ContentType="image/png"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(body),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdImage" Type="${R}/image" Target="media/image1.png"/></Relationships>`
    ),
    'word/media/image1.png': PNG_1X1,
  });
}

const decodePort: ImageDecodePort = {
  async decode(bytes, mime) {
    const header = validateRasterHeader(bytes, mime);
    if (!header) throw new Error('invalid image');
    if (header.pixelWidth * header.pixelHeight > resolveImageResourceLimits().maxPixels) {
      throw new Error('too large');
    }
    return Object.freeze({
      pixelWidth: header.pixelWidth,
      pixelHeight: header.pixelHeight,
      dpiX: 96,
      dpiY: 96,
    });
  },
};

function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: inlinePictureDocument(),
          imageDecodePort: decodePort,
          onReady: (editor: Editor) => {
            ready.push(editor as DocxEditorInstance);
          },
        },
        { default: () => h(DocxEditorViewport, null, { default: () => h(DocxEditorContent) }) }
      ),
  });
  app.mount(container);
  return {
    container,
    editor: () => ready.at(-1)!,
    unmount: () => {
      app.unmount();
      container.remove();
    },
  };
}

/** Put the selection on the picture and wait until the editor reports it. */
async function selectDrawing(editor: DocxEditorInstance): Promise<void> {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 6 },
    head: { paragraphId, offset: 6 },
  });
  for (let attempt = 0; attempt < 20 && !editor.getSelectedImage(); attempt++) {
    editor.surface!.layout();
    await flush();
  }
  await flush();
}

function overlayKey(container: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const overlay = container.querySelector<HTMLElement>('.docx-image-selection-overlay');
  if (!overlay) throw new Error('overlay missing');
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  overlay.dispatchEvent(event);
  return event;
}

afterEach(() => {
  document.body.innerHTML = '';
});

function caret(editor: DocxEditorInstance) {
  const { anchor, head } = editor.surface!.state().selection;
  return { anchor: anchor.offset, head: head.offset };
}

function text(editor: DocxEditorInstance): string {
  return editor
    .query({ type: 'paragraphs' })
    .map((paragraph) => paragraph.text)
    .join('\n');
}

for (const [init, anchor, head] of [
  [{ key: 'ArrowRight' }, 7, 7],
  [{ key: 'ArrowLeft' }, 6, 6],
  [{ key: 'ArrowRight', shiftKey: true }, 6, 8],
  [{ key: 'End' }, 12, 12],
] as const) {
  test(`${JSON.stringify(init)} on an inline picture leaves it for the text caret`, async () => {
    const mounted = mount();
    try {
      await flush();
      const editor = mounted.editor();
      await selectDrawing(editor);
      expect(editor.getSelectedImage()).not.toBeNull();
      const event = overlayKey(mounted.container, init);
      await flush();
      expect(event.defaultPrevented).toBe(true);
      expect(editor.getSelectedImage()).toBeNull();
      expect(caret(editor)).toEqual({ anchor, head });
    } finally {
      mounted.unmount();
    }
  });
}

test('a typed character and Enter do nothing, and the picture stays selected', async () => {
  const mounted = mount();
  try {
    await flush();
    const editor = mounted.editor();
    await selectDrawing(editor);
    expect(overlayKey(mounted.container, { key: 'x' }).defaultPrevented).toBe(true);
    overlayKey(mounted.container, { key: 'Enter' });
    await flush();
    expect(text(editor)).toBe('before\uFFFCafter');
    expect(editor.getSelectedImage()).not.toBeNull();
    expect(caret(editor)).toEqual({ anchor: 6, head: 6 });
  } finally {
    mounted.unmount();
  }
});

test('an input method key on an inline picture leaves it selected', async () => {
  const mounted = mount();
  try {
    await flush();
    const editor = mounted.editor();
    await selectDrawing(editor);
    overlayKey(mounted.container, { key: 'Process', keyCode: 229 });
    await flush();
    expect(text(editor)).toBe('before\uFFFCafter');
    expect(editor.getSelectedImage()).not.toBeNull();
    expect(caret(editor)).toEqual({ anchor: 6, head: 6 });
  } finally {
    mounted.unmount();
  }
});

test('Alt with a letter outside Apple platforms types nothing', async () => {
  const mounted = mount();
  try {
    await flush();
    const editor = mounted.editor();
    await selectDrawing(editor);
    overlayKey(mounted.container, { key: 'f', code: 'KeyF', altKey: true });
    await flush();
    expect(text(editor)).toBe('before\uFFFCafter');
    expect(editor.getSelectedImage()).not.toBeNull();
  } finally {
    mounted.unmount();
  }
});

test('keys on the pages reach the overlay: a character and Enter leave the picture selected', async () => {
  const mounted = mount();
  try {
    await flush();
    const editor = mounted.editor();
    await selectDrawing(editor);
    pressSelect(editor);
    await flush();
    const pages = mounted.container.querySelector<HTMLElement>('.docx-pages')!;
    const overlay = mounted.container.querySelector('.docx-image-selection-overlay');
    expect(document.activeElement).not.toBe(overlay);
    for (const key of ['x', 'Enter']) {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key });
      pages.dispatchEvent(event);
      await flush();
      expect(event.defaultPrevented).toBe(true);
    }
    expect(text(editor)).toBe('before\uFFFCafter');
    expect(editor.surface!.drawingSelectionIntent().kind).toBe('pointer');
  } finally {
    mounted.unmount();
  }
});

test('an input method key on the pages keeps an inline picture selected', async () => {
  const mounted = mount();
  try {
    await flush();
    const editor = mounted.editor();
    await selectDrawing(editor);
    pressSelect(editor);
    await flush();
    const pages = mounted.container.querySelector<HTMLElement>('.docx-pages')!;
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Process',
      keyCode: 229,
    });
    pages.dispatchEvent(event);
    // Not cancelled, which the browser cannot do: the pages drop the composition's text.
    expect(event.defaultPrevented).toBe(false);
    expect(editor.surface!.drawingSelectionIntent().kind).toBe('pointer');
    expect(caret(editor)).toEqual({ anchor: 6, head: 6 });
  } finally {
    mounted.unmount();
  }
});

/** Select the drawing as a press does: the reader's own selection. */
function pressSelect(editor: DocxEditorInstance): void {
  const surface = editor.surface!;
  const target = selectedDrawingOverlayTargetOf(surface);
  if (!target) throw new Error('no drawing selected');
  expect(surface.selectDrawing(target.id, surface.state().selection.head.paragraphId)).toBe(true);
}

test('Tab on the pages moves the keyboard to the selection frame', async () => {
  const mounted = mount();
  try {
    await flush();
    const editor = mounted.editor();
    await selectDrawing(editor);
    pressSelect(editor);
    await flush();
    const pages = mounted.container.querySelector<HTMLElement>('.docx-pages')!;
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Tab' });
    pages.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement?.classList.contains('docx-image-selection-overlay')).toBe(true);
    expect(text(editor)).toBe('before\uFFFCafter');
  } finally {
    mounted.unmount();
  }
});

test('a key on the pages during a resize leaves the document as it is', async () => {
  const mounted = mount();
  try {
    await flush();
    const editor = mounted.editor();
    await selectDrawing(editor);
    await flush();
    const handle = mounted.container.querySelector<HTMLElement>(
      '.docx-image-selection-overlay__handle'
    )!;
    const revision = editor.surface!.session.packageRevision();
    handle.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        clientX: 100,
        clientY: 100,
        pointerId: 5,
        button: 0,
      })
    );
    await flush();
    const pages = mounted.container.querySelector<HTMLElement>('.docx-pages')!;
    for (const key of ['Delete', 'x']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      pages.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(editor.surface!.session.packageRevision()).toBe(revision);
    window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 5 }));
  } finally {
    mounted.unmount();
  }
});
