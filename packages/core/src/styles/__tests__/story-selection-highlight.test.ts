// Select All shows the highlight in the open story only.
//
// The selection is one DOM range in document order. A range in the body crosses the header,
// footer, and note bands that are painted between its lines, and the browser highlighted them
// as selected. A generated table of contents was the opposite case: the range covered it, but
// its rows had `user-select: none`, so they showed no highlight. The highlight is pure CSS keyed
// on `data-docx-active-story`, so the contract is asserted on the stylesheet here, and on
// painted pages in `editor/__tests__/story-selection-highlight-dom.test.ts`.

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

const BODY_DRAWINGS = '.docx-page > .docx-drawing-layer';
const NOTE_STORY = [
  '.docx-page-content',
  '.docx-hf',
  '.docx-page > .docx-hf-behind-layer',
  BODY_DRAWINGS,
];

/** For each open story: the story containers that take no highlight, and its own. */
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
      ".docx-page[data-docx-hf-active-kind='header'] > [data-docx-hf-front='footer']",
      ".docx-page[data-docx-hf-active-kind='footer'] > [data-docx-hf-behind='header']",
    ],
    own: ['.docx-hf', '.docx-page > [data-docx-hf-front]'],
  },
  footnotes: {
    hidden: [...NOTE_STORY, ".docx-notes:not([data-docx-notes='footnotes'])"],
    own: ['.docx-notes'],
  },
  endnotes: {
    hidden: [...NOTE_STORY, ".docx-notes:not([data-docx-notes='endnotes'])"],
    own: ['.docx-notes'],
  },
};

describe('the selection highlight follows the open story', () => {
  const noSelect = selectorsDeclaring('user-select', 'none');
  const clear = selectorsDeclaring('background-color', 'transparent', true);
  const scoped = (list: readonly string[]) =>
    list.filter((s) => s.startsWith('.docx-pages[data-docx-active-story='));

  test('no selector ends in `*` or uses `:is()`, so restyling tests few elements', () => {
    for (const selector of [...scoped(noSelect), ...scoped(clear)]) {
      expect(selector).not.toContain(':is(');
      expect(selector.replace(/::selection$/, '')).not.toMatch(/\*$/);
    }
  });

  for (const [story, { hidden, own }] of Object.entries(STORIES)) {
    test(`with the ${story} open, only the ${story} takes the highlight`, () => {
      const scope = `.docx-pages[data-docx-active-story='${story}'] `;
      const containers = noSelect
        .filter((s) => s.startsWith(scope))
        .map((s) => s.slice(scope.length));
      for (const target of hidden) {
        expect(containers).toContain(target);
        // Editable text inside paints under `user-select: none`, so it is cleared as well.
        expect(clear).toContain(`${scope}${target} .layout-run::selection`);
        expect(clear).toContain(`${scope}${target} img::selection`);
      }
      for (const target of own) expect(containers).not.toContain(target);
      // Both rules name the same containers.
      const cleared = clear
        .filter((s) => s.startsWith(scope) && s.endsWith(' .layout-run::selection'))
        .map((s) => s.slice(scope.length, -' .layout-run::selection'.length));
      expect(cleared).toEqual(containers);
    });
  }

  test('a table of contents is selectable, so a range across it shows its rows as selected', () => {
    expect(selectorsDeclaring('user-select', 'none')).not.toContain('.docx-generated-region');
  });
});
