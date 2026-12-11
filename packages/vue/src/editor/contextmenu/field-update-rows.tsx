// Field update rows, the Vue twin of the React parts: shown when the right-click lands on a
// REF, NOTEREF, or PAGEREF field, or on a PAGE, NUMPAGES, or SECTIONPAGES field of the open
// header or footer. `snapshot().fieldUpdate.atSelection` says whether the
// selection touches such a field; away from a field the rows render nothing.

import { defineComponent, type PropType, type VNode } from 'vue';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import { useDocxEditor } from '../context';
import { useEditorCommand } from '../useEditorCommand';
import { useEditorState } from '../useEditorState';
import { MenuRow, menuRowSlot } from '../menu/parts';
import { useMenuLabel } from '../menu/menu-context';
import { useContextMenuContext } from './contextmenu-context';
import { UPDATE_FIELD_PATHS } from './contextmenu-icons';
import { chromeIcon } from '../toolbar/ToolbarButton';

/** Whether the selection touches a field that `updateFields` supports. @internal */
export function useFieldAtSelection() {
  return useEditorState(
    (snapshot: { fieldUpdate?: { readonly atSelection: boolean } }) =>
      snapshot.fieldUpdate?.atSelection ?? false,
    (a, b) => a === b
  );
}

const rowProps = {
  icon: { type: null as unknown as PropType<VNode>, default: undefined },
  labelKey: { type: String, default: undefined },
  shortcutKey: { type: String, default: undefined },
  className: { type: String, default: undefined },
  hidden: { type: Boolean, default: undefined },
};

function defineFieldRow<Row extends 'field.update' | 'field.updateAll'>(
  name: string,
  rowId: Row,
  command: EditorCommand,
  defaults: { labelKey: string; shortcutKey?: string }
) {
  return Object.assign(
    defineComponent({
      name,
      props: rowProps,
      setup(props) {
        const editorRef = useDocxEditor();
        const { close } = useContextMenuContext();
        const label = useMenuLabel();
        const atField = useFieldAtSelection();
        const cmd = useEditorCommand(command);
        return () => {
          if (props.hidden || !atField.value) return null;
          const shortcut = props.shortcutKey ?? defaults.shortcutKey;
          return (
            <MenuRow
              {...menuRowSlot(rowId)}
              icon={props.icon ?? chromeIcon(UPDATE_FIELD_PATHS) ?? undefined}
              {...(shortcut ? { shortcut: label(shortcut) } : {})}
              disabled={!cmd.isEnabled.value}
              {...(cmd.disabledReason.value ? { title: cmd.disabledReason.value } : {})}
              onSelect={() => {
                editorRef.value?.exec(command);
                close(true);
              }}
              {...(props.className ? { className: props.className } : {})}
            >
              {{ default: () => label(props.labelKey ?? defaults.labelKey) }}
            </MenuRow>
          );
        };
      },
    }),
    { docxRow: rowId }
  );
}

/** Update the REF, NOTEREF, and PAGEREF fields that the selection touches. @public */
export const ContextMenuUpdateField = defineFieldRow(
  'ContextMenuUpdateField',
  'field.update',
  { type: 'updateFields', scope: 'selection' },
  { labelKey: 'contextMenu.updateField', shortcutKey: 'contextMenu.updateFieldShortcut' }
);

/** Update every REF, NOTEREF, and PAGEREF field in the body and the notes. @public */
export const ContextMenuUpdateAllFields = defineFieldRow(
  'ContextMenuUpdateAllFields',
  'field.updateAll',
  { type: 'updateFields', scope: 'document' },
  { labelKey: 'contextMenu.updateAllFields' }
);
