// The toolbar's write-lock status: a short label at the end of the bar while the editor
// refuses edits at the selection (`snapshot().writeLock`), with the full sentence for
// assistive technology and as its tooltip. The bar disables its editing controls in that
// state, so a host with its own layout shows why without composing a separate notice.

import { Children, isValidElement, type ReactNode } from 'react';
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
 * its end; a `preset={false}` bar places it where the host wants. Place it as a direct child
 * of the toolbar; the bar does not look inside a fragment.
 *
 * The `title` repeats the hidden sentence for sighted readers of a truncated label. Some
 * screen readers read both; the sentence is short, and the status is not a live region.
 *
 * @public
 */
export function ToolbarWriteLockStatus() {
  const lock = useEditorState(selectWriteLock);
  const label = useToolbarLabel();
  if (!lock) return null;
  // The packaged sentence for the code, or the engine's English reason as a fallback.
  const key = `writeLock.${lock.code}`;
  const translated = label(key);
  const message = translated && translated !== key ? translated : lock.reason;
  return (
    <div
      className="docx-toolbar__write-lock"
      data-code={lock.code}
      title={message}
      {...{ [FIXED_ATTRIBUTE]: '' }}
    >
      {chromeIcon(TOOLBAR_WRITE_LOCK_ICON)}
      <span aria-hidden="true">{label(`toolbar.writeLock.${lock.code}`)}</span>
      <span className="docx-editor-sr-only">{message}</span>
    </div>
  );
}

const isStatus = (child: ReactNode): boolean =>
  isValidElement(child) && child.type === ToolbarWriteLockStatus;

/**
 * The bar's children without a part the host placed as a direct child, read like the bar's
 * other children (`readToolbarChildren`). The preset bar renders a placed part once, at its
 * own place at the end of the bar, so the fit does not count it twice.
 */
export function splitWriteLockStatus(children: ReactNode): {
  readonly placed: boolean;
  readonly rest: ReactNode;
} {
  const all = Children.toArray(children);
  const rest = all.filter((child) => !isStatus(child));
  return rest.length === all.length ? { placed: false, rest: children } : { placed: true, rest };
}
