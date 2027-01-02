/**
 * @docx-editor.dev/vue
 * @packageDocumentation
 * @public
 */

export { VERSION } from './version';

export type { MaybeRefOrGetter } from './maybe-ref-or-getter';
export type { DocxEditorChildren } from './docx-editor-children';

export { DocxEditor, type DocxEditorNamespace } from './components/DocxEditor';
export type { DocxEditorProps, DocxEditorRef, EditorMode } from './types';

export {
  DocxEditorRoot,
  type DocxEditorRootProps,
  type DocxEditorRootListeners,
  type ProvideDocxEditorResult,
  provideDocxEditor,
} from './editor/DocxEditorRoot';
export { DocxEditorViewport, type DocxEditorViewportProps } from './editor/DocxEditorViewport';
export { DocxEditorContent, type DocxEditorContentProps } from './editor/DocxEditorContent';
export { DocxEditorWindow, type DocxEditorWindowProps } from './editor/DocxEditorWindow';
export { DocxEditorEquation } from './editor/DocxEditorEquation';

export { useDocxEditor, ReviewRailContext, type ReviewRailRegistry } from './editor/context';
export {
  REVIEW_MARKERS_GUTTER,
  REVIEW_PANE_GUTTER,
  reviewGutter,
  useReviewGutter,
  type ReviewGutter,
  type ReviewGutterInput,
} from './editor/review-gutter';
export { useEditorState, editorStateActiveSubscriptionCount } from './editor/useEditorState';
export { notificationYieldsToTask } from './editor/deferred-notifier';
export { useReviewAuthors } from './editor/useReviewAuthors';
export {
  DocxEditorAuthorStyle,
  DocxEditorColorByChangeType,
  type DocxEditorAuthorStyleProps,
} from './editor/DocxEditorAuthorStyle';
export { useScopeClassName } from './editor/scope-context';
export {
  useEditorColorMode,
  type ResolvedColorMode,
  type UseEditorColorModeReturn,
} from './editor/color-mode-context';
export {
  useMeasurementUnit,
  type UseMeasurementUnitReturn,
} from './editor/measurement-unit-context';
export { MeasurementInput, type MeasurementInputProps } from './editor/MeasurementInput';
export { useLanguagePicker, type UseLanguagePickerReturn } from './editor/language-options-context';
export type { ToolbarLanguageProps } from './editor/toolbar/Language';
export type { LanguageChoice, LanguageOption } from '@docx-editor.dev/core/editor';
export type { MeasurementUnit } from '@docx-editor.dev/core/editor';
// The `localFonts` prop and the editor's local font access methods use these.
export type { LocalFontAccess, LocalFontsMode } from '@docx-editor.dev/core/editor';
export { LOADING_SNAPSHOT } from '@docx-editor.dev/core/editor';

export { useEditorCommand, type EditorCommandState } from './editor/useEditorCommand';
export {
  useEditorValueCommand,
  type EditorValueCommandState,
  type ImageWrapTarget,
} from './editor/useEditorValueCommand';
export { useEditorEvent } from './editor/useEditorEvent';
export { useCommentDraftRequest } from './editor/useCommentDraftRequest';
export {
  useEditorHostDocument,
  type UseEditorHostDocumentReturn,
} from './editor/useEditorHostDocument';
export {
  HIGHLIGHT_REFRESH_MS,
  useHighlights,
  type HighlightSource,
  type UseHighlightsReturn,
} from './editor/useHighlights';
export { useHighlightAt } from './editor/useHighlightAt';
export { useEditorCaret, type EditorCaret } from './editor/useEditorCaret';
export { useEditorSnapshot } from './useEditorSnapshot';

export { useZoom, type UseZoomResult } from './editor/useZoom';
export { usePageSetup, type PageSetupUpdate, type UsePageSetupReturn } from './editor/usePageSetup';
export {
  useParagraphFormat,
  type ParagraphFlagState,
  type ParagraphFormatRead,
  type ParagraphFormatUpdate,
  type ParagraphTabStop,
  type UseParagraphFormatReturn,
} from './editor/useParagraphFormat';
export {
  useParagraphIndent,
  type IndentUpdate,
  type UseParagraphIndentReturn,
} from './editor/useParagraphIndent';
export { useFonts, type FontsInput } from './editor/useFonts';
export {
  useDocxSource,
  type DocxFontOrigin,
  type DocxFontsInput,
  type DocxFontsSource,
  type DocxSource,
  type UseDocxSourceOptions,
  type UseDocxSourceResult,
} from './editor/useDocxSource';

export { useHeaderFooterState, type HeaderFooterState } from './editor/useHeaderFooterState';
export {
  useNotePropertiesState,
  useNoteScopeState,
  type ActiveNoteScope,
  type NotePropertiesState,
} from './editor/useNoteScopeState';

export {
  useHyperlinkPopup,
  useHyperlinkPopupInstance,
  isFieldLink,
  type HyperlinkPopupAnchor,
  type HyperlinkPopupMode,
  type HyperlinkPopupState,
  type UseHyperlinkPopupResult,
} from './editor/useHyperlinkPopup';

export {
  useContentControl,
  useContentControlInstance,
  CONTENT_CONTROL_SLOTS,
  type ContentControlInspectorState,
  type ContentControlLock,
  type ContentControlSlotId,
  type UseContentControlResult,
} from './editor/useContentControl';

export {
  NAVIGATION_PANE_GAP,
  NAVIGATION_PANE_INSET,
  NAVIGATION_PANE_MIN_PAGE_ROOM,
  NAVIGATION_PANE_WIDTH,
  SEARCH_DEBOUNCE_MS,
  SEARCH_HIGHLIGHT_PRIORITY,
  SEARCH_HIGHLIGHT_SET,
  SEARCH_MATCH_LIMIT,
  navigationPaneOverlays,
  navigationPaneReservation,
  navigationShift,
  useDocumentOutline,
  useDocumentSearch,
  useGoToBookmark,
  useNavigationPane,
  useNavigationShift,
  type GoToBookmarkProblem,
  type UseGoToBookmarkOptions,
  type UseGoToBookmarkReturn,
  type NavigationShiftInput,
  type NavigationTabValue,
  type OutlineHeading,
  type OutlineHeadingItem,
  type UseDocumentOutlineResult,
  type DocumentSearchFindOptions,
  type DocumentSearchHighlight,
  type DocumentSearchNavigateOptions,
  type DocumentSearchOptions,
  type UseDocumentSearchOptions,
  type UseDocumentSearchResult,
  type UseNavigationPaneOptions,
  type UseNavigationPaneResult,
} from './editor/navigation';

export { useTableBorderTargetLabel } from './editor/toolbar/useTableBorderTargetLabel';
export {
  DocxEditorToolbar,
  useFontFamily,
  useParagraphStyle,
  type DocxEditorToolbarNamespace,
  type DocxEditorToolbarProps,
  type ToolbarActionProps,
  type ToolbarAlignmentComponent,
  type FontFamilyItemProps,
  type FontFamilyNamespace,
  type FontFamilyPartProps,
  type FontFamilyProps,
  type ParagraphStyleItemProps,
  type ParagraphStyleNamespace,
  type ParagraphStylePartProps,
  type ParagraphStyleProps,
  type ToolbarButtonProps,
  type DocxEditorToolbarGroupProps,
  type DocxEditorToolbarSlotProps,
  type ToolbarPartComponent,
  type ToolbarPartProps,
  type ToolbarReviewersProps,
  type ToolbarSeparatorProps,
  type ToolbarSlotPartComponent,
  type ToolbarSlotPartProps,
  type TableBorderColorNamespace,
  type TableBorderStyleNamespace,
  type TableBorderTargetNamespace,
  type TableBorderWidthNamespace,
  type TableCellFillNamespace,
  type TableChromeItemProps,
  type TableChromePartComponent,
  type TableChromePartProps,
  type UseFontFamilyResult,
  type UseParagraphStyleResult,
  type ParagraphStyleOption,
} from './editor/toolbar';
export { Slot, type SlotProps } from './editor/toolbar/Slot';
export {
  ToolbarContext,
  useToolbarContext,
  useToolbarLabel,
  useToolbarLabelFor,
  type ToolbarContextValue,
  type ToolbarTranslate,
} from './editor/toolbar/toolbar-context';

export {
  useContextMenuAnchor,
  useContextMenuHighlights,
  useContextMenuTarget,
  DocxEditorContextMenu,
  ContextMenuCopy,
  ContextMenuCopyFormatting,
  ContextMenuCut,
  ContextMenuCellVerticalAlignment,
  ContextMenuDelete,
  ContextMenuItem,
  ContextMenuStart,
  ContextMenuPaste,
  ContextMenuPasteFormatting,
  ContextMenuPasteWithoutFormatting,
  ContextMenuSelectAll,
  ContextMenuInsertPageBreak,
  ContextMenuParagraph,
  ContextMenuRestartNumbering,
  ContextMenuContinueNumbering,
  ContextMenuSetNumberingValue,
  ContextMenuDeleteTable,
  ContextMenuDeleteTableColumn,
  ContextMenuDeleteTableRow,
  ContextMenuInsertColumnLeft,
  ContextMenuInsertColumnRight,
  ContextMenuMoveRowUp,
  ContextMenuMoveRowDown,
  ContextMenuRepeatHeaderRow,
  ContextMenuMoveColumnLeft,
  ContextMenuMoveColumnRight,
  ContextMenuMergeCells,
  ContextMenuSplitCell,
  ContextMenuSelectTable,
  ContextMenuSelectCell,
  ContextMenuSelectColumn,
  ContextMenuSelectRow,
  ContextMenuSelectSubmenu,
  ContextMenuRowsSubmenu,
  ContextMenuColumnsSubmenu,
  ContextMenuCellsSubmenu,
  ContextMenuInsertRowAbove,
  ContextMenuInsertRowBelow,
  ContextMenuRefreshToc,
  ContextMenuRefreshTocPageNumbers,
  ContextMenuRemoveToc,
  ContextMenuRemoveSectionBreak,
  ContextMenuUpdateAllFields,
  ContextMenuUpdateField,
  ContextMenuSectionBreakType,
  type ContextMenuAnchor,
  type ContextMenuCommandProps,
  type ContextMenuContextValue,
  type ContextMenuItemProps,
  type ContextMenuStartProps,
  type ContextMenuTableRowProps,
  type DocxEditorContextMenuNamespace,
  type DocxEditorContextMenuProps,
} from './editor/contextmenu';
// The menu a table grip opens (also reachable as `DocxEditor.TableMenu`). Its rows are the
// right-click menu's table rows.
export {
  DocxEditorTableMenu,
  useTableMenu,
  useTableMenuSession,
  type DocxEditorTableMenuNamespace,
  type DocxEditorTableMenuProps,
  type UseTableMenuOptions,
  type UseTableMenuResult,
} from './editor/contextmenu';

export {
  DocxEditorMenu,
  type DocxEditorMenuNamespace,
  type DocxEditorMenuProps,
  type MenuActionProps,
  type MenuGroupProps,
  type MenuId,
  type MenuItemBaseProps,
  type MenuItemProps,
  type MenuPartComponent,
  type MenuProps,
  type MenuReportIssueProps,
  type MenuReviewersProps,
  type MenuRowProps,
  type MenuSeparatorProps,
  type MenuSubmenuBaseProps,
  type MenuSubmenuProps,
  type MenuTableGridProps,
} from './editor/menu';

export {
  DocxEditorNavigation,
  NavigationClose,
  NavigationFind,
  NavigationGoTo,
  NavigationHeader,
  NavigationHeadings,
  NavigationTab,
  NavigationTabs,
  NavigationTitle,
  NavigationToggle,
  type DocxEditorNavigationNamespace,
  type DocxEditorNavigationProps,
  type NavigationPartProps,
  type NavigationTabProps,
} from './editor/navigation';

export {
  DocxEditorHeaderFooterChrome,
  type DocxEditorHeaderFooterChromeProps,
} from './editor/DocxEditorHeaderFooter';
export { DocxEditorNotesChrome, type DocxEditorNotesChromeProps } from './editor/DocxEditorNotes';

export {
  DocxEditorHyperLink,
  type DocxEditorHyperLinkNamespace,
  type HyperLinkActionProps,
  type HyperLinkPartProps,
  type HyperLinkProps,
} from './editor/DocxEditorHyperLink';

export {
  DocxEditorContentControl,
  type DocxEditorContentControlNamespace,
  type ContentControlActionProps,
  type ContentControlPartProps,
  type ContentControlProps,
} from './editor/DocxEditorContentControl';

export {
  DocxEditorLoading,
  DocxEditorLoadingSpinner,
  type DocxEditorLoadingComponent,
  type DocxEditorLoadingProps,
  type DocxEditorLoadingSpinnerProps,
} from './editor/DocxEditorLoading';

export {
  DocxEditorHorizontalRuler,
  DocxEditorVerticalRuler,
  type DocxEditorRulerProps,
} from './editor/DocxEditorRulers';

export {
  DocxEditorFontNotice,
  type DocxEditorFontNoticeContext,
  type DocxEditorFontNoticeProps,
} from './editor/DocxEditorFontNotice';
export {
  DocxEditorFieldUpdateNotice,
  type DocxEditorFieldUpdateNoticeProps,
} from './editor/DocxEditorFieldUpdateNotice';
export {
  DocxEditorLoadingBar,
  type DocxEditorLoadingBarContext,
  type DocxEditorLoadingBarProps,
} from './editor/DocxEditorLoadingBar';
export {
  DocxEditorWriteLockNotice,
  type DocxEditorWriteLockNoticeContext,
  type DocxEditorWriteLockNoticeProps,
} from './editor/DocxEditorWriteLockNotice';
export {
  DocxEditorRefusalNotice,
  type DocxEditorRefusalNoticeContext,
  type DocxEditorRefusalNoticeProps,
} from './editor/DocxEditorRefusalNotice';

export {
  DocxEditorOpenFailure,
  DocxEditorOpenFailureAction,
  useOpenFailure,
  type DocxEditorOpenFailureActionProps,
  type DocxEditorOpenFailureComponent,
  type DocxEditorOpenFailureContext,
  type DocxEditorOpenFailureMessage,
  type DocxEditorOpenFailureProps,
  type UseOpenFailureOptions,
  type UseOpenFailureReturn,
} from './editor/DocxEditorOpenFailure';

export {
  DocxEditorDocumentOutline,
  type DocxEditorDocumentOutlineProps,
} from './editor/DocxEditorOutline';
export {
  ChartInsert,
  DocxEditorChartPane,
  DocxEditorSidePanel,
  ToolbarChartInsert,
  usePaneRequest,
  useSelectedChart,
  type ChartInsertPartComponent,
  type ChartInsertProps,
  type DocxEditorChartPaneProps,
  type DocxEditorSidePanelProps,
  type UseSelectedChartReturn,
} from './editor/charts';
export {
  DocxEditorShapePane,
  useSelectedShape,
  type DocxEditorShapePaneProps,
  type UseSelectedShapeReturn,
} from './editor/shapes';
export * from './editor/objects';
export {
  ColorPicker,
  type ColorPickerCompound,
  type ColorPickerContentProps,
  type ColorPickerHexInputProps,
  type ColorPickerNoColorProps,
  type ColorPickerRootProps,
  type ColorPickerSwatchProps,
  type ColorPickerTriggerProps,
  type ColorPickerValue,
} from './editor/color/ColorPicker';
// The names a host needs to place shape and chart controls of its own.
export {
  PANE_SECTIONS,
  SHAPE_OUTLINE_DASHES,
  SHAPE_OUTLINE_WIDTHS,
  paneSections,
} from '@docx-editor.dev/core/editor';
export type {
  ColorPick,
  ObjectSlotReadValueMap,
  ObjectSlotValueMap,
  ObjectToggleSlotId,
  PaneSection,
  PaneSectionId,
  PaneSectionIds,
  ShapeOutlineDash,
} from '@docx-editor.dev/core/editor';
export type {
  SelectedShapeCommand,
  ShapeFillState,
  ShapeFormatState,
  ShapeOutlineState,
  ShapePaneChange,
} from '@docx-editor.dev/core/editor';
// The chart names a custom chart pane needs (`useSelectedChart`), so it imports from one package.
export { CHART_TYPE_CHOICES, chartTypeLabelKey } from '@docx-editor.dev/core/editor';
export {
  acceptedOffsetFromText,
  acceptedTextRanges,
  textOffsetFromAccepted,
} from '@docx-editor.dev/core/editor';
export type {
  ChartColor,
  ChartData,
  ChartFormat,
  ChartFormatChange,
  ChartPaneChange,
  ChartType,
  SelectedChartCommand,
  SelectedChartState,
} from '@docx-editor.dev/core/editor';

export {
  DocxEditorPageNumber,
  type DocxEditorPageNumberProps,
  PageNumberTranslationContext,
} from './editor/DocxEditorPageNumber';

export {
  DocxEditorImagePropertiesDialog,
  ImageInsertProvider,
  ImageInsertTrigger,
  ImageWrap,
  ImageAltText,
  ImagePropertiesTrigger,
  ToolbarImageProperties,
  normalizeImageBytes,
  prepareImageBytes,
  type DocxEditorImagePropertiesDialogProps,
  type ImagePropertiesTriggerProps,
  type NormalizedImagePayload,
} from './editor/images';

export {
  useScopedChromeAnchor,
  type ScopedChromeAnchor,
  type ScopedChromeAnchorPlacement,
} from './editor/useScopedChromeAnchor';

export { HorizontalRuler, type HorizontalRulerProps } from './components/ui/HorizontalRuler';
export { VerticalRuler, RULER_WIDTH, type VerticalRulerProps } from './components/ui/VerticalRuler';

export {
  DocxEditorPageSetupDialog,
  type DocxEditorPageSetupDialogProps,
} from './editor/DocxEditorPageSetup';

export {
  DocxEditorParagraphDialog,
  type DocxEditorParagraphDialogProps,
} from './editor/DocxEditorParagraphDialog';
export {
  DocxEditorWatermarkDialog,
  useWatermarkDialog,
  type DocxEditorWatermarkDialogProps,
  type UseWatermarkDialogReturn,
  type WatermarkDialogFieldName,
} from './editor/DocxEditorWatermark';
export {
  DEFAULT_WATERMARK_PRESETS,
  type WatermarkDialogFields,
  type WatermarkDialogKind,
  type WatermarkDialogLayout,
} from './editor/watermark-dialog-model';
export { useWatermark, type UseWatermarkReturn } from './editor/useWatermark';
export {
  DocxEditorBookmarkDialog,
  useBookmarkDialog,
  type BookmarkDialogFields,
  type DocxEditorBookmarkDialogProps,
  type UseBookmarkDialogReturn,
} from './editor/DocxEditorBookmark';
export {
  DocxEditorSplitCellDialog,
  useSplitCellDialog,
  type DocxEditorSplitCellDialogProps,
  type SplitCellDialogFields,
  type UseSplitCellDialogReturn,
} from './editor/DocxEditorSplitCell';
export {
  DocxEditorNumberingValueDialog,
  useNumberingValueDialog,
  type DocxEditorNumberingValueDialogProps,
  type NumberingValueDialogFields,
  type UseNumberingValueDialogReturn,
} from './editor/DocxEditorNumberingValue';
export {
  DocxEditorPageNumbersDialog,
  usePageNumbersDialog,
  type DocxEditorPageNumbersDialogProps,
  type PageNumbersDialogFields,
  type UsePageNumbersDialogReturn,
} from './editor/DocxEditorPageNumbers';
export { MenuPageNumbers } from './editor/menu/menu-watermark';
export {
  DocxEditorDeleteCellsDialog,
  type DocxEditorDeleteCellsDialogProps,
} from './editor/DocxEditorDeleteCellsDialog';
export type {
  DeleteCellsChromeHandlers,
  DeleteCellsOption,
  DeleteCellsSession,
} from '@docx-editor.dev/core/editor';
export { useBookmarks, type UseBookmarksReturn } from './editor/useBookmarks';

export {
  PaginatedDocxEditor,
  type PaginatedDocxEditorHandle,
  type PaginatedDocxEditorExpose,
  type PaginatedDocxEditorProps,
} from './components/PaginatedDocxEditor';
export {
  PaginatedDocxEditorShell,
  type PaginatedDocxEditorShellProps,
} from './components/PaginatedDocxEditorShell';
export { PageIndicator, type PageIndicatorProps } from './components/DocxEditor/PageIndicator';
export {
  DocumentOutline,
  OUTLINE_BUTTON_LEFT_OFFSET,
  OUTLINE_BUTTON_RESERVED_SPACE,
  OUTLINE_LEFT_OFFSET,
  OUTLINE_RESERVED_SPACE,
} from './components/DocumentOutline';

export {
  LocaleProvider,
  useChromeDir,
  useTranslation,
  type LocaleProviderProps,
  type TranslationKey,
} from './i18n';
export { useChromeTranslate, type ChromeTranslate } from './i18n';

export {
  CHROME_GROUPS,
  CHROME_MENUS,
  chromeMenuSlots,
  commandForSlot,
  runToolbarCommand,
  toolbarCommandState,
  type ChromeMenu,
  type ChromeMenuEntry,
  type ChromeMenuId,
  type ChromeMenuItemEntry,
  type ChromeMenuSeparatorEntry,
  type ChromeMenuSubmenuEntry,
  type ChromeSlotId,
  type ToolbarCommandState,
} from '@docx-editor.dev/core/editor';

export { EditorFontError } from './types';
export type {
  EditorFontErrorCode,
  FontConfiguration,
  FontFaceRequest,
  FontSource,
  FontSourceSubstitution,
} from './types';
export {
  MAX_RESOLVER_FAMILIES,
  DEFAULT_FONT,
  WORD_DEFAULT_FONT,
  composeFontConfiguration,
  composeFontOrigins,
  createFontSource,
  deferFonts,
  defineFontResolver,
  isFontResolver,
  loadFonts,
  type FontConfigurationBase,
  type FontConfigurationFragment,
  type FontLoadFailure,
  type FontLoadFailureReason,
  type FontOrigin,
  type FontResolutionRequest,
  type FontResolver,
  type FontResolverMark,
  type MarkedFontResolver,
  type FontUrlSource,
  type LoadFontsRequest,
  type LoadFontsResult,
} from '@docx-editor.dev/core/editor';

export {
  generateRulerTicks,
  rulerPageBox,
  PX_PER_INCH,
  PX_PER_CM,
  type RulerTick,
  type RulerUnit,
} from './rulerTicks';

export {
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  type ToolbarProps,
  type SelectionFormatting,
  type FormattingAction,
  type TableAction,
  type ParagraphAlignment,
} from './components/Toolbar';
export type { ListState, ListType } from './lib/listState';
export type { FontOption } from './lib/fontOptions';
export type { DocumentStyleSummary } from './lib/stylePreview';
export type { DocxEditorRefCallback } from './docx-editor-ref-callback';
export { DocxEditorShell } from './components/DocxEditor/DocxEditorShell';
export { TitleBar, MenuBar, DocumentName, Logo, TitleBarRight } from './components/TitleBar';

export type {
  AnchorHighlightAnimation,
  AnchorHighlightOptions,
  ClearAnchorHighlightOptions,
  DocumentOpenFailure,
  DocumentOpenFailureReason,
  HighlightHit,
  HighlightKind,
  NavigateHighlightCommand,
  HighlightOptions,
  HighlightRange,
  HighlightRect,
  HighlightResult,
  TextMatch,
  Editor,
  EditorCommand,
  EditorQuery,
  EditorSnapshot,
  EditorScope,
  PageSetup,
  AcceptedTextRange,
  ParagraphText,
  ParagraphsChangeEvent,
  ParagraphTextProofing,
  ParagraphTextReadOptions,
  ParagraphTextSpan,
  ReplaceAcceptedTextCommand,
  ScrollToAnchorOptions,
  Watermark,
  WatermarkState,
} from '@docx-editor.dev/core/contracts/editor';
export type {
  ReviewAuthorInfo,
  RevisionAuthorAssignments,
  RevisionAuthorStyle,
  RevisionStyles,
} from '@docx-editor.dev/core/editor';
export type { DocxDocument } from '@docx-editor.dev/core/contracts/types';

export {
  usePageSetupDialog,
  type PageSetupDialogFields,
  type UsePageSetupDialogReturn,
} from './editor/DocxEditorPageSetup';
export {
  useParagraphDialog,
  type UseParagraphDialogReturn,
} from './editor/DocxEditorParagraphDialog';
export {
  DocxEditorTextFormFieldDialog,
  useTextFormFieldDialog,
  type TextFormFieldDialogFields,
  type UseTextFormFieldDialogReturn,
  type DocxEditorTextFormFieldDialogProps,
} from './editor/DocxEditorTextFormFieldDialog';
export type { DocxEditorPopups } from './editor/popup-config';
export type {
  DialogPartProps,
  DialogCustomizationProps,
  UseDialogReturn,
} from './editor/dialog-parts';

export {
  DocxEditorImageAltTextPopup,
  type DocxEditorImageAltTextPopupProps,
} from './editor/images/ImageAltText';
export {
  DocxEditorNotePropertiesDialog,
  type DocxEditorNotePropertiesDialogProps,
  DocxEditorNotePreview,
  type DocxEditorNotePreviewProps,
  DocxEditorNotesContextMenu,
  type DocxEditorNotesContextMenuProps,
} from './editor/DocxEditorNotes';

export {
  DocxEditorContentControlWidget,
  type DocxEditorContentControlWidgetProps,
  type DocxEditorContentControlWidgetNamespace,
} from './editor/DocxEditorContentControlWidget';
export {
  useContentControlWidget,
  type UseContentControlWidgetResult,
  type ContentControlWidgetEntry,
} from './editor/content-control-widget/context';
export {
  type DocxEditorContentControlWidgetPartProps,
  type ContentControlWidgetDayProps,
  type ContentControlWidgetItemProps,
  type ContentControlWidgetPictureProps,
} from './editor/content-control-widget/parts';
export {
  DocxEditorInvalidTextFormFieldDialog,
  type DocxEditorInvalidTextFormFieldDialogProps,
} from './editor/DocxEditorInvalidTextFormFieldDialog';
export {
  DocxEditorImageInsertErrorDialog,
  type DocxEditorImageInsertErrorDialogProps,
} from './editor/images/ImageInsertErrorDialog';

export { definePopup, type DocxEditorPopup } from './editor/popup-renderer';

export { useHistoryGroup, type UseHistoryGroupReturn } from './editor/useHistoryGroup';

export { createDocumentRefresh, DocumentRefreshError } from '@docx-editor.dev/core/editor';
export type {
  DocumentRefresh,
  DocumentRefreshState,
  RefreshSubmission,
  RefreshUpdate,
  RefreshRefusal,
  RefreshRefusalFields,
  RefreshRefusalReason,
  RefreshUpdateMode,
  RefreshResult,
  RefreshFailureCode,
  RefreshChange,
  RefreshChangeInput,
  RefreshLocation,
  RefreshHighlightOptions,
  RefreshHighlightAnimation,
  ClearRefreshHighlightsOptions,
  NavigateToChangeOptions,
} from '@docx-editor.dev/core/editor';

export type { ChromeExportHandlers, ChromeExportFormat } from '@docx-editor.dev/core/editor';

export {
  DocxEditorExportDialog,
  type DocxEditorExportDialogProps,
} from './editor/DocxEditorExportDialog';

export {
  DocxEditorPrintDialog,
  type DocxEditorPrintDialogProps,
} from './editor/DocxEditorPrintDialog';

export {
  DocxEditorRevisionMarkup,
  type DocxEditorRevisionMarkupProps,
} from './editor/DocxEditorRevisionMarkup';

export type {
  RevisionMarkupOptions,
  ResolvedRevisionMarkup,
  RevisionMarkupColor,
  RevisionMarkupNamedColor,
  RevisionMarkupMark,
  RevisionDeletionMark,
  RevisionChangedLinesMark,
  ReviewDisplayMode,
} from '@docx-editor.dev/core/editor';

export {
  DocxEditorRevisionMarkupDialog,
  useRevisionMarkupDialog,
  type DocxEditorRevisionMarkupDialogProps,
  type UseRevisionMarkupDialogReturn,
} from './editor/DocxEditorRevisionMarkupDialog';
export type {
  RevisionMarkupDialogSession,
  RevisionMarkupChromeHandlers,
} from '@docx-editor.dev/core/editor';

export {
  DocxEditorCompareDocumentsDialog,
  useCompareDocumentsDialog,
  type CompareDocumentsDialogValues,
  type DocxEditorCompareDocumentsDialogProps,
  type UseCompareDocumentsDialogReturn,
} from './editor/DocxEditorCompareDocumentsDialog';
export type {
  CompareDocumentsChromeHandlers,
  CompareDocumentsDialogSession,
  CompareDocumentsEngineErrorCode,
  CompareDocumentsErrorCode,
  CompareDocumentsRefusalReason,
  CompareDocumentsOutcome,
  CompareDocumentsRequest,
  ReplaceDocumentErrorCode,
  ReplaceDocumentOutcome,
  ReplaceDocumentRefusal,
  ReplaceDocumentRefusalReason,
  ReplaceDocumentRequest,
} from '@docx-editor.dev/core/editor';

export type {
  DrawingGraphicKind,
  DrawingSupport,
  DrawingSupportIssue,
} from '@docx-editor.dev/core/store';
export type {
  UnsupportedElement,
  UnsupportedElementLayout,
  UnsupportedElementRule,
} from '@docx-editor.dev/core/editor';
export {
  DocxEditorUnsupportedElement,
  type DocxEditorUnsupportedElementProps,
} from './editor/DocxEditorUnsupportedElement';
