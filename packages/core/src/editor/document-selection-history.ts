import type { CellSelection } from '../layout/semantic-cell-selection.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import { findNode, paraIdOf } from '../store/index.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';
import { undoHistoryPosition } from '../store/store/undo-history-position.ts';

interface SavedPosition {
  readonly nodeId: string;
  readonly stableId: string | null;
  readonly offset: number;
}
interface SavedSelection {
  readonly partName: string;
  readonly root: WeakRefOf<OoxmlPart['root']>;
  readonly anchor: SavedPosition;
  readonly head: SavedPosition;
  /** The selected picture or chart, so a step back selects it again rather than a caret. */
  readonly drawing: string | null;
  /**
   * The selected cell rectangle, so a step back selects the same cells rather than the text
   * range that stands in for them. Undo of a cell clear selects the cleared cells again.
   */
  readonly cells: CellSelection | null;
  readonly outsidePromptId: string | undefined;
  /**
   * The selection stands for the edited content, not for the author's caret: a table edit
   * made with the caret elsewhere. A shared undo then restores it, not the room's caret.
   */
  readonly standsForEdit: boolean;
}
interface Entry {
  readonly before: SavedSelection;
  readonly after: SavedSelection;
  readonly answeredFieldUpdate: boolean;
}

/** Local selection metadata for the document's existing undo items. */
export class DocumentSelectionHistory {
  // The notice belongs to this editor. Relate the first document update to
  // its undo item. Keep updateFields (CT_OnOff, ECMA-376 Part 1, 17.15.1.90)
  // and dirty on fldChar and fldSimple (CT_FldChar and CT_SimpleField,
  // Part 1, 17.16.18 and 17.16.19) unchanged.
  readonly fieldUpdateNotice = { handled: false };
  private readonly entries = new WeakMap<object, Entry>();
  private readonly position;
  /** The entry the last edit closed, until the end of the turn. */
  private lastClosed: { readonly key: object; readonly revision: number } | null = null;
  constructor(
    owner: object | undefined,
    private readonly selection: () => SemanticSelection,
    private readonly part: () => OoxmlPart,
    private readonly revision: () => number,
    private readonly drawing: () => string | null = () => null,
    private readonly outsidePrompt: () => string | undefined = () => undefined,
    private readonly cells: () => CellSelection | null = () => null,
    private readonly standsForEdit: () => boolean = () => false
  ) {
    this.position = owner ? undoHistoryPosition(owner) : undefined;
  }

  private save(): SavedSelection {
    const part = this.part();
    const position = (value: SemanticSelection['head']): SavedPosition => {
      const node = findNode(part, value.paragraphId);
      return {
        nodeId: value.paragraphId,
        stableId: node && node.kind !== 'textValue' ? paraIdOf(node) : null,
        offset: value.offset,
      };
    };
    const selection = this.selection();
    return {
      partName: part.name,
      root: weakRefOf(part.root),
      anchor: position(selection.anchor),
      head: position(selection.head),
      drawing: this.drawing(),
      cells: this.cells(),
      outsidePromptId: this.outsidePrompt(),
      standsForEdit: this.standsForEdit(),
    };
  }

  /** A grouped edit retains its first selection and updates its final selection. */
  begin(): () => void {
    if (!this.position) return () => {};
    const revision = this.revision();
    const before = this.save();
    const handled = this.fieldUpdateNotice.handled;
    const previous = this.position.current();
    return () => {
      const position = this.position!;
      const key = position.current();
      if (!key || revision === this.revision()) return;
      // A frame that extended a history group replaced the top entry: the group keeps the
      // selection its first frame started from.
      const replaced = previous !== null && previous !== key && position.merged?.(previous);
      const earlier = this.entries.get(key) ?? (replaced ? this.entries.get(previous) : undefined);
      this.entries.set(key, {
        before: earlier?.before ?? before,
        after: this.save(),
        answeredFieldUpdate:
          !!earlier?.answeredFieldUpdate || (!handled && this.fieldUpdateNotice.handled),
      });
      this.lastClosed = { key, revision: this.revision() };
      queueMicrotask(() => {
        this.lastClosed = null;
      });
    };
  }

  /**
   * A drawing that the editor selects in the same turn as the edit that just closed, such as
   * a new or moved chart, joins that edit's final selection, so a redo selects it again.
   */
  noteSelectionAfterEdit(): void {
    const closed = this.lastClosed;
    if (!closed || this.position?.current() !== closed.key) return;
    if (this.revision() !== closed.revision) return;
    const entry = this.entries.get(closed.key);
    if (entry) this.entries.set(closed.key, { ...entry, after: this.save() });
  }

  step(direction: 'undo' | 'redo', run: () => boolean) {
    const undoKey = this.position?.current();
    const changed = run();
    const key = direction === 'undo' ? undoKey : this.position?.current();
    const entry = key ? this.entries.get(key) : undefined;
    if (changed && entry?.answeredFieldUpdate)
      this.fieldUpdateNotice.handled = direction === 'redo';
    const saved = direction === 'undo' ? entry?.before : entry?.after;
    return {
      changed,
      selection: saved ? this.resolve(saved) : null,
      drawing: saved?.drawing ?? null,
      cells: saved?.cells ?? null,
      outsidePromptId: saved?.outsidePromptId,
      standsForEdit: saved?.standsForEdit ?? false,
    };
  }

  private resolve(saved: SavedSelection): SemanticSelection | null {
    const part = this.part();
    if (part.name !== saved.partName) return null;
    // Local undo can restore the identical immutable tree. Its w:p nodes
    // (CT_P, ECMA-376 Part 1 §17.3.1.22) still have the saved ids. A merged
    // edit or a shared undo can supply a different tree. Resolve its stable ids below.
    if (saved.root.deref() === part.root) {
      const original = ({ nodeId, offset }: SavedPosition) => ({ paragraphId: nodeId, offset });
      return { anchor: original(saved.anchor), head: original(saved.head) };
    }
    const ids = new Map<string, string>();
    const pending = [part.root];
    while (pending.length) {
      const node = pending.pop()!;
      for (const child of node.children) {
        if (child.kind !== 'textValue') pending.push(child);
      }
      if (node.kind !== 'paragraph') continue;
      const stableId = paraIdOf(node);
      if (stableId) ids.set(stableId, node.id);
    }
    const position = (value: SavedPosition) => {
      const paragraphId = value.stableId ? ids.get(value.stableId) : value.nodeId;
      return paragraphId ? { paragraphId, offset: value.offset } : null;
    };
    const anchor = position(saved.anchor);
    const head = position(saved.head);
    return anchor && head ? { anchor, head } : null;
  }
}
