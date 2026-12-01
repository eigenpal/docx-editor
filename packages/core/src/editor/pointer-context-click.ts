// The press that opens the context menu without the secondary button.

import { isApplePlatform } from '@docx-editor.dev/i18n';

/**
 * On Apple platforms, Control with the primary button opens the context menu, as a
 * right-click does. The browser still reports it as a primary press (`button` 0), so every
 * reader of primary presses must exclude it.
 */
export function isContextClick(event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey'>): boolean {
  return event.button === 0 && event.ctrlKey && !event.metaKey && isApplePlatform();
}
