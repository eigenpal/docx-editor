// The Review > Language row: a submenu of languages when the engine can set one, a plain
// disabled row with the engine's reason when it cannot. A pick sets `w:lang/@w:val`
// (ECMA-376 Part 1, §17.3.2.20) on the selection and closes the menu bar. The rows come from the
// Root's `languages` prop, or the core list; the languages that hyphenate show a muted word.

import type { ReactElement } from 'react';
import type { ChromeMenuItemEntry } from '@docx-editor.dev/core/editor';
import { useTranslation } from '../../i18n';
import { useLanguagePicker } from '../language-options-context';
import { chromeControlForSlot } from '../toolbar/ToolbarButton';
import { useMenuContext } from './menu-context';
import { MenuItem, MenuRow, MenuSubmenu } from './parts';

/** The Review > Language row of the menu bar. */
export function MenuLanguagePicker({ entry }: { entry: ChromeMenuItemEntry }): ReactElement {
  const picker = useLanguagePicker();
  const { setOpenMenu } = useMenuContext();
  const { t } = useTranslation();
  const control = chromeControlForSlot(entry.slot);
  if (!picker.isEnabled)
    return (
      <MenuItem slotId={entry.slot} {...(entry.labelKey ? { labelKey: entry.labelKey } : {})} />
    );
  return (
    <MenuSubmenu
      labelKey={entry.labelKey ?? control?.labelKey ?? entry.slot}
      paths={control?.paths}
    >
      {picker.options.map((option) => (
        <MenuRow
          key={option.tag}
          slot={entry.slot}
          data-value={option.tag}
          active={option.selected}
          selected
          onSelect={() => {
            picker.setValue(option.tag);
            setOpenMenu(null);
          }}
        >
          {option.label}
          {option.hyphenates ? (
            <span className="docx-language__hint">{t('language.hyphenates')}</span>
          ) : null}
        </MenuRow>
      ))}
    </MenuSubmenu>
  );
}
