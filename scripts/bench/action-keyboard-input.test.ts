import { expect, test } from 'bun:test';
import {
  field,
  formDocument,
  para,
} from '../../packages/core/src/editor/__tests__/form-settings-fixture.ts';
import { mountTestSurface } from '../../packages/core/src/editor/__tests__/large-surface-cleanup.ts';
import {
  docx,
  paragraph,
} from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { mountPaginatedSurface } from '../../packages/core/src/editor/paginated-surface.ts';
import { paragraphFormattingEntry } from '../../packages/core/src/editor/surface-formatting-index.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { serializeOoxmlPart } from '../../packages/core/src/store/package/ooxml-serialize.ts';
import { checked } from './action-evidence.ts';
import { HISTORY_CASES, verifyHistoryRange } from './action-history-range.ts';
import {
  monitorPages,
  otherPageAdvisory,
  pageFixture,
  TEXT,
  type PageBudget,
} from './action-gesture-pages.ts';
import { handlerWitness } from './action-handler-witness.ts';

const DOWN = 'handler:paginated-surface.ts:onKeyDown';
const DISPATCH = 'handler:paginated-surface.ts:dispatchKeyDown';
const KEY = 'handler:surface-input.ts:createKeyDownHandler';
const INPUT = 'handler:paginated-surface.ts:onBeforeInput';
const TEXT_INPUT = 'handler:surface-input.ts:createBeforeInputHandler';
const CHORD = 'handler:surface-direction-chord.ts:createDirectionChordHandler';
const ARROWS = [DOWN, DISPATCH, KEY];
// Limit reads of the selected page and each other page separately.
// Viewing can check the selected paragraph's format once without changing it.
const directionLimits = {
  edit: { 2: [24, 14], 1: [23, 13] },
  view: { 2: [7, 3], 1: [1, 0] },
} as const;
type Witness = ReturnType<typeof handlerWitness>;

// Capture the access in the outer listener as well as the command it dispatches.
// Preserve the live cancelled state. The browser can read it after preventDefault().
function arrow(witness: Witness, key: 'ArrowLeft' | 'ArrowRight') {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    shiftKey: key === 'ArrowRight',
  });
  const status = { read: () => Reflect.get(KeyboardEvent.prototype, 'defaultPrevented', event) };
  witness.capture(status, 'read');
  Object.defineProperty(event, 'defaultPrevented', { get: () => status.read() });
  witness.capture(event, 'preventDefault');
  return event;
}

function replacement(witness: Witness) {
  const event = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: 'insertText',
    data: 'X',
  });
  const value = event.inputType;
  const type = { read: () => value };
  witness.capture(type, 'read');
  Object.defineProperty(event, 'inputType', { get: () => type.read() });
  return event;
}

// The chord calls nothing when a key goes down, but it reads which Shift key it is. Capture that
// read, because no other keyboard listener reads the location of a key.
function shift(type: 'keydown' | 'keyup', location: 1 | 2, press?: Witness) {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, key: 'Shift' });
  // The test DOM omits some KeyboardEventInit fields.
  for (const [name, value] of Object.entries({ ctrlKey: true, shiftKey: type === 'keydown' }))
    Object.defineProperty(event, name, { value, configurable: true });
  const side = { read: () => location };
  press?.capture(side, 'read');
  Object.defineProperty(event, 'location', { get: () => side.read() });
  return event;
}

function verify(pageCount: number, mode: 'edit' | 'view') {
  const size = pageCount * 8;
  // Each w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) has a w:r (CT_R, §17.3.2.25)
  // with w:t (CT_Text, §17.3.3.31). The last w:bidi (CT_OnOff, §17.3.1.6)
  // enables the direction chord. The selected paragraph starts left to right.
  const bytes = pageFixture(size, '<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>RTL</w:t></w:r></w:p>');
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: bytes, mode, fonts: [] });
  const witness = handlerWitness(mode + ' keyboard');
  // Both chord callbacks have the route of one factory. Keep their captures apart.
  const press = handlerWitness(mode + ' keyboard press');
  const advisory = otherPageAdvisory(mode + ' keyboard', pageCount);
  const surface = editor.surface!;
  const root = container.querySelector<HTMLElement>('.docx-pages')!;
  const body = () => surface.session.bodyText();
  const ids = surface.session.paragraphIds();
  const index = size - 4;
  const target = pageCount - 1;
  const at = (offset: number) => ({ paragraphId: ids[index]!, offset });
  const selection = (anchor: number, head = anchor) => ({ anchor: at(anchor), head: at(head) });
  const model = () => storyParagraphOrder(surface.session, { kind: 'body' });
  const published = {
    layout: () => surface.publishedLayout(),
    display: (layout: unknown) =>
      documentOrder(layout as ReturnType<typeof surface.publishedLayout>),
    model,
    modelKey: () => surface.session.part().root,
  };
  let maxIdReads = 0;
  function act(label: string, budget: PageBudget, handlers: string[], run: () => void) {
    const layout = published.layout();
    const watch = monitorPages(
      'keyboard-input',
      layout.pages,
      documentOrder(layout),
      model(),
      published
    );
    try {
      const maxOtherReads = (budget.perOtherPage ?? 0) * target;
      const { otherReads, ids: measured } = watch.measure(
        mode + ' keyboard ' + label,
        { targetPage: target, ...budget, maxOtherReads },
        run
      );
      if (handlers.includes(CHORD)) maxIdReads = Math.max(maxIdReads, measured.displayIds);
      advisory.add(label, otherReads, maxOtherReads);
    } finally {
      watch.close();
    }
    witness.expect(label, handlers);
  }
  const edit = mode === 'edit';
  const lines = Array<string>(size).fill(TEXT).concat('RTL');
  const original = lines.join('\n');
  try {
    editor.focus();
    surface.setSelection(selection(4));
    expect(surface.layout().pages).toHaveLength(pageCount);
    expect(body()).toBe(original);
    const revision = surface.session.revisionFor({ kind: 'body' });
    witness.capture(surface, 'navigate');
    witness.capture(surface, 'setParagraphProperties');

    const left = arrow(witness, 'ArrowLeft');
    act('Left', edit ? { targetReads: 19 } : {}, ARROWS, () => {
      root.dispatchEvent(left);
      expect(left.defaultPrevented).toBe(edit);
    });
    const start = edit ? 3 : 4;
    expect(surface.state().selection).toEqual(selection(start));

    const right = arrow(witness, 'ArrowRight');
    act('Shift+Right', { targetReads: edit ? 11 : 19 }, ARROWS, () => {
      root.dispatchEvent(right);
      expect(right.defaultPrevented).toBe(true);
    });
    expect(surface.state().selection).toEqual(selection(start, start + 1));
    expect(surface.session.revisionFor({ kind: 'body' })).toBe(revision);

    const input = replacement(witness);
    act(
      'replace',
      { targetReads: edit ? 24 : 6, perOtherPage: edit ? 13 : 2, displayIds: 1 },
      [INPUT, TEXT_INPUT],
      () => {
        root.dispatchEvent(input);
        surface.flushPendingInput();
        expect(input.defaultPrevented).toBe(true);
      }
    );
    if (edit) lines[index] = 'abcXefgh';
    const after = lines.join('\n');
    expect(body()).toBe(after);
    const finalSelection = edit ? selection(4) : selection(4, 5);
    expect(surface.state().selection).toEqual(finalSelection);

    for (const location of [2, 1] as const) {
      const rtl = location === 2;
      const [targetReads, perOtherPage] = directionLimits[mode][location];
      // Two searches through the endpoint and two single-ID slices.
      // An indexed lookup needs only the two slices.
      const budget = { targetReads, perOtherPage, displayIds: 2 * (index + 1) + 2 };
      const label = rtl ? 'Ctrl+Right Shift' : 'Ctrl+Left Shift';
      act(label, budget, [CHORD], () => {
        root.dispatchEvent(shift('keydown', location, press));
        root.dispatchEvent(shift('keyup', location));
        surface.flushPendingInput();
      });
      press.expect(label, [CHORD]);
      expect(editor.snapshot().formatting?.direction).toBe(edit && rtl ? 'rtl' : 'ltr');
      expect(surface.state().selection).toEqual(finalSelection);
      expect(body()).toBe(after);
    }
    if (edit) {
      for (const direction of ['rtl', 'ltr'] as const) {
        expect(editor.exec({ type: 'undo' }).ok).toBe(true);
        expect(editor.snapshot().formatting?.direction).toBe(direction);
        expect(body()).toBe(after);
      }
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(body()).toBe(original);
      for (const direction of ['ltr', 'rtl', 'ltr'] as const) {
        expect(editor.exec({ type: 'redo' }).ok).toBe(true);
        expect(editor.snapshot().formatting?.direction).toBe(direction);
        expect(body()).toBe(after);
      }
    } else expect(surface.session.revisionFor({ kind: 'body' })).toBe(revision);
    witness.done();
    press.done();
    advisory.report();
    if (maxIdReads > 2 && process.env.npm_lifecycle_event === 'check:reads')
      console.warn(
        '[advisory] ' +
          mode +
          ' keyboard · ' +
          pageCount +
          ' pages · Ctrl+Shift · ' +
          maxIdReads +
          ' paragraph ID reads · target 2 · bun test ./scripts/bench/action-keyboard-input.test.ts'
      );
  } finally {
    witness.restore();
    press.restore();
    editor.destroy();
    container.remove();
  }
  return { witness, press };
}

function record(suffix: string, { witness, press }: ReturnType<typeof verify>) {
  for (const [name, route, ...members] of [
    ['keydown', DOWN],
    ['dispatch', DISPATCH],
    ['arrow', KEY],
    ['beforeinput', INPUT],
    // The capture comes from the write on release. It proves neither keydown nor disarm.
    ['direction', CHORD, CHORD + '.keyup'],
  ] as const) {
    checked('keyboard-' + name + '-' + suffix, [route, ...members], witness.proof(route));
  }
  const pressed = [CHORD, CHORD + '.keydown'];
  checked('keyboard-direction-press-' + suffix, pressed, press.proof(CHORD));
}

for (const name of HISTORY_CASES)
  test('history range read limits: ' + name, async () => {
    await verifyHistoryRange(name);
    checked('history-range-' + name, ['command:undo', 'command:redo']);
  });
for (const count of [2, 8])
  test('keyboard input read limits on ' + count + ' pages', () =>
    record(String(count), verify(count, 'edit'))
  );
test('keyboard input read limits in viewing mode', () => record('view', verify(2, 'view')));

// Each w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) with w:pageBreakBefore (CT_OnOff, §17.3.1.23) starts
// a page. One page also has a w:tbl (CT_Tbl, §17.4.37) of three w:tr (CT_Row, §17.4.78) with two
// w:tc (CT_Tc, §17.4.65) each. Every row fits on that page.
function tablePages(pageCount: number, target: number) {
  const cell = (text: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph(text)}</w:tc>`;
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    [0, 1, 2].map((row) => `<w:tr>${cell(`r${row}c0`)}${cell(`r${row}c1`)}</w:tr>`).join('') +
    '</w:tbl>';
  const start = '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>page</w:t></w:r></w:p>';
  const pages = Array.from({ length: pageCount }, (_, i) => (i ? start : paragraph('page')));
  pages[target] += table + paragraph('below');
  return docx(pages.join(''));
}

// The engine lines that led to a read, from the innermost call. Paths start at the project.
function readerLines() {
  const limit = Error.stackTraceLimit;
  try {
    Error.stackTraceLimit = 32;
    const stack = new Error().stack?.replaceAll('\\', '/');
    const frames = stack?.match(/packages\/core\/src\/[\w./-]+\.ts:\d+/g);
    return frames?.slice(0, 3).join(' < ') ?? 'no line in packages/core/src';
  } finally {
    Error.stackTraceLimit = limit;
  }
}

for (const [pageCount, target] of [
  [4, 1],
  [12, 10],
] as const)
  test(`table Tab read limits on page ${target + 1} of ${pageCount}`, () => {
    const container = document.createElement('div');
    using fixture = mountTestSurface(container, (own) => {
      const mounted = mountPaginatedSurface(container, tablePages(pageCount, target), { scale: 1 });
      if (!mounted.ok) throw new Error(mounted.reason);
      own(mounted.surface);
      return { surface: mounted.surface };
    });
    const { surface } = fixture;
    const witness = handlerWitness('table Tab');
    const advisory = otherPageAdvisory('table Tab', pageCount);
    const root = container.querySelector<HTMLElement>('.docx-pages')!;
    const ids = surface.session.paragraphIds();
    const content = (cell: number, anchor = 0) => {
      const paragraphId = ids[target + 1 + cell]!;
      return { anchor: { paragraphId, offset: anchor }, head: { paragraphId, offset: 4 } };
    };
    // `scans` counts searches of every page. One more search stops at the table. `blocks` limits
    // the reads of page.fragments on each other page. Lower a limit when a search goes away.
    // The advisory keeps one result for each label, so a repeated key needs its own label.
    function press(
      key: string,
      cell: number,
      limits: [number, number, number],
      anchor = 0,
      label = `${key} to cell ${cell}`
    ) {
      const [scans, blocks, targetReads] = limits;
      const layout = surface.layout();
      const pages = [...layout.pages];
      const reads = pages.map(() => 0);
      const readers = pages.map(() => new Map<string, number>());
      const saved = pages.map((page) => Object.getOwnPropertyDescriptor(page, 'fragments')!);
      const watch = monitorPages('keyboard-input', layout.pages, [], []);
      const event = new KeyboardEvent('keydown', {
        key: key.replace('Shift+', ''),
        shiftKey: key.startsWith('Shift+'),
        bubbles: true,
        cancelable: true,
      });
      try {
        pages.forEach((page, i) => {
          const { fragments } = page;
          const get = () => {
            reads[i]!++;
            if (i !== target) {
              const lines = readerLines();
              readers[i]!.set(lines, (readers[i]!.get(lines) ?? 0) + 1);
            }
            return fragments;
          };
          Object.defineProperty(page, 'fragments', { configurable: true, enumerable: true, get });
        });
        const budget = {
          targetPage: target,
          targetReads,
          perOtherPage: scans + 1,
          maxOtherReads: scans * (pageCount - 1) + target,
        };
        const { hits, otherReads } = watch.measure(label, budget, () => {
          root.dispatchEvent(event);
          surface.flushPendingInput();
        });
        // If no handler acts on the key, it reads no page, and `hits` has no entry.
        expect(
          hits[target] ?? 0,
          `${label} must read the table page, page[${target}]. Check that a handler acts on this key`
        ).toBeGreaterThan(0);
        advisory.add(label, otherReads, budget.maxOtherReads);
      } finally {
        pages.forEach((page, i) => Object.defineProperty(page, 'fragments', saved[i]!));
        watch.close();
      }
      reads[target] = 0;
      const most = Math.max(...reads);
      const page = reads.indexOf(most);
      const lines = [...readers[page]!].map(([line, count]) => `\n  ${count} × ${line}`).join('');
      expect(
        most,
        `${label}: page[${page}].fragments = ${most} (limit ${blocks}, first page is 0). Reads by line:${lines}`
      ).toBeLessThanOrEqual(blocks);
      expect(event.defaultPrevented).toBe(true);
      expect(surface.layout()).toBe(layout);
      expect(surface.state().selection, `${label}: selection`).toEqual(content(cell, anchor));
      witness.expect(label, [DISPATCH, KEY]);
    }

    expect(surface.layout().pages).toHaveLength(pageCount);
    surface.focus();
    surface.setSelection(content(0, 4));
    // The first range on a layout builds the paragraph order. Its reads depend on the last order
    // that any editor built, so build it before the counts.
    documentOrder(surface.layout());
    // Tab selects the next cell, and Right moves the caret. Each call comes from the callback that
    // the listener dispatches to, so one frame names both handlers.
    witness.capture(surface, 'setSelection');
    witness.capture(surface, 'navigate');
    press('Tab', 1, [4, 4, 18]);
    press('Tab', 2, [3, 1, 17]);
    press('Tab', 3, [3, 1, 17]);
    press('Shift+Tab', 2, [1, 0, 15]);
    press('Tab', 3, [1, 0, 15], 0, 'Tab back to cell 3');
    press('ArrowRight', 3, [0, 0, 19], 4);
    // An edit publishes a new layout, so the next Tab cannot use the earlier answers.
    surface.type('x');
    surface.flushPendingInput();
    press('Tab', 4, [5, 2, 19], 0, 'Tab after edit to cell 4');
    witness.done();
    witness.restore();
    surface.type('Z');
    surface.flushPendingInput();
    const texts = Array<string>(pageCount).fill('page');
    texts.splice(target + 1, 0, 'r0c0', 'r0c1', 'r1c0', 'r1c1x', 'Z', 'r2c1', 'below');
    const xml = serializeOoxmlPart(surface.session.part());
    expect([...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)</g)].map((match) => match[1])).toEqual(texts);
    advisory.report();
    checked(`keyboard-table-tab-${pageCount}`, [KEY], witness.proof(KEY));
  });

// Each edit publishes a layout, so the toolbar finds the caret's w:pPr (CT_PPr, ECMA-376 Part 1
// §17.3.1.26) again after each key. A deleted paragraph mark (w:del, CT_TrackChange, §17.13.5.15)
// joins two paragraphs in the proposed view, and one fragment draws both.
const LINES = ['opening', 'joins', 'joined'] as const;
function formattingAfterEdit(
  pageCount: number,
  view: 'all-markup' | 'proposed',
  line: (typeof LINES)[number],
  subscriber: 'none' | 'toolbar' | 'scan'
) {
  const paragraph = (properties: string, value: string) =>
    `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${value}</w:t></w:r></w:p>`;
  const bytes = docx(
    Array.from(
      { length: pageCount },
      (_, page) =>
        paragraph((page ? '<w:pageBreakBefore/>' : '') + '<w:jc w:val="center"/>', 'Opening') +
        paragraph('<w:jc w:val="right"/><w:rPr><w:del w:id="1" w:author="A"/></w:rPr>', 'Joins') +
        paragraph('<w:jc w:val="center"/>', 'Joined')
    ).join('')
  );
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: bytes, fonts: [] });
  const surface = editor.surface!;
  let watch: ReturnType<typeof monitorPages> | undefined;
  try {
    surface.setRevisionDisplayMode(view);
    editor.focus();
    const target = pageCount - 1;
    const index = target * LINES.length + LINES.indexOf(line);
    const caret = { paragraphId: surface.session.paragraphIds()[index]!, offset: 0 };
    surface.setSelection({ anchor: caret, head: caret });
    expect(surface.layout().pages).toHaveLength(pageCount);
    let calls = 0;
    const read = () => {
      calls += 1;
      if (subscriber === 'scan')
        paragraphFormattingEntry({ ...surface.publishedLayout() }, caret.paragraphId);
      return editor.snapshot().formatting?.alignment;
    };
    if (subscriber !== 'none') editor.on('selectionChange', () => void read());
    const key = (data: string) => {
      const init = { bubbles: true, cancelable: true, inputType: 'insertText', data };
      container.querySelector('.docx-pages')!.dispatchEvent(new InputEvent('beforeinput', init));
      surface.flushPendingInput();
      return subscriber === 'none' ? undefined : read();
    };
    key('x');
    calls = 0;
    const layout = surface.layout();
    const model = () => storyParagraphOrder(surface.session, { kind: 'body' });
    watch = monitorPages('keyboard-input', layout.pages, documentOrder(layout), model(), {
      layout: () => surface.publishedLayout(),
      display: (next: unknown) => documentOrder(next as typeof layout),
      model,
      modelKey: () => surface.session.part().root,
    });
    // Count every read. The caller checks the formatting reads alone.
    const all = Number.MAX_SAFE_INTEGER;
    const { result, readsFrom } = watch.measure(
      `first key after an edit, ${line}`,
      {
        targetPage: target,
        targetReads: all,
        perOtherPage: all,
        maxOtherReads: all,
        displayIds: all,
        modelIds: all,
      },
      () => key('y')
    );
    expect(surface.layout()).not.toBe(layout);
    expect(surface.session.bodyText()).toContain('xy');
    // The selection event reads the toolbar, and so does the read after the key.
    if (subscriber !== 'none') expect(calls).toBeGreaterThan(1);
    return { alignment: result, ...readsFrom('editor/surface-formatting-index.ts') };
  } finally {
    watch?.close();
    editor.destroy();
    container.remove();
  }
}

for (const count of [2, 8])
  test(
    'formatting read limits on the first key after an edit on ' + count + ' pages',
    () => {
      for (const [view, line, alignment] of [
        ['all-markup', 'opening', 'center'],
        ['all-markup', 'joins', 'right'],
        ['all-markup', 'joined', 'center'],
        ['proposed', 'opening', 'center'],
        ['proposed', 'joins', 'center'],
        ['proposed', 'joined', 'center'],
      ] as const) {
        const label = [view, line];
        const idle = formattingAfterEdit(count, view, line, 'none');
        expect([...label, idle]).toEqual([
          ...label,
          { alignment: undefined, target: 0, other: 0, otherLines: [] },
        ]);
        const toolbar = formattingAfterEdit(count, view, line, 'toolbar');
        // A failure lists the lines that read the other pages.
        expect([...label, toolbar]).toEqual([
          ...label,
          { alignment, target: 1, other: 0, otherLines: [] },
        ]);
      }
      // A subscriber that starts at page 1 exceeds the zero limit.
      const scan = formattingAfterEdit(count, 'all-markup', 'opening', 'scan');
      expect(scan.other).toBeGreaterThanOrEqual(count - 1);
      expect(scan.otherLines.join('\n')).toContain('surface-formatting-index.ts');
    },
    30_000
  );

test('form status and keyboard help read limits', () => {
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({
    container,
    fonts: [],
    document: formDocument(
      para(field()) + para('<w:r><w:br w:type="page"/><w:t>Other page</w:t></w:r>')
    ),
  });
  const surface = editor.surface!;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const status = container.querySelector<HTMLElement>('.docx-text-form-status')!;
  const position = { paragraphId: surface.session.paragraphIds()[0]!, offset: 1 };
  const witness = handlerWitness('field guidance');
  const enter = 'handler:surface-form-guidance.ts:enter';
  const leave = 'handler:surface-form-guidance.ts:leave';
  try {
    surface.setSelection({ anchor: position, head: position });
    const layout = surface.publishedLayout();
    expect(layout.pages).toHaveLength(2);
    function measure<T>(name: string, run: () => T, targetReads = 0) {
      const watch = monitorPages(
        'keyboard-input',
        layout.pages,
        documentOrder(layout),
        storyParagraphOrder(surface.session, { kind: 'body' })
      );
      try {
        return watch.measure(name, { targetPage: 0, targetReads }, run).result;
      } finally {
        watch.close();
      }
    }
    const part = surface.session.part();
    const selection = surface.state().selection;
    const stable = () => {
      expect(surface.session.part() === part).toBe(true);
      expect(surface.publishedLayout() === layout).toBe(true);
      expect(surface.state().selection).toEqual(selection);
    };
    expect(status.dataset.fieldGuidance).toBeUndefined();
    witness.capture(status, 'setAttribute');
    // Focusing the caret checks its line and cell direction on this page.
    measure('form focusin', () => pages.focus(), 2);
    expect(status.textContent).toContain('Enter the volume.');
    expect(status.textContent).toContain('F1');
    expect(status.getAttribute('role')).toBe('status');
    stable();
    witness.expect('focusin', [enter]);
    checked('fieldStatusEnter', [enter], witness.proof(enter));
    witness.restore();
    const key = (name: string) =>
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    const help = key('F1');
    witness.capture(help, 'preventDefault');
    expect(measure('form F1', () => pages.dispatchEvent(help))).toBe(false);
    expect(status.textContent).toBe('Round to a whole unit.');
    expect(document.activeElement === pages).toBe(true);
    stable();
    witness.expect('F1', [DOWN]);
    expect(measure('form Escape', () => pages.dispatchEvent(key('Escape')))).toBe(false);
    expect(status.textContent).toContain('Enter the volume.');
    expect(document.activeElement === pages).toBe(true);
    stable();
    checked('fieldHelp', [DOWN], witness.proof(DOWN));
    witness.restore();
    witness.capture(status, 'removeAttribute');
    measure('form focusout', () => pages.blur());
    expect(status.textContent).toBe('');
    expect(status.hasAttribute('role')).toBe(false);
    stable();
    witness.expect('focusout', [leave]);
    checked('fieldStatusLeave', [leave], witness.proof(leave));
    witness.done();
  } finally {
    witness.restore();
    editor.destroy();
    container.remove();
  }
});
