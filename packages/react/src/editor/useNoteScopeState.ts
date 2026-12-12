// Note editing scope — reference-stable slice for notes chrome.

import { useCallback } from 'react';
import type {
  ActiveNoteScope,
  Editor,
  EditorSnapshot,
} from '@docx-editor.dev/core/contracts/editor';

import { useDocxEditor } from './context';
import { useEditorState } from './useEditorState';

export type { ActiveNoteScope } from '@docx-editor.dev/core/contracts/editor';

const selectActiveNote = (snapshot: EditorSnapshot): ActiveNoteScope | null =>
  snapshot.activeNote ?? null;

/**
 * Subscribe to the open footnote or endnote and the mark the pages show for it. Returns
 * `null` while no note is open.
 *
 * The result keeps its reference until the open note or its `displayMark` changes, so a
 * component re-renders only then. The mark can change with no edit and no caret move: for
 * example, when notes restart on each page and a relayout moves the note to another page.
 * It reads `snapshot().activeNote`, so a render never lays out pending input.
 *
 * @public
 */
export function useNoteScopeState(): ActiveNoteScope | null {
  return useEditorState(selectActiveNote);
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
    a.format === b.format &&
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
    a.resolved.format === b.resolved.format &&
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
