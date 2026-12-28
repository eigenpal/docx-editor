// A large copy writes plain text in the copy event and both flavours once its HTML is built
// (`clipboard-deferred-write.ts`). A small copy, and a window without `ClipboardItem`, write
// both flavours in the event, as before.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { createClipboardHandlers } from '../surface-input.ts';
import {
  copyFlavoursForClipboard,
  writeDeferredClipboardHtml,
} from '../clipboard-deferred-write.ts';
import { DEFERRED_COPY_PARAGRAPHS } from '../clipboard-copy-payload.ts';
import { rememberedEditorCopy } from '../clipboard-editor-copy.ts';
import { writeClipboardFlavours } from '../clipboard-write.ts';
import { cutIdFromHtml, fragmentFromHtml } from '../clipboard-fragment-codec.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { docx as docxOf } from './paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { reviewModule } from '../../../../pro/src/review/review-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(paragraphs: number): Uint8Array {
  const body: string[] = [];
  for (let index = 0; index < paragraphs; index += 1) {
    body.push(`<w:p><w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`);
  }
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body.join('')}<w:sectPr/></w:body></w:document>`
    ),
  });
}

function longTableDocument() {
  const paragraph = '<w:p><w:r><w:t>Line</w:t></w:r></w:p>';
  const table = '<w:tbl><w:tr><w:tc>' + paragraph + '</w:tc></w:tr></w:tbl>';
  return docxOf(paragraph.repeat(DEFERRED_COPY_PARAGRAPHS) + table + '<w:p/><w:sectPr/>');
}

/** A cut's HTML without the id that links it to its paste (`clipboard-cut-link.ts`). */
const withoutCutId = (html: string): string => html.replace(/ ?data-docx-cut="[^"]*" ?/, ' ');

/** One clipboard write the stub received: its flavours, once they resolve. */
interface Written {
  readonly items: Record<string, Blob | Promise<Blob>>;
  readonly result: Promise<Record<string, string>>;
}

/** Stub `ClipboardItem` and `navigator.clipboard` on the window; restored after each test. */
function stubClipboard(options: { readonly refuse?: boolean } = {}) {
  const written: Written[] = [];
  const plain: string[] = [];
  class StubItem {
    constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
  }
  const clipboard = {
    write: (items: StubItem[]) => {
      const entries = Object.entries(items[0]!.items);
      const result = Promise.all(
        entries.map(async ([type, value]) => [type, await (await value).text()] as const)
      ).then((pairs) => Object.fromEntries(pairs));
      written.push({ items: items[0]!.items, result });
      return result.then(() => {
        if (options.refuse) throw new Error('refused');
      });
    },
    writeText: async (text: string) => void plain.push(text),
  };
  const realm = window as unknown as Record<string, unknown>;
  const saved = {
    item: realm.ClipboardItem,
    clipboard: Object.getOwnPropertyDescriptor(navigator, 'clipboard'),
  };
  realm.ClipboardItem = StubItem;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  return {
    written,
    plain,
    restore() {
      realm.ClipboardItem = saved.item;
      if (saved.clipboard) Object.defineProperty(navigator, 'clipboard', saved.clipboard);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    },
  };
}

/** A copy event whose data transfer records what the handler set. */
function copyEvent(target: EventTarget) {
  const data = new Map<string, string>();
  const event = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', {
    value: { setData: (type: string, value: string) => data.set(type, value), getData: () => '' },
  });
  Object.defineProperty(event, 'target', { value: target });
  return { event, data };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
/** The next task, where a copy event starts its write of both flavours. */
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a large copy', () => {
  let surface: PaginatedSurface;
  let container: HTMLElement;
  let stub: ReturnType<typeof stubClipboard>;
  beforeEach(() => {
    stub = stubClipboard();
    container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, docx(DEFERRED_COPY_PARAGRAPHS + 50));
    if (!opened.ok) throw new Error(opened.reason);
    surface = opened.surface;
    surface.selectAll();
  });
  afterEach(() => {
    surface.destroy();
    container.remove();
    stub.restore();
  });

  test('writes plain text in the event and both flavours when the HTML is built', async () => {
    const sync = surface.copyFlavours();
    expect(sync.html).not.toBeNull();
    const { event, data } = copyEvent(container);
    createClipboardHandlers(surface).onCopy(event);
    expect(event.defaultPrevented).toBe(true);
    expect([...data.keys()]).toEqual(['text/plain']);
    expect(data.get('text/plain')).toBe(sync.text);
    // The plain copy is remembered at once, for a menu Paste.
    expect(rememberedEditorCopy(container)).toEqual({ text: sync.text, html: null });
    // The write starts after the event: some browsers refuse it while the event dispatches.
    expect(stub.written).toHaveLength(0);
    await nextTask();
    expect(stub.written).toHaveLength(1);
    const flavours = await stub.written[0]!.result;
    expect(flavours['text/plain']).toBe(sync.text);
    // The same HTML, fragment included, as the copy that builds it in the event.
    expect(flavours['text/html']).toBe(sync.html!);
    expect(fragmentFromHtml(flavours['text/html']!)).not.toBeNull();
    await settle();
    expect(rememberedEditorCopy(container)).toEqual({ text: sync.text, html: sync.html });
  });

  test('a cut deletes now and writes the HTML of the text it removed', async () => {
    const sync = surface.copyFlavours();
    const event = copyEvent(container).event;
    Object.defineProperty(event, 'type', { value: 'cut' });
    createClipboardHandlers(surface).onCut(event);
    expect(surface.selectedText()).toBe('');
    expect(surface.session.paragraphIds().length).toBeLessThan(10);
    await nextTask();
    const flavours = await stub.written[0]!.result;
    expect(cutIdFromHtml(flavours['text/html']!)).not.toBeNull();
    expect(withoutCutId(flavours['text/html']!)).toBe(sync.html!);
  });

  // Cut the entire w:body (CT_Body, §17.2.2), including a w:tbl
  // (CT_Tbl, §17.4.37). The paste must restore the table even when
  // the platform has only received the immediate plain flavour.
  function copyTable(cut = false) {
    surface.destroy();
    const opened = mountPaginatedSurface(container, longTableDocument());
    if (!opened.ok) throw new Error(opened.reason);
    surface = opened.surface;
    surface.selectAll();
    const before = surface.session.part();
    const { event, data } = copyEvent(container);
    if (cut) {
      Object.defineProperty(event, 'type', { value: 'cut' });
      createClipboardHandlers(surface).onCut(event);
      expect(surface.session.bodyText()).toBe('');
    } else {
      createClipboardHandlers(surface).onCopy(event);
    }
    return { before, text: data.get('text/plain')! };
  }

  const cutTable = () => copyTable(true);

  for (const ready of [false, true]) {
    test(
      'a local copy pasted over the source keeps the table, rich data ready ' + ready,
      async () => {
        const { before, text } = copyTable();
        let html = null;
        if (ready) {
          await nextTask();
          html = (await stub.written[0]!.result)['text/html']!;
          await settle();
        }
        expect(surface.pasteRich(text, html)).toBe(true);
        expect(surface.session.part()).toBe(before);
        const selection = surface.state().selection;
        expect(selection.anchor).toEqual(selection.head);
        expect(selection.head.paragraphId).toBe(surface.session.paragraphIds().at(-1));
        surface.selectAll();
        surface.deleteBackward();
        expect(surface.session.bodyText()).toBe('');
        expect(surface.pasteRich(text, html)).toBe(true);
        expect(surface.session.part()).toBe(before);
        await nextTask();
        await stub.written[0]?.result;
      }
    );
  }

  test('a plain paste of the same words does not restore the source', async () => {
    const { before, text } = copyTable();
    surface.armForcePlainPaste();
    surface.pasteRich(text, null);
    expect(surface.session.part().root).not.toBe(before.root);
    expect(
      surface.session
        .part()
        .root.children.some((c) => c.kind === 'body' && c.children.some((b) => b.kind === 'table'))
    ).toBe(false);
    await nextTask();
    await stub.written[0]?.result;
  });

  test('another copy in the window invalidates a local copy of the same words', async () => {
    const { before, text } = copyTable();
    document.dispatchEvent(new Event('copy'));
    surface.pasteRich(text, null);
    expect(surface.session.part().root).not.toBe(before.root);
    await nextTask();
    await stub.written[0]?.result;
  });

  for (const ready of [false, true]) {
    test('paste restores a local whole cut, with HTML ready: ' + ready, async () => {
      const { before, text } = cutTable();
      let html = null;
      if (ready) {
        await nextTask();
        html = (await stub.written[0]!.result)['text/html']!;
        await settle();
      }
      expect(surface.pasteRich(text, html)).toBe(true);
      expect(surface.session.part()).toBe(before);
      surface.undo();
      expect(surface.session.bodyText()).toBe('');
      surface.redo();
      expect(surface.session.part().root).toBe(before.root);
      await nextTask();
      await stub.written[0]?.result;
    });
  }

  for (const reason of ['force plain', 'blur', 'new copy', 'edited destination']) {
    test('a pending cut cannot restore the snapshot after ' + reason, async () => {
      const { before, text } = cutTable();
      if (reason === 'force plain') surface.armForcePlainPaste();
      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      if (reason === 'new copy') document.dispatchEvent(new Event('copy'));
      if (reason === 'edited destination') surface.type('Preserve');
      expect(surface.pasteRich(text, null)).toBe(true);
      expect(surface.session.part().root).not.toBe(before.root);
      if (reason === 'edited destination')
        expect(surface.session.bodyText()).toStartWith('Preserve');
      await nextTask();
      await stub.written[0]?.result.catch(() => {});
    });
  }

  test('a cut id alone cannot replace changed clipboard content with an older snapshot', async () => {
    const { before, text } = cutTable();
    await nextTask();
    const html = (await stub.written[0]!.result)['text/html']!;
    await settle();
    const changed = html.replace(/(data-docx-fragment=")[^"]+/, '$1eA==');
    expect(changed).not.toBe(html);
    surface.pasteRich(text, changed);
    expect(surface.session.part().root).not.toBe(before.root);
  });

  test('a newer copy in the window cancels the pending write', async () => {
    createClipboardHandlers(surface).onCopy(copyEvent(container).event);
    // Another copy runs in the document before the HTML is ready.
    document.dispatchEvent(new Event('copy', { bubbles: true }));
    await settle();
    expect(stub.written).toHaveLength(0);
    expect(rememberedEditorCopy(container)?.html ?? null).toBeNull();
  });

  test('a cancel while the browser waits for the HTML rejects the write', async () => {
    let resolve: (html: string) => void = () => {};
    const html = new Promise<string>((done) => (resolve = done));
    const before = rememberedEditorCopy(container);
    writeDeferredClipboardHtml(window as unknown as Window, 'plain', html);
    expect(stub.written).toHaveLength(1);
    document.dispatchEvent(new Event('copy', { bubbles: true }));
    resolve('<b>late</b>');
    await expect(stub.written[0]!.result).rejects.toThrow();
    await settle();
    expect(rememberedEditorCopy(container)).toEqual(before);
  });

  test('a window that loses focus cancels the pending write', async () => {
    createClipboardHandlers(surface).onCopy(copyEvent(container).event);
    window.dispatchEvent(new Event('blur'));
    await settle();
    expect(stub.written).toHaveLength(0);
  });

  test('a small copy after a large copy cancels the large write', async () => {
    createClipboardHandlers(surface).onCopy(copyEvent(container).event);
    const editor = createDocxEditor({ document: docx(20) });
    const host = document.createElement('div');
    document.body.append(host);
    try {
      editor.attach(host);
      editor.exec({ type: 'selectAll' });
      const small = editor.surface!.copyFlavours();
      expect(editor.exec({ type: 'copy' }).ok).toBe(true);
      await settle();
      // Only the small copy writes.
      expect(stub.written).toHaveLength(1);
      const flavours = await stub.written[0]!.result;
      expect(flavours['text/html']).toBe(small.html!);
      await settle();
      expect(rememberedEditorCopy(host)).toEqual({ text: small.text, html: small.html });
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  test('a build that gives no HTML leaves the plain text', async () => {
    const before = rememberedEditorCopy(container);
    writeDeferredClipboardHtml(window as unknown as Window, 'plain', Promise.resolve(null));
    await expect(stub.written[0]!.result).rejects.toThrow();
    await settle();
    // The write lands nothing, so the remembered copy does not change.
    expect(rememberedEditorCopy(container)).toEqual(before);
  });
});

describe('the copy command over a large selection', () => {
  let editor: ReturnType<typeof createDocxEditor>;
  let host: HTMLElement;
  let stub: ReturnType<typeof stubClipboard>;
  const open = (refuse = false, documentBytes = docx(DEFERRED_COPY_PARAGRAPHS + 50)): void => {
    stub = stubClipboard({ refuse });
    editor = createDocxEditor({ document: documentBytes });
    host = document.createElement('div');
    document.body.append(host);
    editor.attach(host);
    editor.exec({ type: 'selectAll' });
  };
  afterEach(() => {
    editor.destroy();
    host.remove();
    stub.restore();
  });

  // The join across w:sectPr (CT_SectPr, ECMA-376 Part 1 §17.6.18)
  // keeps w:del (CT_RunTrackChange, §17.13.5.14) after the visible text.
  for (const mode of ['pending', 'rich', 'refused', 'cached', 'table'] as const) {
    test(`Cut keeps one tracked deletion when the HTML write is ${mode}`, async () => {
      const text = '<w:p><w:r><w:t>Line</w:t></w:r></w:p>';
      const body =
        '<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>First</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>Next</w:t></w:r><w:del w:id="3" w:author="Reviewer">' +
        '<w:r><w:delText>Old</w:delText></w:r></w:del></w:p>' +
        (mode === 'table'
          ? '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r>' +
            '<w:del w:id="4" w:author="Reviewer"><w:r><w:delText>Other</w:delText></w:r></w:del>' +
            '</w:p></w:tc></w:tr></w:tbl>'
          : '') +
        text.repeat(DEFERRED_COPY_PARAGRAPHS - 2);
      open(mode === 'refused', docxOf(body));
      if (mode === 'cached') {
        expect(editor.exec({ type: 'copy' }).ok).toBe(true);
        await stub.written[0]!.result;
        await settle();
      }
      expect(editor.exec({ type: 'cut' }).ok).toBe(true);
      const plain = stub.plain[0]!;
      expect(plain).toContain('Next');
      const written = stub.written.at(-1)!.result;
      const html =
        mode === 'rich' || mode === 'cached' || mode === 'table'
          ? (await written)['text/html']
          : undefined;
      if (mode === 'refused') {
        await written;
        await settle();
      }
      if (mode === 'rich' || mode === 'cached' || mode === 'table')
        expect(html).toContain('data-docx-fragment');
      expect(editor.exec({ type: 'paste', text: plain, html }).ok).toBe(true);
      const saved = unzipSync(new Uint8Array(await editor.save()));
      const xml = strFromU8(saved['word/document.xml']!);
      expect(xml).toContain('First');
      if (mode === 'table') expect(xml.match(/<w:delText>Other<\/w:delText>/g)).toHaveLength(1);
      expect(xml.match(/<w:delText>Old<\/w:delText>/g)).toHaveLength(1);
      await written;
    });
  }

  test('a large cut with a chart writes rich data in the event before an immediate paste', async () => {
    open();
    const surface = editor.surface!;
    const at = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
    surface.setSelection({ anchor: at, head: at });
    expect(editor.exec({ type: 'insertChart', chartType: 'columnClustered' }).ok).toBe(true);
    surface.selectAll();
    const { event, data } = copyEvent(host);
    Object.defineProperty(event, 'type', { value: 'cut' });
    createClipboardHandlers(surface).onCut(event);
    expect(data.get('text/html')).toContain('data-docx-fragment');
    expect(surface.session.bodyText()).toBe('');
    expect(surface.pasteRich(data.get('text/plain')!, data.get('text/html')!)).toBe(true);
    const saved = unzipSync(new Uint8Array(await editor.save()));
    expect(strFromU8(saved['word/document.xml']!)).toContain('w:drawing');
    expect(Object.keys(saved).some((name) => name.startsWith('word/charts/chart'))).toBe(true);
  });

  for (const action of ['copy', 'cut'] as const) {
    for (const type of ['pasteWithoutFormatting', 'paste'] as const) {
      test(`text-only ${type} after a ${action} event ignores pending rich data`, async () => {
        open(false, longTableDocument());
        const surface = editor.surface!;
        const { event, data } = copyEvent(host);
        Object.defineProperty(event, 'type', { value: action });
        const handlers = createClipboardHandlers(surface);
        if (action === 'cut') handlers.onCut(event);
        else handlers.onCopy(event);
        const text = data.get('text/plain')!;
        expect(text).toContain('Line');
        expect(editor.exec({ type, text })).toMatchObject({ ok: true, changed: true });
        expect(surface.session.bodyText()).toContain('Line');
        const body = surface.session.part().root.children.find((c) => c.kind === 'body');
        expect(body?.children.some((c) => c.kind === 'table')).toBe(false);
        await nextTask();
        await stub.written[0]?.result;
      });
    }

    test(`a paste event after the ${action} command keeps the local table before HTML is ready`, async () => {
      open(false, longTableDocument());
      const surface = editor.surface!;
      const before = surface.session.part();
      expect(editor.exec({ type: action }).ok).toBe(true);
      await Promise.resolve();
      const text = stub.plain[0]!;
      expect(text).toContain('Line');
      expect(rememberedEditorCopy(host)).toEqual({ text, html: null });
      expect(surface.pasteRich(text, null)).toBe(true);
      expect(surface.session.part()).toBe(before);
      await stub.written[0]?.result;
    });
  }

  test('writes plain text at once and both flavours when the HTML is built', async () => {
    open();
    const sync = editor.surface!.copyFlavours();
    expect(editor.exec({ type: 'copy' }).ok).toBe(true);
    // The plain write runs inside the gesture, before the HTML is built.
    expect(stub.plain).toEqual([sync.text]);
    const flavours = await stub.written[0]!.result;
    expect(flavours['text/html']).toBe(sync.html!);
    await settle();
    expect(rememberedEditorCopy(host)).toEqual({ text: sync.text, html: sync.html });
  });

  test('keeps the plain text when the write of both flavours is refused', async () => {
    open(true);
    const text = editor.surface!.copyFlavours().text;
    expect(editor.exec({ type: 'copy' }).ok).toBe(true);
    expect(stub.plain).toEqual([text]);
    await stub.written[0]!.result;
    await settle();
    expect(stub.plain).toEqual([text]);
    expect(rememberedEditorCopy(host)).toEqual({ text, html: null });
  });

  test('writes the text as both flavours when the HTML build gives nothing', async () => {
    open();
    writeClipboardFlavours(
      { text: 'a < b\nc', html: null, pendingHtml: Promise.resolve(null) },
      window as unknown as Window
    );
    const flavours = await stub.written[0]!.result;
    // One unformatted paragraph per line, so a paste keeps the font of its target.
    expect(flavours).toEqual({ 'text/plain': 'a < b\nc', 'text/html': '<p>a &lt; b</p><p>c</p>' });
    await settle();
    expect(rememberedEditorCopy(host)).toEqual({ text: 'a < b\nc', html: null });
    // A paste of that HTML adds no font.
    editor.exec({ type: 'selectAll' });
    editor.surface!.pasteRich(flavours['text/plain']!, flavours['text/html']!);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(xml).toContain('a &lt; b');
    expect(xml).not.toContain('w:rFonts');
  });

  test('a cut deletes now, writes plain text at once, and both flavours later', async () => {
    open();
    const sync = editor.surface!.copyFlavours();
    expect(editor.exec({ type: 'cut' }).ok).toBe(true);
    expect(editor.surface!.selectedText()).toBe('');
    expect(stub.plain).toEqual([sync.text]);
    const flavours = await stub.written[0]!.result;
    expect(cutIdFromHtml(flavours['text/html']!)).not.toBeNull();
    expect(withoutCutId(flavours['text/html']!)).toBe(sync.html!);
  });
});

describe('a copy that does not defer', () => {
  test('a small selection writes both flavours in the event', () => {
    const stub = stubClipboard();
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, docx(20));
    if (!opened.ok) throw new Error(opened.reason);
    try {
      opened.surface.selectAll();
      const { event, data } = copyEvent(container);
      createClipboardHandlers(opened.surface).onCopy(event);
      expect(data.get('text/html')).toBeTruthy();
      expect(stub.written).toHaveLength(0);
    } finally {
      opened.surface.destroy();
      container.remove();
      stub.restore();
    }
  });

  test('a window without ClipboardItem builds the HTML in the event', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, docx(DEFERRED_COPY_PARAGRAPHS + 50));
    if (!opened.ok) throw new Error(opened.reason);
    const realm = window as unknown as Record<string, unknown>;
    const item = realm.ClipboardItem;
    realm.ClipboardItem = undefined;
    try {
      opened.surface.selectAll();
      const flavours = copyFlavoursForClipboard(opened.surface, window as unknown as Window);
      expect(flavours.html).not.toBeNull();
      expect(flavours.pendingHtml).toBeUndefined();
    } finally {
      realm.ClipboardItem = item;
      opened.surface.destroy();
      container.remove();
    }
  });
});

describe('a cut of many whole table rows', () => {
  const ROWS = Math.ceil(DEFERRED_COPY_PARAGRAPHS / 3) + 10;
  const cell = (text: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const rows = Array.from(
    { length: ROWS },
    (_, at) => `<w:tr>${cell(`r${at}a`)}${cell(`r${at}b`)}${cell(`r${at}c`)}</w:tr>`
  ).join('');
  const body =
    '<w:p><w:r><w:t>before</w:t></w:r></w:p><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/>' +
    `<w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>` +
    '<w:p><w:r><w:t>after</w:t></w:r></w:p>';
  let stub: ReturnType<typeof stubClipboard>;
  let host: HTMLElement;
  let editor: ReturnType<typeof createDocxEditor>;
  const open = (mode: 'editing' | 'suggesting', content = body) => {
    stub = stubClipboard();
    host = document.createElement('div');
    document.body.append(host);
    editor = createDocxEditor({
      container: host,
      document: docxOf(content),
      author: 'Reviewer',
      modules: [reviewModule()],
    });
    expect(editor.setEditingMode(mode)).toMatchObject({ ok: true });
    // Every row of the table: a caret in its first cell, then the table region.
    const surface = editor.surface!;
    const first = surface.session
      .paragraphIds()
      .find((id) => paragraphTextFromLayout(surface.layout(), id) === 'r0a');
    if (!first) throw new Error('no first cell');
    surface.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
    expect(editor.exec({ type: 'selectTableRegion', region: 'table' })).toMatchObject({ ok: true });
  };
  afterEach(() => {
    editor.destroy();
    host.remove();
    stub.restore();
  });

  test('removes the rows now and writes the rows HTML later', async () => {
    open('editing');
    const sync = editor.surface!.copyFlavours();
    expect(sync.html).toContain('data-docx-fragment-rows="whole"');
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true });
    expect(editor.surface!.session.paragraphIds().length).toBeLessThan(5);
    expect(stub.plain).toEqual([sync.text]);
    const flavours = await stub.written[0]!.result;
    expect(cutIdFromHtml(flavours['text/html']!)).not.toBeNull();
    expect(withoutCutId(flavours['text/html']!)).toBe(sync.html!);
  });

  test('a refused cut writes nothing', async () => {
    // A row that holds a locked control cannot be suggested for deletion.
    const text = '<w:p><w:r><w:t>r1a</w:t></w:r></w:p>';
    const locked = `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${text}</w:sdtContent></w:sdt>`;
    open('suggesting', body.replace(text, locked));
    expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: false, code: 'locked' });
    await settle();
    expect(stub.plain).toEqual([]);
    expect(stub.written).toEqual([]);
  });
});
