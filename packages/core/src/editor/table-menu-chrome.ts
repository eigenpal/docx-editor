// Host chrome for the table menus: the menu that the grip of a row, a column, or a whole table
// opens. A row is a `w:tr` (`CT_Row`, ECMA-376 Part 1, 17.4.78), a column is a `w:gridCol`
// (`CT_TblGridCol`, 17.4.16), and a table is a `w:tbl` (`CT_Tbl`, 17.4.37).
//
// The engine decides WHEN a menu opens: a press on a grip that is not a drag, or Enter or Space
// on a focused grip. Before it asks, it selects the row, the column, or the table, so the menu
// rows act on the selection with the same commands as the right-click menu. The host decides
// WHAT the menu looks like: an adapter registers here and renders its own parts. With no
// registration the engine paints a small menu of its own for rows and columns.

import { createSessionChrome } from './session-chrome.ts';
import type { PopupChromeRegistrationOptions } from './popup-sessions.ts';

/** Which grip opened a table menu. @public */
export type TableMenuKind = 'row' | 'column' | 'table';

/**
 * The grip that opened a table menu, in client coordinates of the editor's window (CSS
 * pixels). A menu opens below it.
 *
 * @public
 */
export interface TableMenuAnchor {
  /** The grip's left edge. */
  readonly left: number;
  /** The grip's top edge. */
  readonly top: number;
  /** The grip's right edge. */
  readonly right: number;
  /** The grip's bottom edge: a menu opens below it. */
  readonly bottom: number;
}

/**
 * One open table menu.
 *
 * The engine selected the row, the column, or the table before it sent the session, so
 * selection commands such as `{ type: 'insertRow', where: 'above' }` act on it. The session
 * aborts when the menu must close: the grip is pressed again, a drag starts, the row or column
 * is removed, the editor enters viewing mode, or the document closes.
 *
 * @public
 */
export interface TableMenuSession {
  /** The grip that opened the menu: `row`, `column`, or `table`. */
  readonly kind: TableMenuKind;
  /** The node id of the table. For a row or column, the table that holds it. */
  readonly tableId: string;
  /** Where the grip is: the menu opens below it. */
  readonly anchor: TableMenuAnchor;
  /** `pointer` for a press, `keyboard` for Enter or Space on a focused grip. */
  readonly trigger: 'pointer' | 'keyboard';
  /** Aborts when the menu must close. */
  readonly signal: AbortSignal;
  /**
   * Close the menu. `restoreFocus: true` returns the focus to the grip that opened the menu,
   * as the menu pattern asks after Escape. Without it the focus stays where it is.
   */
  close(restoreFocus?: boolean): void;
  /** Close the menu without moving the focus. The same as `close(false)`. */
  cancel(): void;
}

/** A renderer for the table menus. @public */
export interface TableMenuChromeHandlers {
  /** Show the menu for `session`. The engine has selected its row, column, or table. */
  readonly onRequest?: (session: TableMenuSession) => void;
  /** The menu kinds this renderer takes. Defaults to all three. */
  readonly kinds?: readonly TableMenuKind[];
}

const ALL_KINDS: readonly TableMenuKind[] = ['row', 'column', 'table'];

/** What the grips ask of the table menu chrome. */
export interface TableMenuRequests {
  /** Whether a renderer takes `kind`. */
  takes(kind: TableMenuKind): boolean;
  /** Send `session` to the renderer that takes its kind; false when none does. */
  request(session: TableMenuSession): boolean;
  /** Close the host menu that is open, before the engine paints a menu of its own. */
  cancelOpen(): void;
}

/** The table menu registrations of one editor. They outlive a document reload. */
export function createTableMenuChrome() {
  const sessions = createSessionChrome<TableMenuSession>(ALL_KINDS);
  const kinds: (readonly TableMenuKind[])[] = [];
  let open: TableMenuSession | null = null;
  const requests: TableMenuRequests = {
    cancelOpen: () => {
      if (open && !open.signal.aborted) open.cancel();
      open = null;
    },
    takes: (kind) => kinds.some((entry) => entry.includes(kind)),
    // One table menu at a time: a press on another grip closes the menu that is open, also
    // for a host that does not close it when the next one opens.
    request: (session) => {
      requests.cancelOpen();
      if (!sessions.request(session)) return false;
      open = session;
      return true;
    },
  };
  return {
    requests,
    setTableMenuChrome(
      handlers: TableMenuChromeHandlers,
      options?: PopupChromeRegistrationOptions
    ): () => void {
      const taken = handlers.onRequest ? (handlers.kinds ?? ALL_KINDS) : [];
      kinds.push(taken);
      const dispose = sessions.register(handlers, options);
      return () => {
        const at = kinds.indexOf(taken);
        if (at >= 0) kinds.splice(at, 1);
        dispose();
      };
    },
  };
}
