// The Insert menu of `CHROME_MENUS`, split out of `chrome-controls.ts` to keep it under its
// line cap. `chrome-controls.ts` places it in bar order.

import { GENERATED_ICON_PATHS } from './generated-icon-paths.ts';
import type { ChromeMenu } from './chrome-menu-entries.ts';

/**
 * The Insert menu: objects, notes, breaks, fields, the table of contents, bookmarks, headers,
 * and footers.
 */
export const INSERT_MENU: ChromeMenu = {
  id: 'insert',
  labelKey: 'toolbar.insert',
  // `image.insert` opens the adapters' shared file picker; the row dispatches through the
  // same slot as `DocxEditor.Toolbar.ImageInsert`, so a host that wants a different picker
  // still replaces one part, not a second registry.
  entries: [
    { kind: 'item', slot: 'image.insert' },
    { kind: 'item', slot: 'insert.textBox' },
    { kind: 'item', slot: 'insert.chart', picker: 'chartType' },
    { kind: 'item', slot: 'table.insert', picker: 'tableGrid' },
    { kind: 'separator' },
    { kind: 'item', slot: 'insert.footnote' },
    { kind: 'item', slot: 'insert.endnote' },
    { kind: 'separator' },
    {
      kind: 'submenu',
      labelKey: 'toolbar.break',
      paths: GENERATED_ICON_PATHS['page_break'],
      items: [
        { kind: 'item', slot: 'insert.pageBreak' },
        { kind: 'item', slot: 'insert.sectionBreakNextPage' },
        { kind: 'item', slot: 'insert.sectionBreakContinuous' },
      ],
    },
    { kind: 'item', slot: 'insert.toc' },
    { kind: 'item', slot: 'insert.refreshToc' },
    { kind: 'item', slot: 'insert.bookmark', shortcutKey: 'toolbar.bookmarkShortcut' },
    { kind: 'item', slot: 'insert.goToBookmark' },
    { kind: 'separator' },
    { kind: 'item', slot: 'insert.header' },
    { kind: 'item', slot: 'insert.footer' },
    { kind: 'item', slot: 'insert.pageNumbers' },
    { kind: 'item', slot: 'insert.watermark' },
  ],
};
