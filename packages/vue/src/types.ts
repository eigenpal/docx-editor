import type {
  ContentLockPolicy,
  OoxmlPackageLimits,
  FieldResultsMode,
  FontShapingOptions,
  LocalFontsMode,
  ImageDecodePort,
  LockedControlNavigation,
  LanguageOption,
  MeasurementUnit,
  RevisionMarkupOptions,
  ReviewDisplayMode,
} from '@docx-editor.dev/core/editor';
import type {
  DocumentHandle,
  DocumentSource,
  Editor,
  EditorCommand,
  EditorExecOptions,
  EditorScope,
  EditorSnapshot,
  ExecResult,
  FontConfiguration,
  ZoomMode,
} from '@docx-editor.dev/core/contracts/editor';
import type {
  EditorModule,
  FontConfigurationFragment,
  FontResolver,
} from '@docx-editor.dev/core/editor';
import type { Translations } from '@docx-editor.dev/i18n';
import type { DocxEditorMenuProps } from './editor/menu';
import type { DocxEditorContextMenuProps } from './editor/contextmenu';
import type { DocxEditorFieldUpdateNoticeProps } from './editor/DocxEditorFieldUpdateNotice';
import type { DocxEditorNavigationProps } from './editor/navigation';
import type { DocxEditorOpenFailureProps } from './editor/DocxEditorOpenFailure';
import type { DocxEditorFontNoticeProps } from './editor/DocxEditorFontNotice';
import type { DocxEditorLoadingBarProps } from './editor/DocxEditorLoadingBar';
import type { DocxEditorWriteLockNoticeProps } from './editor/DocxEditorWriteLockNotice';
import type { DocxEditorRefusalNoticeProps } from './editor/DocxEditorRefusalNotice';

export { EditorFontError } from '@docx-editor.dev/core/contracts/editor';
export type {
  EditorFontErrorCode,
  FontConfiguration,
  FontFaceRequest,
  FontSource,
  FontSourceSubstitution,
} from '@docx-editor.dev/core/contracts/editor';

export type EditorMode = 'edit' | 'view' | 'suggesting';

/** Props for the Vue `DocxEditor` sugar host. @public */
export interface DocxEditorProps {
  popups?: import('./editor/popup-config').DocxEditorPopups;
  /**
   * Font sources. A new value replaces them in place, keeping edits, selection and history.
   * The type lets you omit it, but each editor needs a font choice. Omitted, the editor prints
   * a setup error to the console at run time, also for a blank document, and text without a
   * font file uses browser measurement. Pass `[]` to use no font files on purpose.
   */
  fonts?: FontConfiguration | FontConfigurationFragment | FontResolver | readonly [];
  /** Explicit shaping byte ceiling. A changed maxFontBytes value remounts; equal values keep the instance. */
  fontShaping?: FontShapingOptions;
  /**
   * How the editor uses fonts installed on the reader's computer, for a family that no font
   * source and no metric-compatible substitute serves. `'detect'` (default) uses the installed
   * font. `'off'` never draws the declared family from the computer: it renders in its fallback
   * face and the font notice lists it. `'read'` also reads the font file when the origin already
   * has the `local-fonts` permission. A changed value applies in place (`setLocalFonts`), so
   * edits, selection and undo history stay.
   */
  localFonts?: LocalFontsMode;
  /** Inject image decoding and preserved-image conversion. A changed port identity remounts the editor. */
  imageDecodePort?: ImageDecodePort;
  colorMode?: 'light' | 'dark' | 'system';
  /** Live resolver for chrome and drawing labels. */
  t?: (key: string, params?: Record<string, string | number>) => string;
  i18n?: Translations;
  chrome?: boolean;
  title?: string;
  menu?: boolean | DocxEditorMenuProps;
  hyperlinkPopup?: boolean;
  contextMenu?: boolean | DocxEditorContextMenuProps;
  /**
   * The packaged navigation pane: `false` removes it, an object is
   * `DocxEditorNavigationProps`. The pane captures Ctrl+F (Cmd+F on macOS) while focus is in
   * this editor and opens Find; `:navigation="{ findShortcut: false }"` leaves the shortcut
   * to the browser.
   */
  navigation?: boolean | DocxEditorNavigationProps;
  /**
   * The dialog that explains a file the editor refused to open, on by default. A refused
   * open leaves the pages blank, so without it the reader sees nothing. An object is
   * `DocxEditorOpenFailureProps`, passed straight through. `false` removes the dialog, for a
   * host that reports the failure itself through `useOpenFailure`. For your own buttons, use
   * the `openFailureActions` slot.
   */
  openFailure?: boolean | DocxEditorOpenFailureProps;
  /**
   * The bar that names the font families the document renders in substitute faces, on by
   * default with the packaged chrome. `false` removes it. An object is
   * `DocxEditorFontNoticeProps`, passed straight through. For your own notice, use the
   * `fontNotice` slot. Requires `chrome`; without it, compose `DocxEditorFontNotice` yourself.
   */
  fontNotice?: boolean | DocxEditorFontNoticeProps;
  /**
   * The bar that offers to update fields when the document asks for it, on by default with
   * the packaged chrome. It shows only for a document that sets `w:updateFields` or marks a
   * REF, NOTEREF, PAGEREF, or TOC field dirty. The editor never updates fields by itself. `false`
   * removes it. An object is `DocxEditorFieldUpdateNoticeProps`, passed straight through.
   * Requires `chrome`; without it, compose `DocxEditorFieldUpdateNotice` yourself.
   */
  fieldUpdateNotice?: boolean | DocxEditorFieldUpdateNoticeProps;
  /**
   * The thin line along the bottom edge of the toolbar that fills while a long document loads,
   * from the start of the load until all pages are ready. On by default with the packaged
   * chrome. It shows only while `snapshot().loadingProgress` is set, and it never moves the
   * page. `false` removes it. An object is `DocxEditorLoadingBarProps`, passed straight
   * through: restyle the bar with `className` and `style`. Fill the `loadingBar` slot to
   * replace it. Requires `chrome`; without it, compose `DocxEditorLoadingBar` yourself.
   */
  loadingBar?: boolean | DocxEditorLoadingBarProps;
  /**
   * The notice that says why the editor refuses edits at the selection, on by default with
   * the packaged chrome. It shows only while `snapshot().writeLock` is set. The default
   * notice skips generated tables of contents. Custom notices still receive that state.
   * `false` removes it. An object is `DocxEditorWriteLockNoticeProps`, passed straight through. Requires
   * `chrome`; without it, compose `DocxEditorWriteLockNotice` yourself.
   */
  writeLockNotice?: boolean | DocxEditorWriteLockNoticeProps;
  /**
   * The notice that says why the editor refused the reader's last action, on by default with
   * the packaged chrome. It shows for a few seconds after a refused key, typing, paste, or
   * command, and never while the write-lock notice shows. `false` removes it. An object is
   * `DocxEditorRefusalNoticeProps`, passed straight through. Requires `chrome`; without it,
   * compose `DocxEditorRefusalNotice` yourself.
   */
  refusalNotice?: boolean | DocxEditorRefusalNoticeProps;
  rulers?: boolean;
  document?: DocumentSource;
  /** Live host mode. */
  mode?: EditorMode;
  zoom?: number;
  zoomMode?: ZoomMode | 'auto';
  /**
   * Controlled viewer markup settings. Omitted fields use defaults.
   * Save callback values into this prop to accept API and dialog changes.
   * Omit this prop for uncontrolled settings. Use one configuration source.
   */
  revisionMarkup?: RevisionMarkupOptions;
  /** Initial revision display mode. */
  reviewDisplayMode?: ReviewDisplayMode;
  /**
   * How the reader edits saved field results. `'atomic'` (the default) keeps every field one
   * unit. `'editable'` allows typing, deletion, and selection inside the saved result of a
   * DATE, MERGEFIELD, HYPERLINK, or similar field. Read once, when the editor is created: a later change is ignored, with a development warning. Refused
   * with a collaboration module.
   */
  fieldResults?: FieldResultsMode;
  /**
   * Use a fixed local date and time for DATE and TIME fields. Field pictures are optional.
   * Without this option, the editor shows saved results and samples the local clock on F9.
   * Only explicit updates change saved results. Print and PDF export pass this value
   * to the PDF handler as `ChromeExportView.fieldDate`.
   * Set this option at creation. An invalid date or editable field results cause a `TypeError`.
   */
  fieldDate?: Date;
  /**
   * Opt-in relaxation of content-control locks. With `allowFormattingInLockedContent: true`,
   * readers can format `contentLocked` and `sdtContentLocked` controls while their text stays
   * protected. Read once, when the editor is created: a later change in value is ignored,
   * with a development warning.
   */
  contentLockPolicy?: ContentLockPolicy;
  /**
   * Budgets for the bounded read of each document: archive entries and size, XML parts,
   * relationships, and XML bytes and elements. Omitted, the engine defaults apply. Raise one
   * for a trusted document that a default refuses, or lower them for untrusted input. An
   * invalid value throws a `TypeError` that names the field. Read when the editor instance is
   * created. A new `document` value creates a new instance, which reads the current `limits`.
   * A change in value alone is ignored, with a development warning.
   */
  limits?: OoxmlPackageLimits;
  /**
   * How the caret moves through an inline content control whose content is locked.
   * `'characters'` (the default) walks through its characters. `'atomic'` makes
   * the control one caret unit. Read once, when the editor is created: a later change is
   * ignored, with a development warning.
   */
  lockedControlNavigation?: LockedControlNavigation;

  /**
   * BCP-47 locale for regional date input and engine-generated labels. Defaults to en-US.
   * Changes apply to subsequent edits without a remount; stored date formats are preserved.
   * UI translations are supplied separately through i18n.
   */
  locale?: string;
  /**
   * The unit the chrome shows lengths in: the Paragraph, Page Setup, and header and footer
   * distance fields, and the rulers. Omitted, it follows `locale`, else the `_lang` of `i18n`:
   * inches for `en-US`, a bare `en`, or neither, and centimeters for most others (see
   * `defaultMeasurementUnit`), so `i18n={de}` alone shows centimeters. Display only: the
   * document and dialog field values stay in twips. Changes apply without a remount.
   */
  measurementUnit?: MeasurementUnit;
  /**
   * The languages the Language picker in the Review menu offers: tags such as `'de-DE'`, or
   * `{ tag, label }` options. Omitted, the picker offers `LANGUAGE_CHOICES`. Malformed and
   * duplicate tags are dropped with a console warning. Rows without a `label` show the
   * language name in the UI locale.
   */
  languages?: ReadonlyArray<string | LanguageOption>;
  author?: string;
  /** Construction-time capability modules. Later array changes need a remount. */
  modules?: readonly EditorModule[];
  class?: string;
}

/** Imperative handle exposed by `<DocxEditor ref="…">`. @public */
export interface DocxEditorRef {
  load(document: DocumentSource): void;
  save(): Promise<ArrayBuffer | null>;
  getDocumentHandle(): DocumentHandle | null;
  getEditor(): Editor | null;
  focus(): void;
  exec(command: EditorCommand, options?: EditorExecOptions): ExecResult;
  snapshot(options?: { scope?: EditorScope }): EditorSnapshot;
}
