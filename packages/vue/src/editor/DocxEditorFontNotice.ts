import {
  defineComponent,
  h,
  mergeProps,
  ref,
  type CSSProperties,
  type PropType,
  type SlotsType,
  type VNode,
} from 'vue';
import type { EditorSnapshot, LocalFontAccess } from '@docx-editor.dev/core/contracts/editor';
import type { TFunction } from '@docx-editor.dev/i18n';
import type { DocxEditorChildren } from '../docx-editor-children';
import { useTranslation } from '../i18n';
import { isDevelopment } from '../lib/is-development';
import { useDocxEditor } from './context';
import { useEditorState } from './useEditorState';

const NONE: readonly string[] = [];
const selectFontSubstitutions = (snapshot: EditorSnapshot): readonly string[] =>
  snapshot.fontSubstitutions ?? NONE;
const selectInstalledFonts = (snapshot: EditorSnapshot): readonly string[] =>
  snapshot.installedFontFamilies ?? NONE;
const selectFontAccess = (snapshot: EditorSnapshot): LocalFontAccess | undefined =>
  snapshot.localFontAccess;

/**
 * What a custom font notice receives. `fonts` and `message` hold family names from the
 * document, so render them as text, never as HTML.
 *
 * @public
 */
export interface DocxEditorFontNoticeContext {
  /**
   * The families that render in a substitute face. Empty only when the notice shows to offer
   * font access for {@link DocxEditorFontNoticeContext.installedFonts}.
   */
  readonly fonts: readonly string[];
  /**
   * The families with no font file that the reader's computer supplies. The browser measures
   * them, so line and page breaks can differ between readers.
   */
  readonly installedFonts: readonly string[];
  /** The packaged message, already translated, with the families in it. */
  readonly message: string;
  /**
   * Hides the notice until its message changes: another set of substituted families, or the
   * request for font access of another document when no family is substituted.
   */
  readonly dismiss: () => void;
  /**
   * The `local-fonts` permission state (`snapshot().localFontAccess`). `'prompt'` means the
   * reader can still allow font access: only in `localFonts: 'read'` mode, in Chromium desktop
   * browsers.
   */
  readonly fontAccess: LocalFontAccess | undefined;
  /**
   * Asks the reader for font access (`editor.requestLocalFontAccess()`). Call it from a click:
   * the browser shows its prompt only then. Resolves to the state after the prompt.
   */
  readonly requestFontAccess: () => Promise<LocalFontAccess>;
}

/** Props for `DocxEditor.FontNotice`. @public */
export interface DocxEditorFontNoticeProps {
  className?: string;
  style?: CSSProperties;
  t?: TFunction;
  /**
   * Whether the bar shows its Allow font access button. Defaults to `true`. The button shows
   * only in `localFonts: 'read'` mode while the reader can still allow font access. Set
   * `false` to hide it, for example when your app asks for font access elsewhere. Without it,
   * the notice, and a custom notice too, shows only for substituted families.
   */
  fontAccessButton?: boolean;
  /**
   * Your own notice, in place of the packaged bar. The default slot does the same and
   * wins over this prop. It renders only while there are substituted families, or families
   * that font access can read, that the reader has not dismissed. Render your own Allow
   * button with `fontAccess` and `requestFontAccess`.
   */
  children?: (context: DocxEditorFontNoticeContext) => DocxEditorChildren;
}

const SLOT_WARNINGS = {
  both: '[docx-editor] The #fontNotice slot replaces fontNotice.children. Pass only one.',
  disabled:
    '[docx-editor] The #fontNotice slot is ignored with :font-notice="false", which renders ' +
    'no font notice.',
  noChrome:
    '[docx-editor] The #fontNotice slot is ignored with :chrome="false", which renders no ' +
    'font notice. Compose <DocxEditorFontNotice> yourself instead.',
} as const;

const warnedSlot = new Set<keyof typeof SLOT_WARNINGS>();

/**
 * Warn once, in development, when the `fontNotice` slot cannot do what it says: it
 * replaces `fontNotice.children`, and neither `:font-notice="false"` nor `:chrome="false"`
 * renders a notice for it.
 */
export function warnFontNoticeSlot(
  fontNotice: boolean | DocxEditorFontNoticeProps,
  hasSlot: boolean,
  chrome: boolean
): void {
  if (!hasSlot || !isDevelopment()) return;
  const kind = !chrome
    ? 'noChrome'
    : fontNotice === false
      ? 'disabled'
      : typeof fontNotice === 'object' && fontNotice.children
        ? 'both'
        : null;
  if (kind === null || warnedSlot.has(kind)) return;
  warnedSlot.add(kind);
  console.warn(SLOT_WARNINGS[kind]);
}

/**
 * The bar that names the font families the document renders in substitute faces. The
 * reader can dismiss it; a different set of families shows it again. Fill the default slot
 * to render your own notice from the same state.
 *
 * In `localFonts: 'read'` mode, while the reader can still allow font access, the bar also
 * offers an Allow font access button. It shows then for families that the reader's computer
 * supplies, too: with access, the editor reads their files and measures them exactly. The
 * browser shows its permission prompt when the reader clicks the button.
 *
 * @public
 */
export const DocxEditorFontNotice = defineComponent({
  name: 'DocxEditorFontNotice',
  // Attributes go on the packaged bar by hand: a custom notice can render several root
  // nodes, where Vue has no element to put them on and warns.
  inheritAttrs: false,
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
    t: { type: Function as PropType<TFunction>, default: undefined },
    fontAccessButton: { type: Boolean, default: true },
    children: {
      type: Function as PropType<DocxEditorFontNoticeProps['children']>,
      default: undefined,
    },
  },
  slots: Object as SlotsType<{
    /** Your own notice, in place of the packaged bar. */
    default?: (context: DocxEditorFontNoticeContext) => VNode[];
  }>,
  setup(props, { attrs, slots }) {
    const editorRef = useDocxEditor();
    const substitutions = useEditorState(selectFontSubstitutions);
    const installedFonts = useEditorState(selectInstalledFonts);
    const fontAccessState = useEditorState(selectFontAccess);
    // The open document: a dismissed request for font access shows again for the next one.
    const documentId = useEditorState(() => editorRef.value?.getDocumentHandle().loadId ?? '');
    const { t: ambient } = useTranslation();
    const dismissedKey = ref<string | null>(null);
    const requestFontAccess = (): Promise<LocalFontAccess> =>
      editorRef.value ? editorRef.value.requestLocalFontAccess() : Promise.resolve('disabled');
    // A press on chrome must not take the caret from the page.
    const keepCaret = (event: MouseEvent) => event.preventDefault();

    return () => {
      const subs = substitutions.value;
      const installed = installedFonts.value;
      const fontAccess = fontAccessState.value;
      // A JavaScript host can pass another value here; only a function replaces the bar.
      const custom =
        slots.default ?? (typeof props.children === 'function' ? props.children : undefined);
      // Families that font access can read. Without the button, nothing offers access to them.
      const askable = fontAccess === 'prompt' && props.fontAccessButton ? installed : NONE;
      if (subs.length === 0 && askable.length === 0) return null;
      // One key for each message: the substitution list, or the one request for font access. A
      // dismissed bar stays hidden while access state or installed families change under it.
      const key = subs.length > 0 ? `fonts:${subs.join('\0')}` : `access:${documentId.value}`;
      if (dismissedKey.value === key) return null;
      const t = props.t ?? ambient;
      const fonts = subs.join(', ');
      // Interpolated locally as well: hosts commonly bridge a bare `(key) => string` into
      // `t`, and the notice must not surface a literal placeholder then. A function, so a
      // `$` in a family name is not read as a replacement pattern.
      const message =
        subs.length > 0
          ? t('editor.fontSubstitutionNotice', { fonts }).replace('{fonts}', () => fonts)
          : t('editor.fontAccessNotice');
      const dismiss = () => {
        dismissedKey.value = key;
      };
      if (custom) {
        return custom({
          fonts: subs,
          installedFonts: installed,
          message,
          dismiss,
          fontAccess,
          requestFontAccess,
        });
      }
      return h(
        'div',
        mergeProps(attrs, {
          class: props.className ? `docx-font-notice ${props.className}` : 'docx-font-notice',
          role: 'status',
          ...(props.style ? { style: props.style } : {}),
        }),
        [
          h('span', { class: 'docx-font-notice__text' }, message),
          askable.length > 0
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'docx-font-notice__allow',
                  onMousedown: keepCaret,
                  // The click is the user activation that lets the browser show its prompt.
                  // After a keyboard press, a grant or a denial removes the button. Focus then
                  // moves to Dismiss when the bar stays, or to the editor, never to the body.
                  // A mouse press keeps the caret in the page, so nothing moves then.
                  onClick: (event: MouseEvent) => {
                    const button = event.currentTarget as HTMLElement;
                    const owner = button.ownerDocument;
                    const focused = owner.activeElement === button;
                    const bar = button.closest('.docx-font-notice');
                    void requestFontAccess().then(() => {
                      if (!focused) return;
                      owner.defaultView?.setTimeout(() => {
                        // Only focus that fell to the page body moves: the reader may have
                        // moved on meanwhile.
                        const moved = owner.activeElement && owner.activeElement !== owner.body;
                        if (button.isConnected || moved) return;
                        const dismiss = bar?.isConnected
                          ? bar.querySelector<HTMLElement>('.docx-font-notice__dismiss')
                          : null;
                        if (dismiss) dismiss.focus();
                        else void editorRef.value?.focus();
                      }, 0);
                    });
                  },
                },
                t('editor.fontAccessAllow')
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              class: 'docx-font-notice__dismiss',
              onMousedown: keepCaret,
              onClick: dismiss,
            },
            t('common.dismiss')
          ),
        ]
      );
    };
  },
});
