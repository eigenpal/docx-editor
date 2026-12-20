// A collapsed caret that automation puts in a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) past the
// opening prefix. Typing, Backspace, Delete and word deletion there must give the result of the
// same edit after the whole w:body (CT_Body, §17.2.2) is laid out, with the same undo and redo.
// Plain text, also with w:caps (§17.3.2.5) or w:smallCaps (§17.3.2.33), and Suggesting keep the
// opening in slices. So do w:ins (§17.13.5.18) and w:del (§17.13.5.14) of plain runs in the All
// Markup view, which Suggesting writes at the first keystroke. Hidden text (w:vanish,
// §17.3.2.41), fields (w:fldSimple, §17.16.19), and tracked text in a view that hides or
// replaces it lay out the rest of the body first.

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
import { DEFAULT_REVISION_MARKUP } from '../../contracts/revision-markup.ts';

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

/** Destroy one surface now: a comparison mounts up to 90, each with its own laid-out body. */
function unmount(surface: PaginatedSurface): void {
  const index = mounted.findIndex((entry) => entry.surface === surface);
  if (index < 0) return;
  const { container } = mounted.splice(index, 1)[0]!;
  surface.destroy();
  container.remove();
}

type Mode = 'edit' | 'suggest';
type MountOptions = Parameters<typeof mountPaginatedSurface>[2];
function mount(bytes: Uint8Array, mode: Mode, view: MountOptions = {}): PaginatedSurface {
  const container = document.createElement('div');
  document.body.append(container);
  const options: PaginatedSurfaceRuntimeOptions = {
    progressiveOpen: true,
    ...(mode === 'suggest' ? { editingMode: 'suggest', author: 'Reviewer' } : {}),
    ...view,
  };
  const result = mountPaginatedSurface(container, bytes, options);
  if (!result.ok) {
    container.remove();
    throw new Error(result.reason);
  }
  mounted.push({ surface: result.surface, container });
  return result.surface;
}
const COUNT = 400;
const TARGET = COUNT - 10;
const run = (text: string, rPr = '') => `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
function body(target: string, cell = false): Uint8Array {
  const paragraphs = Array.from({ length: COUNT }, (_, i) => {
    if (i === TARGET) {
      const p = `<w:p>${target}</w:p>`;
      return cell
        ? '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
            '<w:tr><w:tc>' +
            p +
            '</w:tc></w:tr></w:tbl>'
        : p;
    }
    const brk = i % 7 === 0 ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '';
    return `<w:p>${brk}${run(`para ${i} some words`)}</w:p>`;
  });
  return docx(`${paragraphs.join('')}<w:sectPr/>`);
}

/** A tracked change records the time of the edit (`w:date`, ST_DateTime): runs differ. */
const undated = (xml: string) => xml.replace(/ w:date="[^"]*"/g, '');

type Edit = 'type' | 'backspace' | 'delete' | 'wordBackward' | 'wordForward';
interface Outcome {
  readonly kind: Edit;
  readonly xml: string;
  readonly selection: unknown;
  readonly redone: string;
  readonly pending: boolean;
  readonly outside: boolean;
}

function edit(
  bytes: Uint8Array,
  mode: Mode,
  kind: Edit,
  offset: number,
  settled: boolean,
  view?: MountOptions
) {
  const surface = mount(bytes, mode, view);
  try {
    return editIn(surface, kind, offset, settled);
  } finally {
    unmount(surface);
  }
}

function editIn(surface: PaginatedSurface, kind: Edit, offset: number, settled: boolean) {
  if (settled) completeProgressiveOpen(surface);
  const id = surface.session.paragraphIds()[TARGET]!;
  const outside = !new Set(documentOrder(surface.layout())).has(id);
  const length = paragraphTextOf(surface.session.part(), id)?.length ?? 0;
  const caret = { paragraphId: id, offset: Math.min(offset, length) };
  surface.setSelection({ anchor: caret, head: caret });
  const before = serializeOoxmlPart(surface.session.part());
  if (kind === 'type') surface.type('X');
  else if (kind === 'backspace') surface.deleteBackward();
  else if (kind === 'delete') surface.deleteForward();
  else if (kind === 'wordBackward') surface.deleteWordBackward();
  else surface.deleteWordForward();
  surface.flushPendingInput(); // `type()` buffers its text until the next read.
  const pending = progressiveOpenPending(surface);
  const xml = undated(serializeOoxmlPart(surface.session.part()));
  const selection = surface.state().selection;
  surface.undo();
  expect(serializeOoxmlPart(surface.session.part())).toBe(before);
  surface.redo();
  const redone = undated(serializeOoxmlPart(surface.session.part()));
  return { kind, xml, selection, redone, pending, outside } satisfies Outcome;
}

/**
 * End the job. A WeakRef keeps its target until the job that made or read it ends (ECMA-262
 * AddToKeptObjects): a synchronous comparison kept every destroyed surface and its layout.
 */
const nextJob = () => new Promise<void>((resolve) => setImmediate(resolve));

const EDITS: readonly Edit[] = ['type', 'backspace', 'delete', 'wordBackward', 'wordForward'];
async function compare(
  target: string,
  mode: Mode,
  offsets: readonly number[],
  view?: MountOptions
): Promise<Outcome[]> {
  const bytes = body(target);
  const outcomes: Outcome[] = [];
  for (const kind of EDITS) {
    for (const offset of offsets) {
      const label = `${mode} ${kind} at ${offset} in ${target}`;
      const fast = edit(bytes, mode, kind, offset, false, view);
      await nextJob();
      const slow = edit(bytes, mode, kind, offset, true, view);
      await nextJob();
      expect(fast.outside, label).toBe(true);
      expect(fast.xml, label).toBe(slow.xml);
      expect(fast.selection, label).toEqual(slow.selection);
      expect(fast.redone, label).toBe(slow.redone);
      expect(fast.redone, label).toBe(fast.xml);
      outcomes.push(fast);
    }
  }
  return outcomes;
}

// Interior offsets, past a surrogate pair, inside an emoji sequence, and after a combining mark.
const PLAIN = run('plain 😀 t\u0301e 👍🏽 target');
const INTERIOR = [1, 3, 7, 8, 11, 12, 16];

test('Backspace and Delete in an unplaced plain paragraph take one grapheme', () => {
  const surface = mount(body(run('plain target')), 'edit');
  const id = surface.session.paragraphIds()[TARGET]!;
  const at = { paragraphId: id, offset: 3 };
  surface.setSelection({ anchor: at, head: at });
  surface.deleteBackward();
  expect(paragraphTextOf(surface.session.part(), id)).toBe('plin target');
  surface.undo();
  surface.setSelection({ anchor: at, head: at });
  surface.deleteForward();
  expect(paragraphTextOf(surface.session.part(), id)).toBe('plan target');
  expect(progressiveOpenPending(surface)).toBe(true);
});

for (const mode of ['edit', 'suggest'] as const) {
  // The caret can follow a bookmark into a w:tc (CT_Tc, §17.4.65) before the
  // w:tr (CT_Row, §17.4.78) of the w:tbl (CT_Tbl, §17.4.37) appears.
  test(`caret edits in an unplaced plain cell keep the opening in slices (${mode})`, async () => {
    const target =
      '<w:bookmarkStart w:id="7" w:name="Cell"/>' +
      run('Cell target') +
      '<w:bookmarkEnd w:id="7"/>';
    const bytes = body(target, true);
    for (const kind of EDITS) {
      const fast = edit(bytes, mode, kind, 3, false);
      await nextJob();
      const slow = edit(bytes, mode, kind, 3, true);
      await nextJob();
      expect(fast).toEqual({ ...slow, pending: true, outside: true });
    }
  }, 30_000);

  test(`caret edits in unplaced plain text keep the opening in slices (${mode})`, async () => {
    for (const outcome of await compare(PLAIN, mode, INTERIOR)) expect(outcome.pending).toBe(true);
  }, 120_000);

  // The caret can follow w:br (CT_Br, ECMA-376 Part 1 §17.3.3.1) after a bookmark jump.
  test(`caret edits across unplaced breaks match complete layout (${mode})`, async () => {
    for (const kind of ['page', 'column', 'textWrapping']) {
      const target = '<w:r><w:br w:type="' + kind + '"/><w:t>Target</w:t></w:r>';
      for (const outcome of await compare(target, mode, [1, 3])) {
        if (outcome.kind === 'type') expect(outcome.pending).toBe(true);
      }
    }
  }, 120_000);

  test(`caret edits in unplaced capitals keep the opening in slices (${mode})`, async () => {
    const caps = run('caps 😀 target', '<w:rPr><w:caps/></w:rPr>');
    const small = run(' small', '<w:rPr><w:smallCaps/></w:rPr>');
    for (const outcome of await compare(caps + small, mode, [1, 4, 6, 7, 16])) {
      expect(outcome.pending).toBe(true);
    }
  }, 120_000);

  test(`caret edits at the edges of an unplaced paragraph match the settled result (${mode})`, async () => {
    await compare(PLAIN, mode, [0, 1_000]);
  }, 120_000);

  test(`caret edits in unplaced text that needs the layout match the settled result (${mode})`, async () => {
    const hidden = run('shown ') + run('hidden', '<w:rPr><w:vanish/></w:rPr>') + run(' tail');
    const field = run('page ') + `<w:fldSimple w:instr=" PAGE ">${run('1')}</w:fldSimple>`;
    for (const target of [hidden, field]) {
      for (const outcome of await compare(target, mode, [2, 6, 8]))
        expect(outcome.pending).toBe(false);
    }
  }, 120_000);

  test(`edits in or beside deleted text match complete layout (${mode})`, async () => {
    const struck =
      run('keep ') +
      '<w:del w:id="1" w:author="A" w:date="2024-01-01T00:00:00Z"><w:r><w:delText>gone</w:delText></w:r></w:del>' +
      run(' end');
    for (const outcome of await compare(struck, mode, [2, 6, 8])) {
      if (outcome.kind.startsWith('word')) expect(outcome.pending).toBe(false);
    }
  }, 120_000);

  test(`caret edits in unplaced tracked text keep the opening in slices (${mode})`, async () => {
    // A word deletion stops at each laid-out span of deleted text, which only the layout knows.
    for (const outcome of await compare(TRACKED, mode, [2, 5, 10, 12, 15, 16, 19])) {
      expect(outcome.pending).toBe(!outcome.kind.startsWith('word'));
    }
    await compare(TRACKED, mode, [0, 1_000]); // A join at a w:p edge reads both w:p.
  }, 120_000);

  // An insert inside w:del text moves past it, and only the layout reports where it ends.
  test(`caret edits inside unplaced deleted text lay out the body (${mode})`, async () => {
    await compare(TRACKED, mode, [6, 8, 9]);
  }, 120_000);

  test(`undo in an unplaced paragraph keeps the caret there for the next keystroke (${mode})`, () => {
    const outcomes = [false, true].map((settled) => {
      const surface = mount(body(TRACKED), mode);
      if (settled) completeProgressiveOpen(surface);
      const id = surface.session.paragraphIds()[TARGET]!;
      const caret = { paragraphId: id, offset: 12 };
      surface.setSelection({ anchor: caret, head: caret });
      const heads: unknown[] = [];
      for (const step of ['a', 'b', 'undo', 'c', 'backspace', 'undo', 'redo', 'd']) {
        if (step === 'undo') surface.undo();
        else if (step === 'redo') surface.redo();
        else if (step === 'backspace') surface.deleteBackward();
        else surface.type(step);
        surface.flushPendingInput();
        heads.push(surface.state().selection.head);
      }
      const part = surface.session.part();
      const outcome = {
        heads,
        xml: undated(serializeOoxmlPart(part)),
        first: paragraphTextOf(part, surface.session.paragraphIds()[0]!),
        pending: progressiveOpenPending(surface),
      };
      unmount(surface);
      return outcome;
    });
    const [fast, slow] = outcomes;
    expect(fast!.heads).toEqual(slow!.heads);
    expect(fast!.xml).toBe(slow!.xml);
    expect(fast!.first).toBe('para 0 some words');
    expect(fast!.pending).toBe(true);
  }, 120_000);

  test(`caret edits in tracked text that the view hides or replaces lay out the body (${mode})`, async () => {
    for (const view of HIDING_VIEWS) {
      for (const outcome of await compare(TRACKED, mode, [12], view)) {
        expect(outcome.pending).toBe(false);
      }
    }
  }, 120_000);
}

// w:ins (CT_RunTrackChange, §17.13.5.18) of w:t and w:del (§17.13.5.14) of w:delText (§17.3.3.7),
// with a surrogate pair and a combining mark inside the tracked text. Model offsets: "keep " is
// 0-5, the deletion 5-10, " mid " 10-15, the insertion 15-19 and " end" 19-23.
const tracked = (kind: 'ins' | 'del', id: number, text: string) =>
  `<w:${kind} w:id="${id}" w:author="A" w:date="2024-01-01T00:00:00Z"><w:r><w:${
    kind === 'ins' ? 't' : 'delText'
  } xml:space="preserve">${text}</w:${kind === 'ins' ? 't' : 'delText'}></w:r></w:${kind}>`;
const TRACKED =
  run('keep ') + tracked('del', 1, 'g😀ne') + run(' mid ') + tracked('ins', 2, 'néw') + run(' end');
const deletionMark = (mark: 'hidden' | 'caret') => ({
  ...DEFAULT_REVISION_MARKUP.deletions,
  mark,
});
const HIDING_VIEWS: readonly MountOptions[] = [
  { revisionDisplayMode: 'proposed' },
  { revisionDisplayMode: 'original' },
  { revisionMarkup: { ...DEFAULT_REVISION_MARKUP, deletions: deletionMark('hidden') } },
  { revisionMarkup: { ...DEFAULT_REVISION_MARKUP, deletions: deletionMark('caret') } },
  { hiddenRevisionAuthors: ['A'] },
];

// Repeated Suggesting keystrokes: the first one writes w:ins or w:del, and each later one reads
// that tracked text. Each sequence must give the settled result, step for step undo and redo,
// and leave the layout at the opening prefix.
type Step = 'type' | 'emoji' | 'backspace' | 'delete' | 'wordBackward' | 'wordForward' | 'undo';
// Offsets are grapheme boundaries in both targets: PLAIN is "plain 😀 t́e 👍🏽 target".
interface Sequence {
  readonly offsets: { readonly plain: number; readonly tracked: number };
  readonly steps: readonly Step[];
}
const SEQUENCES: readonly Sequence[] = [
  { offsets: { plain: 8, tracked: 10 }, steps: ['type', 'type', 'type', 'type', 'type'] },
  {
    offsets: { plain: 17, tracked: 1_000 },
    steps: ['backspace', 'backspace', 'backspace', 'backspace', 'type', 'backspace', 'backspace'],
  },
  { offsets: { plain: 3, tracked: 10 }, steps: ['delete', 'delete', 'delete', 'delete', 'delete'] },
  {
    offsets: { plain: 12, tracked: 15 },
    steps: ['type', 'emoji', 'backspace', 'backspace', 'backspace', 'delete', 'type'],
  },
  {
    offsets: { plain: 12, tracked: 13 },
    steps: ['backspace', 'wordBackward', 'type', 'wordForward', 'delete'],
  },
  {
    offsets: { plain: 8, tracked: 5 },
    steps: ['type', 'type', 'undo', 'backspace', 'emoji', 'delete', 'undo', 'type'],
  },
];

function sequence(target: string, offset: number, steps: readonly Step[], settled: boolean) {
  const surface = mount(body(target), 'suggest');
  if (settled) completeProgressiveOpen(surface);
  const id = surface.session.paragraphIds()[TARGET]!;
  const length = paragraphTextOf(surface.session.part(), id)?.length ?? 0;
  const caret = { paragraphId: id, offset: Math.min(offset, length) };
  surface.setSelection({ anchor: caret, head: caret });
  const pages = surface.layout().pages.length;
  const history = [serializeOoxmlPart(surface.session.part())];
  const results: { xml: string; selection: unknown }[] = [];
  for (const step of steps) {
    if (step === 'type') surface.type('x');
    else if (step === 'emoji') surface.type('👍🏽');
    else if (step === 'backspace') surface.deleteBackward();
    else if (step === 'delete') surface.deleteForward();
    else if (step === 'wordBackward') surface.deleteWordBackward();
    else if (step === 'wordForward') surface.deleteWordForward();
    else surface.undo();
    surface.flushPendingInput();
    const xml = serializeOoxmlPart(surface.session.part());
    if (history.at(-1) !== xml) history.push(xml);
    results.push({ xml: undated(xml), selection: surface.state().selection });
  }
  const pending = progressiveOpenPending(surface);
  const grown = surface.layout().pages.length - pages;
  for (let i = 0; i < steps.length + 2; i += 1) surface.undo();
  const undone = serializeOoxmlPart(surface.session.part());
  for (let i = 0; i < steps.length + 2; i += 1) surface.redo();
  const redone = undated(serializeOoxmlPart(surface.session.part()));
  unmount(surface);
  return { results, pending, grown, undone, first: history[0], redone };
}

for (const [name, target] of [
  ['plain', PLAIN],
  ['tracked', TRACKED],
] as const) {
  test(`repeated Suggesting caret edits in unplaced ${name} text match the settled result`, async () => {
    for (const { offsets, steps } of SEQUENCES) {
      const offset = offsets[name];
      const label = `${steps.join(' ')} at ${offset} in ${target}`;
      const fast = sequence(target, offset, steps, false);
      await nextJob();
      const slow = sequence(target, offset, steps, true);
      await nextJob();
      for (const [index, step] of fast.results.entries()) {
        expect(step.xml, `${label}, step ${index}`).toBe(slow.results[index]!.xml);
        expect(step.selection, `${label}, step ${index}`).toEqual(slow.results[index]!.selection);
      }
      expect(fast.results.at(-1)!.xml, label).not.toBe(undated(fast.first!));
      expect(fast.undone, label).toBe(fast.first);
      expect(fast.redone, label).toBe(slow.redone);
      // The work budget: no keystroke laid out the body past the opening prefix. A word
      // deletion in a w:p with deleted text is the exception: it reads the laid-out spans.
      const words = steps.some((step) => step.startsWith('word'));
      expect(fast.pending, label).toBe(!words);
      if (!words) expect(fast.grown, label).toBeLessThanOrEqual(0);
    }
  }, 120_000);
}
