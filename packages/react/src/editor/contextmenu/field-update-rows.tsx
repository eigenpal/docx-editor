// Field update rows: shown when the right-click lands on a REF, NOTEREF, or PAGEREF field, or
// on a PAGE, NUMPAGES, or SECTIONPAGES field of the open header or footer. Each page shows its
// own page number, so an update of such a field succeeds and writes nothing.
//
// `snapshot().fieldUpdate.atSelection` says whether the selection touches such a field. Away
// from a field the rows render nothing, so most right-clicks do not show them. Each row runs
// `updateFields` as one undo step; a field that the engine cannot compute is refused with the
// engine's reason and keeps its saved result.

import { useCallback } from 'react';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import { useEditorCommand } from '../useEditorCommand';
import { useEditorState } from '../useEditorState';
import { useDocxEditor } from '../context';
import { MenuRow } from '../menu/parts';
import { useMenuLabel } from '../menu/menu-context';
import { useContextMenuContext } from './contextmenu-context';
import { chromeIcon } from '../toolbar/ToolbarButton';
import { UPDATE_FIELD_PATHS } from './contextmenu-icons';
import type { ContextMenuCommandProps } from './parts';

const selectFieldAtSelection = (snapshot: { fieldUpdate?: { readonly atSelection: boolean } }) =>
  snapshot.fieldUpdate?.atSelection ?? false;

/** Whether the selection touches a field that `updateFields` supports. @internal */
export function useFieldAtSelection(): boolean {
  return useEditorState(useCallback(selectFieldAtSelection, []), (a, b) => a === b);
}

const UPDATE_FIELD: EditorCommand = { type: 'updateFields', scope: 'selection' };
const UPDATE_ALL_FIELDS: EditorCommand = { type: 'updateFields', scope: 'document' };

function defineFieldRow<Row extends 'field.update' | 'field.updateAll'>(
  rowId: Row,
  command: EditorCommand,
  defaults: { labelKey: string; shortcutKey?: string }
) {
  const Part = ({ icon, labelKey, shortcutKey, className, hidden }: ContextMenuCommandProps) => {
    const editor = useDocxEditor();
    const { close } = useContextMenuContext();
    const label = useMenuLabel();
    const atField = useFieldAtSelection();
    const { isEnabled, disabledReason } = useEditorCommand(command);
    if (hidden || !atField) return null;
    const shortcut = shortcutKey ?? defaults.shortcutKey;
    return (
      <MenuRow
        slot={rowId}
        icon={icon ?? chromeIcon(UPDATE_FIELD_PATHS)}
        {...(shortcut ? { shortcut: label(shortcut) } : {})}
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

/** Update the REF, NOTEREF, and PAGEREF fields that the selection touches. @public */
export const ContextMenuUpdateField = defineFieldRow('field.update', UPDATE_FIELD, {
  labelKey: 'contextMenu.updateField',
  shortcutKey: 'contextMenu.updateFieldShortcut',
});

/** Update every REF, NOTEREF, and PAGEREF field in the body and the notes. @public */
export const ContextMenuUpdateAllFields = defineFieldRow('field.updateAll', UPDATE_ALL_FIELDS, {
  labelKey: 'contextMenu.updateAllFields',
});
