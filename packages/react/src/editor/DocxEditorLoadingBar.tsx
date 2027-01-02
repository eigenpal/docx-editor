import type { CSSProperties } from 'react';
import type { EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import type { TFunction } from '@docx-editor.dev/i18n';
import type { DocxEditorChildren } from '../docx-editor-children';
import { useTranslation } from '../i18n';
import { useEditorState } from './useEditorState';

const selectProgress = (snapshot: EditorSnapshot): number | null =>
  snapshot.loadingProgress ?? null;
const selectFailed = (snapshot: EditorSnapshot) => snapshot.openFailure != null;

/**
 * What a custom loading bar receives.
 *
 * @public
 */
export interface DocxEditorLoadingBarContext {
  /** How far the document has loaded, from 0 to 1. Above 0 from the start of the load. */
  readonly progress: number;
  /** The packaged accessible name, already translated. */
  readonly label: string;
}

/** Props for `DocxEditor.LoadingBar`. @public */
export interface DocxEditorLoadingBarProps {
  /** Appended after the default bar class. Set `color` to change the color of the bar. */
  className?: string;
  /** Inline presentation overrides for the bar element. */
  style?: CSSProperties;
  /** Translator override; defaults to the ambient locale context. */
  t?: TFunction;
  /**
   * Your own bar, in place of the packaged one. It renders only while a document loads, in an
   * element without height below the toolbar, so it does not move the page. Clicks go through
   * it. It replaces the packaged bar, so `className` and `style` do not apply. The function
   * can call hooks.
   *
   * ```tsx
   * <DocxEditor.LoadingBar>
   *   {({ progress, label }) => <progress value={progress} aria-label={label} />}
   * </DocxEditor.LoadingBar>
   * ```
   */
  children?: (context: DocxEditorLoadingBarContext) => DocxEditorChildren;
}

/** Runs the host's function as a component of its own, so the function can call hooks. */
function CustomLoadingBar({
  render,
  context,
}: {
  render: (context: DocxEditorLoadingBarContext) => DocxEditorChildren;
  context: DocxEditorLoadingBarContext;
}) {
  return <>{render(context)}</>;
}

/**
 * Loading bar.
 *
 * This thin bar shows as soon as a long document starts to load, and fills until all its
 * pages are ready (`snapshot().loadingProgress`). Put it in your
 * `DocxEditor.Toolbar`: it draws along the bottom edge of the toolbar and follows its corners.
 * Anywhere else it is a strip as wide as its container. It takes no space, so the page does
 * not move when the bar shows or goes.
 *
 * ```tsx
 * <DocxEditor.Toolbar>
 *   <DocxEditor.LoadingBar />
 * </DocxEditor.Toolbar>
 * ```
 *
 * @public
 */
export function DocxEditorLoadingBar({
  className,
  style,
  t: tProp,
  children,
}: DocxEditorLoadingBarProps) {
  const progress = useEditorState(selectProgress);
  const failed = useEditorState(selectFailed);
  const { t: ambient } = useTranslation();
  const label = (tProp ?? ambient)('loading.label');
  if (typeof children === 'function') {
    return (
      <div className="docx-loading-bar-host" {...(progress === null ? {} : { 'data-loading': '' })}>
        {progress === null ? null : (
          <CustomLoadingBar render={children} context={{ progress, label }} />
        )}
      </div>
    );
  }
  // The element stays when the pages are ready, so the stylesheet can fade it out. The fill is
  // another element then: the next load starts at its own width and does not shrink from full.
  // A document that did not open leaves the fill empty, so it does not look complete.
  return (
    <div
      className={className ? `docx-loading-bar ${className}` : 'docx-loading-bar'}
      {...(style ? { style } : {})}
      {...(progress === null
        ? { 'aria-hidden': true }
        : {
            'data-loading': '',
            role: 'progressbar',
            'aria-label': label,
            'aria-valuemin': 0,
            'aria-valuemax': 100,
            'aria-valuenow': Math.round(progress * 100),
          })}
    >
      <div
        key={progress === null ? 'ready' : 'loading'}
        className="docx-loading-bar__fill"
        style={{ transform: `scaleX(${progress ?? (failed ? 0 : 1)})` }}
      />
    </div>
  );
}
