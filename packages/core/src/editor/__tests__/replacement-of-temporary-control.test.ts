// A replacement that ends with a temporary control (`w:temporary`, ECMA-376 Part 1, §17.5.2.43).
//
// The control goes away with its content, so the edit then starts where the next control starts.
// The new content stays outside that control, and its placeholder (`w:showingPlcHdr`, §17.5.2.39)
// stays as it is.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { closeAll, control, hint, inline, open, run } from './control-shape-harness.ts';

afterEach(closeAll);

const rich = (content: string) => control(content, '<w:richText/>');
const temporary = control(run('mn'), '<w:temporary/>');
/** `[x[mn]]`: a control that holds a letter and then the temporary control. */
const held = rich(run('x') + temporary);
const H = hint();

const inserts = {
  text: (surface: PaginatedSurface) => surface.type('X'),
  tab: (surface: PaginatedSurface) => surface.insertTab(),
  enter: (surface: PaginatedSurface) => surface.splitParagraph(),
  lines: (surface: PaginatedSurface) => surface.insertPlainText('X\nY'),
} as const;
type Insert = keyof typeof inserts;

const HELD = '[x[mn]]';
const cases: readonly [Insert, string, string, number, number, string][] = [
  // The range is all of the temporary control, and a placeholder comes next.
  ['text', `${HELD}[~Hint]`, held + H, 1, 3, '[xXQ][~Hint]'],
  ['tab', `${HELD}[~Hint]`, held + H, 1, 3, '[x]→Q[~Hint]'],
  ['enter', `${HELD}[~Hint]`, held + H, 1, 3, '[x]|Q[~Hint]'],
  ['lines', `${HELD}[~Hint]`, held + H, 1, 3, '[x]X|YQ[~Hint]'],
  // The same before a control with a value.
  ['tab', `${HELD}[kl]`, held + control(run('kl')), 1, 3, '[x]→Q[kl]'],
  // The range starts inside the temporary control.
  ['tab', `${HELD}[~Hint]`, held + H, 2, 3, '[xm]→Q[~Hint]'],
  // A placeholder also comes before the range.
  [
    'tab',
    '[~Hint][[[mn]][~Hint]]z',
    H + rich(rich(temporary) + H) + run('z'),
    4,
    6,
    '[~Hint][[]→Q[~Hint]]z',
  ],
  [
    'enter',
    '[~Hint][[[mn]][~Hint]]z',
    H + rich(rich(temporary) + H) + run('z'),
    4,
    6,
    '[~Hint]|[[]Q[~Hint]]z',
  ],
  // The range ends with a control that it empties. That control takes the tab.
  ['tab', `[${HELD}[y[mn]]]`, rich(held + rich(run('y') + temporary)), 1, 6, '[[x][→Q]]'],
];

describe('a replacement that takes a temporary control', () => {
  test.each(cases)('%s in %s', async (insert, before, content, from, to, after) => {
    const { surface, type, saved } = open(inline(content), from, to);
    expect(await saved()).toBe(before);
    inserts[insert](surface);
    type('Q');
    expect(await saved()).toBe(after);
    while (surface.state().canUndo) surface.undo();
    expect(await saved()).toBe(before);
    while (surface.state().canRedo) surface.redo();
    expect(await saved()).toBe(after);
  });

  test('keeps the placeholder that starts the next paragraph', async () => {
    const { select, type, saved } = open(inline(held) + inline(H + run('z')), 0, 0);
    select(1, 0, 1);
    type('XQ');
    expect(await saved()).toBe('[xXQ][~Hint]z');
  });

  test('strikes the control in suggesting mode and keeps the next placeholder', async () => {
    const { surface, type, saved } = open(inline(held + H), 1, 3, 'suggesting');
    type('XQ');
    expect(await saved()).toContain('[~Hint]');
    while (surface.state().canUndo) surface.undo();
    expect(await saved()).toBe(`${HELD}[~Hint]`);
  });
});
