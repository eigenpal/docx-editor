import type {
  RevisionMarkupOptions,
  ResolvedRevisionMarkup,
  ReviewDisplayMode,
  FieldResultsMode,
  ContentLockPolicy,
  OoxmlPackageLimits,
  FontShapingOptions,
  LocalFontsMode,
  LockedControlNavigation,
  LanguageOption,
  MeasurementUnit,
} from '@docx-editor.dev/core/editor';
import { formControlTranslateKey } from './form-control-translate';
import { warnFieldResultsChanged } from './field-results-warning';
import { warnContentLockPolicyChanged } from './content-lock-policy-warning';
import { warnLimitsChanged } from './limits-warning';
import { warnFieldDateChanged } from './field-date-warning';
import { warnLockedControlNavigationChanged } from './locked-control-navigation-warning';
import {
  UnsupportedElementRegistryContext,
  createUnsupportedElementRegistry,
} from './unsupported-element-registry';
import {
  computed,
  getCurrentInstance,
  inject,
  onMounted,
  onUnmounted,
  provide,
  shallowRef,
  ssrContextKey,
  watch,
  type ComputedRef,
  type InjectionKey,
  toValue,
  type MaybeRefOrGetter,
  type ShallowRef,
} from 'vue';
import type {
  DocumentChange,
  DocumentSource,
  Editor,
  EditorFontError,
  ZoomMode,
  TableInteractionLabelKey,
} from '@docx-editor.dev/core/contracts/editor';
import {
  createDocxEditor,
  normalizeLanguageOptions,
  defaultMeasurementUnit,
  defaultTableLabel,
  resolveZoomMode,
  resolveRevisionMarkup,
  runToolbarCommand,
  sameZoomMode,
  type DocxEditorInstance,
  type EditorModule,
  type FontConfigurationFragment,
  type FontResolver,
  type ImageDecodePort,
} from '@docx-editor.dev/core/editor';
import type { FontConfiguration } from '@docx-editor.dev/core/contracts/editor';
import { useTranslation, type TranslationKey } from '../i18n';
import {
  docxEditorKey,
  editorContentElementKey,
  editorStateTickKey,
  ReviewRailContext,
  type ReviewRailRegistry,
} from './context';
import { deferredTick } from './deferred-notifier';
import { MeasurementUnitContext } from './measurement-unit-context';
import { LanguageOptionsContext } from './language-options-context';
import type { DocxEditorChildren } from '../docx-editor-children';
import { createNavigationLayoutStore, navigationLayoutKey } from './navigation/navigation-layout';
import {
  createRevisionStyleRegistry,
  RevisionStyleRegistryContext,
} from './revision-style-registry';

/** Whether `value` is an empty list: the `fonts` value that chooses no font files. */
const isEmptyList = (value: unknown): boolean => Array.isArray(value) && value.length === 0;

/** @public */
export interface DocxEditorRootProps {
  popups?: import('./popup-config').DocxEditorPopups;
  document?: DocumentSource;
  /**
   * Font sources. A new value replaces them in place (`setFonts`), keeping edits and history.
   * Omitted, the editor prints a console error for text without a font file. Pass `[]` to use
   * no font files on purpose: every empty list counts as the same value.
   */
  fonts?: FontConfiguration | FontConfigurationFragment | FontResolver | readonly [];
  /** Explicit shaping byte ceiling; a changed maxFontBytes value remounts. */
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
  /** Author for later comments, replies, and tracked changes. Changes apply without a remount. */
  author?: string;
  /**
   * BCP-47 locale for regional date input and engine-generated labels. Defaults to en-US.
   * Changes apply to subsequent edits without a remount; stored date formats are preserved.
   * For UI translations, wrap Root and its chrome in LocaleProvider with an i18n catalog.
   */
  locale?: string;
  /**
   * The unit the chrome shows lengths in: the Paragraph, Page Setup, and header and footer
   * distance fields, and the rulers when they have no `unit` of their own. Omitted, it follows
   * `locale`, else the `_lang` of the catalog from `LocaleProvider`: inches for `en-US`, a bare
   * `en`, or neither, and centimeters for most others (see `defaultMeasurementUnit`). Display
   * only: the document and dialog field values stay in twips. Changes apply without a remount.
   */
  measurementUnit?: MeasurementUnit;
  /**
   * The languages the Language picker offers (`review.language`, which sets `w:lang`): tags
   * such as `'de-DE'`, or `{ tag, label }` options. Omitted, the picker offers
   * `LANGUAGE_CHOICES`. Malformed and duplicate tags are dropped with a console warning. Rows
   * without a `label` show the language name in the UI locale.
   */
  languages?: ReadonlyArray<string | LanguageOption>;
  /** Live drawing and form-control labels. Defaults to the active catalogue. */
  translate?: (key: string, params?: Record<string, string | number>) => string;
  /** Construction-time capability modules. Later array changes need a remount. */
  modules?: readonly EditorModule[];
  /** Live host mode. Omit it to let document tracking settings select the mode. */
  mode?: 'edit' | 'view' | 'suggesting';
  zoom?: number;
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

  tableInteractionLabel?: (key: TableInteractionLabelKey) => string;
  imageDecodePort?: ImageDecodePort;
  /**
   * Colour theme of the composed chrome, as on `DocxEditor`. `'dark'` puts `.dark` beside
   * `.docx-editor` on every part that scopes itself (toolbar, menu bar, viewport, dialogs),
   * and `'system'` follows the OS setting as it changes. Defaults to `'light'`. The page
   * content in the viewport is shown inverted in dark mode, as in `DocxEditor`. Changes
   * apply without a remount.
   */
  colorMode?: 'light' | 'dark' | 'system';
  onReady?: (editor: Editor) => void;
  onChange?: (change: DocumentChange) => void;
  onFontError?: (error: EditorFontError) => void;
  children?: DocxEditorChildren;
}

/** @internal Root ownership already established by {@link provideDocxEditor}. */
export const docxEditorRootOwnerKey: InjectionKey<boolean> = Symbol('docxEditorRootOwner');

/** @internal Bridges {@link provideDocxEditor} host emits to {@link DocxEditorRoot}. */
export const docxEditorRootHostEmitKey: InjectionKey<ShallowRef<DocxEditorRootEmit>> =
  Symbol('docxEditorRootHostEmit');

export interface DocxEditorRootEmit {
  ready: (editor: Editor) => void;
  change: (change: DocumentChange) => void;
  fontError?: (error: EditorFontError) => void;
  revisionMarkupChange?: (settings: ResolvedRevisionMarkup) => void;
}

function sameZoomProp(a: ZoomMode | 'auto', b: ZoomMode | 'auto'): boolean {
  if (a === b) return true;
  const left = resolveZoomMode(a);
  const right = resolveZoomMode(b);
  return left !== null && right !== null && sameZoomMode(left, right);
}

let facadeListenerCount = 0;

/** @internal */
export function docxEditorFacadeListenerCount(): number {
  return facadeListenerCount;
}

/** @internal */
export function useDocxEditorRootOwner(
  props: MaybeRefOrGetter<DocxEditorRootProps>,
  emit: DocxEditorRootEmit
): {
  editorRef: ShallowRef<DocxEditorInstance | null>;
  translateResolver: ComputedRef<(key: string, params?: Record<string, string | number>) => string>;
} {
  const editorRef = shallowRef<DocxEditorInstance | null>(null);
  /** The `fieldResults` the current instance was created with. */
  let createdFieldResults: DocxEditorRootProps['fieldResults'];
  /** The `fieldDate` the current instance was created with. */
  let createdFieldDate: DocxEditorRootProps['fieldDate'];
  /** The `contentLockPolicy` the current instance was created with. */
  let createdContentLockPolicy: DocxEditorRootProps['contentLockPolicy'];
  /** The `limits` the current instance was created with. */
  let createdLimits: DocxEditorRootProps['limits'];
  /** The `lockedControlNavigation` the current instance was created with. */
  let createdLockedControlNavigation: DocxEditorRootProps['lockedControlNavigation'];
  /** The `fonts` the current instance holds: created with, or last handed to `setFonts`. */
  let createdFonts: DocxEditorRootProps['fonts'];
  /** The `localFonts` mode the current instance holds. */
  let createdLocalFonts: DocxEditorRootProps['localFonts'];
  const markupRevision = shallowRef(0);
  let applyingMarkup = false;
  const tick = shallowRef(0);
  provide(docxEditorKey, editorRef);
  provide(editorStateTickKey, tick);
  provide(editorContentElementKey, shallowRef<HTMLElement | null>(null));
  provide(navigationLayoutKey, createNavigationLayoutStore());
  provide(docxEditorRootOwnerKey, true);
  const unsupportedRegistry = createUnsupportedElementRegistry();
  provide(UnsupportedElementRegistryContext, unsupportedRegistry);
  const revisionStyleRegistry = createRevisionStyleRegistry();
  provide(RevisionStyleRegistryContext, revisionStyleRegistry);

  const translation = useTranslation();
  // The catalog language stands in for a missing `locale`, so `i18n={de}` alone shows
  // centimeters in German number format. A stray unit from plain JavaScript falls back too.
  provide(
    MeasurementUnitContext,
    computed(() => {
      const { measurementUnit, locale } = toValue(props);
      const lengthLocale = locale ?? translation.lang;
      const unit =
        measurementUnit === 'inch' || measurementUnit === 'cm'
          ? measurementUnit
          : defaultMeasurementUnit(lengthLocale);
      return { unit, locale: lengthLocale };
    })
  );
  provide(
    LanguageOptionsContext,
    computed(() => normalizeLanguageOptions(toValue(props).languages))
  );
  const translateResolver = computed(() => {
    translation.catalogue.value;
    const custom = toValue(props).translate;
    return (key: string, params?: Record<string, string | number>) =>
      custom ? custom(key, params) : translation.t(key as TranslationKey, params);
  });

  provide(formControlTranslateKey, translateResolver);

  const railCount = shallowRef(0);
  const gutterCount = shallowRef(0);
  const reserveGutter = () => {
    gutterCount.value++;
    return () => {
      gutterCount.value = Math.max(0, gutterCount.value - 1);
    };
  };
  const commentDraftHandlers: Array<() => void> = [];
  const commentDraftCount = shallowRef(0);
  const registerCommentDraft = (handler: () => void) => {
    commentDraftHandlers.push(handler);
    commentDraftCount.value++;
    return () => {
      const index = commentDraftHandlers.indexOf(handler);
      if (index === -1) return;
      commentDraftHandlers.splice(index, 1);
      commentDraftCount.value = Math.max(0, commentDraftCount.value - 1);
    };
  };
  // The engine decides whether Add comment is enabled, so the handlers registered here reach
  // it as one registration, while any exists. The latest handler receives each request.
  watch(
    [() => editorRef.value, () => commentDraftCount.value > 0],
    ([editor, serving], _previous, onCleanup) => {
      if (!editor || !serving) return;
      onCleanup(editor.setCommentDraftChrome({ onRequest: () => commentDraftHandlers.at(-1)?.() }));
    },
    { immediate: true }
  );
  const requestCommentDraft = () => {
    const editor = editorRef.value;
    return editor !== null && runToolbarCommand(editor, 'review.addComment').ok;
  };
  const railRegistry = shallowRef<ReviewRailRegistry>({
    mounted: 0,
    register: () => () => {},
    gutters: 0,
    reserveGutter,
    registerCommentDraft,
    requestCommentDraft,
  });
  watch(
    [railCount, gutterCount],
    ([mounted, gutters]) => {
      railRegistry.value = {
        mounted,
        register: () => {
          railCount.value++;
          return () => {
            railCount.value = Math.max(0, railCount.value - 1);
          };
        },
        gutters,
        reserveGutter,
        registerCommentDraft,
        requestCommentDraft,
      };
    },
    { immediate: true }
  );
  provide(ReviewRailContext, railRegistry);

  const cleanups: Array<() => void> = [];
  let readyFired = false;

  const destroyEditor = () => {
    if (cleanups.length >= 4) facadeListenerCount = Math.max(0, facadeListenerCount - 4);
    for (const off of cleanups.splice(0)) off();
    const instance = editorRef.value;
    if (instance) {
      revisionStyleRegistry.connect(null);
      unsupportedRegistry.connect(null);
      instance.destroy();
      editorRef.value = null;
    }
    readyFired = false;
  };

  const fireReady = (instance: DocxEditorInstance) => {
    if (readyFired) return;
    readyFired = true;
    emit.ready(instance);
  };

  const fireChange = (change: DocumentChange) => {
    emit.change(change);
  };

  const createEditor = () => {
    if (typeof globalThis.window === 'undefined') return;
    destroyEditor();
    const p = toValue(props);
    createdFieldResults = p.fieldResults;
    createdFieldDate = p.fieldDate;
    createdContentLockPolicy = p.contentLockPolicy;
    createdLimits = p.limits;
    createdLockedControlNavigation = p.lockedControlNavigation;
    createdFonts = p.fonts;
    createdLocalFonts = p.localFonts;
    const instance = createDocxEditor({
      unsupportedElementRules: unsupportedRegistry.current(),
      ...(p.document !== undefined ? { document: p.document } : {}),
      ...(p.fonts ? { fonts: p.fonts } : {}),
      ...(p.fontShaping ? { fontShaping: p.fontShaping } : {}),
      ...(p.localFonts !== undefined ? { localFonts: p.localFonts } : {}),
      ...(p.author !== undefined ? { author: p.author } : {}),
      ...(p.locale !== undefined ? { locale: p.locale } : {}),
      translate: translateResolver.value,
      ...(p.revisionMarkup !== undefined ? { revisionMarkup: p.revisionMarkup } : {}),
      ...(p.reviewDisplayMode !== undefined ? { reviewDisplayMode: p.reviewDisplayMode } : {}),
      ...(p.fieldResults !== undefined ? { fieldResults: p.fieldResults } : {}),
      ...(p.fieldDate !== undefined ? { fieldDate: p.fieldDate } : {}),
      ...(p.contentLockPolicy !== undefined ? { contentLockPolicy: p.contentLockPolicy } : {}),
      ...(p.limits !== undefined ? { limits: p.limits } : {}),
      ...(p.lockedControlNavigation !== undefined
        ? { lockedControlNavigation: p.lockedControlNavigation }
        : {}),
      ...(p.mode !== undefined ? { mode: p.mode } : {}),
      ...(revisionStyleRegistry.current() !== undefined
        ? { revisionStyles: revisionStyleRegistry.current() }
        : {}),
      ...(p.modules !== undefined ? { modules: p.modules } : {}),
      ...(p.zoom !== undefined ? { zoom: p.zoom } : {}),
      ...(p.zoomMode !== undefined ? { zoomMode: p.zoomMode } : {}),
      ...(p.tableInteractionLabel ? { tableInteractionLabel: p.tableInteractionLabel } : {}),
      ...(p.imageDecodePort ? { imageDecodePort: p.imageDecodePort } : {}),
      get onFontError() {
        return activeFontErrorListener(emit.fontError);
      },
    });
    const notify = deferredTick(() => {
      tick.value++;
    });
    facadeListenerCount += 4;
    cleanups.push(
      instance.on('change', (change) => {
        fireChange(change);
        notify();
      })
    );
    cleanups.push(
      instance.on('revisionMarkupChange', (settings) => {
        if (applyingMarkup) return;
        emit.revisionMarkupChange?.(settings);
        markupRevision.value++;
        notify();
      })
    );
    cleanups.push(instance.on('selectionChange', notify));
    cleanups.push(instance.on('error', notify));
    revisionStyleRegistry.connect(instance);
    unsupportedRegistry.connect(instance);
    editorRef.value = instance;
  };

  onMounted(() => {
    watch(
      editorRef,
      (instance) => {
        if (!instance) return;
        if (!instance.snapshot().isOpening) {
          fireReady(instance);
          return;
        }
        // A refused open publishes completion without a document change.
        // Detaching before mount leaves neither a page nor an open failure.
        const off = instance.on('selectionChange', () => {
          const snapshot = instance.snapshot();
          if (snapshot.isOpening || (snapshot.page.total === 0 && !snapshot.openFailure)) return;
          off();
          fireReady(instance);
        });
        cleanups.push(off);
      },
      { flush: 'post', immediate: true }
    );
  });

  // A server renderer can run with a DOM shim. It must not open the document.
  if (typeof globalThis.window !== 'undefined' && !inject(ssrContextKey, null)) {
    const watchDocument = () => {
      watch(
        [
          () => toValue(props).document,
          () => toValue(props).fontShaping?.maxFontBytes,
          () => toValue(props).imageDecodePort,
        ],
        createEditor,
        { immediate: true, flush: 'post' }
      );
    };
    // During hydration Vue supplies a node in the server markup, even in a
    // detached container. A reused vnode can point at a removed node instead.
    // Keep the server's loading snapshot only until hydration completes.
    if (getCurrentInstance()?.vnode.el?.parentNode) onMounted(watchDocument);
    else watchDocument();
  }

  // A new `fonts` value replaces the instance's fonts in place. The instance a remount just
  // created already has them, so only a change after creation reaches `setFonts`.
  watch(
    () => [editorRef.value, toValue(props).fonts] as const,
    ([editor, fonts]) => {
      // Every `[]` is the same choice, so an inline `:fonts="[]"` does not replace the fonts.
      const same = createdFonts === fonts || (isEmptyList(createdFonts) && isEmptyList(fonts));
      if (!editor || same) return;
      createdFonts = fonts;
      // Rejects only after destroy; font failures report through `fontError`.
      editor.setFonts(fonts).catch(() => {});
    },
    { flush: 'post' }
  );

  // A new `localFonts` mode applies to the live document, like `fonts`.
  watch(
    () => [editorRef.value, toValue(props).localFonts] as const,
    ([editor, localFonts]) => {
      if (!editor || createdLocalFonts === localFonts) return;
      createdLocalFonts = localFonts;
      // A value that is not a mode keeps the current one: say so, as the constructor does.
      editor
        .setLocalFonts(localFonts ?? 'detect')
        .catch((error: { code?: string; message?: string }) => {
          if (error?.code === 'invalidArgs') console.warn(`[docx-editor] ${error.message}`);
        });
    },
    { flush: 'post' }
  );

  onUnmounted(destroyEditor);

  const applied = {
    zoom: undefined as number | undefined,
    mode: undefined as ZoomMode | 'auto' | undefined,
  };
  watch(
    () => [editorRef.value, toValue(props).zoom, toValue(props).zoomMode] as const,
    ([, zoom, zoomMode]) => {
      if (!editorRef.value) return;
      const editor = editorRef.value;
      if (zoom !== undefined && zoom !== applied.zoom) {
        applied.zoom = zoom;
        editor.setZoom(zoom);
      }
      const modeMoved =
        zoomMode !== undefined &&
        (applied.mode === undefined || !sameZoomProp(applied.mode, zoomMode));
      const resolved = zoomMode === undefined ? null : resolveZoomMode(zoomMode);
      const reassertDeclaredFit =
        zoom !== undefined &&
        zoomMode !== undefined &&
        resolved !== null &&
        resolved.type === 'fit';
      if (modeMoved || reassertDeclaredFit) {
        applied.mode = zoomMode!;
        editor.setZoomMode(zoomMode!);
      }
    },
    { flush: 'post' }
  );

  watch(
    () => [editorRef.value, toValue(props).author] as const,
    ([editor, author]) => {
      if (editor) editor.setAuthor(author);
    },
    { flush: 'post' }
  );

  watch(
    () => [editorRef.value, toValue(props).revisionMarkup, markupRevision.value] as const,
    ([editor, settings]) => {
      if (!editor || settings === undefined) return;
      const resolved = resolveRevisionMarkup(settings);
      if (JSON.stringify(resolved) === JSON.stringify(editor.snapshot().revisionMarkup)) return;
      applyingMarkup = true;
      try {
        editor.setRevisionMarkup(resolved);
      } finally {
        applyingMarkup = false;
      }
    },
    { deep: true, flush: 'post' }
  );

  const appliedHostMode = {
    editor: null as DocxEditorInstance | null,
    value: undefined as 'edit' | 'view' | 'suggesting' | undefined,
  };
  watch(
    () => [editorRef.value, toValue(props).mode] as const,
    ([editor, mode]) => {
      if (!editor) return;
      if (appliedHostMode.editor !== editor) {
        appliedHostMode.editor = editor;
        appliedHostMode.value = mode;
        return;
      }
      if (appliedHostMode.value === mode) return;
      appliedHostMode.value = mode;
      editor.setMode(mode);
    },
    { flush: 'post', immediate: true }
  );

  watch(
    () => [editorRef.value, translateResolver.value] as const,
    ([editor, translate]) => {
      if (editor) editor.setTranslate(translate);
    },
    { flush: 'post' }
  );

  // Read once at creation; a later change is ignored and reported in development.
  watch(
    () => [editorRef.value, toValue(props).fieldResults] as const,
    ([editor, fieldResults]) => {
      if (editor) warnFieldResultsChanged(createdFieldResults, fieldResults);
    },
    { flush: 'post' }
  );

  // Compared by time, so an inline `new Date(...)` re-created on each render does not warn.
  watch(
    () => [editorRef.value, toValue(props).fieldDate] as const,
    ([editor, fieldDate]) => {
      if (editor) warnFieldDateChanged(createdFieldDate, fieldDate);
    },
    { flush: 'post' }
  );

  // Compared by value, so an inline policy object re-created on each render does not warn.
  watch(
    () => [editorRef.value, toValue(props).contentLockPolicy] as const,
    ([editor, contentLockPolicy]) => {
      if (editor) warnContentLockPolicyChanged(createdContentLockPolicy, contentLockPolicy);
    },
    { flush: 'post' }
  );

  // Compared by value, so an inline limits object re-created on each render does not warn.
  watch(
    () => [editorRef.value, toValue(props).limits] as const,
    ([editor, limits]) => {
      if (editor) warnLimitsChanged(createdLimits, limits);
    },
    { flush: 'post' }
  );

  // Read once at creation, like `fieldResults`.
  watch(
    () => [editorRef.value, toValue(props).lockedControlNavigation] as const,
    ([editor, lockedControlNavigation]) => {
      if (editor) {
        warnLockedControlNavigationChanged(createdLockedControlNavigation, lockedControlNavigation);
      }
    },
    { flush: 'post' }
  );

  watch(
    () => [editorRef.value, toValue(props).locale] as const,
    ([editor, locale]) => {
      if (editor) editor.setLocale(locale);
    },
    { flush: 'post' }
  );

  watch(
    () => [editorRef.value, toValue(props).tableInteractionLabel] as const,
    ([editor, label]) => {
      if (editor) editor.setTableInteractionLabel(label ?? defaultTableLabel);
    },
    { flush: 'post' }
  );

  return { editorRef, translateResolver };
}

/** @internal Returns true when a parent setup already owns the root. */
export function useDocxEditorRootOwned(): boolean {
  return inject(docxEditorRootOwnerKey, false);
}

type FontErrorListener = NonNullable<DocxEditorRootEmit['fontError']>;

// Vue removes declared event listeners from attrs. Read the current vnode so
// replacing a listener does not rebuild the editor. A component that forwards
// the event only handles it when the application listens at the other end.
const forwardedFontErrors = new WeakMap<FontErrorListener, () => boolean>();

function activeFontErrorListener(listener?: FontErrorListener): FontErrorListener | undefined {
  return listener && forwardedFontErrors.get(listener)?.() !== false ? listener : undefined;
}

/** @internal Forward a component event only when its application listener exists. */
export function useFontErrorForwarder(emit: FontErrorListener): FontErrorListener {
  const owner = getCurrentInstance();
  forwardedFontErrors.set(emit, () => {
    const props = owner?.vnode.props;
    return !!(
      props?.onFontErrorOnce ||
      props?.['onFont-errorOnce'] ||
      activeFontErrorListener(props?.onFontError ?? props?.['onFont-error'])
    );
  });
  return emit;
}
