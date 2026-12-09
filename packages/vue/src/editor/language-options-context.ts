// The languages the Language picker offers, provided by the Root owner from its `languages`
// prop, and the composable every language control is built from.

import { computed, inject, type ComputedRef, type InjectionKey } from 'vue';
import {
  languageChoices,
  type LanguageChoice,
  type LanguageOption,
} from '@docx-editor.dev/core/editor';
import type { EditorExecOptions, EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import { useTranslation } from '../i18n';
import { useEditorState } from './useEditorState';
import { useEditorValueCommand } from './useEditorValueCommand';

/** The normalized host list, or undefined for the core default list. */
export const LanguageOptionsContext: InjectionKey<
  ComputedRef<readonly LanguageOption[] | undefined>
> = Symbol('docx.languageOptions');

const NO_HOST_LIST = computed<readonly LanguageOption[] | undefined>(() => undefined);
const selectSnapshot = (snapshot: EditorSnapshot) => snapshot;

/** What {@link useLanguagePicker} returns. @public */
export interface UseLanguagePickerReturn {
  /** The language tag of the selection (`w:lang/@w:val`), or null when it states none or mixes. */
  readonly value: ComputedRef<string | null>;
  /** Set the language of the selection through the can-before-exec path. */
  readonly setValue: (tag: string, options?: EditorExecOptions) => boolean;
  /** The rows to offer: the Root's `languages`, or the core list, plus the current tag. */
  readonly options: ComputedRef<readonly LanguageChoice[]>;
  /** Whether the engine would set a language right now. */
  readonly isEnabled: ComputedRef<boolean>;
  /** The engine's reason when disabled, translated. */
  readonly disabledReason: ComputedRef<string | null>;
}

/**
 * The Language picker's behavior, UI-free: the selection's language, the rows named in the UI
 * locale (or by the host's own labels), and the setter. Build a custom picker from it. Call it
 * in `setup`.
 *
 * @public
 */
export function useLanguagePicker(): UseLanguagePickerReturn {
  const command = useEditorValueCommand('review.language');
  const offered = inject(LanguageOptionsContext, NO_HOST_LIST);
  const translation = useTranslation();
  // The snapshot identity is the change signal for the provider too: installing a hyphenation
  // provider publishes a new snapshot, and the rows re-read which languages hyphenate.
  const snapshot = useEditorState(selectSnapshot);
  return {
    value: command.value,
    setValue: (tag, options) => command.execute(tag, options).ok,
    options: computed(() => {
      void snapshot.value;
      return languageChoices(command.value.value, translation.lang, offered.value);
    }),
    isEnabled: command.isEnabled,
    disabledReason: command.disabledReason,
  };
}
