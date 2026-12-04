// Select All shows the highlight in the open story only.
//
// The selection is one DOM range in document order. A range in the body crosses the header,
// footer, and note bands that are painted between its lines, and the browser highlighted them
// as selected. A generated table of contents was the opposite case: the range covered it, but
// its rows had `user-select: none`, so they showed no highlight. The highlight is pure CSS keyed
// on `data-docx-active-story`, so the contract is asserted on the stylesheet here.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';

const cssPath = resolve(import.meta.dir, '../editor.css');
const root = postcss.parse(readFileSync(cssPath, 'utf8'), { from: cssPath });

/** Every selector of a rule that declares `property: value`, whitespace normalized. */
function selectorsDeclaring(property: string, value: string, important = false): string[] {
  const found: string[] = [];
  root.walkRules((rule) => {
    const declares = rule.nodes.some(
      (node) =>
        node.type === 'decl' &&
        node.prop === property &&
        node.value === value &&
        (node.important ?? false) === important
    );
    if (declares) found.push(...rule.selectors.map((s) => s.replace(/\s+/g, ' ').trim()));
  });
  return found;
}

/** The elements one story's selector names inside its `:is(...)`. */
function hiddenBy(selectors: readonly string[], story: string, suffix = ''): string[] {
  const scope = `.docx-pages[data-docx-active-story='${story}'] :is(`;
  const matching = selectors.filter((s) => s.startsWith(scope) && s.endsWith(`)${suffix}`));
  expect(matching).toHaveLength(1);
  const inner = matching[0]!.slice(scope.length, matching[0]!.length - 1 - suffix.length);
  return inner.split(',').map((part) => part.trim());
}

const BODY_DRAWINGS = '.docx-page > .docx-drawing-layer';
const NOTE_STORY = ['.docx-page-content', '.docx-hf', BODY_DRAWINGS];

/** For each open story: the stories that take no highlight, and its own elements. */
const STORIES: Record<string, { hidden: readonly string[]; own: readonly string[] }> = {
  body: {
    hidden: ['.docx-hf', '.docx-notes', '.docx-page > [data-docx-hf-front]'],
    own: ['.docx-page-content', BODY_DRAWINGS],
  },
  'header-footer': {
    hidden: [
      '.docx-page-content',
      '.docx-notes',
      '.docx-hf:not([data-docx-hf-active])',
      `${BODY_DRAWINGS}:not([data-docx-hf-front])`,
    ],
    own: ['.docx-hf', '.docx-hf[data-docx-hf-active]'],
  },
  footnotes: {
    hidden: [...NOTE_STORY, ".docx-notes:not([data-docx-notes='footnotes'])"],
    own: ['.docx-notes', ".docx-notes[data-docx-notes='footnotes']"],
  },
  endnotes: {
    hidden: [...NOTE_STORY, ".docx-notes:not([data-docx-notes='endnotes'])"],
    own: ['.docx-notes', ".docx-notes[data-docx-notes='endnotes']"],
  },
};

describe('the selection highlight follows the open story', () => {
  const noSelect = selectorsDeclaring('user-select', 'none');
  const clear = selectorsDeclaring('background-color', 'transparent', true);

  for (const [story, { hidden, own }] of Object.entries(STORIES)) {
    test(`with the ${story} open, only the ${story} takes the highlight`, () => {
      const unselectable = hiddenBy(noSelect, story);
      // Editable text paints its highlight under `user-select: none`, so it is cleared too,
      // and the two lists name the same elements.
      expect(hiddenBy(clear, story, '::selection')).toEqual(unselectable);
      for (const target of hidden) {
        expect(unselectable).toContain(target);
        expect(unselectable).toContain(`${target} *`);
      }
      for (const target of own) {
        expect(unselectable).not.toContain(target);
        expect(unselectable).not.toContain(`${target} *`);
      }
    });
  }

  test('a table of contents is selectable, so a range across it shows its rows as selected', () => {
    expect(selectorsDeclaring('user-select', 'none')).not.toContain('.docx-generated-region');
  });
});
