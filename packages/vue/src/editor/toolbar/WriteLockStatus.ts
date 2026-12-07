// The toolbar's write-lock status: a short label at the end of the bar while the editor
// refuses edits at the selection (`snapshot().writeLock`), with the full sentence for
// assistive technology and as its tooltip. The Vue twin of the React part.

import { defineComponent, h } from 'vue';
import type { EditorSnapshot, EditorWriteLock } from '@docx-editor.dev/core/contracts/editor';
import { TOOLBAR_WRITE_LOCK_ICON } from '@docx-editor.dev/core/editor';
import { useEditorState } from '../useEditorState';
import { chromeIcon } from './ToolbarButton';
import { useToolbarLabel } from './toolbar-context';
import { FIXED_ATTRIBUTE } from './useToolbarOverflow';

const selectWriteLock = (snapshot: EditorSnapshot): EditorWriteLock | null =>
  snapshot.writeLock ?? null;

/**
 * `DocxEditor.Toolbar.WriteLockStatus`: why the bar is disabled, while the editor refuses
 * edits at the selection. Renders nothing while edits are allowed. The preset bar shows it at
 * its end; a bar with `preset` set to false places it where the host wants.
 *
 * @public
 */
export const ToolbarWriteLockStatus = defineComponent({
  name: 'DocxEditorToolbarWriteLockStatus',
  setup() {
    const lock = useEditorState(selectWriteLock);
    const label = useToolbarLabel();
    return () => {
      const current = lock.value;
      if (!current) return null;
      // The packaged sentence for the code, or the engine's English reason as a fallback.
      const key = `writeLock.${current.code}`;
      const translated = label(key);
      const message = translated && translated !== key ? translated : current.reason;
      return h(
        'div',
        {
          class: 'docx-toolbar__write-lock',
          'data-code': current.code,
          title: message,
          [FIXED_ATTRIBUTE]: '',
        },
        [
          chromeIcon(TOOLBAR_WRITE_LOCK_ICON),
          h('span', { 'aria-hidden': 'true' }, label(`toolbar.writeLock.${current.code}`)),
          h('span', { class: 'docx-editor-sr-only' }, message),
        ]
      );
    };
  },
});
