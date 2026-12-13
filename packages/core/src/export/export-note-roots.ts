import { collectNoteReferences, resolveNotesPart } from '../store/package/note-references.ts';
import { noteIdOf, noteTypeOf, type NoteKind } from '../store/package/note-nodes.ts';
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import type { HeadlessDocumentView } from '../store/headless-document-view.ts';

export function referencedNoteRoots(
  view: HeadlessDocumentView,
  kind: NoteKind
): readonly OoxmlElement[] {
  const part = resolveNotesPart(view.currentPackage(), kind);
  if (!part) return [];
  const referenced = new Set(
    collectNoteReferences(view.part())
      .filter((hit) => hit.noteKind === kind)
      .map((hit) => hit.noteId)
  );
  const roots: OoxmlElement[] = [];
  for (const child of part.root.children) {
    if (child.kind === 'textValue') continue;
    const type = noteTypeOf(child);
    const id = noteIdOf(child);
    if (
      type === 'separator' ||
      type === 'continuationSeparator' ||
      (id !== null && referenced.has(id))
    ) {
      roots.push(child as OoxmlElement);
    }
  }
  return roots;
}
