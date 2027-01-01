// Edits in the placeholder (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) of a control that holds
// whole paragraphs (`CT_SdtBlock`, §17.5.2.29) or a table cell (`CT_SdtCell`, §17.5.2.32), and text
// beside a control whose placeholder text cannot replace. A tab, a break, and pasted lines take the
// whole placeholder from any place in it, in both modes, and the next letter goes after them.

import { afterEach, describe, expect, test } from 'bun:test';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { closeAll, control, hint, inline, open, run, type Mode } from './control-shape-harness.ts';

const HINT = inline(run('Hint', '<w:rStyle w:val="PlaceholderText"/>'));
const block = (content: string, properties = '') =>
  control(content, `${properties}<w:showingPlcHdr/>`);
const CELL =
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>' +
  `${block(`<w:tc><w:tcPr/>${HINT}</w:tc>`)}</w:tr></w:tbl>`;

type Edit = (surface: PaginatedSurface) => void;
const EDITS: readonly (readonly [string, Edit, edited: string, suggested: string])[] = [
  ['text', (surface) => surface.type('X'), 'XQ', '<+XQ>'],
  ['a tab', (surface) => surface.insertTab(), '→Q', '<+~→Q>'],
  ['a line break', (surface) => surface.insertLineBreak(), '/Q', '<+~/Q>'],
  ['Enter', (surface) => surface.splitParagraph(), '|Q', '|<+Q>'],
  ['pasted lines', (surface) => surface.insertPlainText('X\nY'), 'X|YQ', '<+~X>|<+~YQ>'],
];
/** A caret at the start, inside, and at the end, then a selection of a part and of the whole. */
const PLACES = [
  [0, 0],
  [1, 1],
  [4, 4],
  [1, 3],
  [0, 2],
  [2, 4],
  [0, 4],
] as const;

afterEach(closeAll);

/** The saved shape after `edit` and the letter `Q`. One undo of each gives the document back. */
async function edit(content: string, [from, to]: readonly [number, number], mode: Mode, run: Edit) {
  const { surface, type, saved } = open(content, from, to, mode);
  const before = await saved();
  run(surface);
  type('Q');
  const after = await saved();
  while (surface.state().canUndo) surface.undo();
  expect(await saved()).toBe(before);
  closeAll();
  return after;
}

describe('a block placeholder', () => {
  // `sdtLocked` guards the control only (`ST_Lock`, §17.18.49).
  for (const [name, lock] of [
    ['', ''],
    [' of a control that cannot be deleted', '<w:lock w:val="sdtLocked"/>'],
  ] as const)
    test.each(EDITS)(`%s takes the whole placeholder${name}`, async (_, run, edited, suggested) => {
      const content = block(HINT, lock);
      for (const place of PLACES) {
        expect([place, await edit(content, place, 'editing', run)]).toEqual([place, `|${edited}]`]);
        expect([place, await edit(content, place, 'suggesting', run)]).toEqual([
          place,
          `|<-~Hint>${suggested}]`,
        ]);
      }
    });

  test.each(EDITS)('%s in a table cell', async (_, run, edited, suggested) => {
    for (const place of PLACES) {
      expect(await edit(CELL, place, 'editing', run)).toEndWith(`|${edited}]`);
      expect(await edit(CELL, place, 'suggesting', run)).toEndWith(
        `|<-~Hint>${suggested.replace('<+XQ>', '<+~XQ>')}]`
      );
    }
  });

  test.each(EDITS)('%s changes only its own paragraph', async (_, run, __, suggested) => {
    for (const place of PLACES) {
      const after = await edit(block(HINT + HINT), place, 'suggesting', run);
      expect(after).toBe(`|<-~Hint>${suggested.replace('<+XQ>', '<+~XQ>')}|~Hint]`);
    }
  });

  test('a locked placeholder keeps its text', async () => {
    const locked = block(HINT, '<w:lock w:val="contentLocked"/>');
    for (const mode of ['editing', 'suggesting'] as const)
      for (const [, run] of EDITS)
        for (const place of [
          [1, 1],
          [1, 3],
        ] as const)
          expect(await edit(locked, place, mode, run)).toBe('|~Hint]');
  });

  test('a control in the placeholder keeps the edit', async () => {
    const both = block(inline(run('ab') + control(run('xy')) + run('z')));
    const after = await edit(both, [3, 3], 'suggesting', (surface) => surface.insertTab());
    expect(after).toBe('|ab[x<+→Q>y]z]');
  });
});

test('a suggestion from a block placeholder into the next paragraph keeps the control', async () => {
  const { surface, type, saved } = open(block(HINT) + inline(run('next')), 0, 0, 'suggesting');
  const [first, second] = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: first!, offset: 1 },
    head: { paragraphId: second!, offset: 2 },
  });
  type('X');
  expect(await saved()).toBe('|~H<-~int>]|<-ne><+X>xt');
});

describe('a range from a block placeholder into the next paragraph', () => {
  const edits: Record<string, [string, (opened: ReturnType<typeof open>) => unknown]> = {
    letters: ['|aZ]|xt', ({ type }) => type('a')],
    'a tab': ['|→Z]|xt', ({ surface }) => surface.insertTab()],
    'a line break': ['|/Z]|xt', ({ surface }) => surface.insertLineBreak()],
    'a paragraph break': ['||Z]|xt', ({ surface }) => surface.splitParagraph()],
    'a formatted paste': [
      '|BobZ]|xt',
      ({ surface }) => surface.pasteRich('Bob', '<p><strong>Bob</strong></p>'),
    ],
  };
  for (const [name, [after, edit]] of Object.entries(edits))
    test.each([
      ['inside it', 1, ''],
      ['at its end', 4, ''],
      ['inside it, in a control that cannot be deleted', 1, '<w:lock w:val="sdtLocked"/>'],
    ])(`${name} and then a letter take the whole placeholder, from %s`, async (_, offset, lock) => {
      const opened = open(block(HINT, lock) + inline(run('next')), 0, 0);
      const [first, next] = opened.surface.session.paragraphIds();
      opened.surface.setSelection({
        anchor: { paragraphId: first!, offset },
        head: { paragraphId: next!, offset: 2 },
      });
      const before = await opened.saved();
      await edit(opened);
      opened.type('Z');
      expect(await opened.saved()).toBe(after);
      while (opened.surface.state().canUndo) opened.surface.undo();
      expect(await opened.saved()).toBe(before);
    });
});

describe('text beside a placeholder that it cannot replace', () => {
  const LIST = '<w:showingPlcHdr/><w:dropDownList/>';
  const PICTURE = '<w:showingPlcHdr/><w:picture/>';
  const LOCKED = '<w:lock w:val="contentLocked"/><w:showingPlcHdr/><w:text/>';
  const prompt = (properties: string) =>
    control(run('Hint', '<w:rStyle w:val="PlaceholderText"/>'), properties);

  test.each([
    ['a drop-down list', LIST],
    ['a picture control', PICTURE],
    ['a locked control', LOCKED],
  ])('%s', async (_, properties) => {
    const content = inline(run('a') + prompt(properties) + run('z'));
    const type: Edit = (surface) => surface.type('X');
    expect(await edit(content, [1, 1], 'editing', type)).toBe('aXQ[~Hint]z');
    expect(await edit(content, [5, 5], 'editing', type)).toBe('a[~Hint]XQz');
    expect(await edit(content, [1, 1], 'suggesting', type)).toBe('a<+XQ>[~Hint]z');
    expect(await edit(content, [5, 5], 'suggesting', type)).toBe('a[~Hint]<+XQ>z');
  });

  test('a list between a placeholder and text', async () => {
    const content = inline(hint() + prompt(LIST) + run('z'));
    const type: Edit = (surface) => surface.type('X');
    expect(await edit(content, [8, 8], 'editing', type)).toBe('[~Hint][~Hint]XQz');
    expect(await edit(content, [2, 2], 'editing', type)).toBe('[XQ][~Hint]z');
  });
});

describe('a range that ends in the placeholder of a control that cannot be deleted', () => {
  // `sdtLocked` guards the control only (`ST_Lock`, §17.18.49). The placeholder stays whole.
  const prompt = `<w:lock w:val="sdtLocked"/><w:showingPlcHdr/><w:text/>`;
  const content = inline(
    run('ab') + control(run('Hint', '<w:rStyle w:val="PlaceholderText"/>'), prompt) + run('cd')
  );
  test.each([
    ['text', 'aXQ[~Hint]cd', 'a<-b><+XQ>[~Hint]cd'],
    ['a tab', 'a→Q[~Hint]cd', 'a<-b><+→Q>[~Hint]cd'],
    ['a line break', 'a/Q[~Hint]cd', 'a<-b><+/Q>[~Hint]cd'],
    ['Enter', 'a|Q[~Hint]cd', 'a<-b>|<+Q>[~Hint]cd'],
    ['pasted lines', 'aX|YQ[~Hint]cd', 'a<-b><+X>|<+YQ>[~Hint]cd'],
  ])('%s', async (name, edited, suggested) => {
    const act = EDITS.find(([each]) => each === name)![1];
    expect(await edit(content, [1, 4], 'editing', act)).toBe(edited);
    expect(await edit(content, [1, 4], 'suggesting', act)).toBe(suggested);
  });
});
