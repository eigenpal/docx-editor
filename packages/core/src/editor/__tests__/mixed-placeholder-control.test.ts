// One placeholder flag (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) covers a whole block, row or
// cell control (`CT_SdtBlock`, §17.5.2.29; `CT_SdtRow`, §17.5.2.30; `CT_SdtCell`, §17.5.2.32). One
// paragraph of this control can show a prompt while another paragraph holds a value. An edit in one
// of them must not remove the other.

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { closeAll, control, hint, inline, open, run } from './control-shape-harness.ts';
import type { Mode } from './control-shape-harness.ts';

const FLAG = '<w:showingPlcHdr/>';
const STYLE = '<w:rStyle w:val="PlaceholderText"/>';
const prompt = (text: string, style = STYLE) => inline(run(text, style));
const cell = (content: string) => `<w:tc><w:tcPr/>${content}</w:tc>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
/** Two paragraphs in one control with one flag, in each place that can hold them. */
const places = (first: string, second: string): [string, string][] => [
  ['a block', control(first + second, FLAG)],
  ['a cell', table(`<w:tr>${control(cell(first + second), FLAG)}</w:tr>`)],
  ['a row', table(control(`<w:tr>${cell(first)}${cell(second)}</w:tr>`, FLAG))],
];

type Opened = ReturnType<typeof open>;
type Edit = (opened: Opened) => unknown;
const select =
  (paragraph: number, from: number, to = from, last = paragraph): Edit =>
  ({ surface }) => {
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[paragraph]!, offset: from },
      head: { paragraphId: ids[last]!, offset: to },
    });
  };
const typed =
  (text: string): Edit =>
  ({ type }) =>
    type(text);
const exec =
  (type: 'acceptAllRevisions' | 'rejectAllRevisions'): Edit =>
  ({ editor }) =>
    expect(editor.exec({ type })).toMatchObject({ ok: true });
const accept = exec('acceptAllRevisions');
const reject = exec('rejectAllRevisions');
const mode =
  (next: Mode): Edit =>
  ({ editor }) =>
    editor.setEditingMode(next);
const undoAll: Edit = ({ surface }) => {
  while (surface.state().canUndo) surface.undo();
};

afterEach(closeAll);

/** The saved shape and the number of placeholder flags. */
const saved = async ({ editor, saved: shape }: Opened) => {
  const files = unzipSync(new Uint8Array(await editor.save()));
  const flags = strFromU8(files['word/document.xml']!).split('<w:showingPlcHdr').length - 1;
  return `${await shape()} ${flags}`;
};
/** Does the edits in order and gives the shape after each one. */
const after = async (content: string, start: Mode, ...edits: Edit[]) => {
  const opened = open(content, 1, 1, start);
  const shapes: string[] = [];
  for (const edit of edits) {
    await edit(opened);
    shapes.push(await saved(opened));
  }
  return shapes;
};

describe.each(places(prompt('Hint'), inline(run('Ada'))))(
  'a prompt and a value in %s',
  (place, content) => {
    const START = '|~Hint|Ada] 1';

    test.each([
      ['text', typed('Q'), 'Q'],
      ['a tab', ({ surface }: Opened) => surface.insertTab(), '→'],
      ['pasted text', ({ surface }: Opened) => surface.insertPlainText('Bob'), 'Bob'],
      // A picture inside the text of a table cell is refused.
      ...(place === 'a block'
        ? [['a picture', (o: Opened) => o.insertPicture(), 'D'] as [string, Edit, string]]
        : []),
    ] as [string, Edit, string][])('%s in the prompt keeps the value', async (_, edit, value) => {
      expect(await after(content, 'editing', edit, undoAll)).toEqual([`|${value}|Ada] 0`, START]);
    });

    test('a key in the value keeps the prompt', async () => {
      const back: Edit = ({ surface }) => surface.deleteBackward();
      const enter: Edit = ({ surface }) => surface.splitParagraph();
      const at = select(1, 3);
      expect((await after(content, 'editing', at, back)).at(-1)).toBe('|~Hint|Ad] 1');
      expect(await after(content, 'editing', at, enter, typed('Q'))).toEqual([
        START,
        '|~Hint|Ada|] 1',
        '|~Hint|Ada|Q] 0',
      ]);
    });

    test('a deletion of the prompt leaves it, and the next letter replaces only the prompt', async () => {
      for (const at of [select(0, 2), select(0, 0, 4)])
        expect(
          await after(content, 'editing', at, ({ surface }) => surface.deleteBackward(), typed('Q'))
        ).toEqual([START, START, '|Q|Ada] 0']);
    });

    test('a suggested value strikes only the prompt', async () => {
      const PENDING = '|<-~Hint><+Bob>|Ada] 1';
      const next = [mode('editing'), typed('Q')];
      expect(await after(content, 'suggesting', typed('Bob'), reject, ...next)).toEqual([
        PENDING,
        START,
        START,
        '|Q|Ada] 0',
      ]);
      expect(await after(content, 'suggesting', typed('Bob'), accept, ...next)).toEqual([
        PENDING,
        '|Bob|Ada] 0',
        '|Bob|Ada] 0',
        '|BobQ|Ada] 0',
      ]);
    });

    test('a rejected value and an accepted deletion of the prompt keep the other value', async () => {
      const decide =
        (op: 'acceptRevision' | 'rejectRevision', localName: 'ins' | 'del'): Edit =>
        async ({ editor, surface }) => {
          const files = unzipSync(new Uint8Array(await editor.save()));
          const xml = strFromU8(files['word/document.xml']!);
          const tag = new RegExp(`<w:${localName} [^>]*>`).exec(xml)![0];
          const [id, author, date] = ['id', 'author', 'date'].map(
            (name) => new RegExp(`w:${name}="([^"]*)"`).exec(tag)?.[1]
          );
          const revision = { id: id!, author: author!, ...(date && { date }) };
          expect(surface.session.applyTreeOps([{ op, revision, localName }])).toMatchObject({
            committed: true,
          });
        };
      const edits = [
        typed('Bob'),
        decide('rejectRevision', 'ins'),
        decide('acceptRevision', 'del'),
      ];
      const next = [mode('editing'), select(0, 0), typed('Q')];
      const shapes = await after(content, 'suggesting', ...edits, ...next);
      expect(shapes[2]).toBe('||Ada] 0');
      expect(shapes.at(-1)).toBe('|Q|Ada] 0');
    });

    test('a suggestion in the value keeps the prompt', async () => {
      const edits = [select(1, 3), typed('Q'), reject];
      expect(await after(content, 'suggesting', ...edits)).toEqual([
        START,
        '|~Hint|Ada<+Q>] 1',
        START,
      ]);
    });
  }
);

describe.each([
  ['styled', STYLE, '~'],
  ['plain', '', ''],
])('two %s prompts', (_, style, sign) => {
  const START = `|${sign}Hint|${sign}More] 1`;
  const cases = places(prompt('Hint', style), prompt('More', style));

  test.each(cases)('a value typed beside a suggested one in %s is kept', async (__, content) => {
    const both = [typed('Bob'), mode('editing'), select(1, 1), typed('Val')];
    const shapes = await after(content, 'suggesting', ...both, reject);
    expect(shapes[0]).toBe(`|<-${sign}Hint><+Bob>|${sign}More] 1`);
    expect(shapes[3]).toContain('<+Bob>');
    for (const shape of shapes.slice(3)) expect(shape).toContain('Val');
  });

  test.each(cases)('two suggested values in %s are both rejected', async (__, content) => {
    for (const first of [typed('Bob'), (({ surface }) => surface.insertTab()) as Edit]) {
      const edits = [first, select(1, 1), typed('Val'), reject];
      const shapes = await after(content, 'suggesting', ...edits);
      expect(shapes[2]).toContain(`<-${sign}More><+Val>`);
      expect(shapes[3]).toBe(START);
    }
  });

  test.each(cases)('an accepted value in %s is kept', async (__, content) => {
    const edits = [typed('Bob'), accept, mode('editing'), select(1, 1), typed('Val')];
    const shapes = await after(content, 'suggesting', ...edits);
    expect(shapes[1]).toBe(`|Bob|${sign}More] 0`);
    expect(shapes.at(-1)).toContain('|Bob|');
  });
});

describe('a suggestion over one prompt', () => {
  const PROMPTS: [string, string, string][] = [
    ['a prompt without a style', control(inline(run('Hint')), FLAG), '<-Hint>'],
    [
      'a prompt that cannot be deleted',
      control(prompt('Hint'), `<w:lock w:val="sdtLocked"/>${FLAG}`),
      '<-~Hint>',
    ],
    ['a prompt in a block prompt', control(inline(hint()), FLAG), '<-[~Hint]>'],
  ];
  const EDITS: [string, Edit, string][] = [
    ['a picture', (o) => o.insertPicture(), '<+D>'],
    ['a tab', ({ surface }) => surface.insertTab(), '<+→>'],
    ['a line break', ({ surface }) => surface.insertLineBreak(), '<+/>'],
    ['Enter', ({ surface }) => surface.splitParagraph(), '|'],
  ];

  test.each(
    PROMPTS.flatMap(([name, content, struck]) =>
      EDITS.map(([edit, run, value]) => [edit, name, content, struck, run, value] as const)
    )
  )('%s strikes the whole of %s', async (_, __, content, struck, edit, value) => {
    const before = await saved(open(content, 1, 1));
    for (const at of [select(0, 1), select(0, 0, 4)]) {
      const shapes = await after(content, 'suggesting', at, edit, mode('editing'), typed('Q'));
      expect(shapes[1]).toStartWith(`|${struck}${value}]`);
      expect(shapes[3]).toStartWith(`|${struck}${value}Q]`);
      expect((await after(content, 'suggesting', at, edit, reject)).at(-1)).toBe(before);
    }
  });
});
