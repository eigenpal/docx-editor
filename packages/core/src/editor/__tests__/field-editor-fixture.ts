import { afterEach } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { DocxEditorConfig } from '../docx-editor-types.ts';

/** Keep each query and each cleanup in its own editor, including save and reopen cases. */
export function fieldEditorFixture() {
  const editors = new Map<DocxEditorInstance, HTMLElement>();
  afterEach(() => {
    const failures: unknown[] = [];
    for (const [editor, container] of editors) {
      try {
        // The test DOM can keep the caret in a detached page.
        const selection = container.ownerDocument.getSelection();
        if (selection?.anchorNode && container.contains(selection.anchorNode))
          selection.removeAllRanges();
        editor.destroy();
      } catch (error) {
        failures.push(error);
      } finally {
        container.remove();
        editors.delete(editor);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Field editor cleanup failed');
  });

  function mount(bytes: Uint8Array, config: Partial<DocxEditorConfig> = {}) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      const editor = createDocxEditor({ ...config, container, document: bytes });
      editors.set(editor, container);
      if (!editor.surface) throw new Error('surface failed to mount');
      return editor;
    } catch (error) {
      container.remove();
      throw error;
    }
  }

  function containerOf(editor: DocxEditorInstance) {
    const container = editors.get(editor);
    if (!container) throw new Error('This fixture does not own the editor');
    return container;
  }
  return { mount, containerOf };
}
