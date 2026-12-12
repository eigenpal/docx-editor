// Section break rows: shown when the right-click lands on a paragraph that ends a section.
//
// Formatting marks draw the break at the end of that paragraph, and a right-click there leaves
// the caret in it, so `snapshot().sectionBreak` names the break the user pointed at. Away from a
// break the rows render nothing, so a document with many sections does not show them on every
// right-click.

import { useCallback, useMemo } from 'react';
import type { EditorCommand, SectionBreakKind } from '@docx-editor.dev/core/contracts/editor';
import { useEditorCommand } from '../useEditorCommand';
import { useEditorState } from '../useEditorState';
import { useDocxEditor } from '../context';
import { MenuRow } from '../menu/parts';
import { useMenuLabel } from '../menu/menu-context';
import { useContextMenuContext } from './contextmenu-context';
import { chromeControlForSlot, chromeIcon } from '../toolbar/ToolbarButton';
import { DELETE_PATHS } from './contextmenu-icons';
import type { ContextMenuCommandProps } from './parts';

const selectSectionBreak = (snapshot: { sectionBreak?: SectionBreakKind | null }) =>
  snapshot.sectionBreak ?? null;

/** The kind of the break at the end of the selection's paragraph, or null. @internal */
export function useSectionBreakAtSelection(): SectionBreakKind | null {
  return useEditorState(useCallback(selectSectionBreak, []), (a, b) => a === b);
}

const REMOVE: EditorCommand = { type: 'removeSectionBreak' };

/** Remove the section break the right-click landed on. @public */
export function ContextMenuRemoveSectionBreak({
  icon,
  labelKey,
  className,
  hidden,
}: ContextMenuCommandProps) {
  const editor = useDocxEditor();
  const { close } = useContextMenuContext();
  const label = useMenuLabel();
  const kind = useSectionBreakAtSelection();
  const { isEnabled, disabledReason } = useEditorCommand(REMOVE);
  if (hidden || kind === null) return null;
  return (
    <MenuRow
      slot="section.removeBreak"
      icon={icon ?? chromeIcon(DELETE_PATHS)}
      disabled={!isEnabled}
      {...(disabledReason ? { title: disabledReason } : {})}
      onSelect={() => {
        editor?.exec(REMOVE);
        close(true);
      }}
      {...(className ? { className } : {})}
    >
      {label(labelKey ?? 'contextMenu.removeSectionBreak')}
    </MenuRow>
  );
}
ContextMenuRemoveSectionBreak.docxRow = 'section.removeBreak' as const;

/**
 * Change the section break the right-click landed on to the other kind: a next-page break
 * becomes continuous, and any other break becomes next page. @public
 */
export function ContextMenuSectionBreakType({
  icon,
  labelKey,
  className,
  hidden,
}: ContextMenuCommandProps) {
  const editor = useDocxEditor();
  const { close } = useContextMenuContext();
  const label = useMenuLabel();
  const kind = useSectionBreakAtSelection();
  const breakType = kind === 'nextPage' ? 'continuous' : 'nextPage';
  // Stable per kind: the command state hook compares the command it is given.
  const command = useMemo<EditorCommand>(
    () => ({ type: 'setSectionBreakType', breakType }),
    [breakType]
  );
  const { isEnabled, disabledReason } = useEditorCommand(command);
  if (hidden || kind === null) return null;
  const slot =
    breakType === 'continuous' ? 'insert.sectionBreakContinuous' : 'insert.sectionBreakNextPage';
  return (
    <MenuRow
      slot="section.breakType"
      icon={icon ?? chromeIcon(chromeControlForSlot(slot)?.paths)}
      disabled={!isEnabled}
      {...(disabledReason ? { title: disabledReason } : {})}
      onSelect={() => {
        editor?.exec(command);
        close(true);
      }}
      {...(className ? { className } : {})}
    >
      {label(
        labelKey ??
          (breakType === 'continuous'
            ? 'contextMenu.sectionBreakToContinuous'
            : 'contextMenu.sectionBreakToNextPage')
      )}
    </MenuRow>
  );
}
ContextMenuSectionBreakType.docxRow = 'section.breakType' as const;
