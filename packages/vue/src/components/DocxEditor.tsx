import { DocxEditorUnsupportedElement } from '../editor/DocxEditorUnsupportedElement';
import { DocxEditorRevisionMarkupDialog } from '../editor/DocxEditorRevisionMarkupDialog';
import { DocxEditorCompareDocumentsDialog } from '../editor/DocxEditorCompareDocumentsDialog';
import { DocxEditorRevisionMarkup } from '../editor/DocxEditorRevisionMarkup';
import type {
  RevisionMarkupOptions,
  ResolvedRevisionMarkup,
  ReviewDisplayMode,
  FieldResultsMode,
  ContentLockPolicy,
  OoxmlPackageLimits,
  LockedControlNavigation,
  LanguageOption,
  MeasurementUnit,
} from '@docx-editor.dev/core/editor';
import { DocxEditorExportDialog } from '../editor/DocxEditorExportDialog';
import { DocxEditorPrintDialog } from '../editor/DocxEditorPrintDialog';
import { DocxEditorContentControlWidget } from '../editor/DocxEditorContentControlWidget';
import { DocxEditorInvalidTextFormFieldDialog } from '../editor/DocxEditorInvalidTextFormFieldDialog';
import { DocxEditorImageAltTextPopup } from '../editor/images/ImageAltText';
import { DocxEditorImagePropertiesDialog } from '../editor/images/ImageProperties';
import { createPackagedPopups } from '../editor/popup-config';
import { DocxEditorTextFormFieldDialog } from '../editor/DocxEditorTextFormFieldDialog';
import {
  computed,
  defineComponent,
  h,
  provide,
  shallowRef,
  type CSSProperties,
  type PropType,
  type VNode,
} from 'vue';
import type { TranslationKey } from '../i18n';
import { LocaleProvider, useChromeDir, useTranslation } from '../i18n';
import { useResolvedDark } from '../editor/color-mode-context';
import { useFontErrorForwarder } from '../editor/useDocxEditorRoot';
import { DocxEditorRoot } from '../editor/DocxEditorRoot';
import { DocxEditorViewport } from '../editor/DocxEditorViewport';
import { DocxEditorContent } from '../editor/DocxEditorContent';
import { DocxEditorWindow } from '../editor/DocxEditorWindow';
import { DocxEditorLoading, warnLoadingIndicatorWithoutChrome } from '../editor/DocxEditorLoading';
import { DocxEditorToolbar } from '../editor/toolbar';
import { DocxEditorMenu } from '../editor/menu';
import { DocxEditorHorizontalRuler, DocxEditorVerticalRuler } from '../editor/DocxEditorRulers';
import { DocxEditorDocumentOutline } from '../editor/DocxEditorOutline';
import { DocxEditorChartPane, DocxEditorSidePanel } from '../editor/charts';
import { DocxEditorShapePane } from '../editor/shapes';
import { ChartInsert } from '../editor/charts/ChartInsert';
import { ColorPicker } from '../editor/color/ColorPicker';
import * as ObjectParts from '../editor/objects';
import { DocxEditorNavigation, Navigation } from '../editor/navigation';
import type { DocxEditorNavigationProps } from '../editor/navigation';
import { DocxEditorPageSetupDialog } from '../editor/DocxEditorPageSetup';
import { DocxEditorParagraphDialog } from '../editor/DocxEditorParagraphDialog';
import { DocxEditorWatermarkDialog } from '../editor/DocxEditorWatermark';
import { DocxEditorBookmarkDialog } from '../editor/DocxEditorBookmark';
import { DocxEditorSplitCellDialog } from '../editor/DocxEditorSplitCell';
import { DocxEditorNumberingValueDialog } from '../editor/DocxEditorNumberingValue';
import { DocxEditorPageNumbersDialog } from '../editor/DocxEditorPageNumbers';
import { DocxEditorDeleteCellsDialog } from '../editor/DocxEditorDeleteCellsDialog';
import { DocxEditorPageNumber, PageNumberTranslationContext } from '../editor/DocxEditorPageNumber';
import { DocxEditorFontNotice, warnFontNoticeSlot } from '../editor/DocxEditorFontNotice';
import {
  DocxEditorFieldUpdateNotice,
  type DocxEditorFieldUpdateNoticeProps,
} from '../editor/DocxEditorFieldUpdateNotice';
import {
  DocxEditorLoadingBar,
  type DocxEditorLoadingBarContext,
  type DocxEditorLoadingBarProps,
} from '../editor/DocxEditorLoadingBar';
import {
  DocxEditorWriteLockNotice,
  type DocxEditorWriteLockNoticeProps,
} from '../editor/DocxEditorWriteLockNotice';
import {
  DocxEditorRefusalNotice,
  type DocxEditorRefusalNoticeProps,
} from '../editor/DocxEditorRefusalNotice';
import type {
  DocxEditorFontNoticeContext,
  DocxEditorFontNoticeProps,
} from '../editor/DocxEditorFontNotice';
import { DocxEditorOpenFailure, warnOpenFailureActions } from '../editor/DocxEditorOpenFailure';
import type {
  DocxEditorOpenFailureContext,
  DocxEditorOpenFailureProps,
} from '../editor/DocxEditorOpenFailure';
import { DocxEditorHeaderFooterChrome } from '../editor/DocxEditorHeaderFooter';
import { DocxEditorHyperLink } from '../editor/DocxEditorHyperLink';
import { DocxEditorEquation } from '../editor/DocxEditorEquation';
import {
  DocxEditorNotesChrome,
  DocxEditorNotePropertiesDialog,
  DocxEditorNotesContextMenu,
  DocxEditorNotePreview,
} from '../editor/DocxEditorNotes';
import {
  DocxEditorContextMenu,
  ContextMenu,
  TableMenu,
  type DocxEditorTableMenuNamespace,
} from '../editor/contextmenu';
import { DocxEditorContentControl } from '../editor/DocxEditorContentControl';
import {
  DocxEditorAuthorStyle,
  DocxEditorColorByChangeType,
} from '../editor/DocxEditorAuthorStyle';
import { ScopedByAncestorContext } from '../editor/scope-context';
import { useDocxEditor } from '../editor/context';
import type { EditorModule } from '@docx-editor.dev/core/editor';
import type { DocxEditorContextMenuProps } from '../editor/contextmenu';
import type { DocxEditorMenuProps } from '../editor/menu';
import type { DocxEditorProps, DocxEditorRef } from '../types';
import { createDocxEditorRefApi } from './DocxEditor/useDocxEditorRefApi';
import type {
  DocumentChange,
  Editor,
  EditorFontError,
  TableInteractionLabelKey,
} from '@docx-editor.dev/core/contracts/editor';
import { isDateValue } from '../editor/field-date-warning';

const CONTAINER_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  width: '100%',
  backgroundColor: 'var(--doc-bg)',
};

const SCROLL_AREA_STYLE: CSSProperties = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflowAnchor: 'none',
};

const WORKSPACE_STYLE: CSSProperties = {
  position: 'relative',
  display: 'flex',
  flex: 1,
  minHeight: 0,
  minWidth: 0,
};

const RULER_ROW_STYLE: CSSProperties = {
  flex: 'none',
  minHeight: '34px',
  padding: '6px 0 2px',
  overflow: 'hidden',
  scrollbarGutter: 'stable both-edges',
  backgroundColor: 'var(--doc-bg)',
};

const VERTICAL_RULER_STYLE: CSSProperties = {
  position: 'absolute',
  top: '40px',
  // The inline start of the wrapper's own `dir`: the right edge in a right-to-left interface.
  insetInlineStart: 0,
  zIndex: 10,
  pointerEvents: 'none',
};

// The band is a stacking context, so it caps every popup inside it: it must sit in
// the overlay band, or the navigation pane (chrome band, 40) paints over every menu
// the toolbar opens.
const CHROME_BAND_STYLE: CSSProperties = {
  flex: 'none',
  display: 'flex',
  flexDirection: 'column',
  position: 'relative',
  zIndex: 'var(--doc-z-overlay)',
  backgroundColor: 'var(--doc-surface)',
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'var(--doc-border)',
  boxShadow: '0 1px 3px var(--doc-shadow-subtle)',
};

const TOOLBAR_ROW_STYLE: CSSProperties = {
  padding: '8px 12px',
};

const TITLE_BAR_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '8px 12px 0',
  color: 'var(--doc-text)',
};

const TITLE_BLOCK_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minWidth: 0,
  gap: '2px',
};

const TITLE_INPUT_STYLE: CSSProperties = {
  flex: 1,
  minWidth: 0,
  font: 'inherit',
  color: 'inherit',
  backgroundColor: 'transparent',
  border: '1px solid transparent',
  borderRadius: '4px',
  padding: '2px 6px',
};

const ScopedChrome = defineComponent({
  name: 'ScopedChrome',
  props: {
    scoped: { type: Boolean, required: true },
  },
  setup(props, { slots }) {
    provide(ScopedByAncestorContext, props.scoped);
    return () => slots.default?.();
  },
});

/** @public */
export interface DocxEditorNamespace {
  /**
   * The packaged editor. The second parameter types its slots for templates:
   * `#openFailureActions` receives the refused open, the packaged message, and `dismiss`.
   * `#fontNotice` receives the substituted families, the packaged message, and `dismiss`.
   * `emit` types the events, so `@ready`, `@font-error`, and the other handlers get their payloads.
   */
  (
    props: DocxEditorProps,
    context?: {
      emit: {
        (event: 'ready', editor: Editor): void;
        (event: 'change', change: DocumentChange): void;
        (event: 'revisionMarkupChange', settings: ResolvedRevisionMarkup): void;
        (event: 'fontError', error: EditorFontError): void;
        (event: 'save'): void;
        (event: 'open'): void;
        (event: 'titleChange', title: string): void;
      };
      slots: {
        default?: () => VNode[];
        titleBarLeft?: () => VNode[];
        titleBarRight?: () => VNode[];
        loadingIndicator?: () => VNode[];
        loadingBar?: (context: DocxEditorLoadingBarContext) => VNode[];
        openFailureActions?: (context: DocxEditorOpenFailureContext) => VNode[];
        fontNotice?: (context: DocxEditorFontNoticeContext) => VNode[];
      };
    }
  ): VNode;
  readonly TextFormFieldDialog: typeof DocxEditorTextFormFieldDialog;
  readonly ContentControlWidget: typeof DocxEditorContentControlWidget;
  readonly InvalidTextFormFieldDialog: typeof DocxEditorInvalidTextFormFieldDialog;
  readonly ImageAltTextPopup: typeof DocxEditorImageAltTextPopup;
  readonly ImagePropertiesDialog: typeof DocxEditorImagePropertiesDialog;
  readonly NotePropertiesDialog: typeof DocxEditorNotePropertiesDialog;
  readonly NotesContextMenu: typeof DocxEditorNotesContextMenu;
  readonly NotePreview: typeof DocxEditorNotePreview;
  readonly Root: typeof DocxEditorRoot;
  readonly Viewport: typeof DocxEditorViewport;
  readonly Content: typeof DocxEditorContent;
  /** The editor panel in a pop-out window while `open`; see the pop-out guide. */
  readonly Window: typeof DocxEditorWindow;
  readonly Toolbar: typeof DocxEditorToolbar;
  readonly Menu: typeof DocxEditorMenu;
  readonly Loading: typeof DocxEditorLoading;
  readonly HorizontalRuler: typeof DocxEditorHorizontalRuler;
  readonly VerticalRuler: typeof DocxEditorVerticalRuler;
  readonly DocumentOutline: typeof DocxEditorDocumentOutline;
  /**
   * The side panel that holds the Chart pane or the Format shape pane; the host renders it to
   * show it.
   */
  readonly SidePanel: typeof DocxEditorSidePanel;
  /** The Chart pane: the type, elements, colors, and data of the selected chart. */
  readonly ChartPane: typeof DocxEditorChartPane;
  /** The Format shape pane: the fill and outline of the selected shape. */
  readonly ShapePane: typeof DocxEditorShapePane;
  /** The sections of a pane (`PANE_SECTIONS`), each a heading over its slot parts. */
  readonly PaneSections: typeof ObjectParts.DocxEditorPaneSections;
  /** The shared colour picker compound (`Root`, `Trigger`, `Content`, `Swatch`, …). */
  readonly ColorPicker: typeof ColorPicker;
  /** The fill colour of the selected shape (`shape.fill`). */
  readonly ShapeFill: typeof ObjectParts.DocxEditorShapeFill;
  /** The fill transparency of the selected shape (`shape.fillTransparency`). */
  readonly ShapeFillTransparency: typeof ObjectParts.DocxEditorShapeFillTransparency;
  /** The outline colour of the selected shape (`shape.outlineColor`). */
  readonly ShapeOutlineColor: typeof ObjectParts.DocxEditorShapeOutlineColor;
  /** The outline width of the selected shape (`shape.outlineWidth`). */
  readonly ShapeOutlineWidth: typeof ObjectParts.DocxEditorShapeOutlineWidth;
  /** The outline dash of the selected shape (`shape.outlineDash`). */
  readonly ShapeOutlineDash: typeof ObjectParts.DocxEditorShapeOutlineDash;
  /** The type of the selected chart (`chart.type`). */
  readonly ChartType: typeof ObjectParts.DocxEditorChartType;
  /** The title of the selected chart (`chart.title`). */
  readonly ChartTitle: typeof ObjectParts.DocxEditorChartTitle;
  /** The legend position of the selected chart (`chart.legend`). */
  readonly ChartLegend: typeof ObjectParts.DocxEditorChartLegend;
  /** The data labels toggle of the selected chart (`chart.dataLabels`). */
  readonly ChartDataLabels: typeof ObjectParts.DocxEditorChartDataLabels;
  /** The axes toggle of the selected chart (`chart.axes`). */
  readonly ChartAxes: typeof ObjectParts.DocxEditorChartAxes;
  /** The gridlines toggle of the selected chart (`chart.gridlines`). */
  readonly ChartGridlines: typeof ObjectParts.DocxEditorChartGridlines;
  /** The category (X) axis title of the selected chart (`chart.categoryAxisTitle`). */
  readonly ChartCategoryAxisTitle: typeof ObjectParts.DocxEditorChartCategoryAxisTitle;
  /** The value (Y) axis title of the selected chart (`chart.valueAxisTitle`). */
  readonly ChartValueAxisTitle: typeof ObjectParts.DocxEditorChartValueAxisTitle;
  /** The series (or point) colours of the selected chart (`chart.seriesColor`). */
  readonly ChartSeriesColors: typeof ObjectParts.DocxEditorChartSeriesColors;
  /** The data editor of the selected chart (`chart.data`). */
  readonly ChartData: typeof ObjectParts.DocxEditorChartData;
  /** The chart type list that inserts a chart (`insert.chart`), with `Trigger`, `Content`, `Item`. */
  readonly ChartInsert: typeof ChartInsert;
  readonly Navigation: typeof Navigation;
  /** File export progress and errors, configured through popups.export. */
  readonly ExportDialog: typeof DocxEditorExportDialog;
  /** File print progress and errors, configured through popups.print. */
  readonly PrintDialog: typeof DocxEditorPrintDialog;
  readonly PageSetupDialog: typeof DocxEditorPageSetupDialog;
  /** The Paragraph dialog: alignment, indentation, spacing and the paragraph flags. */
  readonly ParagraphDialog: typeof DocxEditorParagraphDialog;
  /** Watermark dialog — none, picture or text — applied as one undo step. */
  readonly WatermarkDialog: typeof DocxEditorWatermarkDialog;
  /** Bookmark dialog — list, add, delete and go to bookmarks. */
  readonly BookmarkDialog: typeof DocxEditorBookmarkDialog;
  /** Split cells dialog — split the cell at the selection into columns and rows. */
  readonly SplitCellDialog: typeof DocxEditorSplitCellDialog;
  /** Set numbering value dialog — restart or continue the list at the caret at a number. */
  readonly NumberingValueDialog: typeof DocxEditorNumberingValueDialog;
  /** Page Numbers dialog — the format and first page number of a section, as one undo step. */
  readonly PageNumbersDialog: typeof DocxEditorPageNumbersDialog;
  /** Delete cells dialog — Backspace over selected cells deletes their rows or columns. */
  readonly DeleteCellsDialog: typeof DocxEditorDeleteCellsDialog;
  readonly PageNumber: typeof DocxEditorPageNumber;
  readonly FontNotice: typeof DocxEditorFontNotice;
  /** Offers a field update when the document asks for one, from `snapshot().fieldUpdate`. */
  readonly FieldUpdateNotice: typeof DocxEditorFieldUpdateNotice;
  /** Why the editor refuses edits at the selection, from `snapshot().writeLock`. */
  readonly WriteLockNotice: typeof DocxEditorWriteLockNotice;
  /** The thin bar that fills while a long document loads, from `snapshot().loadingProgress`. */
  readonly LoadingBar: typeof DocxEditorLoadingBar;
  readonly RefusalNotice: typeof DocxEditorRefusalNotice;
  /** The dialog that explains a file the editor refused to open. Mounted by default. */
  readonly OpenFailure: typeof DocxEditorOpenFailure;
  readonly HeaderFooterChrome: typeof DocxEditorHeaderFooterChrome;
  readonly NotesChrome: typeof DocxEditorNotesChrome;
  /** The default linear-math popover for a clicked OMML equation. */
  readonly Equation: typeof DocxEditorEquation;
  readonly HyperLink: typeof DocxEditorHyperLink;
  readonly ContextMenu: typeof ContextMenu;
  /**
   * The menu that a table row, column, or table grip opens, with its rows as statics.
   * Mounted by default through `popups.tableMenu`.
   */
  readonly TableMenu: DocxEditorTableMenuNamespace;
  readonly ContentControl: typeof DocxEditorContentControl;
  readonly RevisionMarkup: typeof DocxEditorRevisionMarkup;
  readonly RevisionMarkupDialog: typeof DocxEditorRevisionMarkupDialog;
  readonly CompareDocumentsDialog: typeof DocxEditorCompareDocumentsDialog;
  readonly UnsupportedElement: typeof DocxEditorUnsupportedElement;
  readonly AuthorStyle: typeof DocxEditorAuthorStyle;
  readonly ColorByChangeType: typeof DocxEditorColorByChangeType;
}

const docxEditorFrameProps = {
  popups: Object as PropType<DocxEditorProps['popups']>,
  document: {
    type: [String, Object, Uint8Array, ArrayBuffer] as PropType<DocxEditorProps['document']>,
    default: undefined,
  },
  fonts: {
    type: [Object, Function, Array] as PropType<DocxEditorProps['fonts']>,
    default: undefined,
  },
  fontShaping: {
    type: Object as PropType<DocxEditorProps['fontShaping']>,
    default: undefined,
  },
  localFonts: {
    type: String as PropType<DocxEditorProps['localFonts']>,
    default: undefined,
  },
  imageDecodePort: {
    type: Object as PropType<DocxEditorProps['imageDecodePort']>,
    default: undefined,
  },
  class: { type: String, default: undefined },
  t: { type: Function as PropType<DocxEditorProps['t']>, default: undefined },
  colorMode: { type: String as PropType<'light' | 'dark' | 'system'>, default: 'light' },
  chrome: { type: Boolean, default: undefined },
  title: { type: String, default: undefined },
  menu: { type: [Boolean, Object] as PropType<boolean | DocxEditorMenuProps>, default: undefined },
  hyperlinkPopup: { type: Boolean, default: undefined },
  contextMenu: {
    type: [Boolean, Object] as PropType<boolean | DocxEditorContextMenuProps>,
    default: undefined,
  },
  navigation: {
    type: [Boolean, Object] as PropType<boolean | DocxEditorNavigationProps>,
    default: undefined,
  },
  openFailure: {
    type: [Boolean, Object] as PropType<boolean | DocxEditorOpenFailureProps>,
    default: undefined,
  },
  fontNotice: {
    type: [Boolean, Object] as PropType<boolean | DocxEditorFontNoticeProps>,
    default: undefined,
  },
  fieldUpdateNotice: {
    type: [Boolean, Object] as PropType<boolean | DocxEditorFieldUpdateNoticeProps>,
    default: undefined,
  },
  loadingBar: {
    type: [Boolean, Object] as PropType<boolean | DocxEditorLoadingBarProps>,
    default: undefined,
  },
  writeLockNotice: {
    type: [Boolean, Object] as PropType<boolean | DocxEditorWriteLockNoticeProps>,
    default: undefined,
  },
  refusalNotice: {
    type: [Boolean, Object] as PropType<boolean | DocxEditorRefusalNoticeProps>,
    default: undefined,
  },
  rulers: { type: Boolean, default: undefined },
  mode: { type: String as PropType<DocxEditorProps['mode']>, default: undefined },
  zoom: { type: Number, default: undefined },
  revisionMarkup: Object as PropType<RevisionMarkupOptions>,
  reviewDisplayMode: String as PropType<ReviewDisplayMode>,
  fieldResults: { type: String as PropType<FieldResultsMode>, default: undefined },
  fieldDate: {
    // Not `type: Date`: a `Date` from another window or frame fails that check.
    type: null as unknown as PropType<Date>,
    default: undefined,
    validator: (value: unknown) => value === undefined || isDateValue(value),
  },
  contentLockPolicy: { type: Object as PropType<ContentLockPolicy>, default: undefined },
  limits: { type: Object as PropType<OoxmlPackageLimits>, default: undefined },
  lockedControlNavigation: {
    type: String as PropType<LockedControlNavigation>,
    default: undefined,
  },
  zoomMode: { type: [Object, String] as PropType<DocxEditorProps['zoomMode']>, default: undefined },
  locale: { type: String, default: undefined },
  measurementUnit: { type: String as PropType<MeasurementUnit>, default: undefined },
  languages: {
    type: Array as PropType<ReadonlyArray<string | LanguageOption>>,
    default: undefined,
  },
  author: { type: String, default: undefined },
  modules: { type: Array as PropType<readonly EditorModule[]>, default: undefined },
  onSave: { type: Function as PropType<() => void>, default: undefined },
  onOpen: { type: Function as PropType<() => void>, default: undefined },
  /** Prefer over {@link onSave} when passing from TSX — `onSave` binds as a listener. */
  saveHandler: { type: Function as PropType<() => void>, default: undefined },
  /** Prefer over {@link onOpen} when passing from TSX — `onOpen` binds as a listener. */
  openHandler: { type: Function as PropType<() => void>, default: undefined },
  onTitleChange: { type: Function as PropType<(title: string) => void>, default: undefined },
} as const;

const docxEditorSugarProps = {
  ...docxEditorFrameProps,
  i18n: { type: Object as PropType<DocxEditorProps['i18n']>, default: undefined },
  onSave: { type: Function as PropType<() => void>, default: undefined },
  onOpen: { type: Function as PropType<() => void>, default: undefined },
  saveHandler: { type: Function as PropType<() => void>, default: undefined },
  openHandler: { type: Function as PropType<() => void>, default: undefined },
  onTitleChange: { type: Function as PropType<(title: string) => void>, default: undefined },
} as const;

// The payload of each event, so `@ready`, `@font-error`, and the other handlers are typed.
// The validators always pass; they exist only to carry the types.
const docxEditorEmits = {
  ready: (_editor: Editor) => true,
  change: (_change: DocumentChange) => true,
  revisionMarkupChange: (_settings: ResolvedRevisionMarkup) => true,
  fontError: (_error: EditorFontError) => true,
  save: () => true,
  open: () => true,
  titleChange: (_title: string) => true,
};

const DocxEditorFrame = defineComponent({
  name: 'DocxEditorFrame',
  inheritAttrs: false,
  props: docxEditorFrameProps,
  emits: docxEditorEmits,
  setup(props, { attrs, emit, slots, expose }) {
    const onFontError = useFontErrorForwarder((error) => emit('fontError', error));
    const hostSave = computed(
      () =>
        props.saveHandler ??
        props.onSave ??
        (attrs.saveHandler as (() => void) | undefined) ??
        (attrs.onSave as (() => void) | undefined)
    );
    const hostOpen = computed(
      () =>
        props.openHandler ??
        props.onOpen ??
        (attrs.openHandler as (() => void) | undefined) ??
        (attrs.onOpen as (() => void) | undefined)
    );
    const hostTitleChange = computed(
      () => props.onTitleChange ?? (attrs.onTitleChange as ((title: string) => void) | undefined)
    );
    const chrome = computed(() => props.chrome ?? true);
    const menu = computed(() => props.menu ?? true);
    const navigation = computed(() => props.navigation ?? true);
    const openFailure = computed(() => props.openFailure ?? true);
    const fontNotice = computed(() => props.fontNotice ?? true);
    const fieldUpdateNotice = computed(() => props.fieldUpdateNotice ?? true);
    const loadingBar = computed(() => props.loadingBar ?? true);
    const writeLockNotice = computed(() => props.writeLockNotice ?? true);
    const refusalNotice = computed(() => props.refusalNotice ?? true);
    const rulers = computed(() => props.rulers ?? true);
    const contextMenu = computed(() => props.contextMenu ?? true);
    const hyperlinkPopup = computed(() => props.hyperlinkPopup ?? true);

    // Chrome colour mode: 'system' subscribes to the OS setting. The same rule `Root`
    // applies, which this also hands the mode to for the parts that scope themselves.
    const isDark = useResolvedDark(() => props.colorMode);
    const translation = useTranslation();
    // The chrome direction a provider decided; nothing keeps the host page direction.
    const chromeDir = useChromeDir();
    const translate = computed(() => {
      const custom = props.t;
      const catalogT = translation.t;
      return (key: string, params?: Record<string, string | number>) =>
        custom ? custom(key, params) : catalogT(key as TranslationKey, params);
    });

    const tableInteractionLabel = (key: TableInteractionLabelKey) => translate.value(key);

    provide(PageNumberTranslationContext, (key) => translate.value(key));

    const handleRef = shallowRef<DocxEditorRef | null>(null);
    expose({
      load: (document) => handleRef.value?.load(document),
      save: () => handleRef.value?.save() ?? Promise.resolve(null),
      getDocumentHandle: () => handleRef.value?.getDocumentHandle() ?? null,
      getEditor: () => handleRef.value?.getEditor() ?? null,
      focus: () => handleRef.value?.focus(),
      exec: (command, options) =>
        handleRef.value?.exec(command, options) ?? {
          ok: false,
          code: 'notFound',
          reason: 'no editor is mounted',
        },
      snapshot: (options) =>
        handleRef.value?.snapshot(options) ?? createDocxEditorRefApi(() => null).snapshot(options),
    } satisfies DocxEditorRef);

    const RefBridge = defineComponent({
      name: 'DocxEditorRefBridge',
      setup() {
        const editor = useDocxEditor();
        handleRef.value = createDocxEditorRefApi(() => editor.value);
        return () => null;
      },
    });

    return () => {
      if (!chrome.value && slots.loadingIndicator) warnLoadingIndicatorWithoutChrome();
      warnOpenFailureActions(openFailure.value, slots.openFailureActions !== undefined);
      warnFontNoticeSlot(fontNotice.value, slots.fontNotice !== undefined, chrome.value);
      const t = translate.value;
      const viewportClass =
        chrome.value && isDark.value ? 'dark' : chrome.value ? undefined : props.class;
      const viewport = h(
        DocxEditorViewport,
        {
          class: viewportClass,
          style: chrome.value ? SCROLL_AREA_STYLE : undefined,
          ...(!chrome.value && props.class ? {} : {}),
        },
        {
          default: () => [
            chrome.value ? h(DocxEditorHeaderFooterChrome) : null,
            chrome.value ? h(DocxEditorNotesChrome) : null,
            h(DocxEditorContent),
            rulers.value && chrome.value
              ? h(
                  'div',
                  {
                    style: VERTICAL_RULER_STYLE,
                    dir: chromeDir.value,
                  },
                  [h(DocxEditorVerticalRuler)]
                )
              : null,
            slots.default?.(),
          ],
        }
      );

      const menuProps = typeof menu.value === 'object' ? menu.value : ({} as DocxEditorMenuProps);

      const tree = chrome.value
        ? h(
            'div',
            {
              class: `docx-editor${isDark.value ? ' dark' : ''}${props.class ? ` ${props.class}` : ''}`,
              style: CONTAINER_STYLE,
              // A right-to-left catalog mirrors the chrome. Otherwise the chrome inherits the
              // host page direction; the viewport keeps a left-to-right base either way.
              dir: chromeDir.value,
            },
            [
              h('div', { style: CHROME_BAND_STYLE }, [
                h('div', { style: TITLE_BAR_STYLE }, [
                  slots.titleBarLeft?.(),
                  h('div', { style: TITLE_BLOCK_STYLE }, [
                    hostTitleChange.value !== undefined
                      ? h('input', {
                          'aria-label': t('titleBar.documentNameAriaLabel'),
                          value: props.title ?? '',
                          placeholder: t('titleBar.untitled'),
                          style: TITLE_INPUT_STYLE,
                          onInput: (event: Event) => {
                            const value = (event.target as HTMLInputElement).value;
                            hostTitleChange.value?.(value);
                            emit('titleChange', value);
                          },
                        })
                      : h(
                          'span',
                          { style: { minWidth: 0, padding: '2px 6px' } },
                          props.title ?? t('titleBar.untitled')
                        ),
                    menu.value !== false
                      ? h(DocxEditorMenu, {
                          t,
                          ...(props.title !== undefined ? { fileName: props.title } : {}),
                          ...(hostOpen.value !== undefined ? { openHandler: hostOpen.value } : {}),
                          ...(hostSave.value !== undefined ? { saveHandler: hostSave.value } : {}),
                          ...menuProps,
                        })
                      : null,
                  ]),
                  slots.titleBarRight?.(),
                ]),
                h('div', { style: TOOLBAR_ROW_STYLE }, [
                  // One place for the reason: the notice below, or the bar when it is removed.
                  h(
                    DocxEditorToolbar,
                    { t, writeLockStatus: writeLockNotice.value === false },
                    {
                      // It draws along the bottom edge of the toolbar, so the page stays in place.
                      default: () =>
                        loadingBar.value === false
                          ? []
                          : [
                              h(
                                DocxEditorLoadingBar,
                                {
                                  t,
                                  ...(typeof loadingBar.value === 'object' ? loadingBar.value : {}),
                                },
                                slots.loadingBar ? { default: slots.loadingBar } : undefined
                              ),
                            ],
                    }
                  ),
                ]),
              ]),
              rulers.value
                ? h('div', { style: RULER_ROW_STYLE, 'data-testid': 'docx-editor-ruler-row' }, [
                    h(DocxEditorHorizontalRuler),
                  ])
                : null,
              fieldUpdateNotice.value === false
                ? null
                : h(DocxEditorFieldUpdateNotice, {
                    t,
                    ...(typeof fieldUpdateNotice.value === 'object' ? fieldUpdateNotice.value : {}),
                  }),
              h('div', { style: WORKSPACE_STYLE }, [
                navigation.value === false
                  ? null
                  : h(DocxEditorNavigation, {
                      t,
                      ...(typeof navigation.value === 'object' ? navigation.value : {}),
                    }),
                viewport,
                h(DocxEditorPageNumber),
                // Pinned over the bottom of the workspace, so it never moves the page.
                writeLockNotice.value === false
                  ? null
                  : h(DocxEditorWriteLockNotice, {
                      t,
                      ...(typeof writeLockNotice.value === 'object' ? writeLockNotice.value : {}),
                    }),
                // Why the reader's last key, paste, or command was refused, in the same place.
                refusalNotice.value === false
                  ? null
                  : h(DocxEditorRefusalNotice, {
                      t,
                      ...(typeof refusalNotice.value === 'object' ? refusalNotice.value : {}),
                    }),
                h(
                  DocxEditorLoading,
                  { overlay: true },
                  slots.loadingIndicator ? { indicator: slots.loadingIndicator } : undefined
                ),
              ]),
              // A late font warning must not push the page and caret down.
              fontNotice.value === false
                ? null
                : h(
                    DocxEditorFontNotice,
                    { t, ...(typeof fontNotice.value === 'object' ? fontNotice.value : {}) },
                    slots.fontNotice ? { default: slots.fontNotice } : undefined
                  ),
            ]
          )
        : viewport;

      return h(
        DocxEditorRoot,
        {
          ...(props.document !== undefined ? { document: props.document } : {}),
          ...(props.fonts ? { fonts: props.fonts } : {}),
          ...(props.fontShaping ? { fontShaping: props.fontShaping } : {}),
          ...(props.localFonts !== undefined ? { localFonts: props.localFonts } : {}),
          ...(props.imageDecodePort ? { imageDecodePort: props.imageDecodePort } : {}),
          ...(props.author !== undefined ? { author: props.author } : {}),
          ...(props.locale !== undefined ? { locale: props.locale } : {}),
          ...(props.measurementUnit !== undefined
            ? { measurementUnit: props.measurementUnit }
            : {}),
          ...(props.languages !== undefined ? { languages: props.languages } : {}),
          popups: createPackagedPopups(props.popups, hyperlinkPopup.value, contextMenu.value, t),
          translate: t,
          // Resolved once, here: Root takes the answer, so the OS setting has one subscriber.
          // Only with chrome: `chrome={false}` has never themed its bare viewport.
          ...(chrome.value ? { colorMode: isDark.value ? 'dark' : 'light' } : {}),
          ...(props.mode !== undefined ? { mode: props.mode } : { mode: 'edit' }),
          ...(props.modules !== undefined ? { modules: props.modules } : {}),
          ...(props.zoom !== undefined ? { zoom: props.zoom } : {}),
          revisionMarkup: props.revisionMarkup,
          reviewDisplayMode: props.reviewDisplayMode,
          ...(props.fieldResults !== undefined ? { fieldResults: props.fieldResults } : {}),
          ...(props.fieldDate !== undefined ? { fieldDate: props.fieldDate } : {}),
          ...(props.contentLockPolicy !== undefined
            ? { contentLockPolicy: props.contentLockPolicy }
            : {}),
          ...(props.limits !== undefined ? { limits: props.limits } : {}),
          ...(props.lockedControlNavigation !== undefined
            ? { lockedControlNavigation: props.lockedControlNavigation }
            : {}),
          onRevisionMarkupChange: (settings: ResolvedRevisionMarkup) =>
            emit('revisionMarkupChange', settings),
          ...(props.zoomMode !== undefined ? { zoomMode: props.zoomMode } : {}),
          tableInteractionLabel,
          onReady: (editor: Editor) => emit('ready', editor),
          onChange: (change: DocumentChange) => emit('change', change),
          onFontError,
        },
        {
          default: () => [
            h(RefBridge),
            h(ScopedChrome, { scoped: chrome.value }, { default: () => tree }),
            // A modal, so it shows with or without chrome: a refused open leaves blank pages.
            openFailure.value === false
              ? null
              : h(
                  DocxEditorOpenFailure,
                  {
                    t,
                    ...(typeof openFailure.value === 'object' ? openFailure.value : {}),
                    // Outside the chrome wrapper, so the dialog carries the colour mode itself.
                    className:
                      [
                        isDark.value ? 'dark' : undefined,
                        typeof openFailure.value === 'object'
                          ? openFailure.value.className
                          : undefined,
                      ]
                        .filter(Boolean)
                        .join(' ') || undefined,
                  },
                  slots.openFailureActions ? { actions: slots.openFailureActions } : undefined
                ),
          ],
        }
      );
    };
  },
});

const DocxEditorImpl = defineComponent({
  name: 'DocxEditor',
  inheritAttrs: false,
  props: docxEditorSugarProps,
  emits: docxEditorEmits,
  setup(props, { attrs, emit, slots, expose }) {
    const onFontError = useFontErrorForwarder((error) => emit('fontError', error));
    const hostSaveProp = () =>
      props.saveHandler ??
      props.onSave ??
      (attrs.saveHandler as (() => void) | undefined) ??
      (attrs.onSave as (() => void) | undefined);
    const hostOpenProp = () =>
      props.openHandler ??
      props.onOpen ??
      (attrs.openHandler as (() => void) | undefined) ??
      (attrs.onOpen as (() => void) | undefined);
    const hostTitleChangeProp = () =>
      props.onTitleChange ?? (attrs.onTitleChange as ((title: string) => void) | undefined);
    const api = shallowRef<DocxEditorRef | null>(null);
    expose({
      load: (document) => api.value?.load(document),
      save: () => api.value?.save() ?? Promise.resolve(null),
      getDocumentHandle: () => api.value?.getDocumentHandle() ?? null,
      getEditor: () => api.value?.getEditor() ?? null,
      focus: () => api.value?.focus(),
      exec: (command, options) =>
        api.value?.exec(command, options) ?? {
          ok: false,
          code: 'notFound',
          reason: 'no editor is mounted',
        },
      snapshot: (options) =>
        api.value?.snapshot(options) ?? createDocxEditorRefApi(() => null).snapshot(options),
    } satisfies DocxEditorRef);

    return () => {
      const { i18n, ...frameProps } = props;
      return h(LocaleProvider, i18n !== undefined ? { i18n } : {}, {
        default: () =>
          h(
            DocxEditorFrame,
            {
              ...frameProps,
              ref: (ref: unknown) => {
                api.value =
                  ref && typeof ref === 'object' && 'load' in ref
                    ? (ref as unknown as DocxEditorRef)
                    : null;
              },
              onReady: (editor: Editor) => emit('ready', editor),
              onChange: (change: DocumentChange) => emit('change', change),
              onRevisionMarkupChange: (settings: ResolvedRevisionMarkup) =>
                emit('revisionMarkupChange', settings),
              onFontError,
              saveHandler:
                hostSaveProp() !== undefined
                  ? () => {
                      hostSaveProp()!();
                      emit('save');
                    }
                  : undefined,
              openHandler:
                hostOpenProp() !== undefined
                  ? () => {
                      hostOpenProp()!();
                      emit('open');
                    }
                  : undefined,
              onTitleChange:
                hostTitleChangeProp() !== undefined
                  ? (title: string) => {
                      hostTitleChangeProp()!(title);
                      emit('titleChange', title);
                    }
                  : undefined,
            } as Record<string, unknown>,
            {
              default: slots.default,
              titleBarLeft: slots.titleBarLeft,
              titleBarRight: slots.titleBarRight,
              loadingIndicator: slots.loadingIndicator,
              loadingBar: slots.loadingBar,
              openFailureActions: slots.openFailureActions,
              fontNotice: slots.fontNotice,
            }
          ),
      });
    };
  },
});

/** @public */
export const DocxEditor = Object.assign(DocxEditorImpl, {
  TextFormFieldDialog: DocxEditorTextFormFieldDialog,
  ContentControlWidget: DocxEditorContentControlWidget,
  InvalidTextFormFieldDialog: DocxEditorInvalidTextFormFieldDialog,
  ImageAltTextPopup: DocxEditorImageAltTextPopup,
  ImagePropertiesDialog: DocxEditorImagePropertiesDialog,
  NotePropertiesDialog: DocxEditorNotePropertiesDialog,
  NotesContextMenu: DocxEditorNotesContextMenu,
  NotePreview: DocxEditorNotePreview,
  Root: DocxEditorRoot,
  Viewport: DocxEditorViewport,
  Content: DocxEditorContent,
  Window: DocxEditorWindow,
  Toolbar: DocxEditorToolbar,
  Menu: DocxEditorMenu,
  Loading: DocxEditorLoading,
  HorizontalRuler: DocxEditorHorizontalRuler,
  VerticalRuler: DocxEditorVerticalRuler,
  DocumentOutline: DocxEditorDocumentOutline,
  SidePanel: DocxEditorSidePanel,
  ChartPane: DocxEditorChartPane,
  ShapePane: DocxEditorShapePane,
  PaneSections: ObjectParts.DocxEditorPaneSections,
  ColorPicker,
  ShapeFill: ObjectParts.DocxEditorShapeFill,
  ShapeFillTransparency: ObjectParts.DocxEditorShapeFillTransparency,
  ShapeOutlineColor: ObjectParts.DocxEditorShapeOutlineColor,
  ShapeOutlineWidth: ObjectParts.DocxEditorShapeOutlineWidth,
  ShapeOutlineDash: ObjectParts.DocxEditorShapeOutlineDash,
  ChartType: ObjectParts.DocxEditorChartType,
  ChartTitle: ObjectParts.DocxEditorChartTitle,
  ChartLegend: ObjectParts.DocxEditorChartLegend,
  ChartDataLabels: ObjectParts.DocxEditorChartDataLabels,
  ChartAxes: ObjectParts.DocxEditorChartAxes,
  ChartGridlines: ObjectParts.DocxEditorChartGridlines,
  ChartCategoryAxisTitle: ObjectParts.DocxEditorChartCategoryAxisTitle,
  ChartValueAxisTitle: ObjectParts.DocxEditorChartValueAxisTitle,
  ChartSeriesColors: ObjectParts.DocxEditorChartSeriesColors,
  ChartData: ObjectParts.DocxEditorChartData,
  ChartInsert,
  Navigation: DocxEditorNavigation,
  ExportDialog: DocxEditorExportDialog,
  PrintDialog: DocxEditorPrintDialog,
  PageSetupDialog: DocxEditorPageSetupDialog,
  ParagraphDialog: DocxEditorParagraphDialog,
  WatermarkDialog: DocxEditorWatermarkDialog,
  BookmarkDialog: DocxEditorBookmarkDialog,
  SplitCellDialog: DocxEditorSplitCellDialog,
  NumberingValueDialog: DocxEditorNumberingValueDialog,
  PageNumbersDialog: DocxEditorPageNumbersDialog,
  DeleteCellsDialog: DocxEditorDeleteCellsDialog,
  PageNumber: DocxEditorPageNumber,
  FontNotice: DocxEditorFontNotice,
  FieldUpdateNotice: DocxEditorFieldUpdateNotice,
  WriteLockNotice: DocxEditorWriteLockNotice,
  LoadingBar: DocxEditorLoadingBar,
  RefusalNotice: DocxEditorRefusalNotice,
  OpenFailure: DocxEditorOpenFailure,
  HeaderFooterChrome: DocxEditorHeaderFooterChrome,
  NotesChrome: DocxEditorNotesChrome,
  Equation: DocxEditorEquation,
  HyperLink: DocxEditorHyperLink,
  ContextMenu: DocxEditorContextMenu,
  TableMenu,
  ContentControl: DocxEditorContentControl,
  RevisionMarkup: DocxEditorRevisionMarkup,
  RevisionMarkupDialog: DocxEditorRevisionMarkupDialog,
  CompareDocumentsDialog: DocxEditorCompareDocumentsDialog,
  UnsupportedElement: DocxEditorUnsupportedElement,
  AuthorStyle: DocxEditorAuthorStyle,
  ColorByChangeType: DocxEditorColorByChangeType,
}) as unknown as DocxEditorNamespace;

export default DocxEditor;
