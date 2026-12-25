import { defineComponent, h, inject, provide, ref, type InjectionKey } from 'vue';
import {
  editorHostDocument,
  type ClipboardRefusal,
  type EditorPointPosition,
  executeImageCommand,
  toolbarCommandState,
} from '@docx-editor.dev/core/editor';
import { localizeDisabledReason } from '@docx-editor.dev/i18n';
import { useTranslation, type TranslationKey } from '../../i18n';
import { flattenChildren } from '../../lib/flattenChildren';
import { useDocxEditor } from '../context';
import { useEditorState } from '../useEditorState';
import { prepareImageBytes } from './normalizeImageFile';
import { useToolbarLabel } from '../toolbar/toolbar-context';
import { chromeControlForSlot, chromeIcon, guardToolbarMousedown } from '../toolbar/ToolbarButton';
import { Slot } from '../toolbar/Slot';
import { panelRowContent, triggerClassName, usePanelRow } from '../toolbar/panel-row';
import { usePopupConfig } from '../popup-config-context';
import { renderPopup } from '../popup-renderer';
import { DocxEditorImageInsertErrorDialog } from './ImageInsertErrorDialog';

const ACCEPT = 'image/png,image/jpeg,image/gif,image/tiff,.tif,.tiff';

/** @public */
export interface ImageInsertContextValue {
  readonly openFilePicker: () => void;
  /** Pass the exact point result to retain a drop or paste target during the file read. */
  readonly insertFromFileList: (
    files: FileList | File[] | null | undefined,
    at?: EditorPointPosition
  ) => Promise<void>;
  /** Pass the exact point result to retain a drop or paste target during the file read. */
  readonly insertFromDataTransfer: (
    data: DataTransfer | null,
    at?: EditorPointPosition
  ) => Promise<void>;
  /** Show a refusal the editor reported before any file was read, in the insert dialog. */
  readonly showRefusal: (reason: string) => void;
  /** Show a refused copy, cut, or paste in the same dialog, titled for its action. */
  readonly showClipboardRefusal: (refusal: ClipboardRefusal) => void;
  readonly isEnabled: boolean;
  readonly disabledReason: string | null;
  readonly inputRef: { readonly value: HTMLInputElement | null };
  readonly onInputChange: (event: Event) => void;
}

const ImageInsertContextKey: InjectionKey<ImageInsertContextValue> = Symbol('ImageInsertContext');

/** @public */
export function useImageInsert(): ImageInsertContextValue {
  const context = inject(ImageInsertContextKey, null);
  if (!context) {
    throw new Error('useImageInsert must be used within ImageInsertProvider');
  }
  return context;
}

/** @public */
export function useImageInsertOptional(): ImageInsertContextValue | null {
  return inject(ImageInsertContextKey, null);
}

/** @public */
export interface ImageInsertProviderProps {
  // children via slots
}

/** @public */
export const ImageInsertProvider = defineComponent({
  name: 'ImageInsertProvider',
  setup(_, { slots }) {
    const editorRef = useDocxEditor();
    const { t } = useTranslation();
    const inputRef = ref<HTMLInputElement | null>(null);
    const busyRef = ref(false);
    const popups = usePopupConfig();
    // A refusal shows in an editor dialog. A browser alert would stop every script on the page.
    const refusal = ref<string | null>(null);
    // A clipboard refusal names its action in the title; a picture refusal has no title here.
    const refusalTitle = ref<string | undefined>(undefined);
    const closeRefusal = () => {
      refusal.value = null;
      refusalTitle.value = undefined;
    };
    const showPictureRefusal = (message: string) => {
      refusal.value = message;
      refusalTitle.value = undefined;
    };
    /** A picker made in a pop-out window's document, until it reports a choice or a cancel. */
    let strayPicker: HTMLInputElement | null = null;

    const insertState = useEditorState(
      () => toolbarCommandState(editorRef.value, 'image.insert'),
      (a, b) => a.enabled === b.enabled && a.disabledReason === b.disabledReason
    );

    /**
     * Read, check, convert, and insert one picture. The insert is busy from before the file read
     * to the end of the insert, because a TIFF converts first and that takes time, so a second
     * insert in that time is refused with its own reason.
     */
    const insertRead = async (read: () => Promise<ArrayBuffer>, at?: EditorPointPosition) => {
      const editor = editorRef.value;
      if (!editor) return;
      if (busyRef.value) {
        showPictureRefusal(t('imageInsert.errors.busy'));
        return;
      }
      busyRef.value = true;
      try {
        let buffer: ArrayBuffer;
        try {
          buffer = await read();
        } catch {
          showPictureRefusal(t('imageInsert.errors.refused'));
          return;
        }
        const normalized = await prepareImageBytes(new Uint8Array(buffer));
        if (!normalized.ok) {
          showPictureRefusal(t(normalized.reasonKey as TranslationKey));
          return;
        }
        const command = {
          type: 'insertImage' as const,
          data: normalized.bytes,
          mime: normalized.mime,
          widthPoints: normalized.widthPoints,
          heightPoints: normalized.heightPoints,
          ...(at ? { at } : {}),
        };
        // `executeImageCommand` applies the same checks and reports a refusal to diagnostics.
        const result = await executeImageCommand(editor, command);
        if (!result.ok) {
          showPictureRefusal(
            localizeDisabledReason(readableReason(result.reason) ?? null, t) ??
              t('imageInsert.errors.refused')
          );
        } else if (!at) {
          editor.focus();
        }
      } finally {
        busyRef.value = false;
      }
    };

    const showRefusal = (reason: string) => {
      showPictureRefusal(
        localizeDisabledReason(readableReason(reason) ?? null, t) ?? t('imageInsert.errors.refused')
      );
    };

    const showClipboardRefusal = (clipboard: ClipboardRefusal) => {
      refusal.value = localizeDisabledReason(clipboard.reason, t) ?? clipboard.reason;
      refusalTitle.value = t(CLIPBOARD_TITLE_KEYS[clipboard.action]);
    };

    const insertFromFileList = async (
      files: FileList | File[] | null | undefined,
      at?: EditorPointPosition
    ) => {
      const file = files?.[0];
      if (!file) return;
      await insertRead(() => file.arrayBuffer(), at);
    };

    const insertFromDataTransfer = async (data: DataTransfer | null, at?: EditorPointPosition) => {
      if (!data) return;
      const file = [...data.files].find((candidate) => candidate.type.startsWith('image/'));
      if (file) {
        await insertFromFileList([file], at);
        return;
      }
      for (const item of data.items) {
        if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
        const blob = item.getAsFile();
        if (!blob) continue;
        await insertFromFileList([blob], at);
        return;
      }
    };

    const openFilePicker = () => {
      if (!insertState.value.enabled) return;
      const input = inputRef.value;
      const editor = editorRef.value;
      const hostDocument = editor ? editorHostDocument(editor) : null;
      if (!hostDocument || !input || input.ownerDocument === hostDocument) {
        input?.click();
        return;
      }
      // The editor is in another window (a pop-out): a file picker opens only from an input in
      // the window the user clicked in, so this one is made there and removed once it answers.
      strayPicker?.remove();
      const picker = hostDocument.createElement('input');
      picker.type = 'file';
      picker.accept = ACCEPT;
      picker.hidden = true;
      picker.tabIndex = -1;
      picker.setAttribute('aria-hidden', 'true');
      const done = () => {
        picker.remove();
        if (strayPicker === picker) strayPicker = null;
      };
      picker.addEventListener('change', () => void insertFromFileList(picker.files).finally(done), {
        once: true,
      });
      picker.addEventListener('cancel', done, { once: true });
      hostDocument.body.append(picker);
      strayPicker = picker;
      picker.click();
    };

    const onInputChange = async (event: Event) => {
      const input = event.currentTarget as HTMLInputElement;
      await insertFromFileList(input.files);
      input.value = '';
    };

    const context: ImageInsertContextValue = {
      openFilePicker,
      insertFromFileList,
      insertFromDataTransfer,
      showRefusal,
      showClipboardRefusal,
      get isEnabled() {
        return insertState.value.enabled;
      },
      get disabledReason() {
        return localizeDisabledReason(insertState.value.disabledReason, t);
      },
      inputRef,
      onInputChange,
    };

    provide(ImageInsertContextKey, context);

    return () => [
      h('input', {
        ref: inputRef,
        type: 'file',
        accept: ACCEPT,
        class: 'docx-image-insert__input',
        tabindex: -1,
        'aria-hidden': 'true',
        onChange: onInputChange,
        onMousedown: (event: MouseEvent) => event.stopPropagation(),
      }),
      ...flattenChildren(slots.default?.() ?? []),
      refusal.value === null
        ? null
        : popups.value?.imageInsertError !== undefined
          ? renderPopup(popups.value.imageInsertError, {
              message: refusal.value,
              ...(refusalTitle.value !== undefined ? { title: refusalTitle.value } : {}),
              onClose: closeRefusal,
            })
          : h(DocxEditorImageInsertErrorDialog, {
              message: refusal.value,
              ...(refusalTitle.value !== undefined ? { title: refusalTitle.value } : {}),
              onClose: closeRefusal,
            }),
    ];
  },
});

/** @public */
export interface ImageInsertTriggerProps {
  className?: string;
  hidden?: boolean;
  asChild?: boolean;
}

/** @public */
export const ImageInsertTrigger = defineComponent({
  name: 'ImageInsertTrigger',
  props: {
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
    asChild: { type: Boolean, default: undefined },
  },
  setup(props, { slots }) {
    const insert = useImageInsert();
    const label = useToolbarLabel();
    const isPanelRow = usePanelRow();
    return () => {
      if (props.hidden) return null;
      const control = chromeControlForSlot('image.insert');
      const text = label(control?.labelKey ?? 'toolbar.image');
      const panelRow = isPanelRow(props.asChild, !!slots.default);
      const shared = {
        type: 'button' as const,
        class: `${triggerClassName(panelRow)}${props.className ? ` ${props.className}` : ''}`,
        'data-slot': 'image.insert',
        disabled: !insert.isEnabled,
        ...(!insert.isEnabled ? { 'data-disabled': '' } : {}),
        'aria-label': text,
        title: insert.disabledReason ?? text,
        onMousedown: guardToolbarMousedown,
        onClick: insert.openFilePicker,
      };
      if (props.asChild) return <Slot {...shared}>{{ default: () => slots.default?.() }}</Slot>;
      const icon = chromeIcon(control?.paths);
      return (
        <button {...shared}>
          {panelRow ? panelRowContent(icon, text) : (slots.default?.() ?? icon)}
        </button>
      );
    };
  },
});
(ImageInsertTrigger as { docxSlot?: string }).docxSlot = 'image.insert';

/** @public */
export const ToolbarImageInsert = Object.assign(ImageInsertTrigger, {
  docxSlot: 'image.insert' as const,
});

/** The dialog title for each refused clipboard action. */
const CLIPBOARD_TITLE_KEYS = {
  copy: 'clipboard.errors.copyTitle',
  cut: 'clipboard.errors.cutTitle',
  paste: 'clipboard.errors.pasteTitle',
} as const satisfies Record<ClipboardRefusal['action'], TranslationKey>;

/** A reason written for people, or undefined for a bare code such as `invalid-range`. */
function readableReason(reason: string | undefined): string | undefined {
  return reason && /\s/.test(reason) ? reason : undefined;
}
