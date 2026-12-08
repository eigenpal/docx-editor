import type { DocxEditorRevisionMarkupDialogProps } from './DocxEditorRevisionMarkupDialog';
import type { DocxEditorCompareDocumentsDialogProps } from './DocxEditorCompareDocumentsDialog';
import type { DocxEditorExportDialogProps } from './DocxEditorExportDialog';
import type { DocxEditorPrintDialogProps } from './DocxEditorPrintDialog';
import { renderPopup, type DocxEditorPopup } from './popup-renderer';
import { popupConfigKey, usePopupConfig } from './popup-config-context';
import type { DocxEditorContentControlWidgetProps } from './DocxEditorContentControlWidget';
import type { DocxEditorInvalidTextFormFieldDialogProps } from './DocxEditorInvalidTextFormFieldDialog';
import type { DocxEditorImagePropertiesDialogProps } from './images/ImageProperties';
import type { DocxEditorImageAltTextPopupProps } from './images/ImageAltText';
import type { DocxEditorImageInsertErrorDialogProps } from './images/ImageInsertErrorDialog';
import type {
  DocxEditorNotePropertiesDialogProps,
  DocxEditorNotesContextMenuProps,
  DocxEditorNotePreviewProps,
} from './DocxEditorNotes';
import { computed, defineComponent, h, inject, provide, type PropType } from 'vue';
import type { DocxEditorPageSetupDialogProps } from './DocxEditorPageSetup';
import type { DocxEditorParagraphDialogProps } from './DocxEditorParagraphDialog';
import type { DocxEditorWatermarkDialogProps } from './DocxEditorWatermark';
import type { DocxEditorBookmarkDialogProps } from './DocxEditorBookmark';
import type { DocxEditorSplitCellDialogProps } from './DocxEditorSplitCell';
import type { DocxEditorNumberingValueDialogProps } from './DocxEditorNumberingValue';
import type { DocxEditorPageNumbersDialogProps } from './DocxEditorPageNumbers';
import type { DocxEditorDeleteCellsDialogProps } from './DocxEditorDeleteCellsDialog';
import type { DocxEditorTextFormFieldDialogProps } from './DocxEditorTextFormFieldDialog';
import { DocxEditorHyperLink, type HyperLinkProps } from './DocxEditorHyperLink';
import { DocxEditorContentControl, type ContentControlProps } from './DocxEditorContentControl';
import { DocxEditorEquation } from './DocxEditorEquation';
import {
  DocxEditorContextMenu,
  DocxEditorTableMenu,
  TableMenuFallbackProvider,
  type DocxEditorContextMenuProps,
  type DocxEditorTableMenuProps,
} from './contextmenu';
import { useTranslation } from '../i18n';

/** Render overrides for automatically hosted editor popups. False disables a popup. @public */
export interface DocxEditorPopups {
  /** Track changes options. False cancels the requested settings session. */
  revisionMarkup?: DocxEditorPopup<DocxEditorRevisionMarkupDialogProps>;
  /** The Compare documents dialog the Review menu opens. Requires the review module. */
  compareDocuments?: DocxEditorPopup<DocxEditorCompareDocumentsDialogProps>;
  /** File export progress and errors. False hides feedback without stopping conversion. */
  export?: DocxEditorPopup<DocxEditorExportDialogProps>;
  /** File print progress and errors. False hides feedback; printing still runs. */
  print?: DocxEditorPopup<DocxEditorPrintDialogProps>;
  contentControlWidget?: DocxEditorPopup<DocxEditorContentControlWidgetProps>;
  /**
   * Renderer for checkbox presses. Omitted, the engine toggles the box itself and
   * `contentControlWidget` never sees a checkbox session. Configure it to confirm, refuse or
   * restyle the toggle; `DocxEditorContentControlWidget` without children applies it at once.
   */
  contentControlCheckbox?: DocxEditorPopup<DocxEditorContentControlWidgetProps>;
  /**
   * Renderer for picture presses. Omitted, the engine opens its own file picker and
   * `contentControlWidget` never sees a picture session. Configure it to pick from your own
   * source; `DocxEditorContentControlWidget` without children opens a file picker at once.
   */
  contentControlPicture?: DocxEditorPopup<DocxEditorContentControlWidgetProps>;
  invalidTextFormField?: DocxEditorPopup<DocxEditorInvalidTextFormFieldDialogProps>;
  /** Why a picture insert, a copy, a cut, or a paste was refused. False shows nothing. */
  imageInsertError?: DocxEditorPopup<DocxEditorImageInsertErrorDialogProps>;
  imageProperties?: DocxEditorPopup<DocxEditorImagePropertiesDialogProps>;
  imageAltText?: DocxEditorPopup<DocxEditorImageAltTextPopupProps>;
  noteProperties?: DocxEditorPopup<DocxEditorNotePropertiesDialogProps>;
  notesContextMenu?: DocxEditorPopup<DocxEditorNotesContextMenuProps>;
  notePreview?: DocxEditorPopup<DocxEditorNotePreviewProps>;
  pageSetup?: DocxEditorPopup<DocxEditorPageSetupDialogProps>;
  paragraph?: DocxEditorPopup<DocxEditorParagraphDialogProps>;
  /** The Watermark dialog the Insert menu opens. Pass `presets` here to change its text choices. */
  watermark?: DocxEditorPopup<DocxEditorWatermarkDialogProps>;
  /** The Bookmark dialog the Insert menu and Ctrl/Cmd+Shift+F5 open. */
  bookmark?: DocxEditorPopup<DocxEditorBookmarkDialogProps>;
  /** The Split cells dialog the table context menu and toolbar open. */
  splitCell?: DocxEditorPopup<DocxEditorSplitCellDialogProps>;
  /** The Set numbering value dialog the context menu of a numbered list item opens. */
  numberingValue?: DocxEditorPopup<DocxEditorNumberingValueDialogProps>;
  /** The Page numbers dialog the Insert menu and the header and footer options open. */
  pageNumbers?: DocxEditorPopup<DocxEditorPageNumbersDialogProps>;
  /**
   * The Delete cells dialog that Backspace opens over a block of selected cells. False
   * registers nothing, so Backspace clears the cells.
   */
  deleteCells?: DocxEditorPopup<DocxEditorDeleteCellsDialogProps>;
  textFormField?: DocxEditorPopup<DocxEditorTextFormFieldDialogProps>;
  hyperlink?: DocxEditorPopup<HyperLinkProps>;
  contentControl?: DocxEditorPopup<ContentControlProps>;
  equation?: DocxEditorPopup<Record<string, never>>;
  contextMenu?: DocxEditorPopup<DocxEditorContextMenuProps>;
  /**
   * The menu that a table row, column, or table grip opens. False leaves the engine's own
   * menu for rows and columns, and a table grip press only selects the table.
   */
  tableMenu?: DocxEditorPopup<DocxEditorTableMenuProps>;
}
const key = popupConfigKey;
export { usePopupConfig };
export const PopupConfigProvider = defineComponent({
  name: 'DocxPopupConfigProvider',
  props: { popups: Object as PropType<DocxEditorPopups> },
  setup(props, { slots }) {
    provide(
      key,
      computed(() => props.popups)
    );
    return () => slots.default?.();
  },
});
export const ConfiguredPopups = defineComponent({
  name: 'DocxConfiguredPopups',
  setup() {
    const config = inject(
      key,
      computed(() => undefined)
    );
    const { t } = useTranslation();
    return () => {
      const popups = config.value;
      return [
        popups?.hyperlink ? renderPopup(popups.hyperlink, {}) : null,
        popups?.contentControl ? renderPopup(popups.contentControl, {}) : null,
        popups?.equation ? renderPopup(popups.equation, {}) : null,
        popups?.contextMenu
          ? renderPopup(popups.contextMenu, {
              t: (key: string) => t(key as Parameters<typeof t>[0]),
            })
          : null,
        // Below a table menu the host composes itself, whatever the mount order.
        popups?.tableMenu
          ? h(TableMenuFallbackProvider, null, () =>
              renderPopup(popups.tableMenu!, {
                t: (key: string) => t(key as Parameters<typeof t>[0]),
              })
            )
          : null,
      ];
    };
  },
});
/** Keep legacy sugar options working while explicit popup entries take precedence. */
export function createPackagedPopups(
  popups: DocxEditorPopups | undefined,
  hyperlinkPopup: boolean | undefined,
  contextMenu: boolean | DocxEditorContextMenuProps | undefined,
  t: NonNullable<DocxEditorContextMenuProps['t']>
): DocxEditorPopups {
  const explicitContextMenu = popups?.contextMenu;
  return {
    ...popups,
    hyperlink:
      popups?.hyperlink !== undefined
        ? popups.hyperlink
        : hyperlinkPopup === false
          ? false
          : (props) => h(DocxEditorHyperLink, props),
    contentControl:
      popups?.contentControl !== undefined
        ? popups.contentControl
        : (props) => h(DocxEditorContentControl, props),
    equation: popups?.equation !== undefined ? popups.equation : () => h(DocxEditorEquation),
    tableMenu:
      popups?.tableMenu !== undefined
        ? popups.tableMenu
        : (props) => h(DocxEditorTableMenu, { ...props, t }),
    contextMenu:
      explicitContextMenu !== undefined
        ? explicitContextMenu === false
          ? false
          : (props) => renderPopup(explicitContextMenu, { ...props, t })
        : contextMenu === false
          ? false
          : (props) =>
              h(DocxEditorContextMenu, {
                ...props,
                t,
                ...(typeof contextMenu === 'object' ? contextMenu : {}),
              }),
  };
}
