/** An editor-local view action must stay between the same document undo entries. */
export interface UndoHistoryPosition {
  current(): object | null;
  /** Map a local site to the identity the shared history restores. */
  revisionIdentity?(nodeId: string): string;
  /**
   * Whether a grouped frame merged `entry`, a former top entry, into a new top entry. Omitted
   * when a merge keeps the entry's identity.
   */
  merged?(entry: object): boolean;
  /**
   * The entry the last undo or redo moved, or null when it moved none. Reading it clears it.
   * Omitted when a step always moves the top entry.
   */
  takeStepped?(): object | null;
  /** End capture and discard the abandoned redo branch without changing document content. */
  split(): void;
}
const positions = new WeakMap<object, UndoHistoryPosition>();

/** Register a document history authority for editor-local undo actions. @internal */
export function registerUndoHistoryPosition(owner: object, position: UndoHistoryPosition): void {
  positions.set(owner, position);
}

export function undoHistoryPosition(owner: object): UndoHistoryPosition | undefined {
  return positions.get(owner);
}

export function shareUndoHistoryPosition<T extends object>(owner: T, authority: object): T {
  const position = positions.get(authority);
  if (position) positions.set(owner, position);
  return owner;
}
