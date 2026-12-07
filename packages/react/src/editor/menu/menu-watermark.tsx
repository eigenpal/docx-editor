// Insert › Watermark and Insert › Page numbers. Kept in their own file, so the menu parts file
// stays under its line cap.

import { chromeProbeForSlot } from '@docx-editor.dev/core/editor';
import { useEditorCommand } from '../useEditorCommand';
import { chromeControlForSlot, chromeIcon } from '../toolbar/ToolbarButton';
import { useMenuContext, useMenuLabel } from './menu-context';
import { MenuRow, type MenuActionProps } from './parts';

/**
 * The Watermark dialog, from the Insert menu.
 *
 * Same shape as page setup: no fixed command to dispatch, so the row asks through the
 * slot's probe and is disabled with the engine's own words on a document it cannot rewrite.
 */
/** The Insert menu slots that open a dialog, by the menu context handler that opens it. */
const DIALOG_HANDLERS = {
  'insert.watermark': 'onWatermarkDialog',
  'insert.pageNumbers': 'onPageNumbersDialog',
} as const;

type InsertDialogSlot = keyof typeof DIALOG_HANDLERS;

/** The slots {@link InsertDialogRow} renders. @internal */
export const INSERT_DIALOG_SLOTS: ReadonlySet<string> = new Set(Object.keys(DIALOG_HANDLERS));

/** An Insert menu row that opens a dialog. @internal */
export function InsertDialogRow({
  slot,
  className,
  hidden,
}: MenuActionProps & { readonly slot: string }) {
  const id = slot as InsertDialogSlot;
  const { isEnabled: engineOk, disabledReason: engineReason } = useEditorCommand(
    chromeProbeForSlot(id)!
  );
  const context = useMenuContext();
  const label = useMenuLabel();
  if (hidden) return null;
  const control = chromeControlForSlot(id);
  const open = context[DIALOG_HANDLERS[id]];
  const enabled = engineOk && !!open;
  return (
    <MenuRow
      slot={id}
      icon={chromeIcon(control?.paths)}
      disabled={!enabled}
      {...(engineReason ? { title: engineReason } : {})}
      onSelect={() => {
        open?.();
        context.setOpenMenu(null);
      }}
      {...(className ? { className } : {})}
    >
      {label(control?.labelKey ?? id)}
    </MenuRow>
  );
}

function MenuWatermarkImpl(props: MenuActionProps) {
  return <InsertDialogRow {...props} slot="insert.watermark" />;
}

/** Insert › Page numbers, so a host can hide it or place it elsewhere by name. @public */
export const MenuPageNumbers = Object.assign(
  (props: MenuActionProps) => <InsertDialogRow {...props} slot="insert.pageNumbers" />,
  {
    docxSlot: 'insert.pageNumbers' as const,
  }
);

/** Insert › Watermark, so a host can hide it or place it elsewhere by name. @public */
export const MenuWatermark = Object.assign(MenuWatermarkImpl, {
  docxSlot: 'insert.watermark' as const,
});
