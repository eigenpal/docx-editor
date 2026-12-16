import { en } from '@docx-editor.dev/i18n';
import type { PaginatedSurfaceOptions } from './paginated-surface-options.ts';

/**
 * Painted chrome words, as CSS custom properties the stylesheet reads: the header and footer
 * hover hints, the name and Refresh button of the table of contents label tab, and the hint
 * in an empty table of contents.
 */
const HINTS = [
  ['--docx-hf-add-header', 'headerFooter.addHeaderHint'],
  ['--docx-hf-add-footer', 'headerFooter.addFooterHint'],
  ['--docx-hf-edit-header', 'headerFooter.editHeaderHint'],
  ['--docx-hf-edit-footer', 'headerFooter.editFooterHint'],
  ['--docx-toc-tab-name', 'toc.tabLabel'],
  ['--docx-toc-tab-refresh', 'toc.update'],
  ['--docx-toc-tab-customize', 'toc.customize'],
  ['--docx-toc-empty-hint', 'toc.emptyHint'],
] as const;

/** The bundled English string for a dotted catalogue key, or undefined. */
function englishString(key: string): string | undefined {
  let node: unknown = en;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/** A CSS string literal for `text`: quotes and backslashes escaped, line breaks as spaces. */
function cssString(text: string): string {
  return `"${text.replace(/[\\"]/g, '\\$&').replace(/[\n\r\f]/g, ' ')}"`;
}

/**
 * The pages layer's own strings in the interface language: its accessible label, and the
 * painted chrome words the stylesheet shows. A translate that answers nothing for a word uses
 * the bundled English catalogue, so the stylesheet never carries its own text.
 */
export function applySurfaceStrings(
  pages: HTMLElement,
  translate: PaginatedSurfaceOptions['translate']
): void {
  pages.setAttribute(
    'aria-label',
    translate?.('editor.documentContent') ?? en.editor.documentContent
  );
  for (const [property, key] of HINTS) {
    const translated = translate?.(key);
    const text = translated && translated !== key ? translated : englishString(key);
    if (text) pages.style.setProperty(property, cssString(text));
    else pages.style.removeProperty(property);
  }
}
