// The Replace half of the Find panel: a disclosure toggle and the Replace field with its
// Replace and Replace all buttons. `NavigationFind` renders both.
//
// Replace changes the current match and goes to the next one. Without a current match, it
// first goes to a match, so the reader sees what the next press changes. Replace all changes
// every match as one undo step. In suggesting mode both record tracked replacements. Focus
// stays in the pane, so the reader can press Replace again.
//
// Viewing mode has no Replace: the toggle and the field do not render.

import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import type { EditorSnapshot, ExecResult } from '@docx-editor.dev/core/contracts/editor';
import { isComposingKeyEvent } from '@docx-editor.dev/core/editor';
import { localizeDisabledReason, type TFunction } from '@docx-editor.dev/i18n';
import { MaterialSymbol } from '../../components/ui/Icons';
import { useDocxEditor } from '../context';
import { useEditorState } from '../useEditorState';
import { useApplePlatform, usePlatformShortcut } from '../usePlatformShortcut';
import { useNavigationContext } from './navigation-context';
import { replaceKeyShortcuts, replaceShortcutLabel } from './navigation-keys';

const selectCanEdit = (snapshot: EditorSnapshot): boolean =>
  snapshot.editable && snapshot.editingMode !== 'viewing';

/** The element id that ties the toggle to the Replace field. */
export const REPLACE_REGION_ID = 'docx-nav-replace';

/** Whether the editor can take replacements, so the Replace controls show. @internal */
export function useCanReplace(): boolean {
  return useEditorState(selectCanEdit);
}

/** The disclosure button that shows or hides the Replace field. @internal */
export function ReplaceToggle(): ReactElement | null {
  const { t, findShortcut, replaceOpen, setReplaceOpen } = useNavigationContext('Find');
  const shortcut = usePlatformShortcut();
  const apple = useApplePlatform();
  const canReplace = useCanReplace();
  if (!canReplace) return null;
  return (
    <button
      type="button"
      className="docx-nav__replace-toggle"
      aria-expanded={replaceOpen}
      aria-controls={REPLACE_REGION_ID}
      {...(findShortcut
        ? {
            title: t('navigation.find.replace.toggleTitle', {
              shortcut: shortcut(replaceShortcutLabel(apple)),
            }),
            'aria-keyshortcuts': replaceKeyShortcuts(apple),
          }
        : {})}
      onClick={() => setReplaceOpen(!replaceOpen)}
    >
      <MaterialSymbol name={replaceOpen ? 'expand_less' : 'expand_more'} size={16} />
      {t('navigation.find.replace.toggle')}
    </button>
  );
}

/** The status line text for a Replace or Replace all result, or null to say nothing. */
function statusOf(result: ExecResult, all: boolean, t: TFunction): string | null {
  const counts = result.replacements;
  if (counts) {
    const replaced = t('navigation.find.replace.replaced', { count: counts.replaced });
    return counts.skipped > 0
      ? `${replaced} ${t('navigation.find.replace.skipped', { count: counts.skipped })}`
      : replaced;
  }
  if (result.ok) return null;
  // No match to go to says nothing: the counter already reads "No results".
  if (!all && result.code === 'notFound') return null;
  if (all) return t('navigation.find.replace.refusedAll');
  // A reason without a translation comes back as the engine's own sentence; say less instead.
  const reason = localizeDisabledReason(result.reason ?? null, t);
  return reason === null || reason === result.reason
    ? t('navigation.find.replace.refused')
    : reason;
}

/** The Replace field with Replace and Replace all, while the toggle has it open. @internal */
export function ReplaceSection(): ReactElement | null {
  const { search, t, replaceOpen } = useNavigationContext('Find');
  const [replacement, setReplacement] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const canReplace = useCanReplace();
  const editor = useDocxEditor();
  // A status describes the last press. A new query or replacement text, or a later change to
  // the document, such as Undo or a collaborator's edit, makes it old, so it goes.
  useEffect(() => setStatus(null), [search.query, search.matchCase, search.wholeWord, replacement]);
  useEffect(() => editor?.on('change', () => setStatus(null)), [editor]);
  if (!canReplace || !replaceOpen) return null;

  // Spaces are a query too: replacing double spaces is a common clean-up.
  const hasQuery = search.query.length > 0;
  const disabled = !hasQuery || (!search.isPending && search.matches.length === 0);
  const replaceOne = () => setStatus(statusOf(search.replace(replacement), false, t));
  const replaceAll = () => setStatus(statusOf(search.replaceAll(replacement), true, t));

  return (
    <div className="docx-nav__replace" id={REPLACE_REGION_ID}>
      <div className="docx-nav__searchbox">
        <MaterialSymbol name="edit_note" size={18} className="docx-nav__search-icon" />
        <input
          type="text"
          className="docx-nav__replace-input"
          value={replacement}
          placeholder={t('navigation.find.replace.placeholder')}
          aria-label={t('navigation.find.replace.inputAriaLabel')}
          onChange={(event) => setReplacement(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || isComposingKeyEvent(event.nativeEvent)) return;
            event.preventDefault();
            if (!disabled) replaceOne();
          }}
        />
      </div>
      <div className="docx-nav__replace-actions">
        <button
          type="button"
          className="docx-nav__replace-button"
          disabled={disabled}
          onClick={replaceOne}
        >
          {t('navigation.find.replace.replace')}
        </button>
        <button
          type="button"
          className="docx-nav__replace-button"
          disabled={disabled}
          onClick={replaceAll}
        >
          {t('navigation.find.replace.replaceAll')}
        </button>
      </div>
      <p className="docx-nav__replace-status" role="status">
        {status}
      </p>
    </div>
  );
}
