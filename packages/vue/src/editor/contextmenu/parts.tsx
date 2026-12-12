import { computed, defineComponent, h, type ComputedRef, type PropType, type VNode } from 'vue';
import type { DocxEditorChildren } from '../../docx-editor-children';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import {
  clipboardCommandRefusal,
  hasEditorClipboardCopy,
  numberingValueRefusal,
  readClipboardForPaste,
  tableChromeIconPaths,
} from '@docx-editor.dev/core/editor';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import { useTranslation } from '../../i18n';
import { useDocxEditor, useEditorContentElement } from '../context';
import { useEditorCommand } from '../useEditorCommand';
import { useEditorState } from '../useEditorState';
import { MenuRow, menuRowSlot } from '../menu/parts';
import { useDialogHost } from '../dialog-host';
import { useMenuLabel } from '../menu/menu-context';
import { useContextMenuContext } from './contextmenu-context';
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
 * the dialog a keyboard copy, cut, or paste shows. Call it in `setup`.
 */
function useRowExec(): (command: EditorCommand) => void {
  const editorRef = useDocxEditor();
  const imageInsert = useImageInsertOptional();
  return (command) => {
    const refusal = clipboardCommandRefusal(command, editorRef.value?.exec(command));
    if (refusal) imageInsert?.showClipboardRefusal(refusal);
  };
}

/** Props for a packaged context-menu row. @public */
export interface ContextMenuCommandProps {
  icon?: DocxEditorChildren;
  labelKey?: string;
  shortcutKey?: string;
  className?: string;
  hidden?: boolean;
}

function defineCommandRow(
  rowId: string,
  command: EditorCommand,
  defaults: { labelKey: string; shortcutKey?: string; paths: readonly string[] }
) {
  const Part = defineComponent({
    name: `ContextMenu_${rowId.replace(/\./g, '_')}`,
    props: {
      icon: { type: null as unknown as PropType<VNode>, default: undefined },
      labelKey: { type: String, default: undefined },
      shortcutKey: { type: String, default: undefined },
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
    },
    setup(props) {
      const exec = useRowExec();
      const { close } = useContextMenuContext();
      const label = useMenuLabel();
      const cmd = useEditorCommand(command as unknown as EditorCommand);
      return () => {
        if (props.hidden) return null;
        const shortcut = props.shortcutKey ?? defaults.shortcutKey;
        return (
          <MenuRow
            {...menuRowSlot(rowId)}
            icon={props.icon ?? chromeIcon(defaults.paths) ?? undefined}
            {...(shortcut ? { shortcut: label(shortcut) } : {})}
            disabled={!cmd.isEnabled.value}
            {...(cmd.disabledReason.value ? { title: cmd.disabledReason.value } : {})}
            onSelect={() => {
              exec(command);
              close(true);
            }}
            {...(props.className ? { className: props.className } : {})}
          >
            {{ default: () => label(props.labelKey ?? defaults.labelKey) }}
          </MenuRow>
        );
      };
    },
  });
  return Object.assign(Part, { docxRow: rowId });
}

/** @public */
export const ContextMenuCut = defineCommandRow(
  'edit.cut',
  { type: 'cut' },
  { labelKey: 'contextMenu.cut', shortcutKey: 'contextMenu.cutShortcut', paths: CUT_PATHS }
);

/** @public */
export const ContextMenuCopy = defineCommandRow(
  'edit.copy',
  { type: 'copy' },
  { labelKey: 'contextMenu.copy', shortcutKey: 'contextMenu.copyShortcut', paths: COPY_PATHS }
);

/** @public */
export const ContextMenuDelete = defineCommandRow(
  'edit.delete',
  { type: 'deleteText' },
  { labelKey: 'contextMenu.delete', shortcutKey: 'contextMenu.deleteShortcut', paths: DELETE_PATHS }
);

/** @public */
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

/**
 * Open the Paragraph dialog for the paragraphs at the selection: alignment, indents, spacing,
 * and the pagination settings `w:keepNext` (§17.3.1.15), `w:keepLines` (§17.3.1.14), and
 * `w:pageBreakBefore` (§17.3.1.23). The `paragraph.dialog` slot's probe gives the enabled state.
 * In the default set after the format painter rows. Hidden while a picture, shape, or chart is
 * selected. @public
 */
export const ContextMenuParagraph = Object.assign(
  defineComponent({
    name: 'ContextMenuParagraph',
    props: {
      icon: { type: null as unknown as PropType<VNode>, default: undefined },
      labelKey: { type: String, default: undefined },
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
    },
    setup(props) {
      const { close } = useContextMenuContext();
      const label = useMenuLabel();
      const dialogs = useDialogHost();
      const cmd = useEditorCommand('paragraph.dialog');
      // A selected picture, shape, or chart: the menu acts on it, not on its paragraph.
      const drawing = useEditorState(
        (snapshot) => snapshot.image !== null || snapshot.chart !== null
      );
      return () => {
        if (props.hidden || !dialogs || drawing.value) return null;
        return (
          <MenuRow
            {...menuRowSlot('paragraph.dialog')}
            icon={
              props.icon ?? chromeIcon(chromeControlForSlot('paragraph.dialog')?.paths) ?? undefined
            }
            disabled={!cmd.isEnabled.value}
            {...(cmd.disabledReason.value ? { title: cmd.disabledReason.value } : {})}
            {...(props.className ? { class: props.className } : {})}
            onSelect={() => {
              // Focus goes back to the document first, so closing the dialog returns it there.
              close(true);
              dialogs.open('paragraph');
            }}
          >
            {{ default: () => label(props.labelKey ?? 'dialogs.paragraph.menuRow') }}
          </MenuRow>
        );
      };
    },
  }),
  { docxRow: 'paragraph.dialog' }
);

const ORDERED_LIST: EditorCommand = { type: 'toggleList', kind: 'ordered' };

/** Whether the selection is a numbered list, which earns the numbering rows. @internal */
export function useNumberedListAtSelection(): ComputedRef<boolean> {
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
  defineComponent({
    name: 'ContextMenuSetNumberingValue',
    props: {
      icon: { type: null as unknown as PropType<VNode>, default: undefined },
      labelKey: { type: String, default: undefined },
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
    },
    setup(props) {
      const { close } = useContextMenuContext();
      const label = useMenuLabel();
      const dialogs = useDialogHost();
      const editor = useDocxEditor();
      const { t } = useTranslation();
      // Asked again on every editor change, as a command row's state is.
      const snapshot = useEditorState((value) => value);
      const reason = computed(() => {
        void snapshot.value;
        return numberingValueRefusal(editor.value?.query({ type: 'listNumberingValue' }) ?? null);
      });
      return () => {
        if (props.hidden || !dialogs) return null;
        const disabledReason = reason.value
          ? (localizeDisabledReason(reason.value, t) ?? reason.value)
          : null;
        return (
          <MenuRow
            {...menuRowSlot('list.setNumberingValue')}
            icon={
              props.icon ?? chromeIcon(chromeControlForSlot('list.numbered')?.paths) ?? undefined
            }
            disabled={reason.value !== null}
            {...(disabledReason ? { title: disabledReason } : {})}
            {...(props.className ? { class: props.className } : {})}
            onSelect={() => {
              // Focus goes back to the document first, so closing the dialog returns it there.
              close(true);
              dialogs.open('numberingValue');
            }}
          >
            {{ default: () => label(props.labelKey ?? 'contextMenu.setNumberingValue') }}
          </MenuRow>
        );
      };
    },
  }),
  { docxRow: 'list.setNumberingValue' }
);

/** @public */
export const ContextMenuPaste = defineComponent({
  name: 'ContextMenuPaste',
  props: {
    icon: { type: null as unknown as PropType<VNode>, default: undefined },
    labelKey: { type: String, default: undefined },
    shortcutKey: { type: String, default: undefined },
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
  },
  setup(props) {
    const exec = useRowExec();
    const contentElement = useEditorContentElement();
    const { close, clipboardRefusal, reportClipboardRefusal } = useContextMenuContext();
    const label = useMenuLabel();
    const cmd = useEditorCommand({ type: 'paste', text: ' ' });
    return () => {
      if (props.hidden) return null;
      // A refused read leaves the row live while the editor's own copy can still paste.
      const blocked =
        clipboardRefusal !== null && !hasEditorClipboardCopy(contentElement.value ?? null);
      const title = (blocked ? clipboardRefusal : null) ?? cmd.disabledReason.value;
      return (
        <MenuRow
          {...menuRowSlot('edit.paste')}
          icon={props.icon ?? chromeIcon(PASTE_PATHS) ?? undefined}
          shortcut={label(props.shortcutKey ?? 'contextMenu.pasteShortcut')}
          disabled={!cmd.isEnabled.value || blocked}
          {...(title ? { title } : {})}
          onSelect={() => {
            // Close first: the read can wait on a browser permission prompt, and a menu
            // left open over it looks stuck. The read still starts inside this click.
            close(true);
            void (async () => {
              try {
                const { text, html } = await readClipboardForPaste(contentElement.value);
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
          {...(props.className ? { className: props.className } : {})}
        >
          {{ default: () => label(props.labelKey ?? 'contextMenu.paste') }}
        </MenuRow>
      );
    };
  },
});

ContextMenuPaste.docxRow = 'edit.paste' as const;

/**
 * Paste the clipboard's plain text as if typed, whatever richer flavours it holds — the
 * Cmd+Shift+V twin as a menu row.
 *
 * @public
 */
export const ContextMenuPasteWithoutFormatting = defineComponent({
  name: 'ContextMenuPasteWithoutFormatting',
  props: {
    icon: { type: null as unknown as PropType<VNode>, default: undefined },
    labelKey: { type: String, default: undefined },
    shortcutKey: { type: String, default: undefined },
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
  },
  setup(props) {
    const exec = useRowExec();
    const contentElement = useEditorContentElement();
    const { close, clipboardRefusal, reportClipboardRefusal } = useContextMenuContext();
    const label = useMenuLabel();
    const cmd = useEditorCommand({ type: 'pasteWithoutFormatting', text: ' ' });
    return () => {
      if (props.hidden) return null;
      // A refused read leaves the row live while the editor's own copy can still paste.
      const blocked =
        clipboardRefusal !== null &&
        !hasEditorClipboardCopy(contentElement.value ?? null, { plainText: true });
      const title = (blocked ? clipboardRefusal : null) ?? cmd.disabledReason.value;
      return (
        <MenuRow
          {...menuRowSlot('edit.pasteWithoutFormatting')}
          icon={props.icon ?? chromeIcon(PASTE_PATHS) ?? undefined}
          shortcut={label(props.shortcutKey ?? 'contextMenu.pasteWithoutFormattingShortcut')}
          disabled={!cmd.isEnabled.value || blocked}
          {...(title ? { title } : {})}
          onSelect={() => {
            // Close first: the read can wait on a browser permission prompt, and a menu
            // left open over it looks stuck. The read still starts inside this click.
            close(true);
            void (async () => {
              try {
                const { text } = await readClipboardForPaste(contentElement.value, {
                  plainText: true,
                });
                if (text) exec({ type: 'pasteWithoutFormatting', text });
              } catch (error) {
                reportClipboardRefusal(
                  error instanceof Error ? error.message : 'the clipboard is not readable'
                );
              }
            })();
          }}
          {...(props.className ? { className: props.className } : {})}
        >
          {{ default: () => label(props.labelKey ?? 'contextMenu.pasteWithoutFormatting') }}
        </MenuRow>
      );
    };
  },
});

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

/** @public */
export interface ContextMenuTableRowProps extends ContextMenuCommandProps {
  destructive?: boolean;
}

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

function defineTableCommandRow(rowId: string, command: EditorCommand, defaults: TableRowDefaults) {
  const plural = defaults.plural;
  const Part = defineComponent({
    name: `ContextMenuTable_${rowId.replace(/\./g, '_')}`,
    props: {
      icon: { type: null as unknown as PropType<VNode>, default: undefined },
      labelKey: { type: String, default: undefined },
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
      destructive: { type: Boolean, default: undefined },
    },
    setup(props) {
      const { close } = useContextMenuContext();
      const label = useMenuLabel();
      const tableVisible = useTableContextMenuVisible();
      const cmd = useEditorCommand(command as unknown as EditorCommand);
      const several = useEditorState(
        (snapshot) => plural !== undefined && (snapshot.table?.[plural.by] ?? 1) > 1,
        (a, b) => a === b
      );
      return () => {
        if (props.hidden || !tableVisible.value) return null;
        const destructive = props.destructive ?? defaults.destructive;
        const defaultKey = several.value && plural ? plural.labelKey : defaults.labelKey;
        return (
          <MenuRow
            {...menuRowSlot(rowId)}
            icon={props.icon ?? chromeIcon(defaults.paths) ?? undefined}
            disabled={!cmd.isEnabled.value}
            {...(defaults.toggle ? { active: cmd.isActive.value } : {})}
            {...(cmd.disabledReason.value ? { title: cmd.disabledReason.value } : {})}
            class={`${destructive ? 'docx-table-chrome__destructive-row' : ''}${props.className ? ` ${props.className}` : ''}`}
            onSelect={() => {
              if (cmd.execute()) close(true);
            }}
          >
            {{ default: () => label(props.labelKey ?? defaultKey) }}
          </MenuRow>
        );
      };
    },
  });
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

/** @public */
export const ContextMenuInsertRowAbove = defineTableCommandRow(
  'table.insertRowAbove',
  { type: 'insertRow', where: 'above' },
  { labelKey: 'table.insertRowAbove', paths: tableChromeIconPaths('table_rows') }
);

/** @public */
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

/** @public */
export const ContextMenuInsertColumnLeft = defineTableCommandRow(
  'table.insertColumnLeft',
  { type: 'insertColumn', where: 'left' },
  { labelKey: 'table.insertColumnLeft', paths: tableChromeIconPaths('view_column') }
);

/** @public */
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
  defineComponent({
    name: 'ContextMenuTable_table_splitCell',
    props: {
      icon: { type: null as unknown as PropType<VNode>, default: undefined },
      labelKey: { type: String, default: undefined },
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
    },
    setup(props) {
      const { close } = useContextMenuContext();
      const label = useMenuLabel();
      const tableVisible = useTableContextMenuVisible();
      const dialogs = useDialogHost();
      // The slot's probe answers whether the cell splits; the dialog picks the counts.
      const cmd = useEditorCommand('table.splitCell');
      return () => {
        if (props.hidden || !tableVisible.value || !dialogs) return null;
        return (
          <MenuRow
            {...menuRowSlot('table.splitCell')}
            icon={props.icon ?? chromeIcon(tableChromeIconPaths('call_split')) ?? undefined}
            disabled={!cmd.isEnabled.value}
            {...(cmd.disabledReason.value ? { title: cmd.disabledReason.value } : {})}
            {...(props.className ? { class: props.className } : {})}
            onSelect={() => {
              // Focus goes back to the document first, so closing the dialog returns it there.
              close(true);
              dialogs.open('splitCell');
            }}
          >
            {{ default: () => label(props.labelKey ?? 'table.splitCell') }}
          </MenuRow>
        );
      };
    },
  }),
  { docxRow: 'table.splitCell' }
);

/** @public */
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

/** @public */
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

/** @public */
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
  { alignment: 'top', labelKey: 'tableAdvanced.top', icon: 'vertical_align_top' },
  { alignment: 'center', labelKey: 'tableAdvanced.middle', icon: 'vertical_align_center' },
  { alignment: 'bottom', labelKey: 'tableAdvanced.bottom', icon: 'vertical_align_bottom' },
] as const;

/** @public */
export const ContextMenuCellVerticalAlignment = defineComponent({
  name: 'ContextMenuCellVerticalAlignment',
  props: {
    hidden: { type: Boolean, default: undefined },
  },
  setup(props) {
    const { close } = useContextMenuContext();
    const label = useMenuLabel();
    const tableVisible = useTableContextMenuVisible();
    const top = useEditorCommand({ type: 'setTableCellVerticalAlignment', alignment: 'top' });
    const center = useEditorCommand({
      type: 'setTableCellVerticalAlignment',
      alignment: 'center',
    });
    const bottom = useEditorCommand({
      type: 'setTableCellVerticalAlignment',
      alignment: 'bottom',
    });
    const states = [top, center, bottom] as const;
    return () => {
      if (props.hidden || !tableVisible.value) return null;
      return (
        <div class="docx-contextmenu__table-align">
          <span class="docx-contextmenu__table-align-label">
            {label('tableAdvanced.verticalAlignment')}
          </span>
          <div
            class="docx-contextmenu__table-align-buttons"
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
                  title={state.disabledReason.value ?? label(item.labelKey)}
                  aria-disabled={!state.isEnabled.value}
                  class="docx-contextmenu__table-align-button"
                  onMousedown={(event) => {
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
    };
  },
});

ContextMenuCellVerticalAlignment.docxRow = 'table.cellVerticalAlignment' as const;

/** The right-clicked table of contents in a command; without an id, the engine picks one. */
const withToc = (tocId: string | null) => (tocId ? { tocId } : {});
const refreshToc =
  (mode: 'entire' | 'pageNumbers') =>
  (tocId: string | null): EditorCommand => ({ type: 'refreshToc', mode, ...withToc(tocId) });
const removeToc = (tocId: string | null): EditorCommand => ({
  type: 'removeToc',
  ...withToc(tocId),
});

function defineTocCommandRow(
  rowId: string,
  commandOf: (tocId: string | null) => EditorCommand,
  defaults: { labelKey: string; paths: readonly string[] }
) {
  const Part = defineComponent({
    name: `ContextMenuToc_${rowId.replace(/\./g, '_')}`,
    props: {
      icon: { type: null as unknown as PropType<VNode>, default: undefined },
      labelKey: { type: String, default: undefined },
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
    },
    setup(props) {
      const editorRef = useDocxEditor();
      const { close, tocId } = useContextMenuContext();
      const label = useMenuLabel();
      const command = computed(() => commandOf(tocId));
      const cmd = useEditorCommand(command as unknown as EditorCommand);
      return () => {
        if (props.hidden || tocId === null) return null;
        return (
          <MenuRow
            {...menuRowSlot(rowId)}
            icon={props.icon ?? chromeIcon(defaults.paths) ?? undefined}
            disabled={!cmd.isEnabled.value}
            {...(cmd.disabledReason.value ? { title: cmd.disabledReason.value } : {})}
            onSelect={() => {
              editorRef.value?.exec(command.value);
              close(true);
            }}
            {...(props.className ? { className: props.className } : {})}
          >
            {{ default: () => label(props.labelKey ?? defaults.labelKey) }}
          </MenuRow>
        );
      };
    },
  });
  return Object.assign(Part, { docxRow: rowId });
}

/** @public */
export const ContextMenuRefreshToc = defineTocCommandRow('toc.refresh', refreshToc('entire'), {
  labelKey: 'toc.refresh',
  paths: REFRESH_TOC_PATHS,
});

/** @public */
export const ContextMenuRefreshTocPageNumbers = defineTocCommandRow(
  'toc.refreshPageNumbers',
  refreshToc('pageNumbers'),
  { labelKey: 'toc.refreshPageNumbers', paths: REFRESH_TOC_PAGE_NUMBERS_PATHS }
);

/** @public */
export const ContextMenuRemoveToc = defineTocCommandRow('toc.remove', removeToc, {
  labelKey: 'toc.remove',
  paths: DELETE_PATHS,
});

/** @internal */
export const TOC_CONTEXT_ROWS = [
  ContextMenuRefreshToc,
  ContextMenuRefreshTocPageNumbers,
  ContextMenuRemoveToc,
] as const;

/** @internal */
export function useTableContextMenuVisible() {
  return useEditorState(
    (snapshot) => snapshot.table != null,
    (a, b) => a === b
  );
}

/** @internal */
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

/** @public */
export interface ContextMenuItemProps {
  label: string;
  icon?: DocxEditorChildren;
  shortcut?: string;
  disabled?: boolean;
  disabledReason?: string;
  active?: boolean;
  onSelect?: () => void;
  className?: string;
}

/** @public */
export const ContextMenuItem = defineComponent({
  name: 'ContextMenuItem',
  props: {
    label: { type: String, required: true },
    icon: { type: null as unknown as PropType<VNode>, default: undefined },
    shortcut: { type: String, default: undefined },
    disabled: { type: Boolean, default: undefined },
    disabledReason: { type: String, default: undefined },
    active: { type: Boolean, default: undefined },
    onSelect: { type: Function as PropType<() => void>, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props) {
    const { close } = useContextMenuContext();
    return () =>
      h(
        MenuRow,
        {
          ...(props.icon ? { icon: props.icon } : {}),
          ...(props.shortcut ? { shortcut: props.shortcut } : {}),
          ...(props.disabled ? { disabled: props.disabled } : {}),
          ...(props.disabled && props.disabledReason ? { title: props.disabledReason } : {}),
          ...(props.active !== undefined ? { active: props.active } : {}),
          onSelect: () => {
            // Close first: see the React twin.
            close(true);
            props.onSelect?.();
          },
          ...(props.className ? { className: props.className } : {}),
        },
        { default: () => props.label }
      );
  },
});

/** Props for `DocxEditor.ContextMenu.Start`. @public */
export interface ContextMenuStartProps {
  children?: DocxEditorChildren;
}
