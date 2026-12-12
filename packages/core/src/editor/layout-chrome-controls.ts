import { GENERATED_ICON_PATHS } from './generated-icon-paths.ts';

/**
 * Document layout settings. Contextual: the packaged chrome places these rows in the Format
 * menu, not in the formatting bar.
 */
export const LAYOUT_CHROME_GROUP = {
  id: 'layout',
  labelKey: 'formattingBar.groups.layout',
  contextual: true,
  controls: [
    {
      // Automatic hyphenation for the whole document: `w:autoHyphenation` (ECMA-376 Part 1,
      // §17.15.1.10). A checkable row, checked while the setting is on. One undoable settings
      // edit; never a tracked change. `hyphenation-chrome.ts` owns its state and its press.
      id: 'hyphenation',
      labelKey: 'layout.hyphenation',
      paths: GENERATED_ICON_PATHS['wrap_text'],
      state: { kind: 'command' },
    },
  ],
} as const;
