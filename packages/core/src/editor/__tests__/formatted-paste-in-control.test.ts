// Formatted content of one paragraph goes into a content control (`w:sdt`, ECMA-376 Part 1,
// §17.5.2.31) where plain text does: over its value, and over its prompt (§17.5.2.39).

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { closeAll, control, hint, inline, open, run } from './control-shape-harness.ts';

afterEach(closeAll);

const RICH = '<w:richText/>';
const value = (properties = RICH) => control(run('Ada'), properties);
const BOLD = ['Bob', '<p><strong>Bob</strong></p>'] as const;
const MIXED = ['Bob k', '<p><strong>Bob</strong> k</p>'] as const;
const LINK = ['Bob', '<p><a href="https://example.com/">Bob</a></p>'] as const;

// The shape of a block control starts at its first paragraph, without the control's own `[`.
describe('a formatted paste and the next letter', () => {
  const richHint = control(run('Hint'), '<w:showingPlcHdr/>');
  const block = `<w:sdt><w:sdtPr>${RICH}</w:sdtPr><w:sdtContent>${inline(run('Ada'))}</w:sdtContent></w:sdt>`;
  const blockHint = block.replace(RICH, '<w:showingPlcHdr/>');
  for (const [name, content, from, to, pasted, expected] of [
    ['over a value', inline(value() + run('z')), 0, 3, BOLD, '[BobQ]z'],
    ['over a value of two formats', inline(value() + run('z')), 0, 3, MIXED, '[Bob kQ]z'],
    ['with a link over a value', inline(value() + run('z')), 0, 3, LINK, '[(Bob)Q]z'],
    ['over text and a value', inline(run('ab') + value() + run('z')), 1, 5, BOLD, 'a[BobQ]z'],
    ['over a value beside a prompt', inline(value() + hint()), 0, 3, BOLD, '[BobQ][~Hint]'],
    ['over a whole prompt', inline(richHint + run('z')), 0, 4, LINK, '[(Bob)Q]z'],
    ['with the caret at a prompt', inline(richHint + run('z')), 0, 0, LINK, '[(Bob)Q]z'],
    ['over a temporary prompt', inline(hint('<w:temporary/>') + run('z')), 0, 4, BOLD, 'BobQz'],
    ['over a list value', inline(value('<w:dropDownList/>')), 0, 3, BOLD, 'BobQ[~Choose an item.]'],
    ['over a plain text value', inline(value('<w:text/>') + run('z')), 0, 3, LINK, '[BobQ]z'],
    ['over a block value', block, 0, 3, LINK, '|(Bob)Q]'],
    ['over a block prompt', blockHint, 0, 3, LINK, '|(Bob)Q]'],
  ] as const) {
    test(name, async () => {
      const { surface, type, saved } = open(content, from, to);
      expect(surface.pasteRich(...pasted)).toBe(true);
      type('Q');
      expect(await saved()).toBe(expected);
    });
  }
});

/** Each shape is the document after the paste, and after the next letter. */
describe('a formatted paste of blocks stays in the control around the paragraph', () => {
  const HINT = inline(run('Hint'));
  const prompt = (content: string, properties = '') =>
    control(content, `${properties}<w:showingPlcHdr/>`);
  const table = (row: string) =>
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${row}</w:tbl>`;
  const cell = `<w:tc><w:tcPr/>${HINT}</w:tc>`;
  const PASTES = [
    ['two paragraphs', ['Bob\nCy', '<p><strong>Bob</strong></p><p>Cy</p>'], '|Bob|CyQ]'],
    ['a list', ['Bob', '<ul><li>Bob</li></ul>'], '|Bob|Q]'],
    ['a table', ['a\tb', '<table><tr><td>a</td><td>b</td></tr></table>'], '||a|b|Q]'],
  ] as const;
  for (const [name, content, end] of [
    ['a placeholder', prompt(HINT), 4],
    ['a placeholder of two paragraphs', prompt(HINT + HINT), 4],
    ['a value', control(inline(run('Ada')), RICH), 3],
    ['a cell', table(`<w:tr>${prompt(cell)}</w:tr>`), 4],
    ['a row', table(prompt(`<w:tr>${cell}</w:tr>`)), 4],
  ] as const)
    for (const [paste, pasted, expected] of PASTES)
      test(`${paste} over ${name}`, async () => {
        for (const from of end === 3 ? [0] : [0, end]) {
          const { surface, type, saved } = open(content, from, end);
          const before = await saved();
          expect(surface.pasteRich(...pasted)).toBe(true);
          type('Q');
          expect(await saved()).toEndWith(expected);
          while (surface.state().canUndo) surface.undo();
          expect(await saved()).toBe(before);
        }
      });

  test('a plain text control, a list, and a temporary control', async () => {
    const after = async (content: string) => {
      const { surface, type, saved } = open(content, 0, 4);
      surface.pasteRich(...PASTES[0]![1]);
      type('Q');
      return saved();
    };
    expect(await after(prompt(HINT, '<w:text/>'))).toBe('|Bob|CyQ]');
    expect(await after(prompt(HINT, '<w:dropDownList/>'))).toBe('|Bob|CyQ]');
    expect(await after(prompt(HINT, '<w:temporary/>'))).toBe('Bob|CyQ');
  });
});

test('the paste keeps its bold text in a rich text control', async () => {
  const { editor, surface } = open(inline(value()), 0, 3);
  surface.pasteRich(...MIXED);
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  expect(xml).toMatch(/<w:sdtContent><w:r><w:rPr>.*?<w:b\/>.*?Bob<\/w:t><\/w:r><w:r>.*? k<\/w:t>/);
  expect(xml).not.toContain('showingPlcHdr');
});

test('one undo restores the value, and redo puts the paste back in the control', async () => {
  const { surface, saved } = open(inline(value() + run('z')), 0, 3);
  surface.pasteRich(...MIXED);
  surface.undo();
  expect(await saved()).toBe('[Ada]z');
  surface.redo();
  expect(await saved()).toBe('[Bob k]z');
});

test('content copied from the document goes into the control', async () => {
  const { surface, select, type, saved } = open(
    inline(run('Bob', '<w:b/>') + run('z') + value()),
    0,
    3
  );
  const copied = surface.copyFlavours();
  select(4, 7);
  expect(surface.pasteRich(copied.text, copied.html)).toBe(true);
  type('Q');
  expect(await saved()).toBe('Bobz[BobQ]');
});

test('a suggested paste stays after the struck value', async () => {
  const { surface, type, saved } = open(inline(value() + run('z')), 0, 3, 'suggesting');
  surface.pasteRich(...BOLD);
  type('Q');
  expect(await saved()).toBe('[<-Ada>]<+BobQ>z');
});

test('a formatted paste at the caret of a block placeholder replaces it', async () => {
  const block = `<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${inline(run('Hint'))}</w:sdtContent></w:sdt>`;
  const { surface, type, saved } = open(block, 0);
  expect(surface.pasteRich(...LINK)).toBe(true);
  type('Q');
  expect(await saved()).toBe('|(Bob)Q]');
});
