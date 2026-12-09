// The languages the Language picker offers, published by `DocxEditor.Root` from its
// `languages` prop, and the hook every language control is built from.

import { createContext, useContext, useMemo } from 'react';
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
export const LanguageOptionsContext = createContext<readonly LanguageOption[] | undefined>(
  undefined
);

const selectSnapshot = (snapshot: EditorSnapshot) => snapshot;

/** What {@link useLanguagePicker} answers. @public */
export interface UseLanguagePickerReturn {
  /** The language tag of the selection (`w:lang/@w:val`), or null when it states none or mixes. */
  readonly value: string | null;
  /** Set the language of the selection through the can-before-exec path. */
  readonly setValue: (tag: string, options?: EditorExecOptions) => boolean;
  /** The rows to offer: the Root's `languages`, or the core list, plus the current tag. */
  readonly options: readonly LanguageChoice[];
  /** Whether the engine would set a language right now. */
  readonly isEnabled: boolean;
  /** The engine's reason when disabled, translated. */
  readonly disabledReason: string | null;
}

/**
 * The Language picker's behavior, UI-free: the selection's language, the rows named in the UI
 * locale (or by the host's own labels), and the setter. Build a custom picker from it.
 *
 * @public
 */
export function useLanguagePicker(): UseLanguagePickerReturn {
  const command = useEditorValueCommand('review.language');
  const offered = useContext(LanguageOptionsContext);
  const { lang } = useTranslation();
  // The snapshot identity is the change signal for the provider too: installing a hyphenation
  // provider publishes a new snapshot, and the rows re-read which languages hyphenate.
  const snapshot = useEditorState(selectSnapshot);
  const options = useMemo(
    () => languageChoices(command.value, lang, offered),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot is the change signal
    [command.value, lang, offered, snapshot]
  );
  return {
    value: command.value,
    setValue: (tag, options) => command.execute(tag, options).ok,
    options,
    isEnabled: command.isEnabled,
    disabledReason: command.disabledReason,
  };
}
