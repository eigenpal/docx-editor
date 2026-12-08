import { useCallback, useState } from 'react';
import type { CSSProperties } from 'react';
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
  /** Appended after the default notice classes. */
  className?: string;
  /** Inline presentation overrides for the notice element. */
  style?: CSSProperties;
  /** Translator override; defaults to the ambient locale context. */
  t?: TFunction;
  /**
   * Whether the bar shows its Allow font access button. Defaults to `true`. The button shows
   * only in `localFonts: 'read'` mode while the reader can still allow font access. Set
   * `false` to hide it, for example when your app asks for font access elsewhere. Without it,
   * the notice, and a custom notice too, shows only for substituted families.
   */
  fontAccessButton?: boolean;
  /**
   * Your own notice, in place of the packaged bar. It renders only while there are
   * substituted families, or families that font access can read, that the reader has not
   * dismissed. It replaces the whole element, so `className` and `style` do not apply. The
   * function can call hooks. Render your own Allow button with `fontAccess` and
   * `requestFontAccess`.
   *
   * ```tsx
   * <DocxEditor.FontNotice>
   *   {({ fonts, dismiss }) => <MyBanner fonts={fonts} onClose={dismiss} />}
   * </DocxEditor.FontNotice>
   * ```
   */
  children?: (context: DocxEditorFontNoticeContext) => DocxEditorChildren;
}

const RENDER_WARNINGS = {
  both: '[docx-editor] renderFontNotice replaces fontNotice.children. Pass only one.',
  disabled:
    '[docx-editor] renderFontNotice is ignored with fontNotice={false}, which renders no ' +
    'font notice.',
  noChrome:
    '[docx-editor] renderFontNotice is ignored with chrome={false}, which renders no font ' +
    'notice. Compose <DocxEditor.FontNotice> yourself instead.',
} as const;

const warnedRender = new Set<keyof typeof RENDER_WARNINGS>();

/**
 * Warn once, in development, when `renderFontNotice` cannot do what it says: it replaces
 * `fontNotice.children`, and neither `fontNotice={false}` nor `chrome={false}` renders a
 * notice for it.
 */
export function warnFontNoticeRender(
  fontNotice: boolean | DocxEditorFontNoticeProps,
  hasRenderProp: boolean,
  chrome: boolean
): void {
  if (!hasRenderProp || !isDevelopment()) return;
  const kind = !chrome
    ? 'noChrome'
    : fontNotice === false
      ? 'disabled'
      : typeof fontNotice === 'object' && fontNotice.children
        ? 'both'
        : null;
  if (kind === null || warnedRender.has(kind)) return;
  warnedRender.add(kind);
  console.warn(RENDER_WARNINGS[kind]);
}

/**
 * Runs the host's function as a component of its own. It mounts only while the notice
 * shows, so the function can call hooks: called inline, its hooks would follow two early
 * returns and change the hook count when the families arrive.
 */
function CustomFontNotice({
  render,
  context,
}: {
  render: (context: DocxEditorFontNoticeContext) => DocxEditorChildren;
  context: DocxEditorFontNoticeContext;
}) {
  return <>{render(context)}</>;
}

/**
 * After a keyboard press on Allow, a grant or a denial removes the button. Focus then moves to
 * Dismiss when the bar stays, or to the editor, never to the page body. A mouse press keeps the
 * caret in the page, so the button never had focus and nothing moves.
 */
function keepFocusAfterRequest(
  button: HTMLElement,
  request: Promise<unknown>,
  focusEditor: () => void
): void {
  const owner = button.ownerDocument;
  if (owner.activeElement !== button) return;
  const bar = button.closest('.docx-font-notice');
  void request.then(() =>
    owner.defaultView?.setTimeout(() => {
      // Only focus that fell to the page body moves: the reader may have moved on meanwhile.
      if (button.isConnected || (owner.activeElement && owner.activeElement !== owner.body)) return;
      const dismiss = bar?.isConnected
        ? bar.querySelector<HTMLElement>('.docx-font-notice__dismiss')
        : null;
      if (dismiss) dismiss.focus();
      else focusEditor();
    }, 0)
  );
}

/**
 * Font compatibility notice.
 *
 * Shown when the open document declares font families this platform cannot resolve —
 * not installed, not embedded in the file, not supplied by the app's font
 * configuration — so the text is rendering in a substitute face. Dismissing hides the
 * notice for that set of families; a different document (or a font arriving) changes
 * the set and surfaces it again.
 *
 * In `localFonts: 'read'` mode, while the reader can still allow font access, the bar also
 * offers an Allow font access button. It shows then for families that the reader's computer
 * supplies, too: with access, the editor reads their files and measures them exactly. The
 * browser shows its permission prompt when the reader clicks the button.
 *
 * Pass a function as `children` to render your own notice from the same state.
 *
 * @public
 */
export function DocxEditorFontNotice({
  className,
  style,
  t: tProp,
  fontAccessButton = true,
  children,
}: DocxEditorFontNoticeProps) {
  const editor = useDocxEditor();
  const substitutions = useEditorState(selectFontSubstitutions);
  const installed = useEditorState(selectInstalledFonts);
  const fontAccess = useEditorState(selectFontAccess);
  // The open document: a dismissed request for font access shows again for the next one.
  const documentId = useEditorState(
    useCallback(() => editor?.getDocumentHandle().loadId ?? '', [editor])
  );
  const { t: ambient } = useTranslation();
  const t = tProp ?? ambient;
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  const custom = typeof children === 'function' ? children : undefined;
  // Families that font access can read. Without the button, nothing offers access to them.
  const askable = fontAccess === 'prompt' && fontAccessButton ? installed : NONE;
  // One key for each message: the substitution list, or the one request for font access. A
  // dismissed bar stays hidden while access state or installed families change under it.
  const key =
    substitutions.length > 0 ? `fonts:${substitutions.join('\0')}` : `access:${documentId}`;
  const dismiss = useCallback(() => setDismissedKey(key), [key]);
  const requestFontAccess = useCallback(
    (): Promise<LocalFontAccess> =>
      editor ? editor.requestLocalFontAccess() : Promise.resolve('disabled'),
    [editor]
  );

  if (substitutions.length === 0 && askable.length === 0) return null;
  if (dismissedKey === key) return null;

  const fonts = substitutions.join(', ');
  // Interpolated locally as well: hosts commonly bridge a bare `(key) => string` into
  // `t`, and the notice must not surface a literal placeholder then. A function, so a
  // `$` in a family name is not read as a replacement pattern.
  const message =
    substitutions.length > 0
      ? t('editor.fontSubstitutionNotice', { fonts }).replace('{fonts}', () => fonts)
      : t('editor.fontAccessNotice');
  // A JavaScript host can pass elements here; only a function replaces the bar.
  if (custom) {
    return (
      <CustomFontNotice
        render={custom}
        context={{
          fonts: substitutions,
          installedFonts: installed,
          message,
          dismiss,
          fontAccess,
          requestFontAccess,
        }}
      />
    );
  }

  // A press on chrome must not take the caret from the page.
  const keepCaret = (event: { preventDefault(): void }) => event.preventDefault();
  return (
    <div
      className={className ? `docx-font-notice ${className}` : 'docx-font-notice'}
      role="status"
      {...(style ? { style } : {})}
    >
      <span className="docx-font-notice__text">{message}</span>
      {askable.length > 0 ? (
        <button
          type="button"
          className="docx-font-notice__allow"
          onMouseDown={keepCaret}
          // The click is the user activation that lets the browser show its prompt.
          onClick={(event) =>
            keepFocusAfterRequest(event.currentTarget, requestFontAccess(), () => editor?.focus())
          }
        >
          {t('editor.fontAccessAllow')}
        </button>
      ) : null}
      <button
        type="button"
        className="docx-font-notice__dismiss"
        onMouseDown={keepCaret}
        onClick={dismiss}
      >
        {t('common.dismiss')}
      </button>
    </div>
  );
}
