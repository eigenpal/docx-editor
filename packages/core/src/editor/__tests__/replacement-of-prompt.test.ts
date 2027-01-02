// A replacement that takes only part of a prompt, and a composition that the user cancels.
//
// A prompt (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) is one unit: the user never typed
// its letters, so no edit keeps some of them. Text that replaces a prompt is a value, so it does
// not take the style of the prompt.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { PaginatedSurface } from '../paginated-surface.ts';
import {
  closeAll,
  compose,
  control,
  hint,
  inline,
  open,
  run,
  type Mode,
} from './control-shape-harness.ts';

const MODES: readonly Mode[] = ['editing', 'suggesting'];
const temporaryHint = hint('<w:temporary/>');
const listHint = control(
  run('Hint', '<w:rStyle w:val="PlaceholderText"/>'),
  '<w:showingPlcHdr/><w:dropDownList><w:listItem w:displayText="One" w:value="1"/></w:dropDownList>'
);
afterEach(closeAll);

describe('typing over part of a prompt', () => {
  const temporary = temporaryHint;
  test.each([
    ['its start', 1, 3],
    ['its middle', 2, 4],
    ['its end', 3, 5],
    ['all of it', 1, 5],
  ])('%s replaces a temporary one whole (§17.5.2.43)', async (_, from, to) => {
    for (const mode of MODES) {
      const { surface, type, saved } = open(
        inline(run('P') + temporary + run('z')),
        from,
        to,
        mode
      );
      type('XYZ');
      expect(await saved()).toBe(mode === 'editing' ? 'PXYZz' : 'P<-[~Hint]><+XYZ>z');
      while (surface.state().canUndo) surface.undo();
      expect(await saved()).toBe('P[~Hint]z');
    }
  });

  test.each([
    ['temporary', temporary, 'PXYZ'],
    ['permanent', hint(), 'P[XYZ]'],
  ])('a selection that runs past a %s one takes it whole', async (_, prompt, edited) => {
    for (const mode of MODES) {
      const { type, saved } = open(inline(run('P') + prompt + run('z')), 2, 6, mode);
      type('XYZ');
      expect(await saved()).toBe(mode === 'editing' ? edited : 'P<-[~Hint]z><+XYZ>');
    }
  });
});

describe('a selection that starts in a prompt and goes past it', () => {
  const lines = (surface: PaginatedSurface) => surface.insertPlainText('X\nY');
  const tab = (surface: PaginatedSurface) => surface.insertTab();
  const lineBreak = (surface: PaginatedSurface) => surface.insertLineBreak();
  test.each([
    ['a tab', tab, 1, '[]→Qbcd'],
    ['a line break', lineBreak, 1, '[]/Qbcd'],
    ['two pasted lines', lines, 1, '[]X|YQbcd'],
    ['a tab', tab, 3, '[]→Qd'],
    ['two pasted lines', lines, 3, '[]X|YQd'],
  ] as const)('puts %s after the emptied control', async (_, insert, letters, shape) => {
    for (const from of [0, 1, 2]) {
      const { surface, type, saved } = open(inline(hint() + run('abcd')), from, 4 + letters);
      insert(surface);
      type('Q');
      expect(await saved()).toBe(shape);
      while (surface.state().canUndo) surface.undo();
      expect(await saved()).toBe('[~Hint]abcd');
    }
  });

  // `[~Hint][[~Hint]]zw`, where the second placeholder is temporary (§17.5.2.43).
  test.each([
    ['a tab', tab, [4, 5], 8, '[~Hint][]→Qzw'],
    ['a line break', lineBreak, [4, 5], 8, '[~Hint][]/Qzw'],
    ['a tab', tab, [4, 5], 9, '[~Hint][]→Qw'],
    ['two pasted lines', lines, [4, 5], 9, '[~Hint][]X|YQw'],
  ] as const)('keeps the placeholder before %s', async (_, insert, starts, to, shape) => {
    for (const from of starts) {
      const content = inline(hint() + control(temporaryHint, '') + run('zw'));
      const { surface, type, saved } = open(content, from, to);
      insert(surface);
      type('Q');
      expect([from, await saved()]).toEqual([from, shape]);
      while (surface.state().canUndo) surface.undo();
      expect(await saved()).toBe('[~Hint][[~Hint]]zw');
    }
  });
});

describe('an emptied control beside a placeholder', () => {
  // H is a placeholder and T is a temporary one (§17.5.2.43). Each holds `Hint`.
  const outer = (content: string) => control(content, '<w:richText/>');
  const T = temporaryHint;
  const H = hint();
  const inserts = {
    text: (surface: PaginatedSurface) => surface.type('X'),
    tab: (surface: PaginatedSurface) => surface.insertTab(),
    break: (surface: PaginatedSurface) => surface.insertLineBreak(),
    lines: (surface: PaginatedSurface) => surface.insertPlainText('X\nY'),
  };
  const expectShapes = async (
    content: string,
    [from, to]: readonly [number, number],
    mode: Mode,
    shapes: Partial<Record<keyof typeof inserts, string>>
  ) => {
    for (const [name, shape] of Object.entries(shapes)) {
      const { surface, type, saved } = open(inline(content), from, to, mode);
      const before = await saved();
      inserts[name as keyof typeof inserts](surface);
      type('Q');
      expect([name, await saved()]).toEqual([name, shape]);
      while (surface.state().canUndo) surface.undo();
      expect([name, await saved()]).toEqual([name, before]);
    }
  };

  test.each([
    ['[[T]][H]', outer(T) + H, [1, 3], '[]', '[~Hint]'],
    ['a[[T]][H]', run('a') + outer(T) + H, [1, 5], 'a[]', '[~Hint]'],
    ['[[T]c]ab[H]', outer(T + run('c')) + run('ab') + H, [1, 7], '[]', '[~Hint]'],
    ['[H][[T]][H]', H + outer(T) + H, [5, 7], '[~Hint][]', '[~Hint]'],
    ['[H][[T]]ab[H]', H + outer(T) + run('ab') + H, [5, 10], '[~Hint][]', '[~Hint]'],
    ['[[T][T]]abz', outer(T + T) + run('abz'), [5, 10], '[[~Hint]]', 'z'],
    ['[[H][H]]abz', outer(H + H) + run('abz'), [1, 10], '[[][]]', 'z'],
  ] as const)('in %s keeps its place', async (_, content, range, before, next) => {
    await expectShapes(content, range, 'editing', {
      tab: `${before}→Q${next}`,
      break: `${before}/Q${next}`,
      lines: `${before}X|YQ${next}`,
    });
  });

  test('takes no text that the next placeholder would hide', async () => {
    const content = outer(T + run('c')) + run('ab') + H;
    await expectShapes(content, [1, 7], 'editing', { text: '[]XQ[~Hint]' });
  });

  // `w:sdtLocked` (§17.5.2.23) keeps the control, and the suggestion goes beside it.
  test.each([
    ['a placeholder', H, [0, 4], '[<-~Hint><+XQ>]', '<-[~Hint]><+→Q>'],
    ['text', run('ab'), [0, 2], '<-ab><+XQ>', '<-ab><+→Q>'],
    ['a temporary placeholder', T, [1, 3], '<-[~Hint]><+XQ>', '<-[~Hint]><+→Q>'],
  ] as const)(
    'is not claimed when a suggestion replaces %s',
    async (_, first, range, text, tab) => {
      const locked = outer(hint('<w:lock w:val="sdtLocked"/><w:temporary/>'));
      await expectShapes(first + locked + run('z'), range, 'suggesting', {
        text: `${text}[[~Hint]]z`,
        tab: `${tab}[[~Hint]]z`,
      });
    }
  );
});

describe('a selection from a prompt into the prompt of a later control', () => {
  // `[~GH][[a]b][[~IJ]c]`, selected up to the middle of `IJ`.
  const prompt = (text: string, lock = '') =>
    control(run(text, '<w:rStyle w:val="PlaceholderText"/>'), `${lock}<w:showingPlcHdr/><w:text/>`);
  const nested = (lock = '') =>
    prompt('GH', lock) +
    control(control(run('a')) + run('b'), '') +
    control(prompt('IJ') + run('c'), '');
  const insertions = [
    ['text', (surface: PaginatedSurface) => surface.type('X'), 'X'],
    ['a tab', (surface: PaginatedSurface) => surface.insertTab(), '→'],
    ['a line break', (surface: PaginatedSurface) => surface.insertLineBreak(), '/'],
  ] as const;

  test.each(insertions)('%s replaces a locked prompt (§17.5.2.23)', async (_, insert, shown) => {
    const { surface, saved } = open(inline(nested('<w:lock w:val="contentLocked"/>')), 0, 5);
    insert(surface);
    expect(await saved()).toBe(`[[${shown}]][[~IJ]c]`);
    surface.undo();
    expect(await saved()).toBe('[~GH][[a]b][[~IJ]c]');
  });

  test.each(insertions.slice(1))(
    '%s from the middle of a prompt takes that prompt whole',
    async (_, insert) => {
      const shapes: string[] = [];
      for (const from of [0, 1]) {
        const { surface, saved } = open(inline(nested()), from, 5);
        insert(surface);
        shapes.push(await saved());
        surface.undo();
        expect(await saved()).toBe('[~GH][[a]b][[~IJ]c]');
      }
      expect(shapes[0]).not.toContain('GH');
      expect(shapes[1]).toBe(shapes[0]!);
    }
  );
});

describe('a composition over part of a placeholder', () => {
  test.each([
    ['text', hint()],
    ['temporary', temporaryHint],
    ['list', listHint],
  ])('commits as typed text does in a %s one', async (_, prompt) => {
    for (const mode of MODES)
      for (const [from, to] of [
        [1, 3],
        [2, 4],
        [3, 5],
      ] as const) {
        const content = inline(run('P') + prompt + run('zw'));
        const typed = open(content, from, to, mode);
        typed.surface.type('k');
        const { container, saved } = open(content, from, to, mode);
        compose(container, 'k');
        await Promise.resolve();
        expect([mode, from, await saved()]).toEqual([mode, from, await typed.saved()]);
      }
  });
});

describe('a cancelled composition', () => {
  const ada = control(run('Ada'));
  test.each([
    ['in one paragraph', run('PName') + run('xy'), 1, 4, 'Pexy', 'P<-Nam>exy'],
    ['up to a control', run('PName') + ada, 1, 5, 'P[Ada]', 'P<-Name>[Ada]'],
    ['into a control', run('PName') + ada, 1, 6, 'P[da]', 'P<-Name>[<-A>da]'],
    ['over a control', run('Pa') + ada + run('bz'), 1, 6, 'Pz', 'P<-a[Ada]b>z'],
  ])('deletes a selection %s', async (_, content, from, to, edited, suggested) => {
    for (const mode of MODES) {
      const { container, surface, saved } = open(inline(content), from, to, mode);
      const before = await saved();
      compose(container, 'k', true);
      await Promise.resolve();
      expect(await saved()).toBe(mode === 'editing' ? edited : suggested);
      surface.undo();
      expect(await saved()).toBe(before);
    }
  });

  test('deletes a selection across two paragraphs, in one undo step', async () => {
    for (const [mode, shape] of [
      ['editing', 'ab|gh'],
      // The first `<-` is the deleted mark of the first paragraph.
      ['suggesting', '<-ab<-cd>|<-ef>gh'],
    ] as const) {
      const { container, surface, select, saved } = open(
        inline(run('abcd')) + inline(run('efgh')),
        0,
        0,
        mode
      );
      select(2, 2, 1);
      compose(container, 'k', true);
      await Promise.resolve();
      expect(await saved()).toBe(shape);
      surface.undo();
      expect(await saved()).toBe('abcd|efgh');
    }
  });

  test.each([
    ['from the middle of a placeholder', run('P') + hint() + run('zw'), 3, 6, 'P[~Hint]w'],
    ['that holds a placeholder', run('P') + hint() + run('zw'), 1, 6, 'Pw'],
    ['of a placeholder', run('P') + hint() + run('zw'), 1, 5, 'Pzw'],
    ['in a placeholder', run('P') + hint() + run('zw'), 2, 4, 'P[~Hint]zw'],
    ['at the start of a placeholder', run('P') + hint() + run('zw'), 1, 3, 'P[~Hint]zw'],
    ['in a list placeholder', run('P') + listHint + run('zw'), 2, 4, 'P[~Hint]zw'],
    ['of a placeholder after a control', run('P') + ada + hint() + run('z'), 4, 8, 'P[Ada]z'],
  ])('deletes a selection %s as Delete does', async (_, content, from, to, edited) => {
    for (const mode of MODES) {
      const deleted = open(inline(content), from, to, mode);
      deleted.surface.deleteSelection();
      const { container, surface, saved, type } = open(inline(content), from, to, mode);
      const before = await saved();
      compose(container, 'k', true);
      await Promise.resolve();
      const shape = await saved();
      expect(shape).toBe(await deleted.saved());
      if (mode === 'editing') expect(shape).toBe(edited);
      type('Q');
      deleted.type('Q');
      expect(await saved()).toBe(await deleted.saved());
      while (surface.state().canUndo) surface.undo();
      expect(await saved()).toBe(before);
    }
  });

  test.each([
    ['in a placeholder', hint()],
    ['in a temporary placeholder', temporaryHint],
  ])('changes nothing at a caret %s', async (_, prompt) => {
    const cell = `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>`;
    const content = inline(run('P') + prompt + run('zw'));
    for (const mode of MODES)
      for (const body of [content, `${cell}${content}</w:tc></w:tr></w:tbl>`]) {
        const { container, surface, saved } = open(body, 3, 3, mode);
        const before = await saved();
        compose(container, 'k', true);
        await Promise.resolve();
        expect(await saved()).toBe(before);
        expect(surface.state().canUndo).toBe(false);
      }
  });

  test('keeps the selection when the input method wrote nothing', async () => {
    const { container, surface, saved } = open(inline(run('PName') + ada), 1, 6);
    const pages = container.querySelector('.docx-pages')!;
    for (const type of ['compositionstart', 'compositionend'])
      pages.dispatchEvent(new CompositionEvent(type, { bubbles: true, data: '' }));
    await Promise.resolve();
    expect(await saved()).toBe('PName[Ada]');
    expect(surface.state().canUndo).toBe(false);
  });
});

// A selection names its ends, so it says which prompts are not in it. One that ends at a prompt
// leaves it whole, and so does the next letter.
describe('a placeholder next to the selection stays', () => {
  const named = (name: string, properties = '') => hint(properties).replace('Hint', name);
  const rich = (content: string) => control(content, '<w:richText/>');
  const [tempA, tempB] = ['AAAA', 'BBBB'].map((name) => named(name, '<w:temporary/>')) as [
    string,
    string,
  ];
  const permA = named('AAAA');
  const permB = named('BBBB');
  const TAB = (surface: PaginatedSurface) => surface.insertTab();
  const LINE = (surface: PaginatedSurface) => surface.insertLineBreak();
  const ENTER = (surface: PaginatedSurface) => surface.splitParagraph();
  const PASTE = (surface: PaginatedSurface) => surface.insertPlainText('k\nl');
  const TYPE = (surface: PaginatedSurface) => surface.type('X');

  test.each([
    ['a control that held one', rich(run('c') + tempA) + permB, 1, 5, 0],
    ['a temporary one', rich(run('c') + tempA) + tempB, 1, 5, 0],
    ['one in another control', rich(run('c') + tempA) + rich(tempB), 1, 5, 0],
    ['one after a control that is emptied', rich(tempA + run('c')) + permB, 0, 5, 0],
    ['one in the next paragraph', `${rich(tempA + run('c'))}|${permB}`, 1, 0, 1],
    ['one after a part of another one', rich(permA) + rich(tempB), 1, 4, 0],
    [
      'one before a selection that ends in a control',
      rich(permB + tempA) + rich(run('cd')),
      5,
      9,
      0,
    ],
  ] as const)('%s', async (_, content, from, to, paragraph) => {
    for (const edit of [TAB, LINE, ENTER, PASTE, TYPE]) {
      const body = content.split('|').map(inline).join('');
      const { select, surface, saved, type } = open(body, 0, 0);
      const before = await saved();
      select(from, to, paragraph);
      edit(surface);
      expect(surface.state().lastRejection).toBeNull();
      expect(await saved()).toContain('[~BBBB]');
      type('Q');
      expect(await saved()).toContain('[~BBBB]');
      expect(await saved()).toContain('Q');
      while (surface.state().canUndo) surface.undo();
      expect(await saved()).toBe(before);
    }
  });

  test.each([
    ['in the next paragraph', `${rich(run('c') + tempA)}|${tempB + run('d')}`, 0, 1],
    ['in another control', rich(run('c') + tempA) + run('d') + rich(tempB), 6, 0],
    ['before another one', rich(run('c') + tempA) + run('d') + rich(tempB + permA), 6, 0],
  ] as const)('text stays in its control before a temporary one %s', async (_, content, to, at) => {
    const body = content.split('|').map(inline).join('');
    const { select, saved, type } = open(body, 0, 0);
    select(1, to, at);
    type('X');
    type('Q');
    expect(await saved()).toStartWith('[cXQ]');
    expect(await saved()).toContain('[~BBBB]');
  });

  test('a tab and several lines go out of each control that the selection leaves', async () => {
    const cases = [
      [rich(run('c') + tempA) + permB, 1, 5, TAB, '[c]→Q[~BBBB]'],
      [rich(tempA) + rich(permB), 0, 4, TAB, '[]→Q[[~BBBB]]'],
      [rich(permA) + run('c') + rich(permB), 1, 6, PASTE, 'k|lQ[[]][[~BBBB]]'],
      [rich(tempA + permA) + rich(permB), 5, 9, PASTE, '[[~AAAA][]]k|lQ[[~BBBB]]'],
    ] as const;
    for (const [content, from, to, edit, expected] of cases) {
      const { surface, saved, type } = open(inline(content), from, to);
      edit(surface);
      type('Q');
      expect(await saved()).toBe(expected);
    }
  });

  test.each([
    ['a tab', TAB, '[[]]→Q[[~BBBB]]'],
    ['Enter', ENTER, '|[[]]Q[[~BBBB]]'],
    ['two lines', PASTE, '[[]]k|lQ[[~BBBB]]'],
  ] as const)('text after %s over two paragraphs is outside', async (_, edit, expected) => {
    const body = inline(rich(permA)) + inline(rich(tempB));
    const { select, surface, saved, type } = open(body, 0, 0);
    select(0, 0, 1);
    edit(surface);
    type('Q');
    expect(await saved()).toBe(expected);
  });
});
