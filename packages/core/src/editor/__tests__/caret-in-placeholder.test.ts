// An edit at a caret in an inline placeholder (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39), and
// then the letter `Q`. The store replaces a placeholder whole, so the caret goes after the new
// content, not to the old offset. A drop-down list (`w:dropDownList`, §17.5.2.15) holds no typed
// text, so it keeps its placeholder and the content goes before it. In a shape, `D` is a picture.

import { afterEach, describe, expect, test } from 'bun:test';
import { closeAll, control, inline, open, run, type Mode } from './control-shape-harness.ts';

afterEach(closeAll);

const TEXT = '<w:text/>';
const LIST = '<w:dropDownList/>';
const prompt = (text: string, properties: string) =>
  control(run(text, '<w:rStyle w:val="PlaceholderText"/>'), `<w:showingPlcHdr/>${properties}`);
const A = run('a');
const Z = run('z');

type Opened = ReturnType<typeof open>;
const EDITS = {
  picture: ({ insertPicture }: Opened) => insertPicture(),
  paste: ({ surface }: Opened) => surface.insertPlainText('XY'),
  lines: ({ surface }: Opened) => surface.insertPlainText('X\nY'),
  tab: ({ surface }: Opened) => surface.insertTab(),
  enter: ({ surface }: Opened) => surface.splitParagraph(),
};

/** The saved shape after the edit and the letter `Q`. Undo gives the document back. */
async function edited(
  content: string,
  [from, to]: readonly [number, number],
  edit: keyof typeof EDITS,
  mode: Mode = 'editing'
) {
  const opened = open(content, from, to, mode);
  const { surface, type, saved } = opened;
  const before = await saved();
  await EDITS[edit](opened);
  type('Q');
  const after = await saved();
  while (surface.state().canUndo) surface.undo();
  expect(await saved()).toBe(before);
  closeAll();
  return after;
}

type Results = Partial<Record<keyof typeof EDITS, string>>;
const CASES: readonly (readonly [string, string, number, Results])[] = [
  ...(['', TEXT, '<w:richText/>', '<w:comboBox/>'] as const).flatMap((properties) => {
    const content = inline(A + prompt('Hint', properties) + Z);
    const name = properties || 'no type';
    const inside = { picture: 'a[DQ]z', paste: 'a[XYQ]z', lines: 'aX|[YQ]z', tab: 'a[→Q]z' };
    return [
      [`${name}, at the start`, content, 1, inside],
      [`${name}, inside`, content, 3, inside],
      [
        `${name}, at the end`,
        content,
        5,
        { ...inside, picture: 'a[~Hint]DQz', lines: 'a[~Hint]X|YQz' },
      ],
    ] as const;
  }),
  [
    'a list, inside',
    inline(A + prompt('Hint', LIST) + Z),
    3,
    { picture: 'aDQ[~Hint]z', paste: 'aXYQ[~Hint]z', lines: 'aX|YQ[~Hint]z', tab: 'a→Q[~Hint]z' },
  ],
  ...([4, 5] as const).map(
    (at) =>
      [
        `the second of two, at ${at}`,
        inline(A + prompt('One', TEXT) + prompt('Two', TEXT) + Z),
        at,
        {
          picture: 'a[~One][DQ]z',
          paste: 'a[~One][XYQ]z',
          lines: 'a[~One]X|[YQ]z',
          tab: 'a[~One][→Q]z',
        },
      ] as const
  ),
  [
    'a list after a placeholder, inside',
    inline(A + prompt('One', TEXT) + prompt('Two', LIST) + Z),
    5,
    {
      picture: 'a[~One]DQ[~Two]z',
      paste: 'a[~One]XYQ[~Two]z',
      lines: 'a[~One]X|YQ[~Two]z',
      tab: 'a[~One]→Q[~Two]z',
    },
  ],
  [
    'between a placeholder and a list',
    inline(A + prompt('One', TEXT) + prompt('Two', LIST) + Z),
    4,
    {
      picture: 'a[~One]DQ[~Two]z',
      paste: 'a[XYQ][~Two]z',
      lines: 'a[~One]X|YQ[~Two]z',
      tab: 'a[~One]→Q[~Two]z',
    },
  ],
];

describe('the letter after an edit goes after the new content', () => {
  test.each(CASES)('%s', async (_, content, at, results) => {
    const actual: Results = {};
    for (const edit of Object.keys(results) as (keyof Results)[])
      actual[edit] = await edited(content, [at, at], edit);
    expect(actual).toEqual(results);
  });

  test('Enter over a whole list keeps the letter before the list', async () => {
    const content = inline(A + prompt('Hint', LIST) + Z);
    expect(await edited(content, [1, 5], 'enter')).toBe('a|Q[]z');
  });
});

describe('a suggested picture strikes the whole placeholder', () => {
  const block = (properties: string) =>
    control(
      inline(run('Hint', '<w:rStyle w:val="PlaceholderText"/>')),
      `<w:showingPlcHdr/>${properties}`
    );
  test.each(['', LIST, '<w:comboBox/>', '<w:picture/>'])('in a block control %s', async (type) => {
    for (const at of [0, 2, 4])
      expect(await edited(block(type), [at, at], 'picture', 'suggesting')).toMatch(
        /^\|<-~Hint><\+D(><\+)?Q>\]$/
      );
  });

  test.each([TEXT, LIST, '<w:comboBox/>'])('in an inline control %s', async (type) => {
    const content = inline(A + prompt('Hint', type) + Z);
    expect(await edited(content, [3, 3], 'picture', 'suggesting')).toBe('a<-[~Hint]><+D><+Q>z');
    expect(await edited(content, [1, 1], 'picture', 'suggesting')).toBe('a<+D><+Q>[~Hint]z');
  });

  test('a locked placeholder stays', async () => {
    const locked = block('<w:lock w:val="contentLocked"/>');
    expect(await edited(locked, [2, 2], 'picture', 'suggesting')).toBe('|~Hint]');
  });
});

test('a picture at the caret replaces the placeholder of a block list or picture control', async () => {
  for (const type of [LIST, '<w:picture/>', '<w:comboBox/><w:picture/>']) {
    const content = control(
      inline(run('Hint', '<w:rStyle w:val="PlaceholderText"/>')),
      `<w:showingPlcHdr/>${type}`
    );
    for (const at of [0, 2, 4]) expect(await edited(content, [at, at], 'picture')).toBe('|DQ]');
  }
});
