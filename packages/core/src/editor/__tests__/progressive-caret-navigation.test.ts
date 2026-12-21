// Keyboard motion from a selection end that automation puts in a w:p (CT_P, ECMA-376 Part 1
// §17.3.1.22) past the opening prefix, or in the last w:p of the prefix, which can be cut short.
// Arrows, word and line motion, and Shift extension there must give the result of the same keys
// after the whole w:body (CT_Body, §17.2.2) is laid out. The edit after the motion must undo,
// redo, and survive save and reopen. A caret inside the prefix keeps the opening in slices.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { paragraphTextOf } from '../../store/store/paragraph-model-text.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import type { PaginatedSurfaceRuntimeOptions } from '../surface-runtime-options.ts';
import { completeProgressiveOpen, progressiveOpenPending } from '../surface-progressive-open.ts';
import { documentOrder } from '../../layout/document-order.ts';
import { docx } from './paginated-surface-fixtures.ts';

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
function release() {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
}
afterEach(release);

type Mode = 'edit' | 'suggest';
function mount(bytes: Uint8Array, mode: Mode = 'edit', progressiveOpen = true): PaginatedSurface {
  const container = document.createElement('div');
  document.body.append(container);
  const options: PaginatedSurfaceRuntimeOptions = {
    progressiveOpen,
    ...(mode === 'suggest' ? { editingMode: 'suggest', author: 'Reviewer' } : {}),
  };
  const result = mountPaginatedSurface(container, bytes, options);
  if (!result.ok) {
    container.remove();
    throw new Error(result.reason);
  }
  mounted.push({ surface: result.surface, container });
  return result.surface;
}

const COUNT = 300;
const TARGET = COUNT - 10;
const run = (text: string, rPr = '') => `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
function body(target = run('para target some words')): Uint8Array {
  const paragraphs = Array.from({ length: COUNT }, (_, i) => {
    if (i === TARGET) return `<w:p>${target}</w:p>`;
    const brk = i % 7 === 0 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '';
    return `<w:p>${brk}${run(`para ${i} some words`)}</w:p>`;
  });
  return docx(`${paragraphs.join('')}<w:sectPr/>`);
}

/** A tracked change records the time of the edit (`w:date`, ST_DateTime): runs differ. */
const undated = (xml: string) => xml.replace(/ w:date="[^"]*"/g, '');

type Command = Parameters<PaginatedSurface['navigate']>[0];
type Step =
  readonly ['move', Command, boolean?] | readonly ['type', string] | readonly ['bs' | 'del'];
/** A paragraph index, or the last w:p that the opening prefix holds. */
type Paragraph = number | 'held';
interface Place {
  readonly p: Paragraph;
  readonly offset: number | 'end';
}

function play(
  bytes: Uint8Array,
  anchor: Place,
  head: Place,
  steps: readonly Step[],
  settled: boolean,
  mode: Mode,
  /** The last w:p index that the opening prefix holds, from the run in slices. */
  prefixEnd?: number
) {
  const surface = mount(bytes, mode);
  const ids = surface.session.paragraphIds();
  const held = prefixEnd ?? ids.indexOf(documentOrder(surface.layout()).at(-1)!);
  if (settled) completeProgressiveOpen(surface);
  const resolve = ({ p, offset }: Place) => {
    const paragraphId = ids[p === 'held' ? held : p]!;
    const length = paragraphTextOf(surface.session.part(), paragraphId)?.length ?? 0;
    return { paragraphId, offset: offset === 'end' ? length : Math.min(offset, length) };
  };
  surface.setSelection({ anchor: resolve(anchor), head: resolve(head) });
  const before = serializeOoxmlPart(surface.session.part());
  for (const step of steps) {
    if (step[0] === 'move') surface.navigate(step[1], step[2]);
    else if (step[0] === 'type') surface.type(step[1]);
    else if (step[0] === 'bs') surface.deleteBackward();
    else surface.deleteForward();
  }
  const pending = progressiveOpenPending(surface);
  const xml = undated(serializeOoxmlPart(surface.session.part()));
  const selection = surface.state().selection;
  const text = surface.session.bodyText();
  for (let i = 0; i < steps.length; i += 1) surface.undo();
  expect(serializeOoxmlPart(surface.session.part())).toBe(before);
  for (let i = 0; i < steps.length; i += 1) surface.redo();
  const redone = undated(serializeOoxmlPart(surface.session.part()));
  const reopened = mount(surface.session.save(), 'edit', false);
  const saved = reopened.session.bodyText();
  release();
  return { xml, selection, redone, pending, text, saved, held, before: undated(before) };
}

interface Case {
  readonly name: string;
  readonly at: Place;
  readonly head?: Place;
  readonly steps: readonly Step[];
  readonly target?: string;
}

// The VM holds WeakRef targets until the end of the job. Let it release each
// destroyed editor and its layout before mounting the next comparison.
const nextJob = () => new Promise<void>((resolve) => setImmediate(resolve));

async function compare(cases: readonly Case[], mode: Mode = 'edit') {
  const outcomes = [];
  for (const c of cases) {
    const bytes = body(c.target);
    const fast = play(bytes, c.at, c.head ?? c.at, c.steps, false, mode);
    await nextJob();
    const slow = play(bytes, c.at, c.head ?? c.at, c.steps, true, mode, fast.held);
    await nextJob();
    expect(fast.xml, c.name).toBe(slow.xml);
    expect(fast.selection, c.name).toEqual(slow.selection);
    expect(fast.redone, c.name).toBe(fast.xml);
    expect(fast.saved, c.name).toBe(fast.text);
    expect(fast.xml, c.name).not.toBe(fast.before);
    outcomes.push(fast);
  }
  return outcomes;
}

const at = (offset: number | 'end'): Place => ({ p: TARGET, offset });
// Two text grapheme clusters: e + U+0301 COMBINING ACUTE ACCENT, and a ZWJ emoji sequence.
const GRAPHEMES = run('ae\u0301x\u{1F469}\u200D\u{1F4BB}y');

test('Left twice then Backspace in an unplaced paragraph deletes the character before the moved caret', () => {
  const surface = mount(body());
  const id = surface.session.paragraphIds()[TARGET]!;
  expect(new Set(documentOrder(surface.layout())).has(id)).toBe(false);
  const caret = { paragraphId: id, offset: 7 };
  surface.setSelection({ anchor: caret, head: caret });
  surface.navigate('left');
  surface.navigate('left');
  surface.deleteBackward();
  expect(paragraphTextOf(surface.session.part(), id)).toBe('paratarget some words');
});

for (const mode of ['edit', 'suggest'] as const) {
  test(`character motion from an unplaced caret matches the settled result (${mode})`, async () => {
    const outcomes = await compare(
      [
        { name: 'left x2, bs', at: at(7), steps: [['move', 'left'], ['move', 'left'], ['bs']] },
        { name: 'right, del', at: at(5), steps: [['move', 'right'], ['del']] },
        {
          name: 'left at start',
          at: at(0),
          steps: [
            ['move', 'left'],
            ['type', 'L'],
          ],
        },
        {
          name: 'right at end',
          at: at('end'),
          steps: [
            ['move', 'right'],
            ['type', 'R'],
          ],
        },
        {
          name: 'graphemes left',
          target: GRAPHEMES,
          at: at('end'),
          steps: [['move', 'left'], ['move', 'left'], ['bs']],
        },
        {
          name: 'graphemes right',
          target: GRAPHEMES,
          at: at(1),
          steps: [['move', 'right'], ['move', 'right'], ['move', 'right'], ['bs']],
        },
        {
          name: 'typed, then left',
          at: at(3),
          steps: [
            ['type', 'a'],
            ['type', 'b'],
            ['move', 'left'],
            ['type', 'c'],
          ],
        },
        {
          name: 'capitals',
          target: run('caps target', '<w:rPr><w:caps/></w:rPr>'),
          at: at(9),
          steps: [['move', 'left'], ['move', 'left'], ['bs']],
        },
      ],
      mode
    );
    for (const outcome of outcomes) {
      expect(outcome.pending).toBe(false);
      expect(/<w:(ins|del)\b/.test(outcome.xml)).toBe(mode === 'suggest');
    }
  }, 120_000);
}

test('word, line, and vertical motion from an unplaced caret matches the settled result', async () => {
  await compare([
    {
      name: 'wordLeft',
      at: at(9),
      steps: [
        ['move', 'wordLeft'],
        ['type', 'Z'],
      ],
    },
    {
      name: 'wordRight',
      at: at(1),
      steps: [
        ['move', 'wordRight'],
        ['type', 'W'],
      ],
    },
    { name: 'lineEnd, del', at: at(3), steps: [['move', 'lineEnd'], ['del']] },
    { name: 'paragraphStart, bs', at: at(3), steps: [['move', 'paragraphStart'], ['bs']] },
    { name: 'down, bs', at: at(3), steps: [['move', 'down'], ['bs']] },
    { name: 'up, bs', at: at(3), steps: [['move', 'up'], ['bs']] },
    {
      name: 'documentStart',
      at: at(3),
      steps: [
        ['move', 'documentStart'],
        ['type', 'D'],
      ],
    },
  ]);
}, 120_000);

test('Shift motion and collapse with an unplaced selection end match the settled result', async () => {
  await compare([
    {
      name: 'shift+right x3, type',
      at: at(3),
      steps: [
        ['move', 'right', true],
        ['move', 'right', true],
        ['move', 'right', true],
        ['type', 'Q'],
      ],
    },
    {
      name: 'shift+left x2, del',
      at: at(6),
      steps: [['move', 'left', true], ['move', 'left', true], ['del']],
    },
    {
      name: 'collapse left',
      at: { p: 3, offset: 1 },
      head: at(4),
      steps: [
        ['move', 'left'],
        ['type', 'C'],
      ],
    },
    {
      name: 'collapse right',
      at: { p: 3, offset: 1 },
      head: at(4),
      steps: [
        ['move', 'right'],
        ['type', 'C'],
      ],
    },
  ]);
}, 120_000);

test('motion from the last paragraph of the opening prefix matches the settled result', async () => {
  await compare([
    {
      name: 'held right at end',
      at: { p: 'held', offset: 'end' },
      steps: [
        ['move', 'right'],
        ['type', 'H'],
      ],
    },
    {
      name: 'held down',
      at: { p: 'held', offset: 2 },
      steps: [
        ['move', 'down'],
        ['type', 'H'],
      ],
    },
  ]);
}, 120_000);

test('motion from a caret inside the opening prefix keeps the opening in slices', async () => {
  const [outcome] = await compare([
    { name: 'prefix left, bs', at: { p: 2, offset: 5 }, steps: [['move', 'left'], ['bs']] },
  ]);
  expect(outcome!.pending).toBe(true);
}, 120_000);

test('Left or Right collapses a selection in one unplaced left-to-right paragraph without layout', async () => {
  const outcomes = await compare([
    {
      name: 'collapse left',
      at: at(9),
      head: at(3),
      steps: [
        ['move', 'left'],
        ['type', 'C'],
      ],
    },
    {
      name: 'collapse right',
      at: at(3),
      head: at(9),
      steps: [
        ['move', 'right'],
        ['type', 'C'],
      ],
    },
  ]);
  for (const outcome of outcomes) expect(outcome.pending).toBe(true);
}, 120_000);

test('Left or Right collapses a selection in one unplaced right-to-left paragraph as settled', async () => {
  // w:bidi (§17.3.1.6) on the w:p, and right-to-left letters in a w:p without it.
  const bidi = `<w:pPr><w:bidi/></w:pPr>${run('שלום עולם abc')}`;
  const letters = run('abc שלום עולם def');
  const outcomes = await compare(
    [bidi, letters].flatMap(
      (target) =>
        [
          {
            name: `left ${target}`,
            target,
            at: at(2),
            head: at(8),
            steps: [
              ['move', 'left'],
              ['type', 'C'],
            ],
          },
          {
            name: `right ${target}`,
            target,
            at: at(2),
            head: at(8),
            steps: [
              ['move', 'right'],
              ['type', 'C'],
            ],
          },
        ] satisfies Case[]
    )
  );
  for (const outcome of outcomes) expect(outcome.pending).toBe(false);
}, 120_000);
