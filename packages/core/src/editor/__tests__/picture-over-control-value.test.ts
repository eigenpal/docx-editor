// A picture (`w:drawing`, ECMA-376 Part 1, §17.3.3.9) that replaces the value of a content control
// (`w:sdt`, §17.5.2.31) is the new value of that control, as typed text is. Beside the control, it
// would leave the placeholder (`w:showingPlcHdr`, §17.5.2.39), and the next typed letter would
// remove the picture. In a shape, `D` marks the picture.

import { afterEach, describe, expect, test } from 'bun:test';
import { closeAll, control, hint, inline, inserted, open, run } from './control-shape-harness.ts';

const ADA = control(run('Ada'), '');
const Z = run('z');

afterEach(closeAll);

type Case = readonly [
  name: string,
  content: string,
  range: readonly [number, number],
  edited: string,
  suggested: string,
];

/** Each shape is the document after the picture and then the letter `Y`. */
const CASES: readonly Case[] = [
  ...(
    [
      ['an untyped control', ''],
      ['a plain text control', '<w:text/>'],
      ['a rich text control', '<w:richText/>'],
      ['a combo box', '<w:comboBox/>'],
      ['a date', '<w:date/>'],
      ['a control that cannot be deleted', '<w:lock w:val="sdtLocked"/>'],
      [
        'a bound control',
        '<w:dataBinding w:xpath="/a" w:storeItemID="{11111111-1111-1111-1111-111111111111}"/><w:text/>',
      ],
    ] as const
  ).map(([name, properties]): Case => [
    name,
    control(run('Ada'), properties) + Z,
    [0, 3],
    '[DY]z',
    '[<-Ada><+DY>]z',
  ]),
  [
    'a temporary control',
    control(run('Ada'), '<w:temporary/>') + Z,
    [0, 3],
    'DYz',
    '[<-Ada><+DY>]z',
  ],
  ['a nested control', control(ADA, '') + Z, [0, 3], '[[DY]]z', '[[<-Ada><+DY>]]z'],
  [
    'a control after text in its parent',
    control(run('q') + ADA, '') + Z,
    [1, 4],
    '[q[DY]]z',
    '[q[<-Ada><+DY>]]z',
  ],
  ['a part of the value', ADA + Z, [0, 2], '[DYa]z', '[<-Ad><+D><+Y>a]z'],
  ['the text before it', run('ab') + ADA + Z, [1, 5], 'a[DY]z', 'a<-b>[<-Ada>]<+D><+Y>z'],
  ['the text after it', ADA + run('zk'), [0, 4], '[DY]k', '[<-Ada>]<-z><+D><+Y>k'],
  ['the control before another one', ADA + ADA + Z, [0, 3], '[DY][Ada]z', '[<-Ada><+DY>][Ada]z'],
  [
    'the control before a placeholder',
    ADA + hint() + Z,
    [0, 3],
    '[DY][~Hint]z',
    '[<-Ada><+DY>][~Hint]z',
  ],
  [
    'the control after a placeholder',
    hint() + ADA + Z,
    [4, 7],
    '[~Hint][DY]z',
    '[~Hint][<-Ada><+DY>]z',
  ],
];

describe('a picture over a control value', () => {
  test.each(CASES)('%s', async (_, content, range, edited, suggested) => {
    for (const [mode, shape] of [
      ['editing', edited],
      ['suggesting', suggested],
    ] as const) {
      const { surface, insertPicture, type, saved } = open(inline(content), ...range, mode);
      const before = await saved();
      expect(await insertPicture()).toEqual({ ok: true, changed: true });
      type('Y');
      expect(await saved()).toBe(shape);

      // One undo for the letter, and one for the picture with the deletion that it belongs to.
      surface.undo();
      expect((await saved()).includes('D')).toBe(true);
      surface.undo();
      expect(await saved()).toBe(before);
      surface.redo();
      surface.redo();
      expect(await saved()).toBe(shape);
    }
  });

  test('an inserted value that the same author replaces', async () => {
    const own = control(inserted('Ada', 'Ada'), '') + Z;
    const { insertPicture, type, saved } = open(inline(own), 0, 3);
    await insertPicture();
    type('Y');
    expect(await saved()).toBe('[DY]z');
  });

  test('a list keeps its placeholder, and the picture goes before it', async () => {
    const list = control(run('Ada'), '<w:dropDownList/>') + Z;
    const { insertPicture, type, saved } = open(inline(list), 0, 3);
    await insertPicture();
    type('Y');
    expect(await saved()).toBe('DY[~Choose an item.]z');
  });

  test('a picture at the caret of a block placeholder replaces it', async () => {
    const block = `<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${inline(run('Hint'))}</w:sdtContent></w:sdt>`;
    const { insertPicture, type, saved } = open(block, 0);
    expect(await insertPicture()).toEqual({ ok: true, changed: true });
    type('Y');
    expect(await saved()).toBe('|DY]');
  });
});
