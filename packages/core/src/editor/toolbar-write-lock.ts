// The toolbar's write-lock status: what the bar shows while the editor refuses edits at the
// selection (`snapshot().writeLock`). The bar disables its editing controls in that state, and
// a reader whose caret is out of view, for example in a table of contents several pages up,
// otherwise sees a disabled bar with no reason. Both adapters render it from these values.

import { GENERATED_ICON_PATHS } from './generated-icon-paths.ts';

/**
 * The lock glyph of the toolbar's write-lock status. Its short label is the i18n key
 * `toolbar.writeLock.<code>`. @internal
 */
export const TOOLBAR_WRITE_LOCK_ICON: readonly string[] = GENERATED_ICON_PATHS['lock'] ?? [];
