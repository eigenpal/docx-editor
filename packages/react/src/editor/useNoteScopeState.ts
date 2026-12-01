// Note editing scope — reference-stable slice for notes chrome.

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { Editor, EditorSnapshot, ViewScope } from '@docx-editor.dev/core/contracts/editor';

import { useDocxEditor } from './context';
import { deferredNotifier, useEditorState } from './useEditorState';

/**
 * The open footnote or endnote, with the mark the pages show for it.
 *
 * @public
 */
export type ActiveNoteScope = Extract<ViewScope, { kind: 'note' }> & {
  /**
   * The number or symbol the pages show for the open note, as `editor.getNoteDisplayMark(id)`
   * returns it. `null` when the note has a custom mark, or when no laid-out page holds the
   * note yet. Use it, not `id`, to name the note to a person.
   */
  readonly displayMark: string | null;
};

const NOOP_UNSUBSCRIBE = () => {};

/**
 * Subscribe to the open footnote or endnote and the mark the pages show for it. Returns
 * `null` while no note is open.
 *
 * The result keeps its reference until the open note or its `displayMark` changes, so a
 * component re-renders only then. The mark can change with no edit and no caret move: for
 * example, when notes restart on each page and a relayout moves the note to another page.
 *
 * @public
 */
export function useNoteScopeState(): ActiveNoteScope | null {
  const editor = useDocxEditor();
  // Not `useEditorState`: the mark is not part of the snapshot, and a relayout that moves it
  // keeps the snapshot reference. The editor reports that move as `selectionChange`.
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!editor) return NOOP_UNSUBSCRIBE;
      const notify = deferredNotifier(onStoreChange);
      const unsubscribes = [editor.on('change', notify), editor.on('selectionChange', notify)];
      return () => {
        for (const off of unsubscribes) off();
      };
    },
    [editor]
  );
  const read = useMemo(() => {
    let last: ActiveNoteScope | null = null;
    return (): ActiveNoteScope | null => {
      const scope = editor?.getActiveScope();
      if (!editor || scope?.kind !== 'note') return (last = null);
      const displayMark = editor.getNoteDisplayMark(scope.id);
      if (last?.id !== scope.id || last.displayMark !== displayMark) {
        last = { kind: 'note', id: scope.id, displayMark };
      }
      return last;
    };
  }, [editor]);
  return useSyncExternalStore(subscribe, read, () => null);
}

export type NotePropertiesState = Exclude<ReturnType<Editor['getNotePropertiesState']>, null>;

type AuthoredNoteNumbering = NonNullable<NotePropertiesState['footnote']['documentAuthored']>;

function authoredNoteNumberingEqual(
  a: AuthoredNoteNumbering | undefined,
  b: AuthoredNoteNumbering | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.pos === b.pos &&
    a.numFmt === b.numFmt &&
    a.numStart === b.numStart &&
    a.numRestart === b.numRestart
  );
}

function notePropertiesSideEqual(
  a: NotePropertiesState['footnote'],
  b: NotePropertiesState['footnote']
): boolean {
  return (
    a.resolved.pos === b.resolved.pos &&
    a.resolved.numFmt === b.resolved.numFmt &&
    a.resolved.numStart === b.resolved.numStart &&
    a.resolved.numRestart === b.resolved.numRestart &&
    authoredNoteNumberingEqual(a.documentAuthored, b.documentAuthored) &&
    authoredNoteNumberingEqual(a.sectionAuthored, b.sectionAuthored)
  );
}

function notePropertiesEqual(
  a: NotePropertiesState | null,
  b: NotePropertiesState | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.sectionIndex === b.sectionIndex &&
    notePropertiesSideEqual(a.footnote, b.footnote) &&
    notePropertiesSideEqual(a.endnote, b.endnote)
  );
}

/**
 * Subscribe to `getNotePropertiesState()` with reference-stable results when unchanged.
 *
 * @public
 */
export function useNotePropertiesState(): NotePropertiesState | null {
  const editor = useDocxEditor();
  const select = useCallback(
    (_snapshot: EditorSnapshot): NotePropertiesState | null =>
      editor?.getNotePropertiesState() ?? null,
    [editor]
  );
  return useEditorState(select, notePropertiesEqual);
}
