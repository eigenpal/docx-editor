import type {
  RevisionMarkupOptions,
  ResolvedRevisionMarkup,
  ReviewDisplayMode,
  FieldResultsMode,
  ContentLockPolicy,
  FontShapingOptions,
  LocalFontsMode,
  ImageDecodePort,
  LockedControlNavigation,
  LanguageOption,
  MeasurementUnit,
  OoxmlPackageLimits,
} from '@docx-editor.dev/core/editor';
import type { DocxEditorPopups } from './editor/popup-config';
import type { DocxEditorChildren } from './docx-editor-children';
import type {
  DocumentChange,
  DocumentHandle,
  DocumentSource,
  Editor,
  EditorCommand,
  EditorFontError,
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
import type { DocxEditorNavigationProps } from './editor/navigation';
import type {
  DocxEditorFontNoticeContext,
  DocxEditorFontNoticeProps,
} from './editor/DocxEditorFontNotice';
import type { DocxEditorFieldUpdateNoticeProps } from './editor/DocxEditorFieldUpdateNotice';
import type {
  DocxEditorLoadingBarContext,
  DocxEditorLoadingBarProps,
} from './editor/DocxEditorLoadingBar';
import type { DocxEditorWriteLockNoticeProps } from './editor/DocxEditorWriteLockNotice';
import type { DocxEditorRefusalNoticeProps } from './editor/DocxEditorRefusalNotice';
import type {
  DocxEditorOpenFailureContext,
  DocxEditorOpenFailureProps,
} from './editor/DocxEditorOpenFailure';
export { EditorFontError } from '@docx-editor.dev/core/contracts/editor';
export type {
  EditorFontErrorCode,
  FontConfiguration,
  FontFaceRequest,
  FontSource,
  FontSourceSubstitution,
} from '@docx-editor.dev/core/contracts/editor';

export type EditorMode = 'edit' | 'view' | 'suggesting';

export type {
  ReviewAuthorInfo,
  RevisionAuthorAssignments,
  RevisionAuthorStyle,
  RevisionStyles,
} from '@docx-editor.dev/core/editor';

/**
 * Props for the React `DocxEditor`. The adapter is a thin renderer over the
 * `Editor` contract; it holds no editing-engine state of its own and never
 * imports ProseMirror or OOXML feature logic.
 */
export interface DocxEditorProps {
  /** Customize automatically mounted popups. Set an entry to false for manual ownership. */
  popups?: DocxEditorPopups;
  /**
   * Font sources for layout and paint. A new value replaces the fonts in place, keeping the
   * document, selection and undo history; keep the reference stable across renders.
   *
   * It decides layout FIDELITY. With font files, the engine shapes text through HarfBuzz
   * and measures line and page breaks from real font metrics. Without them, text uses browser
   * measurement, so line and page breaks can differ from the original and from one reader to
   * the next. Pass `useFonts(packagedFonts(), googleFonts())`, or your own font files.
   *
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
  /**
   * Title-bar slots. The host owns what goes here — brand lockup, switchers, theme
   * toggle, Open/New/Save controls — and passes them in; the editor renders them
   * verbatim on either side of the document title.
   */
  readonly renderTitleBarLeft?: () => DocxEditorChildren;
  readonly renderTitleBarRight?: () => DocxEditorChildren;
  /**
   * Your own buttons in the dialog for a file that does not open, before **Close**. Build
   * them from `DocxEditor.OpenFailure.Action`. It is the same as `openFailure.actions`; pass
   * only one. With `openFailure={false}` there is no dialog, so it renders nothing.
   *
   * ```tsx
   * <DocxEditor
   *   document={bytes}
   *   renderOpenFailureActions={({ failure }) => (
   *     <DocxEditor.OpenFailure.Action asChild>
   *       <a href={`/support?code=${failure.code}`}>Get help</a>
   *     </DocxEditor.OpenFailure.Action>
   *   )}
   * />
   * ```
   */
  readonly renderOpenFailureActions?: (context: DocxEditorOpenFailureContext) => DocxEditorChildren;
  /**
   * Your own font notice, in place of the packaged bar. It renders in the same row, only
   * while the document has substituted families that the reader has not dismissed. It is
   * the same as `fontNotice.children`; pass only one. The function can call hooks. It
   * renders nothing with
   * `fontNotice={false}`, and nothing with `chrome={false}`: compose `DocxEditor.FontNotice`
   * yourself there.
   *
   * ```tsx
   * <DocxEditor
   *   document={bytes}
   *   renderFontNotice={({ fonts, dismiss }) => (
   *     <MyBanner onClose={dismiss}>Substituted fonts: {fonts.join(', ')}</MyBanner>
   *   )}
   * />
   * ```
   */
  readonly renderFontNotice?: (context: DocxEditorFontNoticeContext) => DocxEditorChildren;
  /**
   * Your own loading indicator, in place of the packaged spinner. It shows centered on a
   * blank page before the document arrives, then on the document's first page while a large
   * document lays out its remaining pages, and scrolls with it. Include text for screen
   * readers, as the packaged indicator does. Requires `chrome`; without it, compose
   * `DocxEditor.Loading` yourself.
   *
   * ```tsx
   * <DocxEditor document={bytes} loadingIndicator={<MyLogoSpinner label="Opening" />} />
   * ```
   */
  readonly loadingIndicator?: DocxEditorChildren;
  /**
   * The thin line along the bottom edge of the toolbar that fills while a long document loads,
   * from the start of the load until all pages are ready. On by default with the packaged
   * chrome. It shows only while `snapshot().loadingProgress` is set, and it never moves the
   * page. Requires `chrome`; without it, compose `DocxEditor.LoadingBar` yourself.
   *
   * `false` removes it. An object is `DocxEditorLoadingBarProps`, passed straight through:
   * restyle the bar with `className` and `style`. To replace it, use `renderLoadingBar`.
   */
  loadingBar?: boolean | DocxEditorLoadingBarProps;
  /**
   * Your own loading bar, in place of the packaged one. It renders in the same place, only
   * while a document loads. It is the same as `loadingBar.children`; pass only one. The
   * function can call hooks. It renders nothing with `loadingBar={false}`, and nothing with
   * `chrome={false}`: compose `DocxEditor.LoadingBar` yourself there.
   *
   * ```tsx
   * <DocxEditor
   *   document={bytes}
   *   renderLoadingBar={({ progress, label }) => (
   *     <MyProgress value={progress} aria-label={label} />
   *   )}
   * />
   * ```
   */
  readonly renderLoadingBar?: (context: DocxEditorLoadingBarContext) => DocxEditorChildren;
  /**
   * Chrome colour mode. `'system'` follows the OS and re-resolves when it changes.
   * Only the editor CHROME is themed — the document canvas stays faithful to the file.
   */
  readonly colorMode?: 'light' | 'dark' | 'system';
  /**
   * Resolves i18n keys for the editor chrome.
   *
   * Defaults to the bundled English catalogue, so the chrome is legible with no setup.
   * Strings still come from `packages/i18n/en.json` rather than literals in components;
   * this only chooses who resolves the key. For another language, pass
   * `createT(locale)` from `@docx-editor.dev/i18n`.
   *
   * `params` carries interpolation values for parameterized keys (for example the
   * navigation pane's `{current} of {total}` match counter) — a resolver that ignores
   * them renders the raw placeholders for those labels.
   */
  t?: (key: string, params?: Record<string, string | number>) => string;
  /**
   * The chrome's language: a locale from `@docx-editor.dev/i18n` (or your own partial
   * over English). Keys the locale leaves out fall back to English rather than showing
   * the key.
   *
   * ```tsx
   * import { de } from '@docx-editor.dev/i18n';
   * <DocxEditor i18n={de} />
   * ```
   *
   * Equivalent to wrapping this editor in `<LocaleProvider i18n={de}>`, which is still
   * the way to set one language for several editors at once — this prop overrides such a
   * provider for this editor only. `locale` separately selects regional date input and
   * generated document labels; it does not select the UI language.
   *
   * Hold it at a stable identity: a catalogue written inline (`i18n={{ toolbar: … }}`) is
   * a new object every render, and the merged catalogue behind it is what the chrome
   * memoizes its labels on — so an inline one re-renders every toolbar control on each
   * render of the host. Put your overrides in a module constant, or memoize them.
   */
  i18n?: Translations;
  /**
   * Renders the packaged chrome — title bar and toolbar — around the document.
   * Default `true`. Set `false` for the painted surface alone when the host supplies
   * its own chrome; the composition primitives (`Root` / `Viewport` / `Content`) are
   * the better starting point if you are replacing more than the frame.
   */
  chrome?: boolean;
  /** Document title shown in the chrome's title bar. */
  title?: string;
  /** Called when the title is edited. Omitting it makes the title read-only. */
  onTitleChange?: (title: string) => void;
  /**
   * Save handler for the chrome's save control and the menu's File › Save row. Runs
   * `Editor.save()` at the host.
   *
   * Without it the title-bar button is absent and File › Save falls back to the packaged
   * behaviour: `Editor.save()` and a download named after `title`.
   */
  onSave?: () => void;
  /**
   * Open handler for the menu's File › Open row.
   *
   * Without it the row falls back to the packaged behaviour: a file picker whose bytes go
   * to `Editor.load`. Supply this to drive the load from your own storage — the row is
   * still a user-initiated file READ either way, never a fetch the document can trigger.
   */
  onOpen?: () => void;
  /**
   * The packaged menu bar — File · Format · Insert · Help — under the document title.
   *
   * `false` removes it. An OBJECT is `DocxEditorMenuProps`, passed straight through, so a
   * host can redirect one row without giving up the bar: `menu={{ reportIssue: false }}`
   * drops the report-an-issue row. Use `popups.pageSetup` to customize Page Setup.
   * `menu={{ children: <DocxEditor.Menu.File>…</DocxEditor.Menu.File> }}` replaces a
   * whole menu in place. Before this took an object the only way to change any of that was
   * `menu={false}` plus rebuilding the entire title block.
   *
   * Every actionable row is a chrome slot, so it shares its label, icon, command and
   * enabled state with the toolbar control for the same capability.
   */
  menu?: boolean | DocxEditorMenuProps;
  /**
   * Render the packaged hyperlink popover (`false` removes it).
   *
   * A host that turns this off to render its own panel reads `useHyperlinkPopup()`: while
   * that panel is mounted, a click on a link, Ctrl/Cmd+K, and the Insert link controls open
   * it. With no link panel at all, the Insert link controls are disabled.
   */
  hyperlinkPopup?: boolean;
  /**
   * Render the packaged right-click menu (`false` removes it, restoring the browser's own).
   *
   * An object is passed through to `DocxEditor.ContextMenu` as props, so a host can compose
   * its own rows — `{ children: <DocxEditor.ContextMenu.Item … /> }` — without dropping to
   * the primitives. The engine's selection behavior is the same either way: a right-click
   * never moves the caret, so the menu always acts on the selection the user already had.
   */
  contextMenu?: boolean | DocxEditorContextMenuProps;
  /**
   * Render the packaged navigation pane — headings and find — over the document's left
   * gutter (`false` removes it and its toggle).
   *
   * On by default because an open pane costs the document nothing: it floats over gutter
   * space that is already empty, and only moves the page when the window is genuinely too
   * narrow to hold both. Compose `DocxEditor.Navigation` yourself, or build on
   * `useNavigationPane` / `useDocumentOutline` / `useDocumentSearch`, for a different one.
   *
   * An object is `DocxEditorNavigationProps`, passed straight through, so a host can drive
   * the pane from its own chrome without giving up the packaged one:
   * `navigation={{ open, onOpenChange }}` toggles it, `navigation={{ tab: 'find', onTabChange }}`
   * opens Find. Before this took an object the only way to change any of that was
   * `navigation={false}` plus rebuilding the pane. `true`/undefined keep the packaged
   * defaults.
   *
   * The pane captures Ctrl+F (Cmd+F on macOS) while focus is in this editor and opens Find.
   * `navigation={{ findShortcut: false }}` leaves the shortcut to the browser.
   */
  navigation?: boolean | DocxEditorNavigationProps;
  /**
   * The dialog that explains a file the editor refused to open, on by default. A refused
   * open leaves the pages blank, so without it the reader sees nothing.
   *
   * An object is `DocxEditorOpenFailureProps`, passed straight through: change the title or
   * message, hide the error code, or add your own support action with `actions`. `false`
   * removes the dialog, for a host that reports the failure itself through `useOpenFailure`.
   */
  openFailure?: boolean | DocxEditorOpenFailureProps;
  /**
   * The bar that names the font families the document renders in substitute faces, on by
   * default with the packaged chrome. It shows only when there are such families. Requires
   * `chrome`; without it, compose `DocxEditor.FontNotice` yourself.
   *
   * `false` removes it, for a host that does not want it or reports the families itself
   * from `useEditorState((snapshot) => snapshot.fontSubstitutions)`. An object is
   * `DocxEditorFontNoticeProps`, passed straight through: restyle the bar with
   * `className` and `style`, or replace it with `children`.
   */
  fontNotice?: boolean | DocxEditorFontNoticeProps;
  /**
   * The bar that offers to update fields when the document asks for it, on by default with
   * the packaged chrome. It shows only for a document that sets `w:updateFields` or marks a
   * REF, NOTEREF, PAGEREF, or TOC field dirty. The editor never updates fields by itself. Requires
   * `chrome`; without it, compose `DocxEditor.FieldUpdateNotice` yourself.
   *
   * `false` removes it. An object is `DocxEditorFieldUpdateNoticeProps`, passed straight
   * through: restyle the bar with `className` and `style`.
   */
  fieldUpdateNotice?: boolean | DocxEditorFieldUpdateNoticeProps;
  /**
   * The notice that says why the editor refuses edits at the selection, on by default with
   * the packaged chrome. It shows only while `snapshot().writeLock` is set. The default
   * notice skips generated tables of contents. Custom notices still receive that state.
   * Requires `chrome`; without it, compose `DocxEditor.WriteLockNotice` yourself.
   *
   * `false` removes it, for a host that shows the state itself from
   * `useEditorState((snapshot) => snapshot.writeLock)`. An object is
   * `DocxEditorWriteLockNoticeProps`, passed straight through.
   */
  writeLockNotice?: boolean | DocxEditorWriteLockNoticeProps;
  /**
   * The notice that says why the editor refused the reader's last action, on by default with
   * the packaged chrome. It shows for a few seconds after a refused key, typing, paste, or
   * command, such as an undo that another participant's edit blocks. It never shows while
   * the write-lock notice shows. Requires `chrome`; without it, compose
   * `DocxEditor.RefusalNotice` yourself.
   *
   * `false` removes it, for a host that shows refusals itself from
   * `useEditorEvent('refusal', handler)`. An object is `DocxEditorRefusalNoticeProps`, passed
   * straight through.
   */
  refusalNotice?: boolean | DocxEditorRefusalNoticeProps;
  /**
   * Horizontal and vertical rulers, on by default with the packaged chrome.
   *
   * They are part of the frame rather than an extra: every editor this
   * component is modelled on shows them, and the placement is not something a
   * host can get right from outside. The horizontal ruler applies the
   * navigation shift and the review gutter itself, so it has to sit ABOVE the
   * scroll container — mounted inside it, the gutter is counted twice and the
   * ticks drift off the page. Set `false` for a bare page, or compose
   * `DocxEditor.HorizontalRuler` / `DocxEditor.VerticalRuler` yourself.
   */
  rulers?: boolean;
  /**
   * Pass DOCX bytes or `'blank'`. Omit this prop while waiting for bytes, or when `modules`
   * has a collaboration session, which supplies the document of its room.
   */
  document?: DocumentSource;
  /**
   * The host mode, matching the toolbar's three-state pill. Changes apply without a remount.
   *
   * Defaults to `'edit'`: the packaged editor opens every document ready to type, even
   * one whose `w:trackRevisions` asks for tracked changes. Pass `'suggesting'` (needs
   * `modules` with a review module and an `author`) to open in suggesting, or `'view'`
   * for read-only. To let the DOCUMENT decide — the standard behavior, where
   * `w:trackRevisions` opens in suggesting — compose `DocxEditor.Root`, which follows
   * the file's request when `mode` is omitted.
   */
  mode?: EditorMode;
  /** A fixed scale. Supplying one also makes the mode fixed unless `zoomMode` says otherwise. */
  zoom?: number;
  /**
   * Where the scale comes from. Defaults to `'auto'`: fit the page width, between 50% and
   * 100%. A fit tracks the room beside the page, so opening comments shrinks the document
   * instead of pushing it off screen; past the floor it scrolls sideways instead.
   * `{ type: 'fixed' }` opts out.
   */
  zoomMode?: ZoomMode | 'auto';
  /**
   * Controlled viewer markup settings. Omitted fields use defaults.
   * Save callback values into this prop to accept API and dialog changes.
   * Omit this prop for uncontrolled settings. Use one configuration source.
   */
  revisionMarkup?: RevisionMarkupOptions;
  /** Receives proposed settings from API or dialog changes, excluding prop reconciliation. */
  onRevisionMarkupChange?: (settings: ResolvedRevisionMarkup) => void;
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
  /**
   * Capability modules to register (`@docx-editor.dev/pro`'s review module, custom nodes).
   * Applied at mount only.
   */
  modules?: readonly EditorModule[];
  /**
   * Extra chrome rendered INSIDE the viewport, after the painted pages — the
   * slot pro or host chrome mounts into without leaving the sugar (e.g.
   * `DocxEditorReview` from `@docx-editor.dev/pro/react`). For more control,
   * compose `DocxEditor.Root`/`Viewport`/`Content` directly.
   */
  children?: DocxEditorChildren;
  className?: string;
  /** Receives the instance even if the editor refuses the file. Check `editor.snapshot().openFailure` before document operations. */
  onReady?: (editor: Editor) => void;
  /** Fired with the same typed font failure shown by the accessible alert UI. */
  onFontError?: (error: EditorFontError) => void;
  /** Fired when the document changes (revision + identity deltas, not bytes). */
  onChange?: (change: DocumentChange) => void;
}

/**
 * The imperative handle, identical on both adapters (enforced by
 * `bun run check:parity-contract`). Every member forwards to the `Editor` facade and is
 * safe to call before the editor has mounted — mutations no-op, reads return the honest
 * empty answer (`null`, a `notFound` refusal, a loading snapshot) — so a host can hold
 * the ref from first render without guarding it.
 *
 * The ref deliberately stays small: everything else (zoom, paging, formatting queries,
 * document state) is reachable through the full facade via `getEditor`, so the ref never
 * mirrors capabilities the `Editor` contract already names.
 */
export interface DocxEditorRef {
  /** Load DOCX bytes or `'blank'` after the editor mounts. */
  load(document: DocumentSource): void;
  /** Serialize the current document; `null` when no editor is mounted. */
  save(): Promise<ArrayBuffer | null>;
  /** Identity and revision of the loaded document; `null` before mount. */
  getDocumentHandle(): DocumentHandle | null;
  /** The full `Editor` facade for advanced callers; `null` before mount. */
  getEditor(): Editor | null;
  focus(): void;
  /** Run a typed command through the facade; refused with `notFound` before mount. */
  exec(command: EditorCommand, options?: EditorExecOptions): ExecResult;
  /** The current read model; a loading, non-editable snapshot before mount. */
  snapshot(options?: { scope?: EditorScope }): EditorSnapshot;
}
