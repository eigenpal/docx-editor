// The document's page colour: `w:background` (CT_Background, ECMA-376 Part 1 §17.2.1).
//
// Every sheet has the same colour, so it goes on the container once, as custom properties that
// the stylesheet reads. Virtual, moved, and reused sheets then need no work of their own.

import {
  automaticTextCss,
  type AutomaticTextContext,
  type AutomaticTextCss,
} from './semantic-paint-automatic-text.ts';

const HEX = /^[0-9A-Fa-f]{6}$/;
const FILL = '--docx-page-fill';
const DARK_FILL = '--docx-page-fill-dark';

/** What automatic text on the bare page paints in. */
export interface PageTextContext {
  /** Automatic text on the page itself. Absent means black. */
  readonly pageText?: AutomaticTextCss;
}

/**
 * The page colour paint draws, or null for the theme's own paper. White is the paper, so a
 * file that states it keeps the sheet of the dark theme.
 */
export function paintedPageFill(hex: string | null | undefined): string | null {
  return hex && HEX.test(hex) && !/^f{6}$/i.test(hex) ? hex.toUpperCase() : null;
}

/**
 * `hex` as the dark theme shows it. The dark theme inverts the ink with
 * `invert(1) hue-rotate(180deg)`, so the sheet under the ink needs the same change to keep the
 * contrast. The factor of 0.8 puts white on the `#333333` of the dark theme's own paper.
 */
export function darkThemePageFill(hex: string): string {
  const [r, g, b] = [0, 2, 4].map((at) => 255 - 0.8 * Number.parseInt(hex.slice(at, at + 2), 16));
  // The `hue-rotate(180deg)` matrix of the CSS filter.
  const rotated = [
    -0.574 * r! + 1.43 * g! + 0.144 * b!,
    0.426 * r! + 0.43 * g! + 0.144 * b!,
    0.426 * r! + 1.43 * g! - 0.856 * b!,
  ];
  return rotated
    .map((channel) =>
      Math.round(Math.max(0, Math.min(255, channel)))
        .toString(16)
        .padStart(2, '0')
    )
    .join('')
    .toUpperCase();
}

/** Put the page colour on the painted pages' container, or take a previous one off. */
function applyPageFill(container: HTMLElement, fill: string | null): void {
  if (fill === null) {
    if (container.dataset.docxPageFill === undefined) return;
    delete container.dataset.docxPageFill;
    container.style.removeProperty(FILL);
    container.style.removeProperty(DARK_FILL);
    return;
  }
  if (container.style.getPropertyValue(FILL) === `#${fill}`) return;
  // SAFE: `paintedPageFill` lets only a six-digit hex colour through.
  container.style.setProperty(FILL, `#${fill}`);
  container.style.setProperty(DARK_FILL, `#${darkThemePageFill(fill)}`);
  container.dataset.docxPageFill = automaticTextCss(fill) === '#FFFFFF' ? 'dark' : 'light';
}

/**
 * Paint `color` as the page colour of `container`, and give the paint context of its text.
 * Automatic text on a dark page is white (17.3.2.6 color, CT_Color).
 */
export function paintPageFill(
  container: HTMLElement,
  color: string | null | undefined
): PageTextContext & AutomaticTextContext {
  const fill = paintedPageFill(color);
  applyPageFill(container, fill);
  const pageText = automaticTextCss(fill);
  return pageText === '#FFFFFF' ? { pageText, automaticText: pageText } : {};
}

/**
 * The CSS colour of page text for an element that must not inherit a nearer one. White goes
 * through the token, so print can put the text back to black on white paper.
 */
export function pageTextCss(ctx: PageTextContext): string {
  return ctx.pageText === '#FFFFFF' ? 'var(--doc-page-text, #FFFFFF)' : '#000000';
}
