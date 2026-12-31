// The Replace half of the Find panel: a disclosure toggle and the Replace field with its
// Replace and Replace all buttons. `NavigationFind` renders both.
//
// Replace changes the current match and goes to the next one. Without a current match, it
// first goes to a match, so the reader sees what the next press changes. Replace all changes
// every match as one undo step. In suggesting mode both record tracked replacements. Focus
// stays in the pane, so the reader can press Replace again.
//
// Viewing mode has no Replace: the toggle and the field do not render.

import { defineComponent, ref, watch, type Ref } from 'vue';
import type { EditorSnapshot, ExecResult } from '@docx-editor.dev/core/contracts/editor';
import { isComposingKeyEvent } from '@docx-editor.dev/core/editor';
import { localizeDisabledReason, type TFunction } from '@docx-editor.dev/i18n';
import { MaterialSymbol } from '../../components/ui/Icons';
import { useDocxEditor } from '../context';
import { scopeDispose } from '../scope-dispose';
import { useEditorState } from '../useEditorState';
import { usePlatformShortcut } from '../usePlatformShortcut';
import { useLiveNavigationContext } from './navigation-context';
import { replaceKeyShortcuts, replaceShortcutLabel } from './navigation-keys';

const selectCanEdit = (snapshot: EditorSnapshot): boolean =>
  snapshot.editable && snapshot.editingMode !== 'viewing';

/** The element id that ties the toggle to the Replace field. */
export const REPLACE_REGION_ID = 'docx-nav-replace';

/** Whether the editor can take replacements, so the Replace controls show. @internal */
export function useCanReplace(): Readonly<Ref<boolean>> {
  return useEditorState(selectCanEdit);
}

/** The disclosure button that shows or hides the Replace field. @internal */
export const ReplaceToggle = defineComponent({
  name: 'NavigationReplaceToggle',
  setup() {
    const nav = useLiveNavigationContext('Find');
    const shortcut = usePlatformShortcut();
    const canReplace = useCanReplace();
    return () => {
      if (!canReplace.value) return null;
      const open = nav.replaceOpen.value;
      const titled = nav.findShortcut
        ? {
            title: nav.t('navigation.find.replace.toggleTitle', {
              shortcut: shortcut(replaceShortcutLabel()),
            }),
            'aria-keyshortcuts': replaceKeyShortcuts(),
          }
        : {};
      return (
        <button
          type="button"
          class="docx-nav__replace-toggle"
          aria-expanded={open ? 'true' : 'false'}
          aria-controls={REPLACE_REGION_ID}
          {...titled}
          onClick={() => {
            nav.replaceOpen.value = !open;
          }}
        >
          <MaterialSymbol name={open ? 'expand_less' : 'expand_more'} size={16} />
          {nav.t('navigation.find.replace.toggle')}
        </button>
      );
    };
  },
});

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
export const ReplaceSection = defineComponent({
  name: 'NavigationReplaceSection',
  setup() {
    const nav = useLiveNavigationContext('Find');
    const canReplace = useCanReplace();
    const replacement = ref('');
    const status = ref<string | null>(null);
    // A status describes the last press. A new query or replacement text, or a later change
    // to the document, such as Undo or a collaborator's edit, makes it old, so it goes.
    scopeDispose(
      watch(
        () => [
          nav.search.query.value,
          nav.search.matchCase.value,
          nav.search.wholeWord.value,
          replacement.value,
        ],
        () => {
          status.value = null;
        }
      )
    );
    const editorRef = useDocxEditor();
    scopeDispose(
      watch(
        editorRef,
        (editor, _previous, onCleanup) => {
          if (!editor) return;
          onCleanup(
            editor.on('change', () => {
              status.value = null;
            })
          );
        },
        { immediate: true }
      )
    );
    return () => {
      if (!canReplace.value || !nav.replaceOpen.value) return null;
      const { search } = nav;
      const t = (key: string, params?: Record<string, string | number>) => nav.t(key, params);
      // Spaces are a query too: replacing double spaces is a common clean-up.
      const hasQuery = search.query.value.length > 0;
      const disabled = !hasQuery || (!search.isPending.value && search.matches.value.length === 0);
      const replaceOne = () => {
        status.value = statusOf(search.replace(replacement.value), false, t);
      };
      const replaceAll = () => {
        status.value = statusOf(search.replaceAll(replacement.value), true, t);
      };
      return (
        <div class="docx-nav__replace" id={REPLACE_REGION_ID}>
          <div class="docx-nav__searchbox">
            <MaterialSymbol name="edit_note" size={18} className="docx-nav__search-icon" />
            <input
              type="text"
              class="docx-nav__replace-input"
              value={replacement.value}
              placeholder={t('navigation.find.replace.placeholder')}
              aria-label={t('navigation.find.replace.inputAriaLabel')}
              onInput={(event: Event) => {
                replacement.value = (event.target as HTMLInputElement).value;
              }}
              onKeydown={(event: KeyboardEvent) => {
                if (event.key !== 'Enter' || isComposingKeyEvent(event)) return;
                event.preventDefault();
                if (!disabled) replaceOne();
              }}
            />
          </div>
          <div class="docx-nav__replace-actions">
            <button
              type="button"
              class="docx-nav__replace-button"
              disabled={disabled}
              onClick={replaceOne}
            >
              {t('navigation.find.replace.replace')}
            </button>
            <button
              type="button"
              class="docx-nav__replace-button"
              disabled={disabled}
              onClick={replaceAll}
            >
              {t('navigation.find.replace.replaceAll')}
            </button>
          </div>
          <p class="docx-nav__replace-status" role="status">
            {status.value}
          </p>
        </div>
      );
    };
  },
});
