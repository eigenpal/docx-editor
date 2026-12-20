import type { DocxEditorChildren } from '../../docx-editor-children';
// The context menu's rows.
//
// THE ROWS ARE THE MENU BAR'S ROWS. `MenuRow` (presentation), `MenuItem` (a chrome slot as
// a live row), `MenuSubmenu` and `MenuSeparator` are re-exported here rather than
// reimplemented: a right-click row and a menu-bar row are the same object down to the
// `aria-disabled`-with-the-engine's-reason treatment, and a second implementation would be
// a second place for that to drift. What this file adds is the one kind of row the menu bar
// has no need for — a row bound to an `EditorCommand` that no chrome slot names.
//
// WHY NOT SLOTS. Cut, Copy, Paste, Delete and Select All are not in `CHROME_GROUPS`, and
// putting them there would place five controls in the default toolbar arrangement that
// nothing renders. They pass a fixed `EditorCommand` to `useEditorCommand` instead, which
// takes either form — the slot arm asks `toolbarCommandState`, the command arm asks
// `Editor.can`/`isActive` directly, and both end at the same authority.

import { useCallback, useMemo } from 'react';
import type { EditorCommand, EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import {
  clipboardCommandRefusal,
  hasEditorClipboardCopy,
  numberingValueRefusal,
  readClipboardForPaste,
  tableChromeIconPaths,
} from '@docx-editor.dev/core/editor';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import { useTranslation } from '../../i18n';
import { useDocxEditor } from '../context';
import { useEditorCommand } from '../useEditorCommand';
import { useEditorState } from '../useEditorState';
import { MenuRow } from '../menu/parts';
import { useDialogHost } from '../dialog-host';
import { useMenuLabel } from '../menu/menu-context';
import { useContextMenuContext } from './contextmenu-context';
import { useNavigationViewportElement } from '../navigation/navigation-layout';
import {
  COPY_PATHS,
  CUT_PATHS,
  DELETE_PATHS,
  PASTE_PATHS,
  SELECT_ALL_PATHS,
  REFRESH_TOC_PATHS,
  REFRESH_TOC_PAGE_NUMBERS_PATHS,
} from './contextmenu-icons';
import { chromeControlForSlot, chromeIcon } from '../toolbar/ToolbarButton';
import { useImageInsertOptional } from '../images/ImageInsert';

/**
 * Run a row's command, and show the reason when the editor refuses a copy, cut, or paste, in
 * the dialog a keyboard copy, cut, or paste shows.
 */
function useRowExec(): (command: EditorCommand) => void {
  const editor = useDocxEditor();
  const showClipboardRefusal = useImageInsertOptional()?.showClipboardRefusal;
  return useCallback(
    (command: EditorCommand) => {
      const refusal = clipboardCommandRefusal(command, editor?.exec(command));
      if (refusal) showClipboardRefusal?.(refusal);
    },
    [editor, showClipboardRefusal]
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// The generic command row
// ─────────────────────────────────────────────────────────────────────────────

/** Props for a packaged context-menu row. @public */
export interface ContextMenuCommandProps {
  /** Icon override. Defaults to the row's own Material Symbol. */
  icon?: DocxEditorChildren;
  /** i18n key for the label, overriding the packaged one. */
  labelKey?: string;
  /** i18n key for the shortcut column, overriding the packaged one. */
  shortcutKey?: string;
  className?: string;
  /** Render nothing — inside the default set this removes the row. */
  hidden?: boolean;
}

/**
 * Define a row bound to a fixed command.
 *
 * The `docxRow` static is the marker the default set's in-place override reads, the same
 * way the toolbar reads `docxSlot` and the menu bar reads `docxMenuRow`. Never
 * `displayName`, which minifies away.
 */
function defineCommandRow(
  rowId: string,
  command: EditorCommand,
  defaults: { labelKey: string; shortcutKey?: string; paths: readonly string[] }
) {
  const Part = ({ icon, labelKey, shortcutKey, className, hidden }: ContextMenuCommandProps) => {
    const exec = useRowExec();
    const { close } = useContextMenuContext();
    const label = useMenuLabel();
    const { isEnabled, disabledReason } = useEditorCommand(command);
    if (hidden) return null;
    const shortcut = shortcutKey ?? defaults.shortcutKey;
    return (
      <MenuRow
        slot={rowId}
        icon={icon ?? chromeIcon(defaults.paths)}
        {...(shortcut ? { shortcut: label(shortcut) } : {})}
        disabled={!isEnabled}
        {...(disabledReason ? { title: disabledReason } : {})}
        onSelect={() => {
          exec(command);
          close(true);
        }}
        {...(className ? { className } : {})}
      >
        {label(labelKey ?? defaults.labelKey)}
      </MenuRow>
    );
  };
  return Object.assign(Part, { docxRow: rowId });
}

/** Cut the selection to the clipboard. Disabled with the engine's reason when nothing is selected. @public */
export const ContextMenuCut = defineCommandRow(
  'edit.cut',
  { type: 'cut' },
  { labelKey: 'contextMenu.cut', shortcutKey: 'contextMenu.cutShortcut', paths: CUT_PATHS }
);

/** Copy the selection. Stays available in a read-only document. @public */
export const ContextMenuCopy = defineCommandRow(
  'edit.copy',
  { type: 'copy' },
  { labelKey: 'contextMenu.copy', shortcutKey: 'contextMenu.copyShortcut', paths: COPY_PATHS }
);

/** Delete the selection. @public */
export const ContextMenuDelete = defineCommandRow(
  'edit.delete',
  { type: 'deleteText' },
  { labelKey: 'contextMenu.delete', shortcutKey: 'contextMenu.deleteShortcut', paths: DELETE_PATHS }
);

/** Select the whole body. @public */
export const ContextMenuSelectAll = defineCommandRow(
  'edit.selectAll',
  { type: 'selectAll' },
  {
    labelKey: 'contextMenu.selectAll',
    shortcutKey: 'contextMenu.selectAllShortcut',
    paths: SELECT_ALL_PATHS,
  }
);

/**
 * Insert a page break (`w:br` with `w:type="page"`: CT_Br, §17.3.3.1; ST_BrType, §17.18.4) at
 * the selection. In the default set after the comment row; hide it with
 * `<ContextMenuInsertPageBreak hidden />` inside the menu. @public
 */
export const ContextMenuInsertPageBreak = defineCommandRow(
  'insert.pageBreak',
  { type: 'insertBreak', kind: 'page' },
  {
    labelKey: 'contextMenu.insertPageBreak',
    shortcutKey: 'contextMenu.insertPageBreakShortcut',
    paths: chromeControlForSlot('insert.pageBreak')?.paths ?? [],
  }
);

/** A selected picture, shape, or chart: the menu acts on it, not on its paragraph. */
const selectsDrawing = (snapshot: EditorSnapshot): boolean =>
  snapshot.image !== null || snapshot.chart !== null;

/**
 * Open the Paragraph dialog for the paragraphs at the selection: alignment, indents, spacing,
 * and the pagination settings `w:keepNext` (§17.3.1.15), `w:keepLines` (§17.3.1.14), and
 * `w:pageBreakBefore` (§17.3.1.23). The `paragraph.dialog` slot's probe gives the enabled state.
 * In the default set after the format painter rows. Hidden while a picture, shape, or chart is
 * selected. @public
 */
export const ContextMenuParagraph = Object.assign(
  ({ icon, labelKey, className, hidden }: ContextMenuCommandProps) => {
    const { close } = useContextMenuContext();
    const label = useMenuLabel();
    const dialogs = useDialogHost();
    const { isEnabled, disabledReason } = useEditorCommand('paragraph.dialog');
    const drawing = useEditorState(selectsDrawing);
    if (hidden || !dialogs || drawing) return null;
    return (
      <MenuRow
        slot="paragraph.dialog"
        icon={icon ?? chromeIcon(chromeControlForSlot('paragraph.dialog')?.paths)}
        disabled={!isEnabled}
        {...(disabledReason ? { title: disabledReason } : {})}
        {...(className ? { className } : {})}
        onSelect={() => {
          // Focus goes back to the document first, so closing the dialog returns it there.
          close(true);
          dialogs.open('paragraph');
        }}
      >
        {label(labelKey ?? 'dialogs.paragraph.menuRow')}
      </MenuRow>
    );
  },
  { docxRow: 'paragraph.dialog' }
);

const ORDERED_LIST: EditorCommand = { type: 'toggleList', kind: 'ordered' };

/** Whether the selection is a numbered list, which earns the numbering rows. @internal */
export function useNumberedListAtSelection(): boolean {
  return useEditorCommand(ORDERED_LIST).isActive;
}

/**
 * Restart the numbered list at the caret at 1: a new `w:num` with a `w:startOverride`
 * (CT_NumLvl, §17.9.8; §17.9.26). In the default set on a numbered list item. @public
 */
export const ContextMenuRestartNumbering = defineCommandRow(
  'list.restartNumbering',
  { type: 'restartListNumbering' },
  {
    labelKey: 'contextMenu.restartNumbering',
    paths: chromeControlForSlot('list.numbered')?.paths ?? [],
  }
);

/**
 * Continue the numbered list before the caret's list: the items take its `w:numId`
 * (§17.9.18). In the default set on a numbered list item. @public
 */
export const ContextMenuContinueNumbering = defineCommandRow(
  'list.continueNumbering',
  { type: 'continueListNumbering' },
  {
    labelKey: 'contextMenu.continueNumbering',
    paths: chromeControlForSlot('list.numbered')?.paths ?? [],
  }
);

/**
 * Open the Set numbering value dialog for the numbered list item at the caret: restart its
 * list at a number (`w:startOverride`, §17.9.26), or continue the list before it and advance
 * to a number. In the default set on a numbered list item. Disabled with the engine's reason
 * on a heading numbered through its style, on a locked item, and in a mode that refuses it.
 * @public
 */
export const ContextMenuSetNumberingValue = Object.assign(
  ({ icon, labelKey, className, hidden }: ContextMenuCommandProps) => {
    const { close } = useContextMenuContext();
    const label = useMenuLabel();
    const dialogs = useDialogHost();
    const editor = useDocxEditor();
    const { t } = useTranslation();
    // Read w:numPr (CT_NumPr, ECMA-376 Part 1 §17.3.1.19) once per snapshot.
    // The second render places the menu and can reuse the same answer.
    const active = !hidden && !!dialogs;
    const selectReason = useCallback(
      () =>
        active
          ? numberingValueRefusal(editor?.query({ type: 'listNumberingValue' }) ?? null)
          : null,
      [active, editor]
    );
    const reason = useEditorState(selectReason);
    if (hidden || !dialogs) return null;
    const disabledReason = reason ? (localizeDisabledReason(reason, t) ?? reason) : null;
    return (
      <MenuRow
        slot="list.setNumberingValue"
        icon={icon ?? chromeIcon(chromeControlForSlot('list.numbered')?.paths)}
        disabled={reason !== null}
        {...(disabledReason ? { title: disabledReason } : {})}
        {...(className ? { className } : {})}
        onSelect={() => {
          // Focus goes back to the document first, so closing the dialog returns it there.
          close(true);
          dialogs.open('numberingValue');
        }}
      >
        {label(labelKey ?? 'contextMenu.setNumberingValue')}
      </MenuRow>
    );
  },
  { docxRow: 'list.setNumberingValue' }
);

// ─────────────────────────────────────────────────────────────────────────────
// Paste — the one row that reaches outside the engine
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Paste the clipboard's text at the selection.
 *
 * THE ROW READS THE CLIPBOARD, not the engine. `exec` is synchronous and clipboard read is
 * not — it prompts in Chrome and is refused outright by Firefox and Safari — so the read
 * happens here, inside the click that asked for it, where the permission gesture belongs,
 * and the text goes to the engine as an argument.
 *
 * Nothing can know whether the read will succeed BEFORE it is attempted, so the row starts
 * enabled (when the engine would accept a paste at all) and disables itself, with the
 * browser's own reason, once a read has actually been refused. Guessing the answer up front
 * would either grey out a working Paste on Chrome or advertise a dead one on Safari.
 *
 * A refused read does not stop content copied in the editor: `readClipboardForPaste` then
 * pastes the editor's last copy or cut while it is still the clipboard content, and the row
 * stays enabled while such a copy exists.
 *
 * @public
 */
export function ContextMenuPaste({
  icon,
  labelKey,
  shortcutKey,
  className,
  hidden,
}: ContextMenuCommandProps) {
  const exec = useRowExec();
  const { close, clipboardRefusal, reportClipboardRefusal } = useContextMenuContext();
  const viewport = useNavigationViewportElement();
  const label = useMenuLabel();
  // A single space probes the SHAPE and the mode — is a paste admissible here at all —
  // without claiming to know what the clipboard holds. NOT the empty string: `paste` with
  // no text still replaces the selection, so an empty probe asks about a destructive edit.
  const probe = useMemo((): EditorCommand => ({ type: 'paste', text: ' ' }), []);
  const { isEnabled, disabledReason } = useEditorCommand(probe);
  if (hidden) return null;
  // A refused read leaves the row live while the editor's own copy can still paste.
  const blocked = clipboardRefusal !== null && !hasEditorClipboardCopy(viewport);
  const title = (blocked ? clipboardRefusal : null) ?? disabledReason;
  return (
    <MenuRow
      slot="edit.paste"
      icon={icon ?? chromeIcon(PASTE_PATHS)}
      shortcut={label(shortcutKey ?? 'contextMenu.pasteShortcut')}
      disabled={!isEnabled || blocked}
      {...(title ? { title } : {})}
      onSelect={() => {
        // Close first: the read can wait on a browser permission prompt, and a menu
        // left open over it looks stuck. The read still starts inside this click.
        close(true);
        void (async () => {
          try {
            const { text, html } = await readClipboardForPaste(viewport);
            // An empty clipboard is not a refusal — there is simply nothing to insert.
            if (text || html) {
              exec({ type: 'paste', text, ...(html ? { html } : {}) });
            }
          } catch (error) {
            reportClipboardRefusal(
              error instanceof Error ? error.message : 'the clipboard is not readable'
            );
          }
        })();
      }}
      {...(className ? { className } : {})}
    >
      {label(labelKey ?? 'contextMenu.paste')}
    </MenuRow>
  );
}

ContextMenuPaste.docxRow = 'edit.paste' as const;

/**
 * Paste the clipboard's plain text as if typed, whatever richer flavours it holds.
 *
 * The Cmd+Shift+V twin as a menu row: same clipboard-read contract as
 * {@link ContextMenuPaste}, routed through the `pasteWithoutFormatting` command.
 *
 * @public
 */
export function ContextMenuPasteWithoutFormatting({
  icon,
  labelKey,
  shortcutKey,
  className,
  hidden,
}: ContextMenuCommandProps) {
  const exec = useRowExec();
  const { close, clipboardRefusal, reportClipboardRefusal } = useContextMenuContext();
  const viewport = useNavigationViewportElement();
  const label = useMenuLabel();
  const probe = useMemo((): EditorCommand => ({ type: 'pasteWithoutFormatting', text: ' ' }), []);
  const { isEnabled, disabledReason } = useEditorCommand(probe);
  if (hidden) return null;
  // A refused read leaves the row live while the editor's own copy can still paste.
  const blocked =
    clipboardRefusal !== null && !hasEditorClipboardCopy(viewport, { plainText: true });
  const title = (blocked ? clipboardRefusal : null) ?? disabledReason;
  return (
    <MenuRow
      slot="edit.pasteWithoutFormatting"
      icon={icon ?? chromeIcon(PASTE_PATHS)}
      shortcut={label(shortcutKey ?? 'contextMenu.pasteWithoutFormattingShortcut')}
      disabled={!isEnabled || blocked}
      {...(title ? { title } : {})}
      onSelect={() => {
        // Close first: the read can wait on a browser permission prompt, and a menu
        // left open over it looks stuck. The read still starts inside this click.
        close(true);
        void (async () => {
          try {
            const { text } = await readClipboardForPaste(viewport, { plainText: true });
            if (text) exec({ type: 'pasteWithoutFormatting', text });
          } catch (error) {
            reportClipboardRefusal(
              error instanceof Error ? error.message : 'the clipboard is not readable'
            );
          }
        })();
      }}
      {...(className ? { className } : {})}
    >
      {label(labelKey ?? 'contextMenu.pasteWithoutFormatting')}
    </MenuRow>
  );
}

ContextMenuPasteWithoutFormatting.docxRow = 'edit.pasteWithoutFormatting' as const;

/**
 * The chrome registry's paintbrush, so the rows and the toolbar button draw one glyph.
 *
 * Read from the registry rather than copied into `contextmenu-icons.ts`: unlike Cut and
 * Paste, the painter IS a chrome slot (`format.painter`), and a second copy of its path
 * data is a silent visual drift the day the registry's changes.
 */
const FORMAT_PAINTER_PATHS: readonly string[] = chromeControlForSlot('format.painter')?.paths ?? [];

/**
 * Copy the formatting at the selection and arm the painter for one application, as one press
 * of the `format.painter` toolbar slot does: the next selection made with the pointer
 * receives the formatting, and `Esc` disarms it. "Paste formatting" applies the same capture
 * explicitly.
 *
 * No shortcut hint: the keyboard chord copies without arming. Stays available in a read-only
 * document, like Copy, where it copies without arming.
 *
 * @public
 */
export const ContextMenuCopyFormatting = defineCommandRow(
  'format.copyFormatting',
  { type: 'copyFormatting', arm: true },
  { labelKey: 'contextMenu.copyFormatting', paths: FORMAT_PAINTER_PATHS }
);

/**
 * Apply the copied formatting to the selection.
 *
 * Disabled with the engine's own reason until something has been copied, so the row says
 * why rather than looking live and doing nothing.
 *
 * @public
 */
export const ContextMenuPasteFormatting = defineCommandRow(
  'format.pasteFormatting',
  { type: 'pasteFormatting' },
  {
    labelKey: 'contextMenu.pasteFormatting',
    shortcutKey: 'contextMenu.pasteFormattingShortcut',
    paths: FORMAT_PAINTER_PATHS,
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// Table context rows — fixed commands, not chrome slots
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A table row's default label, icon, and treatment. `plural` names the label for a selection
 * that covers several rows or columns, which the command acts on together.
 */
interface TableRowDefaults {
  readonly labelKey: string;
  readonly paths: readonly string[];
  readonly destructive?: boolean;
  readonly plural?: { readonly labelKey: string; readonly by: 'selectedRows' | 'selectedColumns' };
  /** The row toggles: it shows a checked state from `Editor.isActive`. */
  readonly toggle?: true;
}

/** Props for packaged table context-menu rows. @public */
export interface ContextMenuTableRowProps extends ContextMenuCommandProps {
  /** When true, the row uses the destructive treatment. */
  destructive?: boolean;
}

function defineTableCommandRow(rowId: string, command: EditorCommand, defaults: TableRowDefaults) {
  // Module-level per row, so the selector keeps one identity across renders.
  const plural = defaults.plural;
  const selectsSeveral = (snapshot: EditorSnapshot) =>
    plural !== undefined && (snapshot.table?.[plural.by] ?? 1) > 1;
  const Part = ({ icon, labelKey, className, hidden, destructive }: ContextMenuTableRowProps) => {
    const { close } = useContextMenuContext();
    const label = useMenuLabel();
    const tableVisible = useTableContextMenuVisible();
    const { isEnabled, disabledReason, execute, isActive } = useEditorCommand(command);
    const several = useEditorState(selectsSeveral);
    if (hidden || !tableVisible) return null;
    return (
      <MenuRow
        slot={rowId}
        icon={icon ?? chromeIcon(defaults.paths)}
        disabled={!isEnabled}
        {...(defaults.toggle ? { active: isActive } : {})}
        {...(disabledReason ? { title: disabledReason } : {})}
        className={`${(destructive ?? defaults.destructive) ? 'docx-table-chrome__destructive-row' : ''}${className ? ` ${className}` : ''}`}
        onSelect={() => {
          if (execute()) close(true);
        }}
      >
        {label(labelKey ?? (several && plural ? plural.labelKey : defaults.labelKey))}
      </MenuRow>
    );
  };
  return Object.assign(Part, { docxRow: rowId });
}

/** Select every cell of the table at the selection. @public */
export const ContextMenuSelectTable = defineTableCommandRow(
  'table.selectTable',
  { type: 'selectTableRegion', region: 'table' },
  { labelKey: 'table.selectTable', paths: tableChromeIconPaths('select_all') }
);

/** Select the cells that the selection touches. @public */
export const ContextMenuSelectCell = defineTableCommandRow(
  'table.selectCell',
  { type: 'selectTableRegion', region: 'cell' },
  { labelKey: 'table.selectCell', paths: tableChromeIconPaths('border_outer') }
);

/** Select every grid column that the selection touches. @public */
export const ContextMenuSelectColumn = defineTableCommandRow(
  'table.selectColumn',
  { type: 'selectTableRegion', region: 'column' },
  { labelKey: 'table.selectColumn', paths: tableChromeIconPaths('view_column') }
);

/** Select every row that the selection touches. @public */
export const ContextMenuSelectRow = defineTableCommandRow(
  'table.selectRow',
  { type: 'selectTableRegion', region: 'row' },
  { labelKey: 'table.selectRow', paths: tableChromeIconPaths('table_rows') }
);

/** Insert a row above the current table row. @public */
export const ContextMenuInsertRowAbove = defineTableCommandRow(
  'table.insertRowAbove',
  { type: 'insertRow', where: 'above' },
  { labelKey: 'table.insertRowAbove', paths: tableChromeIconPaths('table_rows') }
);

/** Insert a row below the current table row. @public */
export const ContextMenuInsertRowBelow = defineTableCommandRow(
  'table.insertRowBelow',
  { type: 'insertRow', where: 'below' },
  { labelKey: 'table.insertRowBelow', paths: tableChromeIconPaths('table_rows') }
);

/** Move the selected rows one step up. Alt+Shift+Up (Control+Shift+Up on macOS) does the same. @public */
export const ContextMenuMoveRowUp = defineTableCommandRow(
  'table.moveRowUp',
  { type: 'moveRow', direction: 'up' },
  { labelKey: 'table.moveRowUp', paths: tableChromeIconPaths('arrow_upward') }
);

/** Move the selected rows one step down. Alt+Shift+Down (Control+Shift+Down on macOS) does the same. @public */
export const ContextMenuMoveRowDown = defineTableCommandRow(
  'table.moveRowDown',
  { type: 'moveRow', direction: 'down' },
  { labelKey: 'table.moveRowDown', paths: tableChromeIconPaths('arrow_downward') }
);

/** Repeat the selected top rows as header rows on each page; checked while they repeat. @public */
export const ContextMenuRepeatHeaderRow = defineTableCommandRow(
  'table.headerRow',
  { type: 'toggleHeaderRow' },
  { labelKey: 'table.repeatHeaderRow', paths: tableChromeIconPaths('table_rows'), toggle: true }
);

/** Insert a column to the left of the current column. @public */
export const ContextMenuInsertColumnLeft = defineTableCommandRow(
  'table.insertColumnLeft',
  { type: 'insertColumn', where: 'left' },
  { labelKey: 'table.insertColumnLeft', paths: tableChromeIconPaths('view_column') }
);

/** Insert a column to the right of the current column. @public */
export const ContextMenuInsertColumnRight = defineTableCommandRow(
  'table.insertColumnRight',
  { type: 'insertColumn', where: 'right' },
  { labelKey: 'table.insertColumnRight', paths: tableChromeIconPaths('view_column') }
);

/** Move the selected columns one step left. @public */
export const ContextMenuMoveColumnLeft = defineTableCommandRow(
  'table.moveColumnLeft',
  { type: 'moveColumn', direction: 'left' },
  { labelKey: 'table.moveColumnLeft', paths: tableChromeIconPaths('arrow_back') }
);

/** Move the selected columns one step right. @public */
export const ContextMenuMoveColumnRight = defineTableCommandRow(
  'table.moveColumnRight',
  { type: 'moveColumn', direction: 'right' },
  { labelKey: 'table.moveColumnRight', paths: tableChromeIconPaths('arrow_forward') }
);

/** Merge the selected cells into one cell. @public */
export const ContextMenuMergeCells = defineTableCommandRow(
  'table.mergeCells',
  { type: 'mergeCells' },
  { labelKey: 'table.mergeCells', paths: tableChromeIconPaths('call_merge') }
);

/** Open the Split cells dialog for the cell at the selection. @public */
export const ContextMenuSplitCell = Object.assign(
  ({ icon, labelKey, className, hidden }: ContextMenuCommandProps) => {
    const { close } = useContextMenuContext();
    const label = useMenuLabel();
    const tableVisible = useTableContextMenuVisible();
    const dialogs = useDialogHost();
    // The slot's probe answers whether the cell splits; the dialog picks the counts.
    const { isEnabled, disabledReason } = useEditorCommand('table.splitCell');
    if (hidden || !tableVisible || !dialogs) return null;
    return (
      <MenuRow
        slot="table.splitCell"
        icon={icon ?? chromeIcon(tableChromeIconPaths('call_split'))}
        disabled={!isEnabled}
        {...(disabledReason ? { title: disabledReason } : {})}
        {...(className ? { className } : {})}
        onSelect={() => {
          // Focus goes back to the document first, so closing the dialog returns it there.
          close(true);
          dialogs.open('splitCell');
        }}
      >
        {label(labelKey ?? 'table.splitCell')}
      </MenuRow>
    );
  },
  { docxRow: 'table.splitCell' }
);

/** Delete the selected table rows: "Delete rows" when the selection covers several. @public */
export const ContextMenuDeleteTableRow = defineTableCommandRow(
  'table.deleteRow',
  { type: 'deleteRow' },
  {
    labelKey: 'table.deleteRow',
    plural: { labelKey: 'table.deleteRows', by: 'selectedRows' },
    paths: tableChromeIconPaths('delete_sweep'),
    destructive: true,
  }
);

/** Delete the selected table columns: "Delete columns" when the selection covers several. @public */
export const ContextMenuDeleteTableColumn = defineTableCommandRow(
  'table.deleteColumn',
  { type: 'deleteColumn' },
  {
    labelKey: 'table.deleteColumn',
    plural: { labelKey: 'table.deleteColumns', by: 'selectedColumns' },
    paths: tableChromeIconPaths('view_column'),
    destructive: true,
  }
);

/** Delete the entire table. @public */
export const ContextMenuDeleteTable = defineTableCommandRow(
  'table.deleteTable',
  { type: 'deleteTable' },
  {
    labelKey: 'table.deleteTable',
    paths: tableChromeIconPaths('delete'),
    destructive: true,
  }
);

const CELL_VERTICAL_ALIGNMENT_COMMANDS = [
  {
    alignment: 'top',
    labelKey: 'tableAdvanced.top',
    icon: 'vertical_align_top',
  },
  {
    alignment: 'center',
    labelKey: 'tableAdvanced.middle',
    icon: 'vertical_align_center',
  },
  {
    alignment: 'bottom',
    labelKey: 'tableAdvanced.bottom',
    icon: 'vertical_align_bottom',
  },
] as const;

/** Compact vertical-alignment picker for selected table cells. @public */
export function ContextMenuCellVerticalAlignment({ hidden }: ContextMenuCommandProps) {
  const { close } = useContextMenuContext();
  const label = useMenuLabel();
  const tableVisible = useTableContextMenuVisible();
  const top = useEditorCommand({
    type: 'setTableCellVerticalAlignment',
    alignment: 'top',
  });
  const center = useEditorCommand({
    type: 'setTableCellVerticalAlignment',
    alignment: 'center',
  });
  const bottom = useEditorCommand({
    type: 'setTableCellVerticalAlignment',
    alignment: 'bottom',
  });
  const states = [top, center, bottom] as const;
  if (hidden || !tableVisible) return null;
  return (
    <div className="docx-contextmenu__table-align">
      <span className="docx-contextmenu__table-align-label">
        {label('tableAdvanced.verticalAlignment')}
      </span>
      <div
        className="docx-contextmenu__table-align-buttons"
        role="group"
        aria-label={label('tableAdvanced.verticalAlignment')}
      >
        {CELL_VERTICAL_ALIGNMENT_COMMANDS.map((item, index) => {
          const state = states[index]!;
          return (
            <button
              key={item.alignment}
              type="button"
              role="menuitemradio"
              aria-checked={false}
              aria-label={label(item.labelKey)}
              title={state.disabledReason ?? label(item.labelKey)}
              aria-disabled={!state.isEnabled}
              className="docx-contextmenu__table-align-button"
              onMouseDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={() => {
                if (state.execute()) close(true);
              }}
            >
              {chromeIcon(tableChromeIconPaths(item.icon))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

ContextMenuCellVerticalAlignment.docxRow = 'table.cellVerticalAlignment' as const;

// ─────────────────────────────────────────────────────────────────────────────
// Table of contents
// ─────────────────────────────────────────────────────────────────────────────

/** The right-clicked table of contents in a command; without an id, the engine picks one. */
const withToc = (tocId: string | null) => (tocId ? { tocId } : {});
const refreshToc =
  (mode: 'entire' | 'pageNumbers') =>
  (tocId: string | null): EditorCommand => ({ type: 'refreshToc', mode, ...withToc(tocId) });
const removeToc = (tocId: string | null): EditorCommand => ({
  type: 'removeToc',
  ...withToc(tocId),
});

/**
 * Define a row that only exists while the right-click landed on a table of contents.
 *
 * Contextual the same way the table rows are, but keyed on the TOC the OPEN captured
 * rather than on the caret: a right-click inside a range keeps the range, so the
 * pointed-at table of contents is the only thing that can say these rows apply. The row also carries that id into the command, so a document with two
 * tables of contents refreshes the one the user pointed at.
 */
function defineTocCommandRow(
  rowId: string,
  commandOf: (tocId: string | null) => EditorCommand,
  defaults: { labelKey: string; paths: readonly string[] }
) {
  const Part = ({ icon, labelKey, className, hidden }: ContextMenuCommandProps) => {
    const editor = useDocxEditor();
    const { close, tocId } = useContextMenuContext();
    const label = useMenuLabel();
    const command = useMemo(() => commandOf(tocId), [tocId]);
    const { isEnabled, disabledReason } = useEditorCommand(command);
    if (hidden || tocId === null) return null;
    return (
      <MenuRow
        slot={rowId}
        icon={icon ?? chromeIcon(defaults.paths)}
        disabled={!isEnabled}
        {...(disabledReason ? { title: disabledReason } : {})}
        onSelect={() => {
          editor?.exec(command);
          close(true);
        }}
        {...(className ? { className } : {})}
      >
        {label(labelKey ?? defaults.labelKey)}
      </MenuRow>
    );
  };
  return Object.assign(Part, { docxRow: rowId });
}

/** Rebuild the pointed-at table of contents from the document's headings. @public */
export const ContextMenuRefreshToc = defineTocCommandRow('toc.refresh', refreshToc('entire'), {
  labelKey: 'toc.refresh',
  paths: REFRESH_TOC_PATHS,
});

/** Re-resolve only the page numbers of the pointed-at table of contents. @public */
export const ContextMenuRefreshTocPageNumbers = defineTocCommandRow(
  'toc.refreshPageNumbers',
  refreshToc('pageNumbers'),
  { labelKey: 'toc.refreshPageNumbers', paths: REFRESH_TOC_PAGE_NUMBERS_PATHS }
);

/** Remove the pointed-at table of contents, with its control and heading. @public */
export const ContextMenuRemoveToc = defineTocCommandRow('toc.remove', removeToc, {
  labelKey: 'toc.remove',
  paths: DELETE_PATHS,
});

/** Fixed table-of-contents context rows, in menu order. @internal */
export const TOC_CONTEXT_ROWS = [
  ContextMenuRefreshToc,
  ContextMenuRefreshTocPageNumbers,
  ContextMenuRemoveToc,
] as const;

const selectsTable = (snapshot: EditorSnapshot) => snapshot.table != null;

/** Whether table context rows should render for the current selection. @internal */
export function useTableContextMenuVisible(): boolean {
  return useEditorState(selectsTable);
}

/** Fixed table context rows in registry order. @internal */
export const TABLE_CONTEXT_ROWS = [
  ContextMenuSelectTable,
  ContextMenuInsertRowAbove,
  ContextMenuInsertRowBelow,
  ContextMenuMoveRowUp,
  ContextMenuMoveRowDown,
  ContextMenuRepeatHeaderRow,
  ContextMenuInsertColumnLeft,
  ContextMenuInsertColumnRight,
  ContextMenuMoveColumnLeft,
  ContextMenuMoveColumnRight,
  ContextMenuDeleteTableRow,
  ContextMenuDeleteTableColumn,
  ContextMenuDeleteTable,
  ContextMenuCellVerticalAlignment,
] as const;

// ─────────────────────────────────────────────────────────────────────────────
// The host's own row
// ─────────────────────────────────────────────────────────────────────────────

/** Props for `DocxEditor.ContextMenu.Item`: a host-owned row. @public */
export interface ContextMenuItemProps {
  /**
   * Label, as a resolved STRING rather than an i18n key — the row belongs to the host's own
   * action, so the host's own catalogue resolves it. The packaged rows go the other way.
   */
  label: string;
  icon?: DocxEditorChildren;
  /** Right-aligned shortcut text, already resolved. */
  shortcut?: string;
  disabled?: boolean;
  /** Tooltip when disabled. Say why — never invent a reason the engine did not give. */
  disabledReason?: string;
  /** Checked state, for a row that toggles. Leave undefined on a row that just acts. */
  active?: boolean;
  onSelect?: () => void;
  className?: string;
}

/**
 * A host-owned context-menu row, styled and behaved like the packaged ones.
 *
 * The toolbar's `Action` for the right-click surface: no slot, no command, no engine wiring
 * — enabled state and the action are the host's, because the engine has no opinion about an
 * action it does not model. Selecting it closes the menu.
 *
 * @public
 */
export function ContextMenuItem({
  label,
  icon,
  shortcut,
  disabled,
  disabledReason,
  active,
  onSelect,
  className,
}: ContextMenuItemProps) {
  const { close } = useContextMenuContext();
  return (
    <MenuRow
      {...(icon ? { icon } : {})}
      {...(shortcut ? { shortcut } : {})}
      {...(disabled ? { disabled } : {})}
      {...(disabled && disabledReason ? { title: disabledReason } : {})}
      {...(active !== undefined ? { active } : {})}
      onSelect={() => {
        // Close first: `close(true)` returns focus to the document, and a host row that
        // opens a dialog must keep the focus that dialog takes.
        close(true);
        onSelect?.();
      }}
      {...(className ? { className } : {})}
    >
      {label}
    </MenuRow>
  );
}

/** Props for `DocxEditor.ContextMenu.Start`. @public */
export interface ContextMenuStartProps {
  children?: DocxEditorChildren;
}
