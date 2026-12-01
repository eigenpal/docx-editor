import { type ShallowRef } from 'vue';
import type { Editor, EditorSnapshot, ViewScope } from '@docx-editor.dev/core/contracts/editor';
import { useDocxEditor } from './context';
import { useEditorState } from './useEditorState';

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

function activeNoteEqual(a: ActiveNoteScope | null, b: ActiveNoteScope | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.id === b.id && a.displayMark === b.displayMark;
}

/**
 * Subscribe to the open footnote or endnote and the mark the pages show for it. The value is
 * `null` while no note is open.
 *
 * The value keeps its reference until the open note or its `displayMark` changes. The mark can
 * change with no edit and no caret move: for example, when notes restart on each page and a
 * relayout moves the note to another page.
 *
 * @public
 */
export function useNoteScopeState(): ShallowRef<ActiveNoteScope | null> {
  const editorRef = useDocxEditor();
  const select = (_snapshot: EditorSnapshot): ActiveNoteScope | null => {
    const editor = editorRef.value;
    const scope = editor?.getActiveScope();
    if (!editor || scope?.kind !== 'note') return null;
    return { kind: 'note', id: scope.id, displayMark: editor.getNoteDisplayMark(scope.id) };
  };
  return useEditorState(select, activeNoteEqual);
}

/** @public */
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

/** @public */
export function useNotePropertiesState(): ShallowRef<NotePropertiesState | null> {
  const editorRef = useDocxEditor();
  const select = (_snapshot: EditorSnapshot): NotePropertiesState | null =>
    editorRef.value?.getNotePropertiesState() ?? null;
  return useEditorState(select, notePropertiesEqual);
}
