/**
 * Edits over a whole block content control and text beside it (`sdt`, ECMA-376 Part 1,
 * §17.5.2.29). A suggestion keeps the control: no revision mark here records a removed control, so
 * Reject could not restore one that goes at once (`del`, §17.13.5.14 and §17.13.5.15). A direct
 * edit removes the control and leaves nothing of its placeholder.
 */
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { closeAll, control, inline, open, run, type Mode } from './control-shape-harness.ts';

afterEach(closeAll);

const RICH = '<w:richText/>';
const text = (value: string) => inline(run(value));
const block = (...values: string[]) => control(values.map(text).join(''), RICH);
const prompt = control(
  inline(run('Hint', '<w:rStyle w:val="PlaceholderText"/>')),
  `<w:showingPlcHdr/>${RICH}`
);

type Place = readonly [paragraph: number, offset: number];

const over = (content: string, from: Place, to: Place, mode: Mode = 'suggesting') => {
  const opened = open(content, 0, 0, mode);
  const ids = opened.surface.session.paragraphIds();
  const at = ([paragraph, offset]: Place) => ({ paragraphId: ids[paragraph]!, offset });
  opened.surface.setSelection({ anchor: at(from), head: at(to) });
  return opened;
};

const CASES: readonly [name: string, content: string, from: Place, to: Place, shape: string][] = [
  [
    'from the start of the control into the next paragraph',
    block('abc') + text('def'),
    [0, 0],
    [1, 2],
    '|<-abc>]|<-de><+X>f',
  ],
  [
    'from the paragraph before the control to the one after it',
    text('zz') + block('abc') + text('def'),
    [0, 1],
    [2, 1],
    'z<-z>[|<-abc>]|<-d><+X>ef',
  ],
  [
    'over two controls',
    text('zz') + block('abc') + block('ghi') + text('def'),
    [0, 1],
    [3, 1],
    'z<-z>[|<-abc>][|<-ghi>]|<-d><+X>ef',
  ],
  [
    'over a nested control',
    text('zz') + control(block('abc'), RICH) + text('def'),
    [0, 1],
    [2, 1],
    'z<-z>[[|<-abc>]]|<-d><+X>ef',
  ],
  [
    'over a control that cannot be deleted',
    text('zz') + control(text('abc'), `<w:lock w:val="sdtLocked"/>${RICH}`) + text('def'),
    [0, 1],
    [2, 1],
    'z<-z>[|<-abc>]|<-d><+X>ef',
  ],
  [
    'over a placeholder',
    text('zz') + prompt + text('def'),
    [0, 1],
    [2, 1],
    'z<-z>[|<-~Hint>]|<-d><+X>ef',
  ],
];

describe('a suggested replacement over a block content control', () => {
  for (const [name, content, from, to, shape] of CASES) {
    test(`keeps the control ${name}`, async () => {
      const { surface, type, saved } = over(content, from, to);
      const before = await saved();
      type('X');
      expect(surface.state().lastRejection).toBeNull();
      expect(await saved()).toBe(shape);
      surface.undo();
      expect(await saved()).toBe(before);
      surface.redo();
      expect(await saved()).toBe(shape);
      expect(surface.session.applyTreeOps([{ op: 'rejectAllRevisions' }]).committed).toBe(true);
      expect(await saved()).toBe(before);
    });
  }

  test('Accept removes the text and leaves the control empty', async () => {
    const { surface, type, saved } = over(text('zz') + block('abc') + text('def'), [0, 1], [2, 1]);
    type('X');
    expect(surface.session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(true);
    expect(await saved()).toBe('z[|]|Xef');
  });

  test.each([
    ['one control', control('<w:p/>', RICH), '|]|<+XY>def'],
    ['a nested control', control(control('<w:p/>', RICH), RICH), '[|]]|<+XY>def'],
  ])('text goes after %s that is empty', async (_, content, shape) => {
    for (const backward of [false, true]) {
      const ends: [Place, Place] = [
        [0, 0],
        [1, 0],
      ];
      const [from, to] = backward ? [ends[1], ends[0]] : ends;
      const { surface, type, saved } = over(content + text('def'), from, to);
      type('XY');
      expect(surface.state().lastRejection).toBeNull();
      expect(await saved()).toBe(shape);
    }
  });

  test('a suggested deletion without new text keeps the control too', async () => {
    const { surface, saved } = over(block('abc', 'ghi') + text('def'), [0, 0], [2, 2]);
    const before = await saved();
    surface.deleteSelection();
    expect(await saved()).toContain(']|<-de>f');
    surface.session.applyTreeOps([{ op: 'rejectAllRevisions' }]);
    expect(await saved()).toBe(before);
  });
});

// A control that lost all its text before the unwrap showed its placeholder (`showingPlcHdr`,
// §17.5.2.39), and the unwrap left that placeholder in the document as text.
describe('a direct edit over a block content control', () => {
  const LOCK = '<w:lock w:val="contentLocked"/>';
  const CONTROLS: readonly [name: string, content: string, last: number][] = [
    ['one paragraph', block('abc'), 2],
    ['two paragraphs', block('abc', 'ghi'), 3],
    ['two controls', block('abc') + block('ghi'), 3],
    ['a nested control', control(block('abc'), RICH), 2],
    ['a placeholder', prompt, 2],
    ['a control with locked content', control(text('abc'), `${LOCK}${RICH}`), 2],
    [
      'a locked control in another control',
      control(control(text('abc'), `${LOCK}${RICH}`), RICH),
      2,
    ],
  ];
  const EDITS: readonly [
    name: string,
    edit: (opened: ReturnType<typeof over>) => void,
    shape: string,
  ][] = [
    ['typing', ({ type }) => type('X'), 'zXef'],
    ['a tab', ({ surface }) => surface.insertTab(), 'z→ef'],
    ['Delete', ({ surface }) => surface.deleteSelection(), 'z|ef'],
  ];
  for (const [what, content, last] of CONTROLS) {
    for (const [name, edit, shape] of EDITS) {
      test(`${name} over ${what} leaves no placeholder text`, async () => {
        const opened = over(text('zz') + content + text('def'), [0, 1], [last, 1], 'editing');
        const before = await opened.saved();
        edit(opened);
        expect(opened.surface.state().lastRejection).toBeNull();
        expect(await opened.saved()).toBe(shape);
        opened.surface.undo();
        expect(await opened.saved()).toBe(before);
      });
    }
  }

  // The new text takes the run of the first replaced character (`CT_R`, §17.3.2.25).
  const STYLE = '<w:rStyle w:val="Strong"/>';
  const COMMENT = (content: string) =>
    `<w:commentRangeStart w:id="1"/>${content}<w:commentRangeEnd w:id="1"/>`;
  test.each([
    ['a character style', inline(run('z') + run('yy', STYLE)), STYLE],
    ['shading', inline(run('z') + run('yy', '<w:shd w:val="clear" w:fill="FFFF00"/>')), 'FFFF00'],
  ])('typed text keeps %s', async (_, first, mark) => {
    const { editor, type } = over(first + block('abc') + text('def'), [0, 1], [2, 1], 'editing');
    type('X');
    const files = unzipSync(new Uint8Array(await editor.save()));
    const xml = strFromU8(files['word/document.xml']!);
    const typed = xml.match(/<w:r>(?:(?!<\/w:r>).)*>X/s)?.[0] ?? xml.slice(0, 900);
    expect(typed).toContain(mark);
  });

  test.each([
    [
      'a link',
      inline(run('z') + `<w:hyperlink w:anchor="top">${run('yy')}</w:hyperlink>`) + block('abc'),
      [0, 1] as Place,
      [2, 1] as Place,
      'z(X)ef',
    ],
    ['a comment', control(inline(COMMENT(run('abc'))), RICH), [0, 0], [1, 1], '{X}ef'],
  ] as const)('typed text stays in %s', async (_, content, from, to, shape) => {
    const { surface, type, saved } = over(content + text('def'), from, to, 'editing');
    const before = await saved();
    type('X');
    expect(await saved()).toBe(shape);
    surface.undo();
    expect(await saved()).toBe(before);
  });

  test('a control that cannot be deleted still refuses the edit', async () => {
    const locked = control(text('abc'), `<w:lock w:val="sdtLocked"/>${RICH}`);
    const opened = over(text('zz') + locked + text('def'), [0, 1], [2, 1], 'editing');
    const before = await opened.saved();
    opened.type('X');
    expect(opened.surface.state().lastRejection).not.toBeNull();
    expect(await opened.saved()).toBe(before);
  });
});
