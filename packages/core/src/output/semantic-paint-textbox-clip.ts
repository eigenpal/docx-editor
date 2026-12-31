// The clip of a text box's content container.

import type { TextboxStoryLayout } from '../layout/textbox-story-layout.ts';

/**
 * Clip `content` to its box. The anchor of the text (`wps:bodyPr/@anchor`, CT_TextBodyProperties,
 * ECMA-376 Part 1, 21.1.2.1.1) can put the lines below the top of the text area, and an inline
 * picture can rise over them. The clip then opens above the box by that rise.
 */
export function clipTextboxContent(
  content: HTMLElement,
  story: Pick<TextboxStoryLayout, 'contentRise'>,
  scale: number
): void {
  const rise = story.contentRise ?? 0;
  if (rise > 0) content.style.clipPath = `inset(${-rise * scale}px 0px 0px 0px)`;
  else content.style.overflow = 'hidden';
}
