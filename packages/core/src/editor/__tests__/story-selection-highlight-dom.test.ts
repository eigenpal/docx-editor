// The selection highlight rules, matched against painted pages.
//
// `styles/__tests__/story-selection-highlight.test.ts` checks the stylesheet text. This file
// checks that its selectors reach the elements the painter makes: for each open story, the
// text of every other story takes no highlight, and the open story's own text does.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { openStory } from './story-parity-harness.ts';
import type { StoryKind } from './story-parity-contract.ts';

const cssPath = resolve(import.meta.dir, '../../styles/editor.css');

/** The selectors of the scoped rules that declare `property: value`. */
function scopedSelectors(property: string, value: string): string[] {
  const found: string[] = [];
  postcss.parse(readFileSync(cssPath, 'utf8'), { from: cssPath }).walkRules((rule) => {
    if (!rule.selector.includes('data-docx-active-story')) return;
    if (rule.nodes.some((n) => n.type === 'decl' && n.prop === property && n.value === value))
      found.push(...rule.selectors.map((s) => s.replace(/\s+/g, ' ').trim()));
  });
  return found;
}

/** Story containers that are not selectable: their descendants inherit it. */
const UNSELECTABLE = scopedSelectors('user-select', 'none');
/** Elements whose `::selection` is transparent, as plain element selectors. */
const CLEARED = scopedSelectors('background-color', 'transparent').map((s) =>
  s.replace(/::selection$/, '')
);

/** Whether `element` shows no highlight: inside an unselectable container, or cleared. */
const hidden = (element: Element) =>
  UNSELECTABLE.some((selector) => element.closest(selector)) ||
  CLEARED.some((selector) => element.matches(selector));

/** The first text span inside each painted story area of the first page. */
function storyText(pages: HTMLElement) {
  const page = pages.querySelector<HTMLElement>('.docx-page')!;
  const textIn = (area: string) => page.querySelector(`${area} [data-start]`);
  return {
    body: textIn(':scope > .docx-page-content'),
    header: textIn(":scope > .docx-hf[data-docx-hf='header']"),
    footer: textIn(":scope > .docx-hf[data-docx-hf='footer']"),
    footnote: textIn(":scope > .docx-notes[data-docx-notes='footnotes']"),
    endnote: textIn(":scope > .docx-notes[data-docx-notes='endnotes']"),
  };
}

const CASES: readonly [StoryKind, keyof ReturnType<typeof storyText>][] = [
  ['body', 'body'],
  ['header', 'header'],
  ['footer', 'footer'],
  ['footnote', 'footnote'],
  ['endnote', 'endnote'],
];

describe('only the open story takes the selection highlight', () => {
  test('the stylesheet has the rule', () => {
    expect(UNSELECTABLE.length).toBeGreaterThan(0);
    expect(CLEARED.length).toBe(UNSELECTABLE.length * 2);
  });

  for (const [story, own] of CASES) {
    test(`with the ${story} open`, () => {
      const open = openStory(story);
      try {
        const pages = open.surface.hostElement().querySelector<HTMLElement>('.docx-pages')!;
        const text = storyText(pages);
        for (const [area, element] of Object.entries(text)) {
          // Every story the fixture paints on page 1 is checked; one it does not paint there
          // (notes may sit on a later page) is checked by its own case.
          if (!element) continue;
          expect([area, hidden(element)]).toEqual([area, area !== own]);
        }
        expect(text[own]).not.toBeNull();
      } finally {
        open.destroy();
      }
    });
  }

  test('with a header open, only its own band drawings take the highlight', () => {
    const open = openStory('header');
    try {
      const page = open.surface.hostElement().querySelector<HTMLElement>('.docx-page')!;
      expect(page.dataset.docxHfActiveKind).toBe('header');
      // The layers the band painter makes, with the attributes it gives them.
      const layer = (attribute: string, kind: string) => {
        const element = page.ownerDocument.createElement('div');
        element.setAttribute(attribute, kind);
        if (attribute === 'data-docx-hf-behind') element.className = 'docx-hf-behind-layer';
        element.append(page.ownerDocument.createElement('img'));
        page.append(element);
        return element.firstElementChild!;
      };
      expect(hidden(layer('data-docx-hf-front', 'header'))).toBe(false);
      expect(hidden(layer('data-docx-hf-behind', 'header'))).toBe(false);
      expect(hidden(layer('data-docx-hf-front', 'footer'))).toBe(true);
      expect(hidden(layer('data-docx-hf-behind', 'footer'))).toBe(true);
    } finally {
      open.destroy();
    }
  });
});
