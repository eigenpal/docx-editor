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

import { createContext, Fragment, useContext } from 'react';
import type { ReactElement } from 'react';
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
  type ContextMenuCommandProps,
} from './parts';

/** The packaged row for each row id a table submenu holds. */
const TABLE_SUBMENU_DEFAULTS: Readonly<Record<string, () => ReactElement>> = {
  'table.selectCell': () => <ContextMenuSelectCell />,
  'table.selectColumn': () => <ContextMenuSelectColumn />,
  'table.selectRow': () => <ContextMenuSelectRow />,
  'table.selectTable': () => <ContextMenuSelectTable />,
  'table.insertRowAbove': () => <ContextMenuInsertRowAbove />,
  'table.insertRowBelow': () => <ContextMenuInsertRowBelow />,
  'table.moveRowUp': () => <ContextMenuMoveRowUp />,
  'table.moveRowDown': () => <ContextMenuMoveRowDown />,
  'table.headerRow': () => <ContextMenuRepeatHeaderRow />,
  'table.deleteRow': () => <ContextMenuDeleteTableRow />,
  'table.insertColumnLeft': () => <ContextMenuInsertColumnLeft />,
  'table.insertColumnRight': () => <ContextMenuInsertColumnRight />,
  'table.moveColumnLeft': () => <ContextMenuMoveColumnLeft />,
  'table.moveColumnRight': () => <ContextMenuMoveColumnRight />,
  'table.deleteColumn': () => <ContextMenuDeleteTableColumn />,
  'table.mergeCells': () => <ContextMenuMergeCells />,
  'table.splitCell': () => <ContextMenuSplitCell />,
  'table.cellVerticalAlignment': () => <ContextMenuCellVerticalAlignment />,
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

/**
 * Host overrides of the table submenus' rows, by row id. The packaged menu routes a child
 * such as `<ContextMenu.DeleteTableRow hidden />` here, so it hides or replaces the row inside
 * its submenu. @internal
 */
export const TableSubmenuOverrides = createContext<ReadonlyMap<string, ReactElement>>(new Map());

const isHidden = (element: ReactElement): boolean =>
  Boolean((element.props as { hidden?: unknown }).hidden);

function defineTableSubmenu<Id extends string>(
  rowId: Id,
  labelKey: string,
  icon: Parameters<typeof tableChromeIconPaths>[0],
  groups: SubmenuGroups
) {
  const Part = ({ hidden }: ContextMenuCommandProps) => {
    const tableVisible = useTableContextMenuVisible();
    const overrides = useContext(TableSubmenuOverrides);
    if (hidden || !tableVisible) return null;
    const shown = groups
      .map((group) =>
        group
          .map((id) => ({ id, element: overrides.get(id) ?? TABLE_SUBMENU_DEFAULTS[id]!() }))
          .filter(({ element }) => !isHidden(element))
      )
      .filter((group) => group.length > 0);
    if (shown.length === 0) return null;
    return (
      <MenuSubmenu labelKey={labelKey} paths={tableChromeIconPaths(icon)}>
        {shown.map((group, index) => (
          <Fragment key={group[0]!.id}>
            {index > 0 ? <MenuSeparator /> : null}
            {group.map(({ id, element }) => (
              <Fragment key={id}>{element}</Fragment>
            ))}
          </Fragment>
        ))}
      </MenuSubmenu>
    );
  };
  return Object.assign(Part, { docxRow: rowId });
}

/**
 * The Select submenu of a table: cell, column, row, and the whole table. @public
 */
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
