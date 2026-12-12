// The table menus: the menu that the grip of a table row, a column, or the whole table opens.
// The Vue twin of packages/react/src/editor/contextmenu/table-menu.tsx.
//
// The ENGINE decides when: a press on a grip that is not a drag, or Enter or Space on a focused
// grip. Before it asks, it selects that row, column, or table, so every row here acts on the
// selection with the same commands, and the same parts, as the table rows of the right-click
// menu. DEFAULT SET + IN-PLACE OVERRIDE, as the context menu: a child that names a packaged row
// replaces it where it stands, `hidden` removes it, other children append, and
// `:preset="false"` renders the children as written.

import {
  computed,
  defineComponent,
  h,
  inject,
  nextTick,
  onScopeDispose,
  provide,
  ref,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type CSSProperties,
  type InjectionKey,
  type MaybeRefOrGetter,
  type PropType,
  type ShallowRef,
  type VNode,
} from 'vue';
import type { TableMenuKind, TableMenuSession } from '@docx-editor.dev/core/editor';
import {
  hostDocumentOf,
  hostWindowOf,
  isComposingKeyEvent,
  isHTMLElementNode,
  placeContextMenu,
  revealMenuItem,
  showInTopLayer,
} from '@docx-editor.dev/core/editor';
import type { DocxEditorChildren } from '../../docx-editor-children';
import { flattenChildren } from '../../lib/flattenChildren';
import { useDocxEditor } from '../context';
import { useChromeDir, useTranslation, type TranslationKey } from '../../i18n';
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
  readonly session: ShallowRef<TableMenuSession | null>;
  /**
   * Close the menu. `restoreFocus: true` returns the focus to the grip, as Escape should.
   * Without it the focus stays where it is.
   */
  readonly close: (restoreFocus?: boolean) => void;
}

/** @internal The packaged editor registers its menu below a host's own. */
export const TableMenuFallbackKey: InjectionKey<boolean> = Symbol('docx.tableMenuFallback');

/** @internal Marks the packaged table menu inside it as the fallback registration. */
export const TableMenuFallbackProvider = defineComponent({
  name: 'DocxTableMenuFallback',
  setup(_props, { slots }) {
    provide(TableMenuFallbackKey, true);
    return () => slots.default?.();
  },
});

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
 * While a component holds this composable, a press on a grip of one of `kinds` selects that
 * row, column, or table and sets `session`, instead of opening the engine's own menu. Run the
 * selection commands, such as `{ type: 'insertRow', where: 'above' }`, to act on it. Render
 * your menu below `session.anchor` and call `close` when it is done. Pass the options as a ref
 * or a getter to register the menu again when they change.
 *
 * @public
 */
export function useTableMenu(
  options: MaybeRefOrGetter<UseTableMenuOptions> = {}
): UseTableMenuResult {
  const editorRef = useDocxEditor();
  const fallback = inject(TableMenuFallbackKey, false);
  const session = shallowRef<TableMenuSession | null>(null);
  const stop = watch(
    [
      editorRef,
      () => (toValue(options).kinds ?? ALL_KINDS).join(' '),
      () => toValue(options).enabled !== false,
    ] as const,
    ([editor, kindsKey, enabled], _previous, onCleanup) => {
      if (!editor || !enabled) return;
      const kinds = kindsKey.split(' ') as TableMenuKind[];
      let live = true;
      const dispose = editor.setTableMenuChrome(
        {
          kinds,
          onRequest(next) {
            session.value = next;
            next.signal.addEventListener(
              'abort',
              () => {
                if (live && session.value === next) session.value = null;
              },
              { once: true }
            );
          },
        },
        { fallback }
      );
      onCleanup(() => {
        live = false;
        dispose();
        session.value?.cancel();
        session.value = null;
      });
    },
    { immediate: true }
  );
  onScopeDispose(stop);
  return {
    session,
    close: (restoreFocus?: boolean) => session.value?.close(restoreFocus === true),
  };
}

const TableMenuSessionKey: InjectionKey<ComputedRef<TableMenuSession | null>> =
  Symbol('docx.tableMenuSession');

/**
 * The open table menu, inside `DocxEditor.TableMenu`: which grip opened it, the table, and
 * where it is. Null outside an open menu. A row can read `kind` to show only on some grips.
 *
 * @public
 */
export function useTableMenuSession(): ComputedRef<TableMenuSession | null> {
  return inject(
    TableMenuSessionKey,
    computed(() => null)
  );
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
  | { readonly kind: 'row'; readonly id: string; readonly render: () => VNode }
  | { readonly kind: 'separator'; readonly id: string };

const row = (part: object & { readonly docxRow: string }): DefaultEntry => ({
  kind: 'row',
  id: part.docxRow,
  render: () => h(part as Parameters<typeof h>[0]),
});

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

const LABEL_KEYS: Readonly<Record<TableMenuKind, string>> = {
  row: 'table.rowOptions',
  column: 'table.columnOptions',
  table: 'table.tableOptions',
};

/**
 * The menu that a table grip opens: insert, move, select, and delete for a row or a column,
 * and select and delete for the table.
 *
 * @public
 */
export const DocxEditorTableMenu = defineComponent({
  name: 'DocxEditorTableMenu',
  props: {
    kinds: { type: Array as PropType<readonly TableMenuKind[]>, default: undefined },
    className: { type: String, default: undefined },
    t: { type: Function as PropType<ToolbarTranslate>, default: undefined },
    preset: { type: Boolean, default: true },
    onOpenChange: { type: Function as PropType<(open: boolean) => void>, default: undefined },
  },
  setup(props, { slots }) {
    const scopeClassName = useChromeScopeClassName();
    const chromeDir = useChromeDir();
    const editorRef = useDocxEditor();
    const { t: catalogT } = useTranslation();
    const { session } = useTableMenu(() => (props.kinds ? { kinds: props.kinds } : {}));
    const panelRef = ref<HTMLDivElement | null>(null);
    const placement = ref<ReturnType<typeof placeContextMenu> | null>(null);

    // A chosen row: the user is finished, so the focus goes back to the document. Escape goes
    // back to the grip instead, which is where the menu came from.
    const close = (restoreFocus = false) => {
      session.value?.cancel();
      if (restoreFocus) editorRef.value?.focus();
    };

    watch(
      session,
      (current, _previous, onCleanup) => {
        if (!current) return;
        const onPointerDown = (event: PointerEvent) => {
          // A primary press on the open grip is left to the grip: its click closes the menu.
          // Cancelling here first would let that click open the menu again.
          if (event.button === 0 && onOpenGrip(event)) return;
          if (!panelRef.value?.contains(event.target as Node | null)) current.cancel();
        };
        const onKeyDown = (event: KeyboardEvent) => {
          if (event.key === 'Escape' && !isComposingKeyEvent(event)) {
            event.preventDefault();
            current.close(true);
          } else if (event.key === 'Tab') {
            current.cancel();
          }
        };
        const onScroll = (event: Event) => {
          if (event.type === 'scroll' && panelRef.value?.contains(event.target as Node | null)) {
            return;
          }
          current.cancel();
        };
        const doc = hostDocumentOf(panelRef.value);
        const win = hostWindowOf(panelRef.value);
        doc.addEventListener('pointerdown', onPointerDown, true);
        doc.addEventListener('keydown', onKeyDown);
        doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
        win.addEventListener('blur', onScroll);
        win.addEventListener('resize', onScroll);
        onCleanup(() => {
          doc.removeEventListener('pointerdown', onPointerDown, true);
          doc.removeEventListener('keydown', onKeyDown);
          doc.removeEventListener('scroll', onScroll, true);
          win.removeEventListener('blur', onScroll);
          win.removeEventListener('resize', onScroll);
        });
      },
      // After the render, so the panel names the editor's own document and window.
      { flush: 'post' }
    );

    // Below the grip, inside the window.
    watch(
      session,
      async (current) => {
        placement.value = null;
        if (!current) return;
        await nextTick();
        const panel = panelRef.value;
        if (!panel || session.value !== current) return;
        showInTopLayer(panel);
        const { width, height } = panel.getBoundingClientRect();
        const win = hostWindowOf(panel);
        const rtl = win.getComputedStyle(panel).direction === 'rtl';
        placement.value = placeContextMenu(
          {
            x: rtl ? current.anchor.right : current.anchor.left,
            y: current.anchor.bottom + MENU_GAP_PX,
          },
          { width, height },
          { width: win.innerWidth, height: win.innerHeight },
          rtl
        );
      },
      { flush: 'post' }
    );

    // The first available row takes the focus once the panel is placed and seen.
    watch(
      placement,
      (current) => {
        const panel = panelRef.value;
        if (!current || !panel) return;
        const items = panelItems(panel);
        const first = items.find((item) => item.getAttribute('aria-disabled') !== 'true');
        (first ?? items[0] ?? panel).focus({ preventScroll: true });
      },
      { flush: 'post' }
    );

    let wasOpen = false;
    watch(session, (current) => {
      const open = current !== null;
      if (open === wasOpen) return;
      wasOpen = open;
      props.onOpenChange?.(open);
    });

    const menuContext = computed<MenuContextValue>(() => ({
      t: props.t,
      openMenu: null,
      setOpenMenu: () => close(true),
      activeMenu: null,
      onOpen: undefined,
      onSave: undefined,
      onPageSetup: undefined,
      onParagraphDialog: undefined,
      onReportIssue: undefined,
      reportIssue: undefined,
    }));
    const contextMenuContext = computed(() => ({
      close,
      anchor: session.value
        ? {
            x: session.value.anchor.left,
            y: session.value.anchor.bottom,
            trigger: session.value.trigger,
          }
        : null,
      tocId: null,
      target: null,
      clipboardRefusal: null,
      reportClipboardRefusal: () => {},
    }));
    provide(MenuContext, menuContext);
    provide(ContextMenuContext, contextMenuContext);
    provide(
      TableMenuSessionKey,
      computed(() => session.value)
    );

    return () => {
      const current = session.value;
      if (!current) return null;
      const style: CSSProperties = {
        position: 'fixed',
        left: `${placement.value?.left ?? current.anchor.left}px`,
        top: `${placement.value?.top ?? current.anchor.bottom + MENU_GAP_PX}px`,
        ...(placement.value
          ? {
              maxWidth: `${placement.value.maxWidth}px`,
              maxHeight: `${placement.value.maxHeight}px`,
            }
          : {}),
        visibility: placement.value ? 'visible' : 'hidden',
        pointerEvents: 'auto',
      };
      const own = TABLE_MENU_DEFAULT_SETS[current.kind];
      // A packaged row of another grip's menu, such as `DeleteTableRow` in a column menu, stays
      // out.
      const children = flattenChildren(slots.default?.() ?? []).filter((child) => {
        const id = rowOfChild(child);
        return !id || own.some((entry) => entry.id === id) || !PACKAGED_ROWS.has(id);
      });
      const labelKey = LABEL_KEYS[current.kind];
      return h(
        'div',
        {
          ref: (element: unknown) => {
            panelRef.value =
              isHTMLElementNode(element) && element.localName === 'div'
                ? (element as HTMLDivElement)
                : null;
          },
          role: 'menu',
          'aria-label': props.t?.(labelKey) ?? catalogT(labelKey as TranslationKey),
          tabindex: -1,
          'data-kind': current.kind,
          class: `${scopeClassName()}docx-toolbar__menu docx-contextmenu docx-table-menu${props.className ? ` ${props.className}` : ''}`,
          dir: chromeDir.value,
          style,
          // A press in the menu keeps the caret and the cell selection where they are.
          onMousedown: (event: MouseEvent) => {
            const tag = (event.target as HTMLElement).tagName;
            if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') event.preventDefault();
          },
          onKeydown: (event: KeyboardEvent) => {
            const panel = panelRef.value;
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
          },
        },
        mergeArrangement({
          entries: own,
          children: children as VNode[],
          preset: props.preset,
          keyOfEntry: (entry) => entry.id,
          keyOfChild: (child) => rowOfChild(child),
          renderEntry: (entry) => (entry.kind === 'separator' ? h(MenuSeparator) : entry.render()),
          onUnmatched: (id, vnode) => {
            const hidden = vnode.props?.hidden;
            if (hidden === true || hidden === '') warnUnmatchedHiddenRow(id);
          },
        })
      );
    };
  },
});

/** @public */
export interface DocxEditorTableMenuNamespace {
  (props: DocxEditorTableMenuProps): VNode;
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
  /** Any chrome slot as a live row. */
  readonly Slot: typeof MenuItem;
  readonly Row: typeof MenuRow;
  readonly Group: typeof MenuGroup;
  readonly Separator: typeof MenuSeparator;
  readonly Submenu: typeof MenuSubmenu;
}

/** @public */
export const TableMenu = Object.assign(DocxEditorTableMenu, {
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
