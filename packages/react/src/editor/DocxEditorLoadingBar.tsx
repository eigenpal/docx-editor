import type { CSSProperties } from 'react';
import type { EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import type { TFunction } from '@docx-editor.dev/i18n';
import type { DocxEditorChildren } from '../docx-editor-children';
import { useTranslation } from '../i18n';
import { useEditorState } from './useEditorState';

const selectProgress = (snapshot: EditorSnapshot): number | null =>
  snapshot.loadingProgress ?? null;

/**
 * What a custom loading bar receives.
 *
 * @public
 */
export interface DocxEditorLoadingBarContext {
  /** How much of the document has pages, from 0 to 1. */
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
   * Your own bar, in place of the packaged one. It renders only while later pages load, in an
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
 * A long document shows its first pages at once and loads the rest behind them
 * (`snapshot().loadingProgress`). This thin bar fills meanwhile. Put it in your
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
  // The element stays when the pages are ready, so the stylesheet can fill it and fade it out.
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
      <div className="docx-loading-bar__fill" style={{ transform: `scaleX(${progress ?? 1})` }} />
    </div>
  );
}
