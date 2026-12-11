// The engine's own menu of a table row or column grip, for a host that registered no table
// menu renderer (`setTableMenuChrome`). It lists insert, move, select, and delete for the row
// (`w:tr`, `CT_Row`, ECMA-376 Part 1, 17.4.78) or the column (`w:gridCol`, `CT_TblGridCol`,
// 17.4.16). Delete is an explicit row here, never a one-press button on the grip.
//
// The menu follows the menu pattern: the opening button has `aria-haspopup="menu"` and
// `aria-expanded`; Up, Down, Home, and End move the focus; Enter and Space run the focused
// row; Escape and Tab close the menu and return the focus to the button. A press outside the
// menu closes it. A row that the engine would refuse shows as unavailable, with the reason.

import type { SurfaceHostListeners } from './surface-host-listeners.ts';
import { markTableChromeControl } from './surface-table-chrome-refusal.ts';
import type { TableCommandPlan } from './table-command-plan.ts';
import { tableChromeIconPaths } from './table-chrome.ts';
import type { GENERATED_ICON_PATHS } from './generated-icon-paths.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** CSS pixels between the button and the menu. */
const MENU_GAP_PX = 4;

/** One row of the engine's own grip menu. Its id is the id of the same row in the adapters. */
export interface HandleMenuRow {
  readonly id: string;
  readonly label: string;
  readonly icon: keyof typeof GENERATED_ICON_PATHS;
  readonly destructive?: boolean;
  /** Starts a separated group. */
  readonly separatorBefore?: boolean;
  /** The plan the row would apply, read when the menu opens; null for a row that plans none. */
  plan(): TableCommandPlan | null;
  /** Run the row. */
  run(): void;
}

export interface TableHandleMenu {
  /** Open the menu under `button` with `items`, and focus its first available row. */
  open(button: HTMLButtonElement, label: string, items: readonly HandleMenuRow[]): void;
  close(restoreFocus: boolean): void;
  isOpen(): boolean;
  /** Whether `node` is the menu or inside it. */
  owns(node: Node | null): boolean;
  destroy(): void;
}

export function icon(document: Document, name: keyof typeof GENERATED_ICON_PATHS): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 -960 960 960');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const data of tableChromeIconPaths(name)) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', data);
    svg.append(path);
  }
  return svg;
}

export function createTableHandleMenu(deps: {
  readonly layer: HTMLElement;
  readonly listeners: SurfaceHostListeners;
  /** An engine refusal reason in the reader's language. */
  explain(reason: string): string;
  /** The menu closed: the handle may hide again. */
  onClose(): void;
  /** Where the focus goes after a row chosen with the pointer: the page, so typing goes on. */
  home(): void;
}): TableHandleMenu {
  const doc = deps.layer.ownerDocument;
  const menu = doc.createElement('div');
  menu.className = 'docx-table-handle-menu';
  menu.setAttribute('role', 'menu');
  menu.style.position = 'absolute';
  let opener: HTMLButtonElement | null = null;
  let unlisten: (() => void) | null = null;

  const rows = () => [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];

  function focusAt(index: number): void {
    const all = rows();
    if (all.length === 0) return;
    all[(index + all.length) % all.length]!.focus({ preventScroll: true });
  }

  menu.addEventListener('keydown', (event) => {
    // A held Enter or Space that opened the menu repeats here: it must not run a row.
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      return;
    }
    const all = rows();
    // Read at use time: the editor can move to another window after the menu was made.
    const at = all.indexOf(menu.ownerDocument.activeElement as HTMLButtonElement);
    const keys: Record<string, () => void> = {
      ArrowDown: () => focusAt(at + 1),
      ArrowUp: () => focusAt(at < 0 ? -1 : at - 1),
      Home: () => focusAt(0),
      End: () => focusAt(-1),
      Escape: () => close(true),
      Tab: () => close(true),
    };
    const run = keys[event.key];
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    run();
  });
  // A press in the menu keeps the focus and the caret where they are.
  for (const type of ['pointerdown', 'mousedown'] as const) {
    menu.addEventListener(type, (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
  }

  function onOutsidePress(event: Event): void {
    const target = event.target as Node | null;
    if (menu.contains(target) || opener?.contains(target)) return;
    close(false);
  }

  function close(restoreFocus: boolean): void {
    if (!menu.isConnected && !opener) return;
    menu.remove();
    menu.replaceChildren();
    unlisten?.();
    unlisten = null;
    const button = opener;
    opener = null;
    if (button) {
      button.setAttribute('aria-expanded', 'false');
      if (restoreFocus && button.isConnected) button.focus({ preventScroll: true });
    }
    deps.onClose();
  }

  function row(item: HandleMenuRow): HTMLButtonElement {
    const doc = menu.ownerDocument;
    const button = doc.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.tabIndex = -1;
    button.className = 'docx-table-handle-menu__item';
    button.dataset.action = item.id;
    if (item.destructive) button.dataset.destructive = 'true';
    button.setAttribute('aria-label', item.label);
    const text = doc.createElement('span');
    text.textContent = item.label;
    button.append(icon(doc, item.icon), text);
    markTableChromeControl(button, item.plan(), deps.explain);
    // The reason is in the title; the visible label stays the label.
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      // A keyboard choice (`detail` 0) returns the focus to the button that opened the menu,
      // as the menu pattern asks. A pointer choice returns it to the page.
      const fromKeyboard = event.detail === 0;
      close(fromKeyboard);
      item.run();
      if (!fromKeyboard) deps.home();
    });
    return button;
  }

  return {
    open(button, label, items) {
      close(false);
      opener = button;
      menu.setAttribute('aria-label', label);
      for (const item of items) {
        if (item.separatorBefore) {
          const separator = menu.ownerDocument.createElement('div');
          separator.setAttribute('role', 'separator');
          separator.className = 'docx-table-handle-menu__separator';
          menu.append(separator);
        }
        menu.append(row(item));
      }
      // Below the button, in the layer's coordinates; the layer is the button's sheet.
      const layerRect = deps.layer.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      menu.style.left = `${rect.left - layerRect.left}px`;
      menu.style.top = `${rect.bottom - layerRect.top + MENU_GAP_PX}px`;
      deps.layer.append(menu);
      button.setAttribute('aria-expanded', 'true');
      // In the capture phase: the other table handles stop their own presses from bubbling, and
      // a press on one of them must still close this menu.
      unlisten = deps.listeners.onDocument('pointerdown', onOutsidePress, true);
      const first = rows().findIndex((entry) => entry.getAttribute('aria-disabled') !== 'true');
      focusAt(Math.max(0, first));
    },
    close,
    isOpen: () => opener !== null,
    owns: (node) => node !== null && menu.contains(node),
    destroy() {
      close(false);
    },
  };
}
