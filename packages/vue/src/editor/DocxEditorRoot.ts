import type {
  RevisionMarkupOptions,
  ResolvedRevisionMarkup,
  ReviewDisplayMode,
  FieldResultsMode,
  ContentLockPolicy,
  OoxmlPackageLimits,
  LockedControlNavigation,
} from '@docx-editor.dev/core/editor';
import { DialogHost } from './dialog-host';
import { PopupConfigProvider, type DocxEditorPopups } from './popup-config';
import {
  defineComponent,
  h,
  inject,
  onUnmounted,
  provide,
  shallowRef,
  type PropType,
  type ShallowRef,
} from 'vue';
import type {
  DocumentChange,
  DocumentSource,
  Editor,
  EditorFontError,
  ZoomMode,
} from '@docx-editor.dev/core/contracts/editor';
import type {
  EditorModule,
  ImageDecodePort,
  LanguageOption,
  MeasurementUnit,
} from '@docx-editor.dev/core/editor';
import { provideHyperlinkPopup } from './useHyperlinkPopup';
import { ContentControlContext, useContentControlInstance } from './useContentControl';
import { ImageInsertProvider } from './images/ImageInsert';
import {
  docxEditorRootHostEmitKey,
  useFontErrorForwarder,
  useDocxEditorRootOwned,
  useDocxEditorRootOwner,
  type DocxEditorRootEmit,
  type DocxEditorRootProps,
} from './useDocxEditorRoot';
import { useDocxEditor } from './context';
import { ChromeDarkContext, useResolvedDark } from './color-mode-context';
import { isDateValue } from './field-date-warning';

export { docxEditorFacadeListenerCount, type DocxEditorRootProps } from './useDocxEditorRoot';

/** @internal */
const HyperlinkPopupProvider = defineComponent({
  name: 'HyperlinkPopupProvider',
  setup(_, { slots }) {
    provideHyperlinkPopup();
    return () => slots.default?.();
  },
});

/** @internal */
const ContentControlProvider = defineComponent({
  name: 'ContentControlProvider',
  setup(_, { slots }) {
    const chrome = useContentControlInstance();
    provide(ContentControlContext, chrome);
    return () => slots.default?.();
  },
});

/** @public Lifecycle listeners for {@link provideDocxEditor}; bind on {@link DocxEditorRoot}. */
export interface DocxEditorRootListeners {
  /** Receives the instance even if the editor refuses the file. Check `editor.snapshot().openFailure` before document operations. */
  onReady?: (editor: Editor) => void;
  onChange?: (change: DocumentChange) => void;
  onFontError?: (error: EditorFontError) => void;
  onRevisionMarkupChange?: (settings: ResolvedRevisionMarkup) => void;
}

/** @public */
export interface ProvideDocxEditorResult {
  readonly DocxEditorRoot: typeof DocxEditorRoot;
  readonly rootProps: ShallowRef<Omit<DocxEditorRootProps, keyof DocxEditorRootListeners>>;
  readonly rootListeners: DocxEditorRootListeners;
  readonly editorRef: ReturnType<typeof useDocxEditor>;
}

const noopEmit: DocxEditorRootEmit = {
  ready: () => {},
  change: () => {},
};

/**
 * Setup composable for hosts that own the editor above the packaged root.
 * Creates the instance, publishes `docxEditorKey`, and returns props for
 * {@link DocxEditorRoot}.
 *
 * @public
 */
export function provideDocxEditor(options: DocxEditorRootProps): ProvideDocxEditorResult {
  const { onReady, onChange, onFontError, onRevisionMarkupChange, ...engineProps } = options;
  const rootProps = shallowRef({ ...engineProps });
  const rootListeners: DocxEditorRootListeners = {
    onReady,
    onChange,
    onFontError,
    onRevisionMarkupChange,
  };
  const hostEmit = shallowRef({ ...noopEmit });
  provide(docxEditorRootHostEmitKey, hostEmit);
  const { editorRef } = useDocxEditorRootOwner(rootProps, {
    ready: (editor) => hostEmit.value.ready(editor),
    change: (change) => hostEmit.value.change(change),
    get fontError() {
      return hostEmit.value.fontError;
    },
    revisionMarkupChange: (settings) => hostEmit.value.revisionMarkupChange?.(settings),
  });
  return {
    DocxEditorRoot,
    rootProps,
    rootListeners,
    editorRef,
  };
}

/** @public */
export const DocxEditorRoot = defineComponent({
  name: 'DocxEditorRoot',
  props: {
    popups: Object as PropType<DocxEditorPopups>,
    document: {
      type: [String, Object, Uint8Array, ArrayBuffer] as PropType<DocumentSource>,
      default: undefined,
    },
    fonts: {
      type: [Object, Function, Array] as PropType<DocxEditorRootProps['fonts']>,
      default: undefined,
    },
    fontShaping: {
      type: Object as PropType<DocxEditorRootProps['fontShaping']>,
      default: undefined,
    },
    localFonts: {
      type: String as PropType<DocxEditorRootProps['localFonts']>,
      default: undefined,
    },
    author: { type: String, default: undefined },
    locale: { type: String, default: undefined },
    measurementUnit: { type: String as PropType<MeasurementUnit>, default: undefined },
    languages: {
      type: Array as PropType<ReadonlyArray<string | LanguageOption>>,
      default: undefined,
    },
    translate: { type: Function as PropType<DocxEditorRootProps['translate']>, default: undefined },
    modules: { type: Array as PropType<readonly EditorModule[]>, default: undefined },
    mode: { type: String as PropType<'edit' | 'view' | 'suggesting'>, default: undefined },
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
    zoom: { type: Number, default: undefined },
    zoomMode: { type: [Object, String] as PropType<ZoomMode | 'auto'>, default: undefined },
    tableInteractionLabel: {
      type: Function as PropType<DocxEditorRootProps['tableInteractionLabel']>,
      default: undefined,
    },
    imageDecodePort: { type: Object as PropType<ImageDecodePort>, default: undefined },
    colorMode: { type: String as PropType<'light' | 'dark' | 'system'>, default: undefined },
  },
  emits: {
    ready: (_editor: Editor) => true,
    change: (_change: DocumentChange) => true,
    fontError: (_error: EditorFontError) => true,
    revisionMarkupChange: (_settings: ResolvedRevisionMarkup) => true,
  },
  setup(props, { emit, slots }) {
    // The resolved colour mode, for the parts that put `.docx-editor` on themselves.
    provide(
      ChromeDarkContext,
      useResolvedDark(() => props.colorMode)
    );
    const fontError = useFontErrorForwarder((error) => emit('fontError', error));
    const ownedAbove = useDocxEditorRootOwned();
    const hostEmit = inject(docxEditorRootHostEmitKey, null);
    if (ownedAbove && hostEmit) {
      hostEmit.value = {
        ready: (editor) => emit('ready', editor),
        change: (change) => emit('change', change),
        fontError,
        revisionMarkupChange: (settings) => emit('revisionMarkupChange', settings),
      };
      onUnmounted(() => {
        hostEmit.value = { ...noopEmit };
      });
    } else if (!ownedAbove) {
      useDocxEditorRootOwner(props, {
        ready: (editor) => emit('ready', editor),
        change: (change) => emit('change', change),
        fontError,
        revisionMarkupChange: (settings) => emit('revisionMarkupChange', settings),
      });
    }

    return () =>
      h(HyperlinkPopupProvider, null, {
        default: () =>
          h(ContentControlProvider, null, {
            default: () =>
              // Outside the picture insert, which shows its refusal through the registry.
              h(
                PopupConfigProvider,
                { popups: props.popups },
                {
                  default: () =>
                    h(ImageInsertProvider, null, {
                      default: () =>
                        h(
                          DialogHost,
                          { popups: props.popups },
                          { default: () => slots.default?.() }
                        ),
                    }),
                }
              ),
          }),
      });
  },
});
