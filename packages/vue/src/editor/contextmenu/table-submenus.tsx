// The table submenus of the context menu: Select, Rows, Columns, and Cells.
//
// The table actions stand one step from the top level, so the menu stays short enough for a
// small window. Each submenu holds the packaged rows of the same names, so a host can use
// those rows on their own too. A host child for one of these rows hides or replaces it inside
// its submenu, as it did when the row stood at the top level. With every row of a submenu
// hidden, the submenu is hidden.
//
// A row is a `w:tr` (`CT_Row`, ECMA-376 Part 1, 17.4.78); a column is a `w:gridCol`
// (`CT_TblGridCol`, 17.4.16) and the `w:tc` cells (`CT_Tc`, 17.4.65) that cover it.

import { defineComponent, h, type Component, type PropType, type VNode } from 'vue';
import { tableChromeIconPaths } from '@docx-editor.dev/core/editor';
import { MenuSeparator, MenuSubmenu } from '../menu/parts';
import {
  ContextMenuCellVerticalAlignment,
  ContextMenuDeleteTableColumn,
  ContextMenuDeleteTableRow,
  ContextMenuInsertColumnLeft,
  ContextMenuInsertColumnRight,
  ContextMenuInsertRowAbove,
  ContextMenuInsertRowBelow,
  ContextMenuMergeCells,
  ContextMenuMoveColumnLeft,
  ContextMenuMoveColumnRight,
  ContextMenuMoveRowDown,
  ContextMenuMoveRowUp,
  ContextMenuRepeatHeaderRow,
  ContextMenuSelectCell,
  ContextMenuSelectColumn,
  ContextMenuSelectRow,
  ContextMenuSelectTable,
  ContextMenuSplitCell,
  useTableContextMenuVisible,
} from './parts';

/** The packaged row for each row id a table submenu holds. */
const TABLE_SUBMENU_DEFAULTS: Readonly<Record<string, () => VNode>> = {
  'table.selectCell': () => h(ContextMenuSelectCell),
  'table.selectColumn': () => h(ContextMenuSelectColumn),
  'table.selectRow': () => h(ContextMenuSelectRow),
  'table.selectTable': () => h(ContextMenuSelectTable),
  'table.insertRowAbove': () => h(ContextMenuInsertRowAbove),
  'table.insertRowBelow': () => h(ContextMenuInsertRowBelow),
  'table.moveRowUp': () => h(ContextMenuMoveRowUp),
  'table.moveRowDown': () => h(ContextMenuMoveRowDown),
  'table.headerRow': () => h(ContextMenuRepeatHeaderRow),
  'table.deleteRow': () => h(ContextMenuDeleteTableRow),
  'table.insertColumnLeft': () => h(ContextMenuInsertColumnLeft),
  'table.insertColumnRight': () => h(ContextMenuInsertColumnRight),
  'table.moveColumnLeft': () => h(ContextMenuMoveColumnLeft),
  'table.moveColumnRight': () => h(ContextMenuMoveColumnRight),
  'table.deleteColumn': () => h(ContextMenuDeleteTableColumn),
  'table.mergeCells': () => h(ContextMenuMergeCells),
  'table.splitCell': () => h(ContextMenuSplitCell),
  'table.cellVerticalAlignment': () => h(ContextMenuCellVerticalAlignment),
};

/** The groups of one submenu: a separator stands between two groups. */
type SubmenuGroups = readonly (readonly string[])[];

const SELECT_GROUPS: SubmenuGroups = [
  ['table.selectCell', 'table.selectColumn', 'table.selectRow', 'table.selectTable'],
];
// Repeat as header row stands apart from the insert and move rows, and Delete stands in its
// own group at the end.
const ROWS_GROUPS: SubmenuGroups = [
  ['table.insertRowAbove', 'table.insertRowBelow', 'table.moveRowUp', 'table.moveRowDown'],
  ['table.headerRow'],
  ['table.deleteRow'],
];
const COLUMNS_GROUPS: SubmenuGroups = [
  [
    'table.insertColumnLeft',
    'table.insertColumnRight',
    'table.moveColumnLeft',
    'table.moveColumnRight',
  ],
  ['table.deleteColumn'],
];
const CELLS_GROUPS: SubmenuGroups = [
  ['table.mergeCells', 'table.splitCell'],
  ['table.cellVerticalAlignment'],
];

/** The row ids that live inside a table submenu, not at the top level. @internal */
export const TABLE_SUBMENU_ROWS: readonly string[] = [
  SELECT_GROUPS,
  ROWS_GROUPS,
  COLUMNS_GROUPS,
  CELLS_GROUPS,
].flatMap((groups) => groups.flat());

const isHiddenVNode = (node: VNode): boolean =>
  node.props?.hidden === true || node.props?.hidden === '';

function defineTableSubmenu<Id extends string>(
  rowId: Id,
  labelKey: string,
  icon: Parameters<typeof tableChromeIconPaths>[0],
  groups: SubmenuGroups
) {
  return Object.assign(
    defineComponent({
      name: `ContextMenuTableSubmenu_${rowId.replace('.', '_')}`,
      props: {
        hidden: { type: Boolean, default: undefined },
        /** Host overrides of the submenu's rows, by row id; the packaged menu passes them. */
        overrides: {
          type: Object as PropType<ReadonlyMap<string, VNode>>,
          default: undefined,
        },
      },
      setup(props) {
        const tableVisible = useTableContextMenuVisible();
        return () => {
          if (props.hidden || !tableVisible.value) return null;
          const shown = groups
            .map((group) =>
              group
                .map((id) => props.overrides?.get(id) ?? TABLE_SUBMENU_DEFAULTS[id]!())
                .filter((node) => !isHiddenVNode(node))
            )
            .filter((group) => group.length > 0);
          if (shown.length === 0) return null;
          const items = shown.flatMap((group, index) =>
            index > 0 ? [h(MenuSeparator), ...group] : group
          );
          return (
            <MenuSubmenu labelKey={labelKey} paths={tableChromeIconPaths(icon)}>
              {{ default: () => items }}
            </MenuSubmenu>
          );
        };
      },
    }),
    { docxRow: rowId }
  );
}

/** The Select submenu of a table: cell, column, row, and the whole table. @public */
export const ContextMenuSelectSubmenu = defineTableSubmenu(
  'table.select',
  'table.select',
  'select_all',
  SELECT_GROUPS
);

/**
 * The Rows submenu of a table: insert a row above or below, move the rows up or down, repeat
 * the rows as header rows, and delete the rows. @public
 */
export const ContextMenuRowsSubmenu = defineTableSubmenu(
  'table.rows',
  'table.rows',
  'table_rows',
  ROWS_GROUPS
);

/**
 * The Columns submenu of a table: insert a column left or right, move the columns left or
 * right, and delete the columns. @public
 */
export const ContextMenuColumnsSubmenu = defineTableSubmenu(
  'table.columns',
  'table.columns',
  'view_column',
  COLUMNS_GROUPS
);

/**
 * The Cells submenu of a table: merge cells, split a cell, and the vertical alignment of the
 * selected cells. @public
 */
export const ContextMenuCellsSubmenu = defineTableSubmenu(
  'table.cells',
  'table.cells',
  'grid_on',
  CELLS_GROUPS
);

/** The table submenus, by row id, for the packaged menu. @internal */
export const TABLE_SUBMENUS: Readonly<Record<string, Component>> = {
  [ContextMenuSelectSubmenu.docxRow]: ContextMenuSelectSubmenu,
  [ContextMenuRowsSubmenu.docxRow]: ContextMenuRowsSubmenu,
  [ContextMenuColumnsSubmenu.docxRow]: ContextMenuColumnsSubmenu,
  [ContextMenuCellsSubmenu.docxRow]: ContextMenuCellsSubmenu,
};
