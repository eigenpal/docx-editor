// Dialog slots of the chrome registry, split out of `toolbar-commands.ts` to keep it under its
// line cap.

import type { ChromeSlotId } from './chrome-controls.ts';

/**
 * Why a dialog slot cannot run as a command, naming the public way to open the dialog. The
 * engine can judge the slot, but the values come from a dialog the host renders.
 */
export const DIALOG_SLOT_REASONS: Partial<Record<ChromeSlotId, string>> = {
  'file.pageSetup':
    'page setup is not a command; render DocxEditor.PageSetupDialog with open and onClose',
  'paragraph.dialog':
    'the paragraph dialog is not a command; render DocxEditor.ParagraphDialog with open and onClose',
  'insert.pageNumbers':
    'page numbers is not a command; render DocxEditor.PageNumbersDialog with open and onClose',
};
