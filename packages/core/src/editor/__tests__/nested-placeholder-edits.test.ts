// Edits in a placeholder (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) whose control is inside
// another control that also has the flag: block (§17.5.2.34), row (§17.5.2.35), cell (§17.5.2.33),
// and inline (§17.5.2.36) content. The first edit gives the inner control its value. The outer
// control keeps the flag, and the next edit must not replace that value. In a shape, `D` is a
// picture. A shape does not show the first tag, which is the outer `[` of a block control.

import { afterEach, describe, expect, test } from 'bun:test';
import { closeAll, control, inline, open, run } from './control-shape-harness.ts';

afterEach(closeAll);

const FLAG = '<w:showingPlcHdr/>';
const hint = run('Hint', '<w:rStyle w:val="PlaceholderText"/>');
const prompt = (content: string, properties = '') => control(content, `${FLAG}${properties}`);
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
const row = (cells: string) => `<w:tr>${cells}</w:tr>`;
const cell = (content: string) => `<w:tc><w:tcPr/>${content}</w:tc>`;

type Opened = ReturnType<typeof open>;
const EDITS = {
  letters: ({ type }: Opened) => type('Hey'),
  enter: ({ surface, type }: Opened) => {
    type('Hello');
    surface.splitParagraph();
    type('W');
  },
  picture: async ({ insertPicture, type }: Opened) => {
    type('Hey');
    await insertPicture();
    type('Q');
  },
  tab: ({ surface, type }: Opened) => {
    type('Hey');
    surface.insertTab();
    type('Q');
  },
  lines: ({ surface, type }: Opened) => {
    surface.insertPlainText('one\ntwo');
    type('Q');
  },
};

/** The saved shape after `edit` at `offset`. Undo gives the document back. */
async function edited(content: string, offset: number, edit: (opened: Opened) => unknown) {
  const opened = open(content, offset, offset);
  const { surface, saved } = opened;
  const before = await saved();
  await edit(opened);
  const after = await saved();
  while (surface.state().canUndo) surface.undo();
  expect(await saved()).toBe(before);
  closeAll();
  return after;
}

describe('a placeholder in another placeholder', () => {
  const blocks = {
    letters: '[|Hey]]',
    enter: '[|Hello|W]]',
    picture: '[|HeyDQ]]',
    tab: '[|Hey→Q]]',
    lines: '[|one|twoQ]]',
  };
  const cases: readonly [string, string, Record<keyof typeof EDITS, string>][] = [
    ['block in block', prompt(prompt(inline(hint))), blocks],
    ['block in cell', table(row(prompt(cell(prompt(inline(hint)))))), blocks],
    ['block in row', table(prompt(row(cell(prompt(inline(hint)))))), blocks],
    ['cell in row', table(prompt(row(prompt(cell(inline(hint)))))), blocks],
  ];
  for (const [name, content, results] of cases)
    for (const edit of Object.keys(EDITS) as (keyof typeof EDITS)[])
      for (const offset of [0, 2, 4])
        test(`${name}: ${edit} at ${offset}`, async () => {
          expect(await edited(content, offset, EDITS[edit])).toBe(results[edit]);
        });

  test('an inline placeholder in a block one keeps each typed letter', async () => {
    const content = prompt(inline(prompt(hint)));
    expect(await edited(content, 2, EDITS.letters)).toBe('|[Hey]]');
    expect(await edited(content, 2, EDITS.tab)).toBe('|[Hey]→Q]');
    expect(await edited(content, 2, EDITS.picture)).toBe('|[Hey]DQ]');
  });

  test('a cell placeholder in a block one keeps each typed letter', async () => {
    const content = prompt(table(row(prompt(cell(inline(hint))))) + inline(''));
    expect(await edited(content, 2, EDITS.letters)).toBe('[|Hey]|]');
  });
});

describe('a control with the placeholder flag around a control with a value', () => {
  const value = inline(run('Ada'));

  test('an edit in the value keeps the value', async () => {
    const block = prompt(control(value));
    expect(await edited(block, 1, EDITS.letters)).toBe('[|AHeyda]]');
    expect(await edited(block, 3, EDITS.enter)).toBe('[|AdaHello|W]]');
    const nested = inline(run('a') + prompt(control(run('Ada'))) + run('z'));
    expect(await edited(nested, 3, EDITS.letters)).toBe('a[[AdHeya]]z');
  });

  test('text beside the value stays after the value goes', async () => {
    const content = prompt(inline(hint) + control(value));
    const shape = await edited(content, 4, ({ surface, type, select }) => {
      type('Hey');
      const [, second] = surface.session.paragraphIds();
      surface.setSelection({
        anchor: { paragraphId: second!, offset: 0 },
        head: { paragraphId: second!, offset: 3 },
      });
      surface.deleteSelection();
      select(7);
      type('Q');
    });
    expect(shape).toContain('HintHeyQ');
  });
});

describe('a placeholder with locked content', () => {
  for (const lock of ['contentLocked', 'sdtContentLocked'])
    test(`${lock}: a picture at the start goes before the control`, async () => {
      const content = inline(run('a') + prompt(hint, `<w:lock w:val="${lock}"/>`) + run('z'));
      const shape = await edited(content, 1, ({ insertPicture }) => insertPicture());
      expect(shape).toBe('aD[~Hint]z');
    });
});

describe('text over the value of a nested control', () => {
  const ada = control(run('Ada'));
  const more = run('More', '<w:rStyle w:val="PlaceholderText"/>');
  const cases = {
    inline: [inline(run('a') + prompt(ada) + run('z')), 1, 'a[[Bob]]z', 'a[[<-Ada><+Bob>]]z'],
    'in a block': [prompt(inline(more + ada)), 4, '|~More[Bob]]', '|~More[<-Ada><+Bob>]]'],
  } as const;
  for (const [name, [content, start, editing, suggesting]] of Object.entries(cases)) {
    test(`${name}: replaces only the value`, async () => {
      const type = ({ select, type }: Opened) => (select(start, start + 3), type('Bob'));
      expect(await edited(content, start, type)).toBe(editing);
    });
    test(`${name}: a suggestion strikes only the value`, async () => {
      const { type, saved } = open(content, start, start + 3, 'suggesting');
      type('Bob');
      expect(await saved()).toBe(suggesting);
    });
  }
});

describe('a placeholder that holds more than its prompt', () => {
  const nested = prompt(inline(hint));
  /** Puts the caret at the start of the second paragraph and then edits. */
  const second = (edit: (opened: Opened) => unknown) => (opened: Opened) => {
    const at = { paragraphId: opened.surface.session.paragraphIds()[1]!, offset: 0 };
    opened.surface.setSelection({ anchor: at, head: at });
    return edit(opened);
  };
  const shapes = {
    cell: table(row(prompt(cell(nested + inline(''))))),
    block: prompt(nested + inline('')),
  };
  for (const [name, content] of Object.entries(shapes))
    test(`${name}: an empty paragraph beside a nested one takes each edit`, async () => {
      expect(await edited(content, 0, second(EDITS.letters))).toBe('[|~Hint]|Hey]');
      expect(await edited(content, 0, second(EDITS.picture))).toBe('[|~Hint]|HeyDQ]');
      expect(await edited(content, 0, second(EDITS.lines))).toBe('[|~Hint]|one|twoQ]');
    });

  /** Removes the nested control, whose placeholder is in the first paragraph, and then types. */
  const thenRemoveFirst = ({ surface, type }: Opened) => {
    const at = { paragraphId: surface.session.paragraphIds()[0]!, offset: 1 };
    surface.setSelection({ anchor: at, head: at });
    surface.deleteBackward();
    surface.deleteBackward();
    type('Z');
  };
  const beside: Record<string, [string, (opened: Opened) => unknown]> = {
    'a picture': ['|Z|D]', ({ insertPicture }) => insertPicture()],
    'a formatted paste': [
      '|Z|Bob]',
      ({ surface }) => surface.pasteRich('Bob', '<p><strong>Bob</strong></p>'),
    ],
  };
  for (const [name, [after, edit]] of Object.entries(beside))
    test(`text in place of a nested control keeps ${name} beside it`, async () => {
      const steps = async (opened: Opened) => {
        await edit(opened);
        thenRemoveFirst(opened);
      };
      expect(await edited(shapes.block, 0, second(steps))).toBe(after);
    });

  test('text in place of a nested control keeps the text beside it', async () => {
    const content = prompt(nested + inline(run('kept')));
    expect(await edited(content, 0, thenRemoveFirst)).toBe('|Z|kept]');
  });

  for (const [name, locked] of Object.entries({
    placeholder: prompt(hint, '<w:lock w:val="contentLocked"/>'),
    value: control(run('Ada'), '<w:lock w:val="contentLocked"/>'),
  }))
    test(`letters go in place of a nested ${name} with locked content`, async () => {
      const shape = await edited(prompt(inline(run('More') + locked)), 4, ({ surface, type }) => {
        surface.deleteForward();
        type('XY');
      });
      expect(shape).toBe('|MoreXY]');
    });

  test('text goes in after one of two nested placeholders is removed', async () => {
    const shape = await edited(prompt(nested + nested), 2, ({ surface, type }) => {
      surface.deleteBackward();
      surface.deleteBackward();
      type('Hey');
    });
    expect(shape).toBe('|Hey[|~Hint]]');
  });

  for (const lock of ['sdtLocked', 'contentLocked', 'sdtContentLocked'])
    test(`pasted lines keep a nested ${lock} placeholder`, async () => {
      const locked = prompt(hint, `<w:lock w:val="${lock}"/>`);
      const content = prompt(inline(locked + run(' more')));
      expect(await edited(content, 9, EDITS.lines)).toBe('|[~Hint] moreone|twoQ]');
    });
});
