// Text typed beside hidden text (`w:vanish`, CT_OnOff, ECMA-376 Part 1, §17.3.2.41).
//
// Hidden text paints nothing, so the user cannot see that the caret touches it. What they type
// stays visible, and the hidden text stays hidden. In a shape, `°` marks a hidden run and `*`
// marks a run that turns the property off.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { PaginatedSurface } from '../paginated-surface.ts';
import {
  closeAll,
  compose,
  control,
  hint,
  inline,
  inserted,
  open,
  run,
} from './control-shape-harness.ts';
import { formatDefaultsDocx } from './paginated-surface-fixtures.ts';

const hidden = (text: string) => run(text, '<w:vanish/>');
const A_HIDDEN = run('a') + hidden('d');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** A document whose character style `Quiet` hides its text. */
const quietDocx = (body: string) =>
  zipSync({
    ...unzipSync(formatDefaultsDocx(body)),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:style w:type="character" w:styleId="Quiet">` +
        '<w:name w:val="Quiet"/><w:rPr><w:vanish/></w:rPr></w:style></w:styles>'
    ),
  });

afterEach(closeAll);

const painted = (container: HTMLElement) =>
  container.querySelector('.docx-pages')!.textContent!.replace(/\u200b/g, '');

describe('at a caret', () => {
  test.each([
    ['after hidden text', A_HIDDEN, 2, 'a°dXY', 'a°d<+XY>'],
    ['in hidden text', run('a') + hidden('de'), 2, 'a°dXY°e', 'a°d<+XY>°e'],
    [
      'before hidden text that starts the paragraph',
      hidden('d') + run('a'),
      0,
      'XY°da',
      '<+XY>°da',
    ],
    ['after hidden text in a control', control(hidden('d')), 1, '[°dXY]', '[°d<+XY>]'],
  ] as const)('%s', async (_, content, at, edited, suggested) => {
    for (const [mode, shape] of [
      ['editing', edited],
      ['suggesting', suggested],
    ] as const) {
      const { container, surface, type, saved } = open(inline(content), at, at, mode);
      const before = await saved();
      type('XY');
      expect(await saved()).toBe(shape);
      expect(painted(container)).toContain('XY');
      while (surface.state().canUndo) surface.undo();
      expect(await saved()).toBe(before);
    }
  });

  test.each([
    ['a tab', (surface: PaginatedSurface) => surface.insertTab(), '→'],
    ['a line break', (surface: PaginatedSurface) => surface.insertLineBreak(), '/'],
    ['pasted text', (surface: PaginatedSurface) => surface.insertPlainText('XY'), 'XY'],
  ])('%s', async (_, insert, shown) => {
    for (const [mode, shape] of [
      ['editing', `a°d${shown}`],
      ['suggesting', `a°d<+${shown}>`],
    ] as const) {
      const { surface, saved } = open(inline(A_HIDDEN), 2, 2, mode);
      insert(surface);
      expect(await saved()).toBe(shape);
    }
  });

  test('pasted paragraphs', async () => {
    const { container, surface, saved } = open(inline(A_HIDDEN), 2, 2);
    surface.insertPlainText('X\nY');
    expect(await saved()).toBe('a°dX|Y');
    expect(painted(container)).toContain('Y');
  });

  test('text keeps the other formatting of the hidden run', async () => {
    const { editor, type } = open(inline(run('d', '<w:b/><w:vanish/>')), 1, 1);
    type('X');
    const xml = new TextDecoder().decode(
      unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!
    );
    expect(xml).toMatch(/<w:rPr><w:b\/><\/w:rPr><w:t[^>]*>X</);
  });

  test('a hidden character style is turned off for the text (§17.7.3)', async () => {
    const content = run('a') + run('d', '<w:rStyle w:val="Quiet"/>');
    for (const [mode, shape] of [
      ['editing', 'ad*XY'],
      ['suggesting', 'ad<+*XY>'],
    ] as const) {
      const { container, type, saved } = open(inline(content), 2, 2, mode, quietDocx);
      type('XY');
      expect(await saved()).toBe(shape);
      expect(painted(container)).toContain('XY');
    }
  });

  test('composed text', async () => {
    const { container, saved } = open(inline(A_HIDDEN + run('b')), 2, 2);
    compose(container, '字');
    await Promise.resolve();
    expect(await saved()).toBe('a°d字b');
  });
});

describe('over a selection that follows hidden text', () => {
  test.each([
    ['a suggestion', A_HIDDEN + inserted('ef', 'Bob'), 4, 'a°dXY', 'a°d<+<-ef>><+XY>'],
    [
      'a suggestion and a placeholder',
      A_HIDDEN + inserted('ef', 'Bob') + hint(),
      4,
      'a°dXY[~Hint]',
      'a°d<+<-ef>><+XY>[~Hint]',
    ],
    ['plain text', A_HIDDEN + run('ef'), 4, 'a°dXY', 'a°d<-ef><+XY>'],
  ] as const)('%s', async (_, content, to, edited, suggested) => {
    for (const [mode, shape] of [
      ['editing', edited],
      ['suggesting', suggested],
    ] as const) {
      const { surface, type, saved } = open(inline(content), 2, to, mode);
      const before = await saved();
      type('X');
      surface.deleteBackward();
      type('XY');
      expect(await saved()).toBe(shape);
      while (surface.state().canUndo) surface.undo();
      expect(await saved()).toBe(before);
    }
  });
});

// The first `°` or `Quiet` of a shape is in `w:sdtPr` (CT_SdtPr, §17.5.2.38), which names the
// formatting for the value of the control.
describe('in a control that hides its value', () => {
  const HIDES = '<w:rPr><w:vanish/></w:rPr>';
  const QUIET = '<w:rPr><w:rStyle w:val="Quiet"/></w:rPr>';
  const MODES = ['editing', 'suggesting'] as const;
  const insertions = [
    ['typed', (surface: PaginatedSurface) => [...'XY'].forEach((letter) => surface.type(letter))],
    ['pasted', (surface: PaginatedSurface) => surface.insertPlainText('XY')],
  ] as const;

  test.each(insertions)('text %s over a placeholder is visible', async (_, insert) => {
    for (const [content, edited, suggested] of [
      [inline(run('P') + hint(HIDES)), 'P[°XY]', 'P[°<-~Hint><+XY>]'],
      [inline(run('P') + hint(QUIET)), 'P[*XY]', 'P[<-~Hint><+*XY>]'],
    ] as const)
      for (const mode of MODES) {
        const { container, surface, saved } = open(content, 2, 2, mode, quietDocx);
        insert(surface);
        // Each suggested letter is a run of its own.
        const shape = (await saved()).replace('*X*Y', '*XY');
        expect(shape).toBe(mode === 'editing' ? edited : suggested);
        expect(painted(container)).toContain('XY');
      }
  });

  test.each(insertions)(
    'text %s in a control around the paragraph is visible',
    async (_, insert) => {
      const placeholder = run('Hint', '<w:rStyle w:val="PlaceholderText"/>');
      const block = control(inline(placeholder), `${HIDES}<w:showingPlcHdr/><w:text/>`);
      for (const mode of MODES) {
        const { container, surface } = open(block + inline(run('q')), 1, 1, mode);
        insert(surface);
        expect(painted(container)).toContain('XY');
      }
    }
  );

  test.each(insertions)('text %s over the value is visible', async (_, insert) => {
    for (const value of [run('Ada'), hidden('Ada')]) {
      const { container, surface } = open(inline(run('P') + control(value, HIDES)), 1, 4);
      insert(surface);
      expect(painted(container)).toContain('XY');
    }
  });
});
