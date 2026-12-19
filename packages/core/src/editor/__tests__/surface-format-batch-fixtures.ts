import { expect } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '../docx-editor.ts';
import { copyFlavoursForClipboard } from '../clipboard-deferred-write.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { mountTestSurface } from './large-surface-cleanup.ts';

// Cross the deferred formatting threshold. Keep w:b and w:i (CT_OnOff,
// ECMA-376 Part 1 §§17.3.2.1, 17.3.2.16) inside w:rPr (CT_RPr, §17.3.2.28).
export const body =
  Array.from(
    { length: 4100 },
    (_, i) => `<w:p><w:r><w:t>Paragraph ${i} in a long document</w:t></w:r></w:p>`
  ).join('') + '<w:sectPr/>';
export const bytes = docx(body);

function mountContainer() {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { value: 900 });
  const container = document.createElement('div');
  scroller.append(container);
  return { scroller, container };
}

export function open(source = bytes, onEdit?: () => void, onChange?: () => void) {
  const host = mountContainer();
  return mountTestSurface(host.scroller, (own) => {
    const mounted = mountPaginatedSurface(host.container, source, { onEdit, onChange });
    if (!mounted.ok) throw new Error(mounted.reason);
    own(mounted.surface);
    mounted.surface.selectAll();
    return fixture(host, mounted.surface);
  });
}

export function openEditor() {
  const host = mountContainer();
  return mountTestSurface(host.scroller, (own) => {
    const editor = createDocxEditor({ container: host.container, document: bytes, fonts: [] });
    own(editor);
    expect(editor.exec({ type: 'setEditingMode', mode: 'editing' }).ok).toBe(true);
    const surface = editor.surface!;
    surface.flushPendingInput();
    surface.selectAll();
    return { ...fixture(host, surface), editor };
  });
}

function fixture(
  { scroller, container }: ReturnType<typeof mountContainer>,
  surface: PaginatedSurface
) {
  function key(key: string) {
    const event = new KeyboardEvent('keydown', {
      key,
      ctrlKey: key.length === 1,
      bubbles: true,
      cancelable: true,
    });
    container.querySelector('.docx-pages')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
  function xml() {
    return serializeOoxmlPart(surface.session.part());
  }
  function revision() {
    return surface.session.packageRevision();
  }

  function documentCopy() {
    const view = Object.assign(new EventTarget(), {
      navigator: { clipboard: { write() {} } },
      document: new EventTarget(),
      Blob,
      ClipboardItem: class {},
      requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0),
      setTimeout,
    }) as unknown as Window;
    return copyFlavoursForClipboard(surface, view);
  }

  function paste(text: string, html: string | null) {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    if (html) clipboardData.setData('text/html', html);
    const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    container.querySelector('.docx-pages')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }

  function selectMiddle(start = 1, end = 2) {
    const ids = surface.session.paragraphIds();
    const anchor = { paragraphId: ids[0]!, offset: start };
    const head = { paragraphId: ids.at(-1)!, offset: end };
    surface.setSelection({ anchor, head });
    return { anchor, head };
  }

  return {
    surface,
    scroller,
    container,
    key,
    xml,
    revision,
    documentCopy,
    paste,
    selectMiddle,
  };
}
