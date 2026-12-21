import { expect, spyOn, test } from 'bun:test';
import {
  docx,
  HEADING,
  CURRENT_TOC_CONTENT,
} from '../../packages/core/src/editor/__tests__/toc-refresh-fixtures.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { checked, editorFrames } from './action-evidence.ts';

// A generated TOC (§17.16.5.68) without a link uses the row handler.
// The next key must edit the heading, even when it starts well outside the viewport.
for (const modifier of ['ctrlKey', 'metaKey'] as const) {
  test('TOC read limits and the first edit with ' + modifier, () => {
    const container = document.body.appendChild(document.createElement('div'));

    const bytes = docx(
      CURRENT_TOC_CONTENT.replace(' \\h ', ' ') +
        '<w:p><w:r><w:t>Body</w:t></w:r></w:p>'.repeat(80) +
        HEADING
    );
    const editor = createDocxEditor({ container, fonts: [], document: bytes });
    const surface = editor.surface!;
    // The jump records its stack: the check must reach the row handler itself.
    let frames: readonly string[] | undefined;
    const jump = surface.navigation.goToPosition;
    const go = spyOn(surface.navigation, 'goToPosition').mockImplementation((...args) => {
      frames = editorFrames();
      return jump.apply(surface.navigation, args);
    });
    const outline = spyOn(surface.session, 'documentOutline');
    try {
      const row = container.querySelector<HTMLElement>('[data-paragraph-id][data-docx-read-only]')!;
      expect(row).not.toBeNull();
      expect(row.querySelector('a.docx-hyperlink')).toBeNull();
      const click = (modified: boolean) =>
        row.dispatchEvent(
          new MouseEvent('click', {
            button: 0,
            detail: 1,
            bubbles: true,
            cancelable: true,
            [modifier]: modified,
          })
        );
      const inside = { paragraphId: row.dataset.paragraphId!, offset: 0 };
      surface.setSelection({ anchor: inside, head: inside });
      expect(editor.query({ type: 'isInsideToc', pos: 0 })).toBe(true);
      const start = editor.getSelectionRange();
      expect(outline.mock.calls.length).toBeLessThanOrEqual(2);
      outline.mockClear();
      expect(click(false)).toBe(true);
      expect(go).toHaveBeenCalledTimes(0);
      expect(outline).toHaveBeenCalledTimes(0);
      expect(editor.getSelectionRange()).toEqual(start);
      expect(click(true)).toBe(false);
      expect(go).toHaveBeenCalledTimes(1);
      expect(outline).toHaveBeenCalledTimes(1);
      const paragraphId = surface.session.paragraphIds().at(-1)!;
      expect(surface.state().selection.head).toMatchObject({ paragraphId, offset: 0 });
      expect(editor.query({ type: 'isInsideToc', pos: 0 })).toBe(false);
      const text = () => surface.session.storyText({ kind: 'body' });
      const initial = text();
      if (!initial?.endsWith('Introduction')) throw new Error('Missing target heading');
      expect(editor.exec({ type: 'insertText', text: 'Z' })).toMatchObject({
        ok: true,
        changed: true,
      });
      const edited = text();
      expect(edited).toBe(initial.slice(0, -'Introduction'.length) + 'ZIntroduction');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(text()).toBe(initial);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(text()).toBe(edited);
      checked(
        'toc-' + modifier,
        [
          'handler:paginated-surface.ts:onTocRowClick',
          'query:isInsideToc',
          'command:insertText',
          'command:undo',
          'command:redo',
          'read:getSelectionRange',
        ],
        frames
      );
    } finally {
      outline.mockRestore();
      go.mockRestore();
      editor.destroy();
      container.remove();
    }
  });
}
