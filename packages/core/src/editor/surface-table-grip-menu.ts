// The menu of one table grip: the host's menu when the host registered a renderer for its
// kind, else the engine's own menu. A grip opens it on a press that is not a drag, and on Enter
// or Space. The grip keeps `aria-haspopup="menu"` and `aria-expanded`, and a second press
// closes the menu. See `table-menu-chrome.ts` for the session that the host receives.

import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { createTableHandleMenu, type HandleMenuRow } from './surface-table-handle-menu.ts';
import type { TableMenuKind, TableMenuRequests, TableMenuSession } from './table-menu-chrome.ts';

export interface TableGripMenu {
  /** Whether a menu opens from a grip of `kind`: the host's, or the engine's own. */
  available(kind: TableMenuKind): boolean;
  /**
   * Open the menu of `grip`. `rows` builds the engine's own menu, for a kind that no host
   * renderer takes; null means the kind has no menu of its own. Answers whether a menu opened.
   */
  open(
    grip: HTMLButtonElement,
    request: {
      readonly kind: TableMenuKind;
      readonly tableId: string;
      readonly trigger: 'pointer' | 'keyboard';
      readonly label: string;
    },
    rows: (() => readonly HandleMenuRow[]) | null
  ): boolean;
  close(restoreFocus: boolean): void;
  isOpen(): boolean;
  /** Whether `node` is the engine's own menu or inside it. */
  owns(node: Node | null): boolean;
  destroy(): void;
}

export function createTableGripMenu(deps: {
  readonly layer: HTMLElement;
  readonly listeners: SurfaceHostListeners;
  readonly requests: TableMenuRequests | undefined;
  explain(reason: string): string;
  /** The menu closed: the grip's pill may hide again. */
  onClose(): void;
  /** Where the focus goes after a row chosen with the pointer: the page. */
  home(): void;
}): TableGripMenu {
  const native = createTableHandleMenu({
    layer: deps.layer,
    listeners: deps.listeners,
    explain: deps.explain,
    onClose: deps.onClose,
    home: deps.home,
  });
  let hosted: { readonly controller: AbortController; readonly grip: HTMLButtonElement } | null =
    null;

  function closeHosted(restoreFocus: boolean): void {
    const open = hosted;
    if (!open) return;
    hosted = null;
    open.grip.setAttribute('aria-expanded', 'false');
    open.controller.abort();
    if (restoreFocus && open.grip.isConnected) open.grip.focus({ preventScroll: true });
    deps.onClose();
  }

  function close(restoreFocus: boolean): void {
    closeHosted(restoreFocus);
    if (native.isOpen()) native.close(restoreFocus);
  }

  return {
    available: (kind) => deps.requests?.takes(kind) === true || kind !== 'table',
    open(grip, request, rows) {
      close(false);
      if (deps.requests?.takes(request.kind)) {
        const controller = new AbortController();
        const rect = grip.getBoundingClientRect();
        const owned = () => hosted?.controller === controller;
        const session: TableMenuSession = {
          kind: request.kind,
          tableId: request.tableId,
          anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
          trigger: request.trigger,
          signal: controller.signal,
          close: (restoreFocus = false) => {
            if (owned()) closeHosted(restoreFocus);
          },
          cancel: () => {
            if (owned()) closeHosted(false);
          },
        };
        hosted = { controller, grip };
        grip.setAttribute('aria-expanded', 'true');
        if (deps.requests.request(session)) return true;
        hosted = null;
        grip.setAttribute('aria-expanded', 'false');
      }
      if (!rows) return false;
      // One table menu at a time, also when a host renders the menus of other grips.
      deps.requests?.cancelOpen();
      native.open(grip, request.label, rows());
      return true;
    },
    close,
    isOpen: () => hosted !== null || native.isOpen(),
    owns: (node) => native.owns(node),
    destroy() {
      closeHosted(false);
      native.destroy();
    },
  };
}
