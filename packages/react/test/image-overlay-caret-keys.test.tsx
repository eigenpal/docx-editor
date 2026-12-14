// Caret keys and typing on the focused picture overlay. An inline picture is one position in
// its paragraph, so the arrow keys leave it for the caret beside it. A selected picture is an
// object: a typed character, Enter, and an input method key leave it selected and change
// nothing. A floating picture keeps its arrow keys, which move it.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance, ImageDecodePort } from '@docx-editor.dev/core/editor';
import {
  resolveImageResourceLimits,
  selectedDrawingOverlayTargetOf,
  validateRasterHeader,
} from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { repeatKey } from './repeat-key';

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

/** One paragraph, `before` + picture + `after`: the picture sits at offset 6. */
function pictureDocument(
  options: {
    readonly anchored?: boolean;
    readonly rtl?: boolean;
    readonly widthEmu?: number;
    readonly surround?: boolean;
  } = {}
) {
  const cx = options.widthEmu ?? 914400;
  const graphic =
    `<wp:extent cx="${cx}" cy="914400"/>` +
    (options.anchored ? '<wp:wrapSquare wrapText="bothSides"/>' : '') +
    '<wp:docPr id="1" name="green" descr="Green square"/>' +
    '<wp:cNvGraphicFramePr/>' +
    `<a:graphic xmlns:a="${A}"><a:graphicData uri="${PIC}">` +
    `<pic:pic xmlns:pic="${PIC}"><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rIdImage"><a:stretch><a:fillRect/></a:stretch></a:blip></pic:blipFill>' +
    `<pic:spPr><a:xfrm rot="0"><a:ext cx="${cx}" cy="914400"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>` +
    '</pic:pic></a:graphicData></a:graphic>';
  const drawing = options.anchored
    ? '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" allowOverlap="0" behindDoc="0" locked="0" layoutInCell="1" relativeHeight="0">' +
      '<wp:simplePos x="0" y="0"/>' +
      '<wp:positionH relativeFrom="page"><wp:posOffset>914400</wp:posOffset></wp:positionH>' +
      '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
      `${graphic}</wp:anchor>`
    : `<wp:inline distT="0" distB="0" distL="0" distR="0">${graphic}</wp:inline>`;
  const paragraphProperties = options.rtl ? '<w:pPr><w:bidi/></w:pPr>' : '';
  const body =
    `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:r="${R}">` +
    `<w:body>${options.surround ? '<w:p><w:r><w:t>top</w:t></w:r></w:p>' : ''}<w:p>${paragraphProperties}<w:r><w:t>before</w:t></w:r><w:r><w:drawing>${drawing}</w:drawing></w:r>` +
    '<w:r><w:t>after</w:t></w:r></w:p>' +
    (options.surround ? '<w:p><w:r><w:t>end</w:t></w:r></w:p>' : '') +
    '</w:body></w:document>';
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

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Put the selection on the picture and wait until the editor reports it. */
async function selectDrawing(editor: DocxEditorInstance): Promise<void> {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  act(() => {
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 6 },
      head: { paragraphId, offset: 6 },
    });
  });
  for (let attempt = 0; attempt < 50 && !editor.getSelectedImage(); attempt++) {
    editor.surface!.layout();
    await settle();
  }
  await settle();
}

function overlayRoot(container: HTMLElement): HTMLElement {
  const root = container.querySelector<HTMLElement>('.docx-image-selection-overlay');
  if (!root) throw new Error('overlay missing');
  return root;
}

afterEach(cleanup);

async function mount(document: Uint8Array, mode: 'edit' | 'view' = 'edit', paragraph = 0) {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={document}
      mode={mode}
      imageDecodePort={decodePort}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  for (let attempt = 0; attempt < 50 && !instance?.surface; attempt++) await settle();
  const editor = instance!;
  if (paragraph === 0) await selectDrawing(editor);
  else {
    // A press names the drawing, which also selects one at the start of a wrapped line.
    const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
    const drawingNodeId = view.container
      .querySelector('[data-drawing-node-id]')!
      .getAttribute('data-drawing-node-id')!;
    act(() => {
      editor.surface!.selectDrawing(drawingNodeId, paragraphId);
    });
    await settle();
  }
  expect(editor.getSelectedImage()).not.toBeNull();
  return { editor, view };
}

function selection(editor: DocxEditorInstance) {
  const { anchor, head } = editor.surface!.state().selection;
  return { anchor: anchor.offset, head: head.offset };
}

function text(editor: DocxEditorInstance): string {
  return editor
    .query({ type: 'paragraphs' })
    .map((paragraph) => paragraph.text)
    .join('\n');
}

async function press(target: HTMLElement, init: KeyboardEventInit): Promise<void> {
  fireEvent.keyDown(target, init);
  await settle();
}

describe('caret keys on a selected inline picture', () => {
  test('ArrowRight puts the caret after the picture, and typing lands there', async () => {
    const { editor, view } = await mount(pictureDocument());
    await press(overlayRoot(view.container), { key: 'ArrowRight' });
    expect(editor.getSelectedImage()).toBeNull();
    expect(selection(editor)).toEqual({ anchor: 7, head: 7 });
    expect(view.container.querySelector('.docx-image-selection-overlay')).toBeNull();
    act(() => editor.surface!.type('abc'));
    expect(text(editor)).toBe('before\uFFFCabcafter');
  });

  test('ArrowLeft puts the caret before the picture', async () => {
    const { editor, view } = await mount(pictureDocument());
    await press(overlayRoot(view.container), { key: 'ArrowLeft' });
    expect(editor.getSelectedImage()).toBeNull();
    expect(selection(editor)).toEqual({ anchor: 6, head: 6 });
  });

  test('ArrowRight in a right-to-left paragraph moves to the visual right side', async () => {
    const { editor, view } = await mount(pictureDocument({ rtl: true }));
    await press(overlayRoot(view.container), { key: 'ArrowRight' });
    expect(editor.getSelectedImage()).toBeNull();
    expect(selection(editor)).toEqual({ anchor: 6, head: 6 });
  });

  test('Shift+ArrowRight selects the picture and the next character as text', async () => {
    const { editor, view } = await mount(pictureDocument());
    await press(overlayRoot(view.container), { key: 'ArrowRight', shiftKey: true });
    expect(editor.getSelectedImage()).toBeNull();
    expect(selection(editor)).toEqual({ anchor: 6, head: 8 });
  });

  test('Shift+ArrowLeft selects the picture and the character before it', async () => {
    const { editor, view } = await mount(pictureDocument());
    await press(overlayRoot(view.container), { key: 'ArrowLeft', shiftKey: true });
    expect(editor.getSelectedImage()).toBeNull();
    expect(selection(editor)).toEqual({ anchor: 7, head: 5 });
  });

  test('ArrowLeft in a right-to-left paragraph puts the caret after the picture', async () => {
    const { editor, view } = await mount(pictureDocument({ rtl: true }));
    await press(overlayRoot(view.container), { key: 'ArrowLeft' });
    expect(selection(editor)).toEqual({ anchor: 7, head: 7 });
  });

  test('Home, End, the page keys, and the chords move as they do in the text', async () => {
    for (const [init, expected] of [
      [{ key: 'End' }, { anchor: 12, head: 12 }],
      [{ key: 'Home' }, { anchor: 0, head: 0 }],
      [
        { key: 'ArrowRight', ctrlKey: true },
        { anchor: 12, head: 12 },
      ],
      [
        { key: 'End', shiftKey: true },
        { anchor: 6, head: 12 },
      ],
    ] as const) {
      const { editor, view } = await mount(pictureDocument());
      await press(overlayRoot(view.container), init);
      expect(editor.getSelectedImage()).toBeNull();
      expect(selection(editor)).toEqual(expected);
      cleanup();
    }
  });

  test('ArrowUp and ArrowDown leave the picture selection', async () => {
    for (const key of ['ArrowUp', 'ArrowDown']) {
      const { editor, view } = await mount(pictureDocument());
      await press(overlayRoot(view.container), { key });
      expect(editor.getSelectedImage()).toBeNull();
      const { anchor, head } = selection(editor);
      expect(anchor).toBe(head);
      cleanup();
    }
  });

  test('ArrowUp and ArrowDown from a picture on a line of its own stay in its paragraph', async () => {
    // Too wide to share a line, so `before`, the picture, and `after` take one line each, and
    // the picture's edges are also the ends of the lines around it.
    const wide = pictureDocument({ widthEmu: 5_760_720, surround: true });
    for (const [key, offsets] of [
      ['ArrowUp', [0, 6]],
      ['ArrowDown', [7, 12]],
    ] as const) {
      const { editor, view } = await mount(wide, 'edit', 1);
      const pictureParagraph = editor.surface!.session.paragraphIds()[1];
      await press(overlayRoot(view.container), { key });
      const { anchor, head } = editor.surface!.state().selection;
      expect(anchor).toEqual(head);
      expect(head.paragraphId).toBe(pictureParagraph);
      expect(head.offset).toBeGreaterThanOrEqual(offsets[0]);
      expect(head.offset).toBeLessThanOrEqual(offsets[1]);
      cleanup();
    }
  });

  test('a typed character and Enter do nothing, and the picture stays selected', async () => {
    const { editor, view } = await mount(pictureDocument());
    for (const key of ['x', 'Enter']) await press(overlayRoot(view.container), { key });
    expect(text(editor)).toBe('before\uFFFCafter');
    expect(editor.getSelectedImage()).not.toBeNull();
    expect(selection(editor)).toEqual({ anchor: 6, head: 6 });
  });

  test('an input method key leaves the document as it is, and the picture stays selected', async () => {
    const { editor, view } = await mount(pictureDocument());
    fireEvent.keyDown(overlayRoot(view.container), { key: 'Process', keyCode: 229 });
    await settle();
    expect(text(editor)).toBe('before\uFFFCafter');
    expect(editor.getSelectedImage()).not.toBeNull();
    expect(selection(editor)).toEqual({ anchor: 6, head: 6 });
  });

  test('Alt with a letter outside Apple platforms types nothing', async () => {
    const { editor, view } = await mount(pictureDocument());
    await press(overlayRoot(view.container), { key: 'f', code: 'KeyF', altKey: true });
    expect(text(editor)).toBe('before\uFFFCafter');
    expect(editor.getSelectedImage()).not.toBeNull();
  });

  test('Backspace still deletes the selected picture', async () => {
    const { editor, view } = await mount(pictureDocument());
    await press(overlayRoot(view.container), { key: 'Backspace' });
    expect(text(editor)).toBe('beforeafter');
  });

  test('an arrow key on the pages leaves a picture a press selected', async () => {
    const { editor, view } = await mount(pictureDocument());
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    const drawingNodeId = selectedDrawingOverlayTargetOf(surface)!.id;
    let selected = false;
    act(() => {
      selected = surface.selectDrawing(drawingNodeId, paragraphId);
    });
    expect(selected).toBe(true);
    expect(surface.drawingSelectionIntent().kind).toBe('pointer');
    const pages = view.container.querySelector<HTMLElement>('.docx-pages')!;
    await press(pages, { key: 'ArrowLeft' });
    expect(editor.getSelectedImage()).toBeNull();
    expect(selection(editor)).toEqual({ anchor: 6, head: 6 });
  });
});

test('arrow keys still nudge a selected floating picture', async () => {
  const { editor, view } = await mount(pictureDocument({ anchored: true }));
  const revision = editor.surface!.session.packageRevision();
  await press(overlayRoot(view.container), { key: 'ArrowRight' });
  expect(editor.getSelectedImage()).not.toBeNull();
  expect(editor.surface!.session.packageRevision()).toBeGreaterThan(revision);
  expect(selection(editor)).toEqual({ anchor: 6, head: 6 });
});

test('a typed character on a floating picture does nothing', async () => {
  const { editor, view } = await mount(pictureDocument({ anchored: true }));
  const unhandled = fireEvent.keyDown(overlayRoot(view.container), { key: 'x' });
  await settle();
  expect(unhandled).toBe(false);
  expect(text(editor)).toBe('before\uFFFCafter');
  expect(editor.getSelectedImage()).not.toBeNull();
});

test('a read-only document ignores a typed character on an inline picture', async () => {
  const { editor, view } = await mount(pictureDocument(), 'view');
  await press(overlayRoot(view.container), { key: 'x' });
  expect(text(editor)).toBe('before\uFFFCafter');
});

describe('keys on the pages with a drawing selected', () => {
  const pages = (container: HTMLElement) => container.querySelector<HTMLElement>('.docx-pages')!;

  /** Mount, then select the drawing as a press does: the reader's own selection. */
  async function mountPressed(document: Uint8Array) {
    const mounted = await mount(document);
    const surface = mounted.editor.surface!;
    const id = selectedDrawingOverlayTargetOf(surface)!.id;
    act(() => {
      surface.selectDrawing(id, surface.session.paragraphIds()[0]!);
    });
    await settle();
    return mounted;
  }

  test('a host selection at a drawing leaves text keys with the text', async () => {
    const { editor, view } = await mount(pictureDocument());
    await press(pages(view.container), { key: 'x' });
    expect(text(editor)).toBe('before\uFFFCafter');
  });

  test('the overlay leaves the keyboard on the pages after the selection', async () => {
    const { view } = await mount(pictureDocument());
    expect(document.activeElement).not.toBe(overlayRoot(view.container));
  });

  test('a typed character and Enter leave an inline picture selected', async () => {
    const { editor, view } = await mountPressed(pictureDocument());
    for (const key of ['x', 'Enter']) await press(pages(view.container), { key });
    expect(text(editor)).toBe('before\uFFFCafter');
    expect(editor.surface!.drawingSelectionIntent().kind).toBe('pointer');
    expect(editor.getSelectedImage()).not.toBeNull();
  });

  test('an input method key on the pages keeps an inline picture selected', async () => {
    const { editor, view } = await mountPressed(pictureDocument());
    // Not cancelled, which the browser cannot do: the pages drop the composition's text.
    const unhandled = fireEvent.keyDown(pages(view.container), { key: 'Process', keyCode: 229 });
    await settle();
    expect(unhandled).toBe(true);
    expect(editor.surface!.drawingSelectionIntent().kind).toBe('pointer');
    expect(selection(editor)).toEqual({ anchor: 6, head: 6 });
  });

  test('Tab moves the keyboard to the selection frame', async () => {
    const { editor, view } = await mountPressed(pictureDocument());
    await press(pages(view.container), { key: 'Tab' });
    expect(document.activeElement).toBe(overlayRoot(view.container));
    expect(text(editor)).toBe('before\uFFFCafter');
  });

  test('an arrow key nudges a floating picture', async () => {
    const { editor, view } = await mountPressed(pictureDocument({ anchored: true }));
    const revision = editor.surface!.session.packageRevision();
    await press(pages(view.container), { key: 'ArrowRight' });
    expect(editor.getSelectedImage()).not.toBeNull();
    expect(editor.surface!.session.packageRevision()).toBeGreaterThan(revision);
  });

  for (const anchored of [false, true]) {
    test(
      anchored
        ? 'holding Right Arrow moves a floating picture'
        : 'holding Alt+Right Arrow resizes an inline picture',
      async () => {
        const { editor, view } = await mountPressed(pictureDocument({ anchored }));
        const before = editor.getSelectedImage()!;
        const repeats = 60;
        await repeatKey(view.container, 'ArrowRight', repeats, { altKey: !anchored });
        const after = editor.getSelectedImage()!;
        expect(after.id).toBe(before.id);
        // One point per key, in EMUs.
        if (anchored) {
          expect(after.position?.horizontalEmu).toBe(
            before.position!.horizontalEmu! + repeats * 12_700
          );
          expect(after.widthEmu).toBe(before.widthEmu);
        } else {
          expect(after.widthEmu).toBe(before.widthEmu + repeats * 12_700);
        }
      }
    );
  }
});

test('a key on the pages during a resize leaves the document as it is', async () => {
  const { editor, view } = await mount(pictureDocument());
  const handle = view.container.querySelector<HTMLElement>(
    '.docx-image-selection-overlay__handle'
  )!;
  const revision = editor.surface!.session.packageRevision();
  fireEvent.pointerDown(handle, { clientX: 100, clientY: 100, pointerId: 4, button: 0 });
  await settle();
  const pages = view.container.querySelector<HTMLElement>('.docx-pages')!;
  for (const key of ['Delete', 'x']) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    pages.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
  expect(editor.surface!.session.packageRevision()).toBe(revision);
  fireEvent(window, new PointerEvent('pointercancel', { bubbles: true, pointerId: 4 }));
});
