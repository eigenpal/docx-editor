// Insert › Watermark and Insert › Page numbers. Kept in their own file, so the menu parts file
// stays under its line cap.

import { defineComponent } from 'vue';
import { chromeProbeForSlot } from '@docx-editor.dev/core/editor';
import { useEditorCommand } from '../useEditorCommand';
import { chromeControlForSlot, chromeIcon } from '../toolbar/ToolbarButton';
import { useMenuContext, useMenuLabel } from './menu-context';
import { MenuRow, menuRowSlot } from './parts';

/** The Insert menu slots that open a dialog, by the menu context handler that opens it. */
const DIALOG_HANDLERS = {
  'insert.watermark': 'onWatermarkDialog',
  'insert.pageNumbers': 'onPageNumbersDialog',
} as const;

type InsertDialogSlot = keyof typeof DIALOG_HANDLERS;

/**
 * An Insert menu row that opens a dialog. The Vue twin of the React row.
 *
 * No fixed command to dispatch, so the row asks through the slot's probe and is disabled with
 * the engine's own words on a document it cannot rewrite.
 */
function defineDialogRow(slot: InsertDialogSlot) {
  return defineComponent({
    name: `Menu_${slot.replace('.', '_')}`,
    props: {
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
    },
    setup(props) {
      const command = useEditorCommand(chromeProbeForSlot(slot)!);
      const menuContext = useMenuContext();
      const label = useMenuLabel();
      return () => {
        if (props.hidden) return null;
        const context = menuContext.value;
        const engineReason = command.disabledReason.value;
        const control = chromeControlForSlot(slot);
        const open = context[DIALOG_HANDLERS[slot]];
        const enabled = command.isEnabled.value && !!open;
        return (
          <MenuRow
            {...menuRowSlot(slot)}
            icon={chromeIcon(control?.paths) ?? undefined}
            disabled={!enabled}
            {...(engineReason ? { title: engineReason } : {})}
            selectHandler={() => {
              open?.();
              context.setOpenMenu(null);
            }}
            {...(props.className ? { className: props.className } : {})}
          >
            {{ default: () => label(control?.labelKey ?? slot) }}
          </MenuRow>
        );
      };
    },
  });
}

/** Insert › Watermark, so a host can hide it or place it elsewhere by name. @public */
export const MenuWatermark = Object.assign(defineDialogRow('insert.watermark'), {
  docxSlot: 'insert.watermark' as const,
});

/** Insert › Page numbers, so a host can hide it or place it elsewhere by name. @public */
export const MenuPageNumbers = Object.assign(defineDialogRow('insert.pageNumbers'), {
  docxSlot: 'insert.pageNumbers' as const,
});
