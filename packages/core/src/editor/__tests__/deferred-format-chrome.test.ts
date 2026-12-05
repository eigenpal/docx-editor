// Chrome hears the end of a background pass that a whole-document format leaves.
//
// After Select All and Bold on a long document, the commit publishes the pages on screen and
// later pages keep the previous layout until a background pass ends. A host reads the snapshot
// and `isActive` when it hears the commit, so those reads see the older pages and report the
// selection as not bold. The background publish moves no revision, caret, or page count, so
// unless the read is flagged as stale, the host never reads again and its Bold button stays off.
// `b` (Bold), CT_OnOff; ECMA-376 Part 1, 17.3.2.1.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { setDeferredLayoutForTest } from '../surface-deferred-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(): Uint8Array {
  const paragraphs: string[] = [];
  for (let index = 0; index < 900; index += 1) {
    paragraphs.push(`<w:p><w:r><w:t>Paragraph ${index} with some words</w:t></w:r></w:p>`);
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
      `<w:document xmlns:w="${W}"><w:body>${paragraphs.join('')}<w:sectPr/></w:body></w:document>`
    ),
  });
}

const BOLD = { type: 'toggleMark', mark: 'bold' } as const;

/** Whether pages after the screen still show the previous layout. */
function pending(container: HTMLElement): boolean {
  return container.hasAttribute('data-docx-layout-pending');
}

async function settled(container: HTMLElement): Promise<void> {
  const until = Date.now() + 10_000;
  while (Date.now() < until && pending(container)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  // The layout notice is a microtask after the publish.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A mounted editor whose events record what a host reads when it hears them. */
function mounted() {
  const editor = createDocxEditor({ document: docx() });
  const container = document.createElement('div');
  document.body.append(container);
  editor.attach(container);
  const heard: { bold: boolean; active: boolean }[] = [];
  // Hosts read in a microtask after the event (`deferredNotifier`), not inside it.
  const read = () =>
    queueMicrotask(() =>
      heard.push({ bold: !!editor.snapshot().formatting?.bold, active: editor.isActive(BOLD) })
    );
  const offs = [editor.on('change', read), editor.on('selectionChange', read)];
  return {
    editor,
    container,
    heard,
    dispose() {
      for (const off of offs) off();
      editor.destroy();
      container.remove();
    },
  };
}

describe('a whole-document format with a background pass', () => {
  let restore: () => void = () => undefined;
  beforeEach(() => {
    restore = setDeferredLayoutForTest(1, 0);
  });
  afterEach(() => restore());

  test('a read while the background pass runs is settled when that pass publishes', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const opened = mountPaginatedSurface(container, docx());
    if (!opened.ok) throw new Error(opened.reason);
    const surface = opened.surface;
    try {
      surface.selectAll();
      surface.toggleRunProperty('b');
      // No scheduled pass is left, only the background one for the pages after the screen.
      expect(pending(container)).toBe(true);
      // The read answers from pages that still show the text before the edit.
      expect(surface.readPublished(() => surface.formatting().bold)).toBe(false);
      expect(surface.takeSettledPublishedRead()).toBe(false);
      await settled(container);
      expect(surface.takeSettledPublishedRead()).toBe(true);
      expect(surface.takeSettledPublishedRead()).toBe(false);
      expect(surface.readPublished(() => surface.formatting().bold)).toBe(true);
    } finally {
      surface.destroy();
      container.remove();
    }
  });

  test('the last state a host hears after Bold is bold, and after Bold again is not', async () => {
    const { editor, container, heard, dispose } = mounted();
    try {
      expect(editor.snapshot().page.total).toBeGreaterThan(12);
      expect(editor.exec({ type: 'selectAll' }).ok).toBe(true);
      expect(editor.exec(BOLD).ok).toBe(true);
      expect(pending(container)).toBe(true);
      await settled(container);
      expect(pending(container)).toBe(false);
      expect(editor.isActive(BOLD)).toBe(true);
      expect(heard.at(-1)).toEqual({ bold: true, active: true });

      heard.length = 0;
      expect(editor.exec(BOLD).ok).toBe(true);
      await settled(container);
      expect(editor.isActive(BOLD)).toBe(false);
      expect(heard.at(-1)).toEqual({ bold: false, active: false });
    } finally {
      dispose();
    }
  });

  test('undo and redo of the format end on the state a host hears', async () => {
    const { editor, container, heard, dispose } = mounted();
    try {
      editor.exec({ type: 'selectAll' });
      editor.exec(BOLD);
      await settled(container);
      heard.length = 0;
      editor.exec({ type: 'undo' });
      await settled(container);
      expect(editor.isActive(BOLD)).toBe(false);
      expect(heard.at(-1)).toEqual({ bold: false, active: false });
      heard.length = 0;
      editor.exec({ type: 'redo' });
      await settled(container);
      expect(editor.isActive(BOLD)).toBe(true);
      expect(heard.at(-1)).toEqual({ bold: true, active: true });
    } finally {
      dispose();
    }
  });
});
