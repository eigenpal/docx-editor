// The table menus: the menu that the grip of a table row, a column, or the whole table opens.
//
// The ENGINE decides when: a press on a grip that is not a drag, or Enter or Space on a focused
// grip. Before it asks, it selects that row, column, or table, so every row here acts on the
// selection with the same commands, and the same parts, as the table rows of the right-click
// menu. `DocxEditor.TableMenu.InsertRowAbove` IS `DocxEditor.ContextMenu.InsertRowAbove`.
//
// DEFAULT SET + IN-PLACE OVERRIDE, the contract of the toolbar, the menu bar, and the context
// menu: with no children it renders the packaged rows for the grip's kind, a child that names
// a packaged row replaces it where it stands, `hidden` removes it, other children append, and
// `preset={false}` renders the children as written.
//
// `useTableMenu` is the raw layer: it registers with the engine and hands over the open
// session, for a host that builds its own menu from scratch.

import {
  Children,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
} from 'react';
import { useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import type { TableMenuKind, TableMenuSession } from '@docx-editor.dev/core/editor';
import {
  hostDocumentOf,
  hostWindowOf,
  isComposingKeyEvent,
  placeContextMenu,
  revealMenuItem,
  showInTopLayer,
} from '@docx-editor.dev/core/editor';
import type { DocxEditorChildren } from '../../docx-editor-children';
import { useDocxEditor } from '../context';
import { useChromeDir, useTranslation } from '../../i18n';
import type { TranslationKey } from '../../i18n';
import { useChromeScopeClassName } from '../color-mode-context';
import type { ToolbarTranslate } from '../toolbar/toolbar-context';
import { MenuContext, type MenuContextValue } from '../menu/menu-context';
import { focusBy, focusEdge, panelItems } from '../menu/menu-keyboard';
import { MenuGroup, MenuItem, MenuRow, MenuSeparator, MenuSubmenu } from '../menu/parts';
import { mergeArrangement } from '../merge-arrangement';
import { warnUnmatchedHiddenRow } from '../menu/menu-warnings';
import { ContextMenuContext } from './contextmenu-context';
import { rowOfChild } from './DocxEditorContextMenu';
import {
  ContextMenuDeleteTable,
  ContextMenuDeleteTableColumn,
  ContextMenuDeleteTableRow,
  ContextMenuInsertColumnLeft,
  ContextMenuInsertColumnRight,
  ContextMenuInsertRowAbove,
  ContextMenuInsertRowBelow,
  ContextMenuItem,
  ContextMenuMergeCells,
  ContextMenuMoveColumnLeft,
  ContextMenuMoveColumnRight,
  ContextMenuMoveRowDown,
  ContextMenuMoveRowUp,
  ContextMenuRepeatHeaderRow,
  ContextMenuSelectColumn,
  ContextMenuSelectRow,
  ContextMenuSelectTable,
  ContextMenuSplitCell,
} from './parts';

/** CSS pixels between the grip and the menu below it. */
const MENU_GAP_PX = 4;
const ALL_KINDS: readonly TableMenuKind[] = ['row', 'column', 'table'];

/** Options for `useTableMenu`. @public */
export interface UseTableMenuOptions {
  /** The grips this menu serves. Defaults to all three: `row`, `column`, and `table`. */
  readonly kinds?: readonly TableMenuKind[];
  /** `false` registers nothing, so the engine paints its own menu. Default `true`. */
  readonly enabled?: boolean;
}

/** What `useTableMenu` answers. @public */
export interface UseTableMenuResult {
  /** The open menu, or null while it is closed. */
  readonly session: TableMenuSession | null;
  /**
   * Close the menu. `restoreFocus: true` returns the focus to the grip, as Escape should.
   * Without it the focus stays where it is.
   */
  readonly close: (restoreFocus?: boolean) => void;
}

/** @internal The packaged editor registers its menu below a host's own. */
export const TableMenuFallbackContext = createContext(false);

/**
 * Whether a press is on the grip whose menu is open. The element is checked, not the grip's
 * box at open time: the grip can move while the menu stays open, for example after a remote
 * edit above the table.
 */
function onOpenGrip(event: PointerEvent): boolean {
  const target = event.target as { closest?: (selector: string) => unknown } | null;
  return (
    typeof target?.closest === 'function' &&
    target.closest(
      ':is(.docx-table-row-handle, .docx-table-column-handle, .docx-table-select-handle)[aria-expanded="true"]'
    ) !== null
  );
}

/**
 * Take the table menus from the engine: the menu that a row, column, or table grip opens.
 *
 * While a component holds this hook, a press on a grip of one of `kinds` selects that row,
 * column, or table and sets `session`, instead of opening the engine's own menu. Run the
 * selection commands, such as `{ type: 'insertRow', where: 'above' }`, to act on it. Render
 * your menu below `session.anchor` and call `close` when it is done.
 *
 * @example
 * ```tsx
 * function RowMenu() {
 *   const { session, close } = useTableMenu({ kinds: ['row'] });
 *   const insert = useEditorCommand({ type: 'insertRow', where: 'below' });
 *   if (!session) return null;
 *   return (
 *     <div role="menu" style={{ position: 'fixed', left: session.anchor.left, top: session.anchor.bottom }}>
 *       <button role="menuitem" onClick={() => { insert.execute(); close(); }}>Add row</button>
 *     </div>
 *   );
 * }
 * ```
 * @public
 */
export function useTableMenu(options: UseTableMenuOptions = {}): UseTableMenuResult {
  const editor = useDocxEditor();
  const fallback = useContext(TableMenuFallbackContext);
  const [session, setSession] = useState<TableMenuSession | null>(null);
  const enabled = options.enabled !== false;
  const kindsKey = (options.kinds ?? ALL_KINDS).join(' ');
  useEffect(() => {
    if (!editor || !enabled) return undefined;
    let mounted = true;
    const kinds = kindsKey.split(' ') as TableMenuKind[];
    const dispose = editor.setTableMenuChrome(
      {
        kinds,
        onRequest(next) {
          setSession(next);
          next.signal.addEventListener(
            'abort',
            () => {
              if (mounted) setSession((previous) => (previous === next ? null : previous));
            },
            { once: true }
          );
        },
      },
      { fallback }
    );
    return () => {
      mounted = false;
      dispose();
      setSession((previous) => {
        previous?.cancel();
        return null;
      });
    };
  }, [editor, enabled, kindsKey, fallback]);
  const close = useCallback(
    (restoreFocus?: boolean) => session?.close(restoreFocus === true),
    [session]
  );
  return { session, close };
}

const TableMenuSessionContext = createContext<TableMenuSession | null>(null);

/**
 * The open table menu, inside `DocxEditor.TableMenu`: which grip opened it, the table, and
 * where it is. Null outside an open menu. A row can read `kind` to show only on some grips.
 *
 * @public
 */
export function useTableMenuSession(): TableMenuSession | null {
  return useContext(TableMenuSessionContext);
}

/** Props for `DocxEditor.TableMenu`. @public */
export interface DocxEditorTableMenuProps {
  /** The grips this menu serves. Defaults to all three: `row`, `column`, and `table`. */
  kinds?: readonly TableMenuKind[];
  /** Appended after the base `docx-table-menu` class. */
  className?: string;
  /** i18n resolver for row labels; without it the locale catalogue resolves them. */
  t?: ToolbarTranslate;
  /**
   * `false` renders children verbatim with no default set. Default `true`: a child naming a
   * packaged row overrides it in place, others append.
   */
  preset?: boolean;
  /** Notified whenever the menu opens or closes. */
  onOpenChange?: (open: boolean) => void;
  children?: DocxEditorChildren;
}

type DefaultEntry =
  | { readonly kind: 'row'; readonly id: string; readonly render: () => ReactElement }
  | { readonly kind: 'separator'; readonly id: string };

const row = (part: { (props: object): ReactElement | null; docxRow: string }): DefaultEntry => {
  const Part = part;
  return { kind: 'row', id: part.docxRow, render: () => <Part /> };
};

/** The packaged rows of each table menu, in order. @internal */
export const TABLE_MENU_DEFAULT_SETS: Readonly<Record<TableMenuKind, readonly DefaultEntry[]>> = {
  row: [
    row(ContextMenuInsertRowAbove),
    row(ContextMenuInsertRowBelow),
    { kind: 'separator', id: 'sep.move' },
    row(ContextMenuMoveRowUp),
    row(ContextMenuMoveRowDown),
    { kind: 'separator', id: 'sep.select' },
    row(ContextMenuSelectRow),
    { kind: 'separator', id: 'sep.delete' },
    row(ContextMenuDeleteTableRow),
  ],
  column: [
    row(ContextMenuInsertColumnLeft),
    row(ContextMenuInsertColumnRight),
    { kind: 'separator', id: 'sep.move' },
    row(ContextMenuMoveColumnLeft),
    row(ContextMenuMoveColumnRight),
    { kind: 'separator', id: 'sep.select' },
    row(ContextMenuSelectColumn),
    { kind: 'separator', id: 'sep.delete' },
    row(ContextMenuDeleteTableColumn),
  ],
  table: [
    row(ContextMenuSelectTable),
    { kind: 'separator', id: 'sep.delete' },
    row(ContextMenuDeleteTable),
  ],
};

/** Every packaged row of the table menus. */
const PACKAGED_ROWS: ReadonlySet<string> = new Set(
  ALL_KINDS.flatMap((kind) => TABLE_MENU_DEFAULT_SETS[kind].map((entry) => entry.id))
);

const LABEL_KEYS: Readonly<Record<TableMenuKind, TranslationKey>> = {
  row: 'table.rowOptions' as TranslationKey,
  column: 'table.columnOptions' as TranslationKey,
  table: 'table.tableOptions' as TranslationKey,
};

/**
 * The menu that a table grip opens: insert, move, select, and delete for a row or a column,
 * and select and delete for the table.
 *
 * The packaged editor mounts it through `popups.tableMenu`. Compose it yourself to change its
 * rows; without any, the engine paints a small menu of its own for rows and columns.
 *
 * @public
 */
export function DocxEditorTableMenu({
  kinds,
  className,
  t,
  preset = true,
  onOpenChange,
  children,
}: DocxEditorTableMenuProps) {
  const scopeClassName = useChromeScopeClassName();
  const chromeDir = useChromeDir();
  const editor = useDocxEditor();
  const { t: catalogT } = useTranslation();
  const { session, close: closeSession } = useTableMenu(kinds ? { kinds } : {});
  const panelRef = useRef<HTMLDivElement | null>(null);
  // The placement belongs to one session, so a new session starts hidden until it is placed.
  // A passive reset effect would run after the layout effect below and hide a placed menu.
  const [placed, setPlaced] = useState<{
    readonly session: TableMenuSession;
    readonly value: ReturnType<typeof placeContextMenu>;
  } | null>(null);
  const placement = placed && placed.session === session ? placed.value : null;

  // A chosen row: the user is finished, so the focus goes back to the document. Escape goes
  // back to the grip instead, which is where the menu came from.
  const close = useCallback(
    (restoreFocus = false) => {
      closeSession(false);
      if (restoreFocus) editor?.focus();
    },
    [closeSession, editor]
  );

  // Close on everything that means "the user moved on": a press outside, Escape, Tab, a
  // scroll, and the window losing focus.
  useEffect(() => {
    if (!session) return undefined;
    const panel = panelRef.current;
    const onPointerDown = (event: PointerEvent) => {
      // A primary press on the open grip is left to the grip: its click closes the menu.
      // Cancelling here first would let that click open the menu again.
      if (event.button === 0 && onOpenGrip(event)) return;
      if (!panelRef.current?.contains(event.target as Node | null)) session.cancel();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isComposingKeyEvent(event)) {
        event.preventDefault();
        session.close(true);
      } else if (event.key === 'Tab') {
        session.cancel();
      }
    };
    const onScroll = (event: Event) => {
      if (event.type === 'scroll' && panelRef.current?.contains(event.target as Node | null)) {
        return;
      }
      session.cancel();
    };
    const doc = hostDocumentOf(panel);
    const win = hostWindowOf(panel);
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
    win.addEventListener('blur', onScroll);
    win.addEventListener('resize', onScroll);
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('scroll', onScroll, true);
      win.removeEventListener('blur', onScroll);
      win.removeEventListener('resize', onScroll);
    };
  }, [session]);

  // Below the grip, inside the window.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!session || !panel) return;
    showInTopLayer(panel);
    const { width, height } = panel.getBoundingClientRect();
    const view = hostWindowOf(panel);
    const rtl = view.getComputedStyle(panel).direction === 'rtl';
    const x = rtl ? session.anchor.right : session.anchor.left;
    setPlaced({
      session,
      value: placeContextMenu(
        { x, y: session.anchor.bottom + MENU_GAP_PX },
        { width, height },
        { width: view.innerWidth, height: view.innerHeight },
        rtl
      ),
    });
  }, [session]);

  // The first available row takes the focus once the panel is placed and seen.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!placement || !panel) return;
    const items = panelItems(panel);
    const first = items.find((item) => item.getAttribute('aria-disabled') !== 'true');
    (first ?? items[0] ?? panel).focus({ preventScroll: true });
  }, [placement]);

  const openChangeRef = useRef(onOpenChange);
  openChangeRef.current = onOpenChange;
  const wasOpen = useRef(false);
  useEffect(() => {
    const open = session !== null;
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    openChangeRef.current?.(open);
  }, [session]);

  const menuContext = useMemo<MenuContextValue>(
    () => ({
      t,
      openMenu: null,
      setOpenMenu: () => close(true),
      activeMenu: null,
      onOpen: undefined,
      onSave: undefined,
      onPageSetup: undefined,
      onParagraphDialog: undefined,
      onReportIssue: undefined,
      reportIssue: undefined,
    }),
    [t, close]
  );
  const contextMenuContext = useMemo(
    () => ({
      close,
      anchor: session
        ? { x: session.anchor.left, y: session.anchor.bottom, trigger: session.trigger }
        : null,
      tocId: null,
      target: null,
      clipboardRefusal: null,
      reportClipboardRefusal: () => {},
    }),
    [close, session]
  );

  if (!session) return null;
  const style: CSSProperties = {
    position: 'fixed',
    left: placement?.left ?? session.anchor.left,
    top: placement?.top ?? session.anchor.bottom + MENU_GAP_PX,
    ...(placement ? { maxWidth: placement.maxWidth, maxHeight: placement.maxHeight } : {}),
    visibility: placement ? 'visible' : 'hidden',
  };
  const labelKey = LABEL_KEYS[session.kind];
  // A packaged row of another grip's menu, such as `DeleteTableRow` in a column menu, stays out.
  const own = TABLE_MENU_DEFAULT_SETS[session.kind];
  const rows = Children.toArray(children).filter((child) => {
    const id = rowOfChild(child);
    return !id || own.some((entry) => entry.id === id) || !PACKAGED_ROWS.has(id);
  });
  return (
    <MenuContext.Provider value={menuContext}>
      <ContextMenuContext.Provider value={contextMenuContext}>
        <TableMenuSessionContext.Provider value={session}>
          <div
            ref={panelRef}
            role="menu"
            aria-label={t?.(labelKey) ?? catalogT(labelKey)}
            tabIndex={-1}
            data-kind={session.kind}
            className={`${scopeClassName}docx-toolbar__menu docx-contextmenu docx-table-menu${className ? ` ${className}` : ''}`}
            dir={chromeDir}
            style={style}
            // A press in the menu keeps the caret and the cell selection where they are.
            onMouseDown={(event) => {
              const tag = (event.target as HTMLElement).tagName;
              if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') event.preventDefault();
            }}
            onKeyDown={(event) => {
              const panel = panelRef.current;
              if (!panel) return;
              // A held Enter or Space that opened the menu repeats here: it must not run a row.
              if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                return;
              }
              const items = panelItems(panel);
              const doc = hostDocumentOf(panel);
              if (event.key === 'ArrowDown') focusBy(items, doc.activeElement, 1);
              else if (event.key === 'ArrowUp') focusBy(items, doc.activeElement, -1);
              else if (event.key === 'Home') focusEdge(items, 'first');
              else if (event.key === 'End') focusEdge(items, 'last');
              else return;
              event.preventDefault();
              revealMenuItem(panel, doc.activeElement);
            }}
          >
            {mergeArrangement({
              entries: own,
              children: rows,
              preset,
              keyOfEntry: (entry) => entry.id,
              keyOfChild: rowOfChild,
              renderEntry: (entry) =>
                entry.kind === 'separator' ? <MenuSeparator /> : entry.render(),
              onUnmatched: (id, element) => {
                if ((element.props as { hidden?: unknown }).hidden) warnUnmatchedHiddenRow(id);
              },
            })}
          </div>
        </TableMenuSessionContext.Provider>
      </ContextMenuContext.Provider>
    </MenuContext.Provider>
  );
}

/**
 * `DocxEditor.TableMenu` with its rows attached as statics. The table rows are the same parts
 * as the right-click menu's.
 *
 * @public
 */
export interface DocxEditorTableMenuNamespace {
  (props: DocxEditorTableMenuProps): ReactElement | null;
  readonly InsertRowAbove: typeof ContextMenuInsertRowAbove;
  readonly InsertRowBelow: typeof ContextMenuInsertRowBelow;
  readonly MoveRowUp: typeof ContextMenuMoveRowUp;
  readonly MoveRowDown: typeof ContextMenuMoveRowDown;
  readonly SelectRow: typeof ContextMenuSelectRow;
  readonly DeleteTableRow: typeof ContextMenuDeleteTableRow;
  readonly RepeatHeaderRow: typeof ContextMenuRepeatHeaderRow;
  readonly InsertColumnLeft: typeof ContextMenuInsertColumnLeft;
  readonly InsertColumnRight: typeof ContextMenuInsertColumnRight;
  readonly MoveColumnLeft: typeof ContextMenuMoveColumnLeft;
  readonly MoveColumnRight: typeof ContextMenuMoveColumnRight;
  readonly SelectColumn: typeof ContextMenuSelectColumn;
  readonly DeleteTableColumn: typeof ContextMenuDeleteTableColumn;
  readonly SelectTable: typeof ContextMenuSelectTable;
  readonly DeleteTable: typeof ContextMenuDeleteTable;
  readonly MergeCells: typeof ContextMenuMergeCells;
  readonly SplitCell: typeof ContextMenuSplitCell;
  /** A host-owned row: the host's own label, icon, and action. */
  readonly Item: typeof ContextMenuItem;
  /** Any chrome slot as a live row (`<TableMenu.Slot slotId="table.headerRow" />`). */
  readonly Slot: typeof MenuItem;
  /** Bare row presentation, for a host building something the parts do not cover. */
  readonly Row: typeof MenuRow;
  readonly Group: typeof MenuGroup;
  readonly Separator: typeof MenuSeparator;
  readonly Submenu: typeof MenuSubmenu;
}

export const TableMenu: DocxEditorTableMenuNamespace = Object.assign(DocxEditorTableMenu, {
  InsertRowAbove: ContextMenuInsertRowAbove,
  InsertRowBelow: ContextMenuInsertRowBelow,
  MoveRowUp: ContextMenuMoveRowUp,
  MoveRowDown: ContextMenuMoveRowDown,
  SelectRow: ContextMenuSelectRow,
  DeleteTableRow: ContextMenuDeleteTableRow,
  RepeatHeaderRow: ContextMenuRepeatHeaderRow,
  InsertColumnLeft: ContextMenuInsertColumnLeft,
  InsertColumnRight: ContextMenuInsertColumnRight,
  MoveColumnLeft: ContextMenuMoveColumnLeft,
  MoveColumnRight: ContextMenuMoveColumnRight,
  SelectColumn: ContextMenuSelectColumn,
  DeleteTableColumn: ContextMenuDeleteTableColumn,
  SelectTable: ContextMenuSelectTable,
  DeleteTable: ContextMenuDeleteTable,
  MergeCells: ContextMenuMergeCells,
  SplitCell: ContextMenuSplitCell,
  Item: ContextMenuItem,
  Slot: MenuItem,
  Row: MenuRow,
  Group: MenuGroup,
  Separator: MenuSeparator,
  Submenu: MenuSubmenu,
});
