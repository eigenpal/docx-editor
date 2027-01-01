import {
  stylePickerState,
  type StylePickerState,
  withToolbarInput,
} from '@docx-editor.dev/core/editor';
import { computed, type ComputedRef } from 'vue';
import type { EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import { commandForSlotValue } from '@docx-editor.dev/core/editor';
import { useDocxEditor } from '../context';
import { useEditorState } from '../useEditorState';
import { useEditorCommand } from '../useEditorCommand';
import { useTranslation } from '../../i18n';

/** @public */
export interface ParagraphStyleOption {
  readonly styleId: string;
  readonly name: string;
  readonly preview: {
    readonly fontFamily: string | null;
    readonly fontSizePt: number | null;
    readonly bold: boolean;
    readonly italic: boolean;
    readonly color: string | null;
  };
}

const EMPTY_OPTIONS: readonly ParagraphStyleOption[] = Object.freeze([]);
const selectStyleId = (snapshot: EditorSnapshot) => snapshot.formatting?.styleId ?? null;
const selectSnapshot = (snapshot: EditorSnapshot) => snapshot;

/** @public */
export interface UseParagraphStyleResult {
  readonly value: ComputedRef<string | null>;
  readonly setValue: (styleId: string) => void;
  readonly options: ComputedRef<readonly ParagraphStyleOption[]>;
  readonly isEnabled: ComputedRef<boolean>;
}

/** @public */
export function useParagraphStyle(): UseParagraphStyleResult {
  return useParagraphStyleState(computed(() => 'choices'));
}

export interface UseParagraphStyleStateReturn extends UseParagraphStyleResult {
  readonly list: ComputedRef<StylePickerState | null>;
}

export function useParagraphStyleState(
  view: ComputedRef<'current' | 'choices' | 'menu' | 'all'>
): UseParagraphStyleStateReturn {
  const editorRef = useDocxEditor();
  const value = useEditorState(selectStyleId);
  const snapshot = useEditorState(selectSnapshot);
  const translation = useTranslation();
  const list = computed(() =>
    editorRef.value && !snapshot.value.isLoading
      ? stylePickerState(editorRef.value, translation.t, view.value)
      : null
  );
  const options = computed(() => list.value?.options ?? EMPTY_OPTIONS);
  const command = useEditorCommand('styles.style');

  const setValue = (styleId: string) => {
    const editor = editorRef.value;
    if (!editor) return;
    const cmd = commandForSlotValue('styles.style', styleId);
    if (!cmd) return;
    if (editor.can(cmd).ok) withToolbarInput(editor, () => editor.exec(cmd));
  };

  return {
    value: computed(() => value.value),
    setValue,
    options,
    list,
    isEnabled: command.isEnabled,
  };
}
