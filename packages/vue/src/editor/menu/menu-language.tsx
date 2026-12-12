// The Review > Language row: a submenu of languages when the engine can set one, a plain
// disabled row with the engine's reason when it cannot. A pick sets `w:lang/@w:val`
// (ECMA-376 Part 1, §17.3.2.20) on the selection and closes the menu bar. The rows come from the
// Root's `languages` prop, or the core list; the languages that hyphenate show a muted word.

import { defineComponent, type PropType } from 'vue';
import type { ChromeMenuItemEntry } from '@docx-editor.dev/core/editor';
import { useTranslation } from '../../i18n';
import { useLanguagePicker } from '../language-options-context';
import { chromeControlForSlot } from '../toolbar/ToolbarButton';
import { useMenuContext } from './menu-context';
import { MenuItem, MenuRow } from './parts';
import { MenuSubmenu } from './menu-flyouts';

/** The Review > Language row of the menu bar. */
export const MenuLanguagePicker = defineComponent({
  name: 'MenuLanguagePicker',
  props: {
    entry: { type: Object as PropType<ChromeMenuItemEntry>, required: true },
  },
  setup(props) {
    const picker = useLanguagePicker();
    const menuContext = useMenuContext();
    const { t } = useTranslation();
    const control = chromeControlForSlot(props.entry.slot);
    return () => {
      if (!picker.isEnabled.value)
        return (
          <MenuItem
            slotId={props.entry.slot}
            {...(props.entry.labelKey ? { labelKey: props.entry.labelKey } : {})}
          />
        );
      return (
        <MenuSubmenu
          labelKey={props.entry.labelKey ?? control?.labelKey ?? props.entry.slot}
          paths={control?.paths}
        >
          {{
            default: () =>
              picker.options.value.map((option) => (
                <MenuRow
                  key={option.tag}
                  rowSlot={props.entry.slot}
                  data-value={option.tag}
                  active={option.selected}
                  selected
                  onSelect={() => {
                    picker.setValue(option.tag);
                    menuContext.value.setOpenMenu(null);
                  }}
                >
                  {{
                    default: () => [
                      option.label,
                      option.hyphenates ? (
                        <span class="docx-language__hint">{t('language.hyphenates')}</span>
                      ) : null,
                    ],
                  }}
                </MenuRow>
              )),
          }}
        </MenuSubmenu>
      );
    };
  },
});
