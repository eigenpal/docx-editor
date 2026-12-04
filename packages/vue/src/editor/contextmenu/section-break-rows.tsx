// Section break rows, the Vue twin of the React parts: shown when the right-click lands on a
// paragraph that ends a section. `snapshot().sectionBreak` names that break; away from a break
// the rows render nothing.

import { computed, defineComponent, type PropType, type VNode } from 'vue';
import type { EditorCommand, SectionBreakKind } from '@docx-editor.dev/core/contracts/editor';
import { useDocxEditor } from '../context';
import { useEditorCommand } from '../useEditorCommand';
import { useEditorState } from '../useEditorState';
import { MenuRow, menuRowSlot } from '../menu/parts';
import { useMenuLabel } from '../menu/menu-context';
import { useContextMenuContext } from './contextmenu-context';
import { DELETE_PATHS } from './contextmenu-icons';
import { chromeControlForSlot, chromeIcon } from '../toolbar/ToolbarButton';

/** The kind of the break at the end of the selection's paragraph, or null. @internal */
export function useSectionBreakAtSelection() {
  return useEditorState(
    (snapshot: { sectionBreak?: SectionBreakKind | null }) => snapshot.sectionBreak ?? null,
    (a, b) => a === b
  );
}

const rowProps = {
  icon: { type: null as unknown as PropType<VNode>, default: undefined },
  labelKey: { type: String, default: undefined },
  className: { type: String, default: undefined },
  hidden: { type: Boolean, default: undefined },
};

const REMOVE: EditorCommand = { type: 'removeSectionBreak' };

/** Remove the section break the right-click landed on. @public */
export const ContextMenuRemoveSectionBreak = Object.assign(
  defineComponent({
    name: 'ContextMenuRemoveSectionBreak',
    props: rowProps,
    setup(props) {
      const editorRef = useDocxEditor();
      const { close } = useContextMenuContext();
      const label = useMenuLabel();
      const kind = useSectionBreakAtSelection();
      const cmd = useEditorCommand(REMOVE);
      return () => {
        if (props.hidden || kind.value === null) return null;
        return (
          <MenuRow
            {...menuRowSlot('section.removeBreak')}
            icon={props.icon ?? chromeIcon(DELETE_PATHS) ?? undefined}
            disabled={!cmd.isEnabled.value}
            {...(cmd.disabledReason.value ? { title: cmd.disabledReason.value } : {})}
            onSelect={() => {
              editorRef.value?.exec(REMOVE);
              close(true);
            }}
            {...(props.className ? { className: props.className } : {})}
          >
            {{ default: () => label(props.labelKey ?? 'contextMenu.removeSectionBreak') }}
          </MenuRow>
        );
      };
    },
  }),
  { docxRow: 'section.removeBreak' as const }
);

/**
 * Change the section break the right-click landed on to the other kind: a next-page break
 * becomes continuous, and any other break becomes next page. @public
 */
export const ContextMenuSectionBreakType = Object.assign(
  defineComponent({
    name: 'ContextMenuSectionBreakType',
    props: rowProps,
    setup(props) {
      const editorRef = useDocxEditor();
      const { close } = useContextMenuContext();
      const label = useMenuLabel();
      const kind = useSectionBreakAtSelection();
      const command = computed<EditorCommand>(() => ({
        type: 'setSectionBreakType',
        breakType: kind.value === 'nextPage' ? 'continuous' : 'nextPage',
      }));
      const cmd = useEditorCommand(command as unknown as EditorCommand);
      return () => {
        if (props.hidden || kind.value === null) return null;
        const toContinuous = kind.value === 'nextPage';
        const slot = toContinuous ? 'insert.sectionBreakContinuous' : 'insert.sectionBreakNextPage';
        return (
          <MenuRow
            {...menuRowSlot('section.breakType')}
            icon={props.icon ?? chromeIcon(chromeControlForSlot(slot)?.paths) ?? undefined}
            disabled={!cmd.isEnabled.value}
            {...(cmd.disabledReason.value ? { title: cmd.disabledReason.value } : {})}
            onSelect={() => {
              editorRef.value?.exec(command.value);
              close(true);
            }}
            {...(props.className ? { className: props.className } : {})}
          >
            {{
              default: () =>
                label(
                  props.labelKey ??
                    (toContinuous
                      ? 'contextMenu.sectionBreakToContinuous'
                      : 'contextMenu.sectionBreakToNextPage')
                ),
            }}
          </MenuRow>
        );
      };
    },
  }),
  { docxRow: 'section.breakType' as const }
);
