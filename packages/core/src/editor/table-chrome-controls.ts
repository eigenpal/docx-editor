// The contextual table group of the chrome registry, and the commands of its plain slots.

import type { EditorCommand } from '../contracts/editor.ts';
import type { ChromeSlotId } from './chrome-controls.ts';
import { GENERATED_ICON_PATHS } from './generated-icon-paths.ts';
import { TABLE_MOVE_SLOT_COMMANDS } from './table-move-plan.ts';

export const TABLE_CHROME_GROUP = {
  id: 'table',
  labelKey: 'formattingBar.groups.table',
  contextual: true,
  controls: [
    {
      id: 'insert',
      labelKey: 'toolbar.table',
      paths: GENERATED_ICON_PATHS['table'],
      state: { kind: 'command' },
    },
    {
      id: 'borderTarget',
      shape: 'dropdown',
      labelKey: 'table.borders.tooltip',
      paths: GENERATED_ICON_PATHS['border_all'],
      state: { kind: 'value' },
    },
    {
      id: 'borderColor',
      shape: 'colorSplit',
      swatch: '#000000',
      labelKey: 'table.borderColor',
      paths: GENERATED_ICON_PATHS['border_color'],
      state: { kind: 'value' },
    },
    {
      id: 'borderStyle',
      shape: 'dropdown',
      labelKey: 'table.borders.styleAriaLabel',
      paths: GENERATED_ICON_PATHS['border_horizontal'],
      state: { kind: 'value' },
    },
    {
      id: 'borderWidth',
      shape: 'dropdown',
      labelKey: 'table.borderWidth',
      paths: GENERATED_ICON_PATHS['line_weight'],
      state: { kind: 'value' },
    },
    {
      id: 'cellFill',
      shape: 'colorSplit',
      swatch: '#ffffff',
      labelKey: 'table.cellFillColor',
      paths: GENERATED_ICON_PATHS['format_color_fill'],
      state: { kind: 'value' },
    },
    {
      id: 'mergeCells',
      labelKey: 'table.mergeCells',
      paths: GENERATED_ICON_PATHS['call_merge'],
      state: { kind: 'command' },
    },
    // Opens the Split Cells dialog, which supplies the counts; see `chromeProbeForSlot`.
    {
      id: 'splitCell',
      labelKey: 'table.splitCell',
      paths: GENERATED_ICON_PATHS['call_split'],
      state: { kind: 'command' },
    },
    // Repeats the selected top rows as header rows (`w:tblHeader`, ECMA-376 Part 1 17.4.49).
    // Pressed when every selected row repeats; see `table-header-rows.ts`.
    {
      id: 'headerRow',
      labelKey: 'table.repeatHeaderRow',
      paths: GENERATED_ICON_PATHS['table_rows'],
      state: { kind: 'command' },
    },
    // Row and column moves: in the packaged context menu, not the default table bar.
    // Alt+Shift+Up/Down (Control+Shift on macOS) run the row pair from the keyboard.
    {
      id: 'moveRowUp',
      labelKey: 'table.moveRowUp',
      paths: GENERATED_ICON_PATHS['arrow_upward'],
      state: { kind: 'command' },
    },
    {
      id: 'moveRowDown',
      labelKey: 'table.moveRowDown',
      paths: GENERATED_ICON_PATHS['arrow_downward'],
      state: { kind: 'command' },
    },
    {
      id: 'moveColumnLeft',
      labelKey: 'table.moveColumnLeft',
      paths: GENERATED_ICON_PATHS['arrow_back'],
      state: { kind: 'command' },
    },
    {
      id: 'moveColumnRight',
      labelKey: 'table.moveColumnRight',
      paths: GENERATED_ICON_PATHS['arrow_forward'],
      state: { kind: 'command' },
    },
  ],
} as const;

/** The table slots that run one fixed command; a row in `SLOT_COMMANDS`. */
export const TABLE_SLOT_COMMANDS: Partial<Record<ChromeSlotId, EditorCommand>> = {
  'table.mergeCells': { type: 'mergeCells' },
  'table.headerRow': { type: 'toggleHeaderRow' },
  ...TABLE_MOVE_SLOT_COMMANDS,
};
