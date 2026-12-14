// A change from outside the surface leaves its layout pass to the scheduler's own task.
//
// Hosts read the snapshot, `can()`, and `isActive()` in the task of that change, when they hear
// it. Those reads answer from the last finished layout, so the change's task does not also run
// the whole pass. The publish that ends the pass notifies again, and the snapshot then shows the
// new layout. Reads that hosts act on (`getCurrentPage()`, every command) still run the pass.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const LONG = `${'Long text for several pages. '.repeat(40)}`;

const opened: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of opened.splice(0)) {
    editor.destroy();
    container.remove();
  }
});

function open(body: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ document: docx(body), container }) as DocxEditorInstance;
  opened.push({ editor, container });
  return editor;
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Whether the published layout is behind the document, so a layout pass is still pending. */
function pending(editor: DocxEditorInstance): boolean {
  const surface = editor.surface!;
  return surface.publishedLayout().revision !== surface.session.packageRevision();
}

/** Grow the one-page document to several pages with local edits, then undo them outside. */
function growThenUndoOutside(editor: DocxEditorInstance): { before: number; grown: number } {
  const before = editor.snapshot().page.total;
  const [first] = editor.surface!.session.paragraphIds();
  editor.exec({
    type: 'setSelection',
    range: { anchor: { blockId: first!, offset: 0 }, head: { blockId: first!, offset: 0 } },
  });
  for (let i = 0; i < 12; i += 1) {
    editor.exec({ type: 'insertText', text: LONG });
    editor.exec({ type: 'splitParagraph' });
  }
  const grown = editor.snapshot().page.total;
  // Straight on the session, as a collaborator's edit or another editor sharing the store is.
  while (editor.surface!.session.canUndo()) editor.surface!.session.undo();
  return { before, grown };
}

describe('reads in the task of an outside change', () => {
  test('the snapshot, can(), and isActive() leave the pass to its own task', async () => {
    const editor = open(p('Start'));
    const { before, grown } = growThenUndoOutside(editor);
    expect(grown).toBeGreaterThan(before);
    expect(pending(editor)).toBe(true);

    const snapshot = editor.snapshot();
    // The caret still names a paragraph the undo removed; the answer must not throw.
    editor.can({ type: 'toggleList', kind: 'bullet' });
    editor.can({ type: 'indent' });
    expect(editor.isActive({ type: 'toggleList', kind: 'bullet' })).toBe(false);
    expect(pending(editor)).toBe(true);
    // The last finished layout: the grown page count, and the same reference until state moves.
    expect(snapshot.page.total).toBe(grown);
    expect(editor.snapshot()).toBe(snapshot);

    let notified = 0;
    const off = editor.on('selectionChange', () => {
      notified += 1;
    });
    await tick();
    await tick();
    off();
    expect(pending(editor)).toBe(false);
    expect(notified).toBeGreaterThan(0);
    expect(editor.snapshot().page.total).toBe(before);
    expect(editor.can({ type: 'toggleList', kind: 'bullet' }).ok).toBe(true);
  });

  test('a floating review card can read the painted caret without finishing layout', () => {
    const editor = open(p('Start'));
    growThenUndoOutside(editor);
    expect(pending(editor)).toBe(true);
    editor.surface!.readPublished(() => editor.getCaretRect());
    expect(pending(editor)).toBe(true);
    // A direct geometry request still needs the latest document.
    editor.getCaretRect();
    expect(pending(editor)).toBe(false);
  });

  test('getCurrentPage() and commands run the pending pass first', () => {
    const editor = open(p('Start'));
    growThenUndoOutside(editor);
    expect(pending(editor)).toBe(true);
    expect(editor.getCurrentPage()).toBe(1);
    expect(pending(editor)).toBe(false);

    growThenUndoOutside(editor);
    expect(pending(editor)).toBe(true);
    // The outside undo removed the caret's paragraph, so the insert is refused with the
    // stale-caret reason. The command still runs the pending pass before it answers.
    expect(editor.exec({ type: 'insertText', text: 'x' })).toMatchObject({
      ok: false,
      code: 'notFound',
    });
    expect(pending(editor)).toBe(false);
    expect(editor.snapshot().page.total).toBe(1);
  });

  test('a caret the last finished layout does not hold keeps its page', async () => {
    const body = Array.from({ length: 60 }, (_, i) => p(`Paragraph ${i} ${LONG}`)).join('');
    const editor = open(body);
    const ids = editor.surface!.session.paragraphIds();
    const last = ids[ids.length - 1]!;
    editor.exec({
      type: 'setSelection',
      range: { anchor: { blockId: last, offset: 3 }, head: { blockId: last, offset: 3 } },
    });
    const page = editor.snapshot().page.current;
    expect(page).toBeGreaterThan(1);
    // A local split puts the caret in a new paragraph; undo it outside, then redo it outside:
    // the redone paragraph and the caret in it are not in the published layout yet.
    editor.exec({ type: 'splitParagraph' });
    const caretPage = editor.snapshot().page.current;
    editor.surface!.session.undo();
    await tick();
    await tick();
    editor.surface!.session.redo();
    expect(pending(editor)).toBe(true);
    expect(editor.snapshot().page.current).toBe(caretPage);
    await tick();
    await tick();
    expect(pending(editor)).toBe(false);
    expect(editor.snapshot().page.current).toBe(caretPage);
  });

  test('the pass that ends after a published read notifies, even when no key moved', async () => {
    for (const read of ['none', 'host', 'layout probe'] as const) {
      const editor = open(p('First paragraph') + p('Second paragraph'));
      const [first, second] = editor.surface!.session.paragraphIds();
      const caret = (blockId: string) =>
        editor.exec({
          type: 'setSelection',
          range: { anchor: { blockId, offset: 2 }, head: { blockId, offset: 2 } },
        });
      caret(first!);
      editor.exec({ type: 'insertText', text: 'x' });
      caret(second!);
      editor.snapshot();
      await tick();
      // An outside undo of the first paragraph's edit: the page count and the caret stay.
      editor.surface!.session.undo();
      expect(pending(editor)).toBe(true);
      if (read === 'host') editor.isActive({ type: 'toggleList', kind: 'bullet' });
      if (read === 'layout probe') {
        const surface = editor.surface!;
        surface.readPublished(() => surface.layout(), 'onLayoutRead');
        expect(pending(editor)).toBe(true);
      }
      let notified = 0;
      const off = editor.on('selectionChange', () => {
        notified += 1;
      });
      await tick();
      await tick();
      off();
      expect(pending(editor)).toBe(false);
      expect(notified > 0).toBe(read !== 'none');
    }
  });
});
