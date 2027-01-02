// A suggestion over the placeholder (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39) of a block, row
// or cell control (`CT_SdtBlock`, §17.5.2.29; `CT_SdtRow`, §17.5.2.30; `CT_SdtCell`, §17.5.2.32).
// The control then holds a value. The next letter stays beside this value, before the decision and
// after it, and a rejection gives the placeholder back.

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { closeAll, control, hint, inline, open, run } from './control-shape-harness.ts';

const FLAG = '<w:showingPlcHdr/>';
const HINT = inline(run('Hint', '<w:rStyle w:val="PlaceholderText"/>'));
const cell = (content: string) => `<w:tc><w:tcPr/>${content}</w:tc>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
const PLACES: readonly (readonly [string, string])[] = [
  ['a block', control(HINT, FLAG)],
  ['a cell', table(`<w:tr>${control(cell(HINT), FLAG)}</w:tr>`)],
  ['a row', table(control(`<w:tr>${cell(HINT)}</w:tr>`, FLAG))],
  ['a nested block', control(control(HINT, FLAG), FLAG)],
  ['two paragraphs', control(HINT + HINT, FLAG)],
];

type Opened = ReturnType<typeof open>;
const EDITS: readonly (readonly [string, (o: Opened) => unknown, value: string])[] = [
  ['text', (o) => o.type('Hey'), 'Hey'],
  ['pasted text', (o) => o.surface.insertPlainText('Hey'), 'Hey'],
  ['a tab', (o) => o.surface.insertTab(), '→'],
  ['a line break', (o) => o.surface.insertLineBreak(), '/'],
  ['a picture', (o) => o.insertPicture(), 'D'],
  ['formatted text', (o) => o.surface.pasteRich('Bob', '<p><b>Bob</b></p>'), 'Bob'],
  ['two paragraphs', (o) => o.surface.pasteRich('A\nB', '<p><b>A</b></p><p>B</p>'), 'A|B'],
  ['Enter', (o) => o.surface.splitParagraph(), '|'],
];
const CASES = PLACES.flatMap(([place, content]) =>
  EDITS.map(([name, run, value]) => [name, place, content, run, value] as const)
);

afterEach(closeAll);

/** The saved shape without marks of pending insertions and without struck text. */
const shown = (shape: string) => shape.replace(/<-[^>]*>/g, '').replace(/<\+([^>]*)>/g, '$1');

describe.each(CASES)('%s over the placeholder of %s', (_, place, content, edit, value) => {
  const rest = place === 'two paragraphs' ? '|~Hint' : '';
  const suggest = async (from: number, to: number) => {
    const opened = open(content, from, to, 'suggesting');
    const before = await opened.saved();
    await edit(opened);
    return { ...opened, before };
  };

  test.each([
    [1, 1],
    [0, 4],
  ])('stays when you type after it (%i to %i)', async (from, to) => {
    for (const mode of ['suggesting', 'editing'] as const) {
      const { editor, saved, type } = await suggest(from, to);
      editor.setEditingMode(mode);
      type('Q');
      expect(shown(await saved())).toEndWith(
        `|${value}Q${rest}${place === 'a nested block' ? ']]' : ']'}`
      );
    }
  });

  test('stays when you accept it and then type', async () => {
    const { editor, saved, type } = await suggest(1, 1);
    expect(editor.exec({ type: 'acceptAllRevisions' })).toMatchObject({ ok: true });
    editor.setEditingMode('editing');
    type('Q');
    // Two empty paragraphs beside a prompt are still a prompt.
    const empty = value === '|' && rest !== '';
    expect(await saved()).toContain(empty ? '|Q]' : `|${value}Q${rest}]`);
  });

  test('a rejection gives the placeholder back, and text then replaces it', async () => {
    const { editor, surface, saved, type, before } = await suggest(1, 1);
    expect(editor.exec({ type: 'rejectAllRevisions' })).toMatchObject({ ok: true });
    expect(await saved()).toBe(before);
    editor.setEditingMode('editing');
    type('Q');
    expect(await saved()).not.toContain('Hint');
    while (surface.state().canUndo) surface.undo();
    expect(await saved()).toBe(before);
  });
});

// A rejection knows the prompt by its text or its character style. Without them, or with a nested
// prompt, only the flag says that the text is a prompt, so the flag must be back after a rejection.
// Until then the control holds the suggestion, so direct text goes beside it.
describe.each([
  [
    'a row with a plain cell',
    table(control(`<w:tr>${cell(HINT)}${cell(inline(run('x')))}</w:tr>`, FLAG)),
    1,
  ],
  ['a block prompt without a style', control(inline(run('Hint')), FLAG), 1],
  [
    'a cell prompt with its own style',
    table(`<w:tr>${control(cell(inline(run('Hint', '<w:rStyle w:val="Tip"/>'))), FLAG)}</w:tr>`),
    1,
  ],
  ['a nested block prompt without a style', control(control(inline(run('Hint')), FLAG), FLAG), 1],
  ['a locked block', control(inline(run('Hint')), `${FLAG}<w:lock w:val="sdtLocked"/>`), 4],
  ['an inline prompt without a style', inline(control(run('Hint'), `${FLAG}<w:text/>`)), 1],
  ['a block prompt with a nested prompt', control(inline(hint()), FLAG), 0],
  ['an empty prompt with text beside it', control(inline('') + HINT, FLAG), 0],
])('%s', (_, content, at) => {
  const flags = async (editor: Opened['editor']) => {
    const files = unzipSync(new Uint8Array(await editor.save()));
    return strFromU8(files['word/document.xml']!).split('<w:showingPlcHdr').length - 1;
  };

  // The outer one of two nested controls does not need its flag: the inner one has the prompt.
  const nested = content.split(FLAG).length > 2;
  test.each(EDITS)('has its flag again when you reject %s', async (_, edit) => {
    const { editor, surface, saved, ...rest } = open(content, at, at, 'suggesting');
    const before = [await saved(), await flags(editor)];
    await edit({ editor, surface, saved, ...rest });
    expect(editor.exec({ type: 'rejectAllRevisions' })).toMatchObject({ ok: true });
    expect(await saved()).toBe(before[0]);
    if (nested) return expect(await flags(editor)).toBeGreaterThan(0);
    expect(await flags(editor)).toBe(before[1]);
    editor.setEditingMode('editing');
    rest.type('Q');
    expect(await saved()).not.toContain(before[0]!.slice(1, -1));
  });

  const filled = content.includes('Tip') || !content.includes('rStyle');
  const inText = content.includes('<w:p><w:sdt>')
    ? EDITS.slice(0, 2)
    : EDITS.filter(([name]) => at < 4 || name !== 'a picture');
  test.each(filled ? inText : [])('keeps %s when you type after it', async (_, edit, value) => {
    for (const action of ['', 'acceptAllRevisions', 'rejectAllRevisions'] as const) {
      const { editor, surface, saved, type, ...rest } = open(content, at, at, 'suggesting');
      await edit({ editor, surface, saved, type, ...rest });
      editor.setEditingMode('editing');
      type('Q');
      if (action) editor.exec({ type: action });
      const text = shown(await saved()).replace(/[[\]|]/g, '');
      expect(text).toBe(
        action === 'rejectAllRevisions' ? 'HintQ' : `${value}Q`.replaceAll('|', '')
      );
    }
  });

  test.each(EDITS.slice(1, 7))('keeps %s when you accept and then type', async (_, edit, value) => {
    const { editor, surface, saved, type, ...rest } = open(content, at, at, 'suggesting');
    await edit({ editor, surface, saved, type, ...rest });
    editor.exec({ type: 'acceptAllRevisions' });
    editor.setEditingMode('editing');
    type('Q');
    // Beside a nested prompt, the letter fills that prompt and the value stays.
    expect(await saved()).toMatch(/Q/);
    expect((await saved()).replace(/Q|\[|\]/g, '')).toContain(value);
  });
});

describe('a file with a pending value and the placeholder flag', () => {
  const pending = (
    text: string,
    struck = '<w:del w:id="8" w:author="Bo"><w:r><w:delText>Hint</w:delText></w:r></w:del>'
  ) => control(inline(`${struck}<w:ins w:id="9" w:author="Bo">${run(text)}</w:ins>`), FLAG);

  test('the accepted value stays when you type', async () => {
    const { editor, saved, type } = open(pending('Hey'), 3, 3);
    editor.exec({ type: 'acceptAllRevisions' });
    type('Q');
    expect(await saved()).toMatch(/\|.*Q.*\]$/);
    expect((await saved()).replace('Q', '')).toBe('|Hey]');
  });

  test('an accepted placeholder stays a placeholder', async () => {
    const { editor, saved, type } = open(pending('Hint', ''), 2, 2);
    editor.exec({ type: 'acceptAllRevisions' });
    type('Q');
    expect(await saved()).toBe('|Q]');
  });

  test.each([
    ['the deletion and then the insertion', ['del', 'ins']],
    ['the insertion and then the deletion', ['ins', 'del']],
  ])('the value stays when you accept %s', async (_, order) => {
    const { surface, saved, type } = open(pending('Hey'), 3, 3);
    for (const localName of order) {
      const revision = { id: localName === 'del' ? '8' : '9', author: 'Bo' };
      const accept = { op: 'acceptRevision', revision, localName } as const;
      expect(surface.session.applyTreeOps([accept])).toMatchObject({ committed: true });
    }
    type('Q');
    expect((await saved()).replace('Q', '')).toBe('|Hey]');
  });
});

describe('a row with two cells', () => {
  const row = (first: string, second: string) =>
    table(control(`<w:tr>${cell(first)}${cell(second)}</w:tr>`, FLAG));
  const caretIn = ({ surface }: Opened, index: number, offset: number) => {
    const paragraphId = surface.session.paragraphIds()[index]!;
    surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
  };

  // A picture inside the text of a table cell is refused.
  test.each(EDITS.slice(0, 7).filter(([name]) => name !== 'a picture'))(
    'keeps the value of a cell when you reject %s in the other',
    async (_, edit) => {
      const opened = open(row(HINT, HINT), 1, 1);
      const { editor, saved, type } = opened;
      type('Grace');
      editor.setEditingMode('suggesting');
      caretIn(opened, 1, 1);
      await edit(opened);
      expect(editor.exec({ type: 'rejectAllRevisions' })).toMatchObject({ ok: true });
      for (const mode of ['suggesting', 'editing'] as const) {
        editor.setEditingMode(mode);
        caretIn(opened, 0, 5);
        type('Q');
        expect(shown(await saved())).toContain('GraceQ');
      }
    }
  );

  test('has its flag again when you reject Enter and a letter', async () => {
    const { editor, surface, saved, type } = open(
      row(inline(run('Hint')), inline(run('x'))),
      1,
      1,
      'suggesting'
    );
    const before = await saved();
    surface.splitParagraph();
    type('H');
    editor.exec({ type: 'rejectAllRevisions' });
    expect(await saved()).toBe(before);
    editor.setEditingMode('editing');
    type('Q');
    expect(await saved()).not.toContain('int');
  });
});

describe('a control with two prompts', () => {
  const ROW = table(control(`<w:tr>${cell(HINT)}${cell(HINT)}</w:tr>`, FLAG));
  const BLOCK = control(HINT + HINT, FLAG);
  const caretIn = ({ surface }: Opened, index: number, offset: number) => {
    const paragraphId = surface.session.paragraphIds()[index]!;
    surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
  };

  test.each([
    ['a row', ROW],
    ['a block', BLOCK],
  ])('keeps text typed in one prompt of %s when you reject in the other', async (_, content) => {
    const opened = open(content, 1, 1, 'suggesting');
    const { editor, saved, type } = opened;
    type('Bob');
    editor.setEditingMode('editing');
    caretIn(opened, 1, 1);
    type('Val');
    editor.exec({ type: 'rejectAllRevisions' });
    type('Q');
    expect(await saved()).toContain('Val');
  });

  test('keeps an accepted value when you reject in the other prompt', async () => {
    const opened = open(ROW, 1, 1, 'suggesting');
    const { editor, surface, saved, type } = opened;
    caretIn(opened, 1, 1);
    type('Bob');
    editor.exec({ type: 'acceptAllRevisions' });
    caretIn(opened, 0, 1);
    surface.insertTab();
    editor.exec({ type: 'rejectAllRevisions' });
    editor.setEditingMode('editing');
    caretIn(opened, 1, 3);
    type('Q');
    expect(await saved()).toContain('BobQ');
  });
});

test.each([
  ['inline', inline(control(`HINT<w:r><w:br/></w:r>MORE`, FLAG))],
  ['block', control(inline(`HINT<w:r><w:br/></w:r>MORE`), FLAG)],
])('a prompt with a break in an %s control has its flag again', async (_, content) => {
  const styled = (text: string) => run(text, '<w:rStyle w:val="PlaceholderText"/>');
  const { editor, saved, type } = open(
    content.replace('HINT', styled('Hint')).replace('MORE', styled('More')),
    1,
    1,
    'suggesting'
  );
  const before = await saved();
  type('X');
  editor.exec({ type: 'rejectAllRevisions' });
  expect(await saved()).toBe(before);
  editor.setEditingMode('editing');
  type('Q');
  expect(await saved()).not.toMatch(/int|More/);
});

test('an accepted picture stays when you reject a change in the next paragraph', async () => {
  const { editor, select, surface, insertPicture, saved, type } = open(
    control(HINT + HINT, FLAG),
    1,
    1,
    'suggesting'
  );
  await insertPicture();
  editor.exec({ type: 'acceptAllRevisions' });
  select(0, 0, 1);
  surface.insertTab();
  editor.exec({ type: 'rejectAllRevisions' });
  editor.setEditingMode('editing');
  type('Q');
  expect(await saved()).toContain('D');
});
