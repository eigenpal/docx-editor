import '../../../../packages/react/test/dom-setup.ts';

import { expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { reviewModule } from '@docx-editor.dev/pro';
import { docx } from '../../../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { createDocxEditorE2EHook } from './table-editing-e2e-hook.ts';

function open(mode: 'edit' | 'view' | 'suggesting') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  try {
    const editor = createDocxEditor({
      container,
      document: docx('<w:p><w:r><w:t>First</w:t></w:r></w:p><w:p><w:r><w:t>Last</w:t></w:r></w:p>'),
      mode,
      author: 'Synthetic Benchmark',
      modules: [reviewModule()],
    });
    return {
      editor,
      hook: createDocxEditorE2EHook(() => editor),
      close: () => {
        editor.destroy();
        container.remove();
      },
    };
  } catch (error) {
    container.remove();
    throw error;
  }
}

test('the benchmark switches the toolbar and the next edit together', () => {
  const { editor, hook, close } = open('suggesting');
  try {
    expect(editor.snapshot().editingMode).toBe('suggesting');
    expect(hook.prepareEditBenchmark(0, 'edit')).not.toBeNull();
    expect(editor.snapshot().editingMode).toBe('editing');
    expect(editor.exec({ type: 'insertText', text: 'a' }).ok).toBe(true);
    // Inserting in suggesting mode creates w:ins (CT_RunTrackChange,
    // ECMA-376 Part 1 §17.13.5.18). Editing mode writes w:t (CT_Text, §17.3.3.31).
    const xml = () => serializeOoxmlPart(editor.surface!.session.part());
    expect(xml()).not.toContain('<w:ins ');
    expect(hook.prepareEditBenchmark(1, 'suggest')).not.toBeNull();
    expect(editor.snapshot().editingMode).toBe('suggesting');
    expect(editor.exec({ type: 'insertText', text: 'z' }).ok).toBe(true);
    expect(xml()).toContain('<w:ins ');
  } finally {
    close();
  }
});

test('clipboard setup leaves the editor in editing mode', () => {
  const { editor, hook, close } = open('suggesting');
  try {
    expect(editor.getEditingMode()).toBe('suggesting');
    expect(hook.prepareClipboardBenchmark(0, 1)?.expectedText).toBe('First\nLast');
    expect(editor.getEditingMode()).toBe('editing');
    expect(editor.snapshot().editingMode).toBe('editing');
  } finally {
    close();
  }
});

test('a view-only host refuses benchmark edits before the selection moves', () => {
  const { editor, hook, close } = open('view');
  try {
    const before = hook.benchmarkSelection();
    expect(() => hook.prepareEditBenchmark(1, 'edit')).toThrow(/editing/);
    expect(() => hook.prepareClipboardBenchmark(0, 1)).toThrow(/editing/);
    expect(hook.benchmarkSelection()).toEqual(before);
    expect(editor.getEditingMode()).toBe('viewing');
  } finally {
    close();
  }
});
