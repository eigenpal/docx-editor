import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fragmentFromHtml } from '../../packages/core/src/editor/clipboard-fragment-codec.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { missingResults, runCases } from './action-coverage.ts';
import cases from './action-cases.json';
import { editorFrames } from './action-evidence.ts';
import {
  CLIPBOARD,
  clipboardCommands,
  clipboardEvent,
  clipboardLimits,
  closeUnfinished,
  expectFlavours,
  expectNoteFlavours,
  expectViewingRefusal,
  expectWrites,
  lineText,
  mountClipboard,
  noteFixture,
  recordClipboard,
  transferFlavours,
} from './action-clipboard-pages.ts';
import { TEXT, type PageBudget } from './action-gesture-pages.ts';
import { handlerAttribution } from './action-handler-frames.ts';
import { editorSource, handlerWitness } from './action-handler-witness.ts';
import handlers from './action-handlers.json';

// Negative controls for the clipboard checks. Each one injects a fault into a
// real editor run on the generated fixture and expects the check to fail.

const COPY = CLIPBOARD + '.onCopy';
const CUT = CLIPBOARD + '.onCut';

// A control that times out still fails. This only stops its editor and its clipboard recorder.
afterEach(closeUnfinished);

/**
 * Send a real copy or cut of "abcd" and check its result. Return the frames of its handler.
 * A refused event writes nothing, changes nothing, and returns no frames.
 */
function sendEvent(
  type: 'copy' | 'cut',
  { surface, root, at }: Pick<ReturnType<typeof mountClipboard>, 'surface' | 'root' | 'at'>
) {
  const witness = handlerWitness();
  const lines = surface.session.bodyText().split('\n');
  const event = clipboardEvent(type);
  surface.setSelection({ anchor: at(4, 0), head: at(4, 4) });
  witness.capture(event, 'preventDefault');
  root.dispatchEvent(event);
  surface.flushPendingInput();
  witness.expect(type + ' event', [CLIPBOARD]);
  const written = event.clipboardData!.types.length > 0;
  if (written) expectFlavours(type + ' event', transferFlavours(event), 'abcd');
  // The paragraph is the fifth of the eight on the last page.
  if (written && type === 'cut') lines[lines.length - 4] = 'efgh';
  expect(surface.session.bodyText(), type + ' event: document text').toBe(lines.join('\n'));
  return written ? witness.proof(CLIPBOARD) : undefined;
}

test('a copy fails on extra page reads and order scans inside the handler', () => {
  const { surface, root, size, at, measure, close } = mountClipboard(2, 'edit');
  const limits = clipboardLimits(size);
  // The handler writes the transfer from its own code. The injected reads run there.
  let inject = () => {};
  const copy = (label: string) =>
    measure(
      label,
      limits.copy,
      () => {
        const event = clipboardEvent('copy');
        const setData = event.clipboardData!.setData;
        // The handler writes the plain text first, then the HTML.
        event.clipboardData!.setData = function (this: DataTransfer, ...args) {
          if (args[0] === 'text/plain') inject();
          return setData.apply(this, args);
        };
        root.dispatchEvent(event);
        return event.clipboardData!.getData('text/plain');
      },
      'clipboard-witness'
    );
  try {
    surface.setSelection({ anchor: at(2, 2), head: at(2, 6) });
    expect(copy('control').result).toBe('cdef');
    const layout = surface.publishedLayout();
    const pages = layout.pages;
    // Unrelated: the page before the target, read twice more.
    inject = () => void [pages[0], pages[0]];
    const other = /page\[0\] = 2 \(limit 0\)\. Reads by line:/;
    expect(() => copy('other page')).toThrow(other);
    // The report names the engine line that read and the handler that called it.
    expect(() => copy('other page')).toThrow(
      /\n {2}2 × packages\/core\/src\/editor\/surface-input\.ts:\d+ via packages\/core\/src\/editor\/surface-input\.ts:\d+\n/
    );
    expect(() => copy('other page')).toThrow(/otherReads = 2 \(limit 0\)/);
    expect(() => copy('other page')).toThrow(
      'bun test ./scripts/bench/action-clipboard-witness.test.ts'
    );
    // Duplicate: the target page.
    inject = () => void pages[1];
    expect(() => copy('target page')).toThrow(/page\[1\] = 1 \(limit 0\)/);
    // Order scan: two more full scans of the layout paragraph order.
    const order = documentOrder(layout);
    inject = () => void [Array.from(order), Array.from(order)];
    expect(() => copy('order')).toThrow(/displayIds = \d+ \(limit 3\)/);
    inject = () => {};
    expect(copy('after').result).toBe('cdef');
  } finally {
    close();
  }
});

test('each paste route on eight pages fails on extra reads under its own limit', () => {
  const { editor, surface, root, size, at, measure, close } = mountClipboard(8, 'edit');
  const limits = clipboardLimits(size);
  let inject = () => {};
  const paste = (label: string, budget: PageBudget) =>
    measure(
      label,
      budget,
      () => {
        const event = clipboardEvent('paste', 'XY');
        const getData = event.clipboardData!.getData;
        let once = true;
        event.clipboardData!.getData = function (this: DataTransfer, format: string) {
          if (once) inject();
          once = false;
          return getData.call(this, format);
        };
        root.dispatchEvent(event);
        surface.flushPendingInput();
      },
      'clipboard-witness'
    );
  // Each paste publishes a new layout. Read the one that the step starts from.
  const pages = () => surface.publishedLayout().pages;
  const place = () => surface.setSelection({ anchor: at(3, 0), head: at(3, 0) });
  try {
    editor.focus();
    place();
    paste('placed control', limits.pasteAtPlacedCaret);
    paste('after edit control', limits.pasteAfterEdit);
    expect(surface.session.bodyText()).toContain('XYXY' + TEXT);
    // A paste after an edit: two more reads of each other page. Each page and
    // the total fail.
    inject = () => {
      const read = pages();
      for (let i = 0; i < 7; i++) void [read[i], read[i]];
    };
    expect(() => paste('after edit spread', limits.pasteAfterEdit)).toThrow(
      /page\[0\] = 7 \(limit 5\)\. Reads by line:/
    );
    // The report names the engine line that read the transfer and the handler.
    expect(() => paste('after edit spread', limits.pasteAfterEdit)).toThrow(
      /otherReads = 49 \(limit 35\)\. Reads outside the target by line:\n {2}14 × packages\/core\/src\/editor\/clipboard-plain-text\.ts:\d+ via packages\/core\/src\/editor\/surface-input\.ts:\d+\n/
    );
    // A paste at a placed caret: one more read of the target page.
    inject = () => void pages()[7];
    place();
    expect(() => paste('placed target', limits.pasteAtPlacedCaret)).toThrow(
      /page\[7\] = 17 \(limit 16\)/
    );
  } finally {
    close();
  }
});

test('a copy requires both formats and the expected HTML paragraphs', () => {
  const { surface, root, at, close } = mountClipboard(2, 'edit');
  const copy = (drop: string | null) => {
    const event = clipboardEvent('copy');
    const setData = event.clipboardData!.setData;
    event.clipboardData!.setData = function (this: DataTransfer, format: string, data: string) {
      if (format !== drop) setData.call(this, format, data);
    };
    root.dispatchEvent(event);
    return transferFlavours(event);
  };
  try {
    surface.setSelection({ anchor: at(2, 2), head: at(2, 6) });
    const original = copy(null);
    expectFlavours('control', original, 'cdef');
    // Keep the text and the fragment, but remove the paragraph boundary.
    const html = original.html!.replace('<p ', '<div ').replace('</p>', '</div>');
    expect(() => expectFlavours('no paragraph', { ...original, html }, 'cdef')).toThrow(
      'no paragraph: HTML paragraphs'
    );
    const edited = original.html!.replace('>cdef<', '>cdeg<');
    expect(() => expectFlavours('wrong text', { ...original, html: edited }, 'cdef')).toThrow(
      'wrong text: HTML paragraphs'
    );
    expect(() => expectFlavours('no html', copy('text/html'), 'cdef')).toThrow(
      'no html: text/html is missing'
    );
    expect(() => expectFlavours('no text', copy('text/plain'), 'cdef')).toThrow(
      'no text: text/plain'
    );
  } finally {
    close();
  }
});

test('a refused paste in viewing mode fails when it publishes no reason', () => {
  const { surface, root, at, close } = mountClipboard(2, 'view');
  const body = surface.session.bodyText();
  try {
    surface.setSelection({ anchor: at(3, 0), head: at(3, 0) });
    // Missing: the handler returns before the surface can refuse. The text
    // and the revision stay the same, so only the reason shows the fault.
    const pasteRich = surface.pasteRich;
    surface.pasteRich = () => false;
    try {
      root.dispatchEvent(clipboardEvent('paste', 'XY'));
    } finally {
      surface.pasteRich = pasteRich;
    }
    expect(surface.session.bodyText()).toBe(body);
    expect(() => expectViewingRefusal('silent', surface.state().lastRejection)).toThrow(
      'silent: refusal reason'
    );
    root.dispatchEvent(clipboardEvent('paste', 'XY'));
    expect(surface.session.bodyText()).toBe(body);
    expectViewingRefusal('refused', surface.state().lastRejection);
  } finally {
    close();
  }
});

test('a check fails when the event bypasses the clipboard handler', () => {
  const { surface, root, at, close } = mountClipboard(2, 'edit');
  const witness = handlerWitness('bypass');
  try {
    witness.capture(surface, 'drawingSelectionIntent');
    surface.setSelection({ anchor: at(3, 0), head: at(3, 0) });
    // Missing: the paste goes straight to the surface. The model changes,
    // but no step witnessed the handler.
    witness.capture(surface, 'pasteRich');
    surface.pasteRich('XY', null);
    expect(surface.session.bodyText()).toContain('XY' + TEXT);
    expect(() => witness.expect('direct paste', [CLIPBOARD])).toThrow(/bypass direct paste/);
    // Missing: a listener stops the copy before the pages receive it.
    surface.setSelection({ anchor: at(2, 2), head: at(2, 6) });
    const stop = (event: Event) => event.stopPropagation();
    root.parentElement!.addEventListener('copy', stop, { capture: true });
    const event = clipboardEvent('copy');
    witness.capture(event, 'preventDefault');
    root.dispatchEvent(event);
    root.parentElement!.removeEventListener('copy', stop, { capture: true });
    expect(event.clipboardData!.types).toEqual([]);
    expect(() => witness.expect('stopped copy', [CLIPBOARD])).toThrow(/bypass stopped copy/);
    // The same copy through the handler passes.
    const real = clipboardEvent('copy');
    witness.capture(real, 'preventDefault');
    root.dispatchEvent(real);
    expect(real.clipboardData!.getData('text/plain')).toBe('cdef');
    witness.expect('copy', [CLIPBOARD]);
    witness.done();
  } finally {
    witness.restore();
    close();
  }
});

test('the coverage runner credits the clipboard handler only from its own frames', () => {
  const { surface, root, at, close } = mountClipboard(2, 'edit');
  const witness = handlerWitness();
  const dir = mkdtempSync(join(tmpdir(), 'clipboard-run-'));
  try {
    surface.setSelection({ anchor: at(2, 2), head: at(2, 6) });
    const event = clipboardEvent('copy');
    witness.capture(event, 'preventDefault');
    root.dispatchEvent(event);
    witness.expect('copy', [CLIPBOARD]);
    const real = witness.proof(CLIPBOARD);
    // A capture from a direct surface call has no clipboard handler frame.
    let direct: readonly string[] = [];
    const paste = surface.pasteRich;
    surface.pasteRich = function (...args) {
      direct = editorFrames();
      return paste.apply(this, args);
    };
    try {
      surface.setSelection({ anchor: at(3, 0), head: at(3, 0) });
      surface.pasteRich('XY', null);
    } finally {
      surface.pasteRich = paste;
    }
    const { results, missing } = runCases(dir, ['reads'], (_, output) =>
      writeFileSync(
        join(output, 'results'),
        [
          { action: 'clipboard-real', routes: [CLIPBOARD, 'command:copy'], frames: real },
          { action: 'clipboard-direct', routes: [CLIPBOARD], frames: direct },
        ]
          .map((row) => JSON.stringify(row))
          .join('\n')
      )
    );
    const reads = results.get('reads')!;
    expect([...reads.get('clipboard-real')!].sort()).toEqual([CLIPBOARD, 'command:copy'].sort());
    expect([...reads.get('clipboard-direct')!]).toEqual([]);
    expect(missing).toEqual([
      'No frame for ' +
        CLIPBOARD +
        ' in reads check clipboard-direct. Pass editorFrames() from a spy reached by this handler to checked().',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    witness.restore();
    close();
  }
});

test('copy and cut events each prove only their own callback', () => {
  const mounted = mountClipboard(2, 'edit');
  const { surface, root, at, close } = mounted;
  const dir = mkdtempSync(join(tmpdir(), 'clipboard-callbacks-'));
  try {
    // Missing: a listener stops the cut before the pages receive it.
    const stop = (event: Event) => event.stopPropagation();
    root.parentElement!.addEventListener('cut', stop, { capture: true });
    expect(() => sendEvent('cut', mounted)).toThrow('cut event');
    root.parentElement!.removeEventListener('cut', stop, { capture: true });
    // Wrong: the handler runs and writes the clipboard, but the text stays.
    const remove = surface.deleteSelection;
    surface.deleteSelection = () => false;
    try {
      expect(() => sendEvent('cut', mounted)).toThrow('cut event: document text');
    } finally {
      surface.deleteSelection = remove;
    }

    const copied = sendEvent('copy', mounted)!;
    const cut = sendEvent('cut', mounted)!;
    const { results, missing } = runCases(dir, ['reads'], (_, output) =>
      writeFileSync(
        join(output, 'results'),
        [
          { action: 'copy', routes: [COPY], frames: copied },
          { action: 'cut', routes: [CUT], frames: cut },
          // The sibling runs in the same factory, but in another body.
          { action: 'cut-from-copy', routes: [CUT], frames: copied },
          { action: 'copy-from-cut', routes: [COPY], frames: cut },
          { action: 'cut-without-frames', routes: [CUT] },
        ]
          .map((row) => JSON.stringify(row))
          .join('\n')
      )
    );
    expect([...results.get('reads')!].map(([check, routes]) => [check, ...routes])).toEqual([
      ['copy', COPY],
      ['cut', CUT],
      ['cut-from-copy'],
      ['copy-from-cut'],
      ['cut-without-frames'],
    ]);
    const rejected = (route: string, check: string) =>
      `No frame for ${route} in reads check ${check}. Pass editorFrames() from a spy reached by this handler to checked(). A frame counts only if one named function in the factory supplies this callback.`;
    expect(missing).toEqual([
      rejected(CUT, 'cut-from-copy'),
      rejected(COPY, 'copy-from-cut'),
      rejected(CUT, 'cut-without-frames'),
    ]);

    // One function under two names proves the factory, but neither name.
    const members = [CLIPBOARD, COPY, CUT, CLIPBOARD + '.onPaste'];
    const attribution = (source: string) =>
      handlerAttribution(handlers, (name) =>
        name === 'surface-input.ts' ? source : editorSource(name)
      );
    const source = editorSource('surface-input.ts');
    const shared = source.replace(
      '{ onCopy, onCut, onPaste }',
      '{ onCopy: onCut, onCut, onPaste }'
    );
    expect(shared).not.toBe(source);
    expect(attribution(shared).witnessedRoutes(members, cut)).toEqual([CLIPBOARD]);
    expect(attribution(source).witnessedRoutes(members, cut)).toEqual([CLIPBOARD, CUT]);

    // A copy that starts inside a cut runs both callbacks, and its frames prove both.
    const outer = clipboardEvent('cut');
    const inner = clipboardEvent('copy');
    let nested: readonly string[] = [];
    outer.preventDefault = () => void root.dispatchEvent(inner);
    inner.preventDefault = () => void (nested = editorFrames());
    surface.setSelection({ anchor: at(5, 0), head: at(5, 4) });
    root.dispatchEvent(outer);
    expect(attribution(source).witnessedRoutes(members, nested)).toEqual([CLIPBOARD, COPY, CUT]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    close();
  }
});

test('only a successful clipboard command in a measured step gives its own route', () => {
  const { editor, commands, surface, root, at, measure, close } = mountClipboard(2, 'edit');
  const other = mountClipboard(2, 'edit');
  const recorder = recordClipboard('rich');
  const select = () => surface.setSelection({ anchor: at(3, 0), head: at(3, 4) });
  try {
    // The events and a direct command change the document, but give no route.
    select();
    commands.measured('events and a direct command', () => {
      root.dispatchEvent(clipboardEvent('copy'));
      root.dispatchEvent(clipboardEvent('cut'));
      root.dispatchEvent(clipboardEvent('paste', 'abcd'));
      surface.flushPendingInput();
      expect(surface.session.bodyText()).toBe(Array<string>(16).fill(TEXT).join('\n'));
      select();
      expect(editor.exec({ type: 'cut' })).toMatchObject({ ok: true, changed: true });
    });
    // Refused: a collapsed caret has nothing to copy or cut.
    commands.measured('refused commands', () => {
      expect(commands.exec({ type: 'copy' }).ok).toBe(false);
      expect(commands.exec({ type: 'cut' }).ok).toBe(false);
    });
    // Setup: the command works, but no step measures it.
    expect(commands.exec({ type: 'paste', text: 'abcd' })).toMatchObject({ changed: true });
    // A step that breaks its read limit gives no route, and setup after it gives none.
    select();
    expect(() => measure('no reads', {}, () => commands.exec({ type: 'copy' }))).toThrow(
      'Unexpected work during no reads'
    );
    expect(commands.exec({ type: 'copy' }).ok).toBe(true);
    // A command on another editor gives no route here. That editor measures no step.
    other.surface.setSelection({ anchor: other.at(3, 0), head: other.at(3, 4) });
    commands.measured('another editor', () =>
      expect(other.commands.exec({ type: 'cut' })).toMatchObject({ ok: true, changed: true })
    );
    expect(other.commands.routes()).toEqual([]);
    expect(commands.routes()).toEqual([]);

    // A result that contradicts the command, a refusal, and an error give no route.
    let answer = (): ReturnType<typeof editor.exec> => ({ ok: true, changed: false });
    const stub = clipboardCommands({ exec: () => answer() });
    stub.measured('wrong results', () => {
      stub.exec({ type: 'cut' });
      stub.exec({ type: 'paste', text: 'Q' });
      answer = () => ({ ok: true, changed: true });
      stub.exec({ type: 'copy' });
      answer = () => ({ ok: false, code: 'locked', reason: 'refused' });
      stub.exec({ type: 'cut' });
    });
    answer = () => ({ ok: true, changed: true });
    const failed = () =>
      stub.measured('failed step', () => {
        stub.exec({ type: 'cut' });
        throw new Error('failed assertion');
      });
    expect(failed).toThrow('failed assertion');
    expect(stub.routes()).toEqual([]);

    // A plain paste gives its own route only. It cannot replace the paste command.
    commands.measured('cut', () => commands.exec({ type: 'cut' }));
    commands.measured('plain', () =>
      commands.exec({ type: 'pasteWithoutFormatting', text: 'abcd' })
    );
    expect(commands.routes()).toEqual(['command:cut', 'command:pasteWithoutFormatting']);
    expect(commands.checks('command:paste', 2)).toEqual([]);
    expect(commands.checks('command:cut', 2)).toEqual(['cut-2']);
  } finally {
    recorder.restore();
    other.close();
    close();
  }
});

// Each case mounts three editors in its own test, so that no test does the work of all cases.
{
  const events = ['copy event', 'cut event'];
  const all = [...events, 'copy command', 'cut command', 'paste command', 'paste cut HTML command'];
  // Each step is a real event or command on its own editor. The name selects the action.
  const run = (pageCount: number, mode: 'edit' | 'view', steps: string[]) => {
    const mounted = mountClipboard(pageCount, mode);
    const { commands, surface, at, close } = mounted;
    try {
      const [copied, cut] = (['copy', 'cut'] as const).map((type) =>
        steps.includes(type + ' event') ? sendEvent(type, mounted) : undefined
      );
      surface.setSelection({ anchor: at(3, 0), head: at(3, 4) });
      for (const step of steps) {
        if (events.includes(step)) continue;
        const type = step.split(' ')[0] as 'copy' | 'cut' | 'paste';
        commands.measured(mode + ' clipboard ' + step, () =>
          commands.exec(type === 'paste' ? { type, text: 'XY' } : { type })
        );
      }
      const action = 'clipboard-' + (mode === 'view' ? mode : pageCount);
      const paste = ['command:paste'];
      // A row claims a handler only with the frames of its own event.
      const copy = !copied ? [] : mode === 'edit' ? [CLIPBOARD, COPY] : [CLIPBOARD];
      return [
        { action, routes: [...copy, ...commands.routes()], frames: copied },
        ...(cut
          ? [{ action: 'clipboard-cut-' + pageCount, routes: [CLIPBOARD, CUT], frames: cut }]
          : []),
        ...commands.checks(paste[0]!, pageCount).map((name) => ({ action: name, routes: paste })),
      ];
    } finally {
      close();
    }
  };
  // The required routes come from the manifest. The rows come from real editors.
  const missing = (dir: string, eight: string[], view: string[]) => {
    const rows = [...run(2, 'edit', all), ...run(8, 'edit', eight), ...run(2, 'view', view)];
    const checks = runCases(dir, ['reads'], (_, path) =>
      writeFileSync(join(path, 'results'), rows.map((row) => JSON.stringify(row)).join('\n'))
    );
    // Every claimed handler has its own frames, so the claims and the verified results agree.
    expect(checks.missing).toEqual([]);
    expect(checks.results).toEqual(checks.claimed);
    const { clipboard, clipboardCut, clipboardPasteCommand, clipboardView } = cases.cases;
    return missingResults(
      { clipboard, clipboardCut, clipboardPasteCommand, clipboardView },
      checks.claimed
    );
  };
  const lostRoute = (route: string, id = 'clipboard', check = 'clipboard-8') =>
    'Missing result check: ' + id + ' ' + route + '. No evidence from ' + check;
  const lost = (command: string, id?: string, check?: string) =>
    lostRoute('command:' + command, id, check);
  const without = (...names: string[]) => all.filter((step) => !names.includes(step));
  const text = 'edit-clipboard-paste-command-8';
  const html = 'edit-clipboard-paste-cut-HTML-command-8';
  for (const [name, eight, view, expected] of [
    // Viewing mode refuses cut and paste. Its case requires only the copy.
    ['every step', all, all, []],
    // Two pages pass, but eight pages skip the cut.
    ['no cut on eight pages', without('cut command'), all, [lost('cut')]],
    [
      'no command on eight pages',
      events,
      all,
      [
        lost('copy'),
        lost('cut'),
        lost('paste'),
        lost('paste', 'clipboardPasteCommand', text + ', ' + html),
      ],
    ],
    // A command cannot supply the evidence of the event with the same name.
    [
      'no copy event on eight pages',
      without('copy event'),
      all,
      [lostRoute(CLIPBOARD), lostRoute(COPY)],
    ],
    [
      'no cut event on eight pages',
      without('cut event'),
      all,
      [CLIPBOARD, CUT].map((route) => lostRoute(route, 'clipboardCut', 'clipboard-cut-8')),
    ],
    // One paste step cannot supply the evidence of the other.
    [
      'no text paste on eight pages',
      without('paste command'),
      all,
      [lost('paste', 'clipboardPasteCommand', text)],
    ],
    [
      'no HTML paste on eight pages',
      without('paste cut HTML command'),
      all,
      [lost('paste', 'clipboardPasteCommand', html)],
    ],
    [
      'no copy in viewing mode',
      all,
      without('copy command'),
      [lost('copy', 'clipboardView', 'clipboard-view')],
    ],
  ] satisfies [name: string, eight: string[], view: string[], expected: string[]][])
    test(`the coverage check reports missing commands with ${name}`, () => {
      const recorder = recordClipboard('rich');
      const dir = mkdtempSync(join(tmpdir(), 'clipboard-commands-'));
      try {
        expect(missing(dir, eight, view)).toEqual(expected);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        recorder.restore();
      }
    });
}

test('an invalid rich write reports its item count before the plain fallback', async () => {
  const recorder = recordClipboard('rich');
  try {
    await navigator.clipboard.write([]);
    await navigator.clipboard.writeText('plain');
    await expect(recorder.written()).rejects.toThrow('one ClipboardItem per write');
  } finally {
    recorder.restore();
  }
});

test('a copy with notes requires each paragraph, each reference, and its own note', () => {
  // The first six paragraphs are plain. The other ten each have a note.
  const { surface, root, size, at, close } = mountClipboard(2, 'edit', noteFixture(10));
  const check = (label: string, flavours: ReturnType<typeof transferFlavours>) =>
    expectNoteFlavours(label, flavours, size, 10);
  try {
    const start = { paragraphId: surface.session.paragraphIds()[0]!, offset: 0 };
    const copy = (head: ReturnType<typeof at>) => {
      surface.setSelection({ anchor: start, head });
      const event = clipboardEvent('copy');
      root.dispatchEvent(event);
      return transferFlavours(event);
    };
    const whole = copy(at(7, lineText(size).length + 1));
    check('control', whole);
    const html = whole.html!;
    const files = unzipSync(fragmentFromHtml(html)!.bytes);
    /** The HTML with one change in a part of its editor fragment. */
    const fragment = (name: string, change: (xml: string) => string) => {
      const next = zipSync({ ...files, [name]: strToU8(change(strFromU8(files[name]!))) });
      const encoded = Buffer.from(next).toString('base64');
      return html.replace(/data-docx-fragment="[^"]*"/, `data-docx-fragment="${encoded}"`);
    };
    const [document, notes] = ['word/document.xml', 'word/footnotes.xml'];
    const [rels, types] = ['word/_rels/document.xml.rels', '[Content_Types].xml'];
    const paragraph = /<w:p\b(?:(?!<w:p\b).)*?<w:footnoteReference w:id="9"\/>.*?<\/w:p>/s;
    const faults: Record<string, [string | null, RegExp]> = {
      'no HTML': [null, /text\/html: expected one div/],
      'empty HTML': ['', /text\/html: expected one div/],
      'no visible HTML': [html.replace(/>.*$/s, '></div>'), /HTML paragraphs/],
      'wrong number': [html.replace('>[9]<', '>[8]<'), /HTML paragraphs/],
      'lost link': [html.replace('href="#_ftn9"', ''), /HTML paragraphs/],
      'lost HTML paragraph': [html.replace(/<p\b.*?<\/p>/s, ''), /HTML paragraphs/],
      'wrong HTML note': [html.replace('note 9<', 'note 8<'), /HTML notes/],
      'second root': [html + '<div>more</div>', /text\/html: expected one div/],
      'text beside the root': [html + 'more', /text\/html: expected one div/],
      'extra text': [html.replace('</p><p', '</p>more<p'), /HTML paragraphs/],
      'extra table': [html.replace('</p><p', '</p><table></table><p'), /HTML paragraphs/],
      'content after the notes': [html.replace(/<\/div>$/, '<p>more</p></div>'), /HTML paragraphs/],
      'extra content in the notes': [
        html.replace(/<\/div><\/div>$/, '<p>more</p></div></div>'),
        /HTML notes/,
      ],
      'no fragment': [html.replace('data-docx-fragment', 'data-other'), /no editor fragment/],
      'no relationship to the notes': [
        fragment(rels, (xml) => xml.replace(/<Relationship [^>]*footnotes\.xml"\/>/, '')),
        /relationship to the notes/,
      ],
      'wrong relationship type': [
        fragment(rels, (xml) => xml.replace('relationships/footnotes', 'relationships/endnotes')),
        /relationship to the notes/,
      ],
      'wrong relationship target': [
        fragment(rels, (xml) => xml.replace('"footnotes.xml"', '"styles.xml"')),
        /relationship to the notes/,
      ],
      'no media type of the notes': [
        fragment(types, (xml) => xml.replace(/<Override PartName="\/word\/footnotes[^>]*>/, '')),
        /media type of the notes/,
      ],
      'wrong media type of the notes': [
        fragment(types, (xml) => xml.replace('footnotes+xml', 'endnotes+xml')),
        /media type of the notes/,
      ],
      'reference before the text': [
        fragment(document, (xml) =>
          xml.replace(
            /(<w:r><w:t>[^<]*<\/w:t><\/w:r>)(<w:r><w:footnoteReference[^>]*><\/w:r>)/,
            '$2$1'
          )
        ),
        /their notes/,
      ],
      'extra fragment block': [
        fragment(document, (xml) => xml.replace('</w:body>', '<w:tbl/></w:body>')),
        /their notes/,
      ],
      'lost page break': [
        fragment(document, (xml) => xml.replace('<w:pPr><w:pageBreakBefore/></w:pPr>', '')),
        /fragment elements/,
      ],
      'extra drawing without text': [
        fragment(document, (xml) => xml.replace('</w:p>', '<w:r><w:drawing/></w:r></w:p>')),
        /fragment elements/,
      ],
      'extra note': [
        fragment(notes, (xml) =>
          xml.replace('</w:footnotes>', '<w:footnote w:id="99"/></w:footnotes>')
        ),
        /fragment notes/,
      ],
      'lost plain paragraph': [
        fragment(document, (xml) => xml.replace(/<w:p\b.*?<\/w:p>/s, '')),
        /their notes/,
      ],
      'moved plain paragraph': [
        fragment(document, (xml) => xml.replace(/(<w:p\b.*?<\/w:p>)(<w:p\b.*?<\/w:p>)/s, '$2$1')),
        /their notes/,
      ],
      'note on a plain paragraph': [
        fragment(document, (xml) =>
          xml.replace('</w:p>', '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>')
        ),
        /their notes/,
      ],
      'lost paragraph': [fragment(document, (xml) => xml.replace(paragraph, '')), /their notes/],
      'lost reference': [
        fragment(document, (xml) => xml.replace('<w:footnoteReference w:id="9"/>', '')),
        /their notes/,
      ],
      'wrong reference': [
        fragment(document, (xml) => xml.replace('nce w:id="9"', 'nce w:id="8"')),
        /their notes/,
      ],
      'empty note': [fragment(notes, (xml) => xml.replace('note 9<', '<')), /their notes/],
      'repeated note': [
        fragment(notes, (xml) => xml.replace(/<w:footnote\b.*?<\/w:footnote>/s, '$&$&')),
        /their notes/,
      ],
      // The visible HTML is complete, but the fragment comes from a shorter copy.
      'other fragment': [
        html.replace(
          /data-docx-fragment="[^"]*"/,
          copy(at(6, lineText(size - 1).length + 1)).html!.match(/data-docx-fragment="[^"]*"/)![0]
        ),
        /their notes/,
      ],
    };
    for (const [name, [changed, message]] of Object.entries(faults)) {
      expect(changed, name + ' changes the HTML').not.toBe(html);
      expect(() => check(name, { ...whole, html: changed }), name).toThrow(message);
    }
    const text = whole.text.replace('9', '8');
    expect(() => check('text', { ...whole, text })).toThrow(/text\/plain/);
  } finally {
    close();
  }
});

test('a copy requires exactly one clipboard write of its own', async () => {
  const recorder = recordClipboard('rich');
  const write = () =>
    navigator.clipboard.write([
      new ClipboardItem({ 'text/plain': new Blob(['a']), 'text/html': new Blob(['a']) }),
    ]);
  try {
    await expect(expectWrites('no first', recorder, 1)).rejects.toThrow(
      /no first: clipboard writes so far/
    );
    await write();
    expect(await expectWrites('first', recorder, 1)).toEqual({ text: 'a', html: 'a' });
    // The earlier write has the same content. It must not count for the second copy.
    await expect(expectWrites('no second', recorder, 2)).rejects.toThrow(
      /no second: clipboard writes so far/
    );
    await write();
    await expectWrites('second', recorder, 2);
    await write();
    await expect(expectWrites('extra', recorder, 2)).rejects.toThrow(
      /extra: clipboard writes so far/
    );
    expect(recorder.started()).toBe(3);
    // An extra write that starts from a queue after the content of the counted one settles.
    for (const [name, queue] of Object.entries({
      timer: (run: () => void) => setTimeout(run, 0),
      frame: (run: () => void) => requestAnimationFrame(run),
      'frame and timer': (run: () => void) => requestAnimationFrame(() => setTimeout(run, 0)),
    })) {
      const count = recorder.started();
      const queued = {
        written: async () => {
          const writes = await recorder.written();
          if (writes.length === count) queue(() => void write());
          return writes;
        },
      };
      await expect(expectWrites(name, queued, count)).rejects.toThrow(
        name + ': clipboard writes after it'
      );
    }
    // An extra write that starts while the check waits for the content.
    let read = 0;
    const late = {
      written: async () => {
        if (read++) await write();
        return recorder.written();
      },
    };
    await expect(expectWrites('late', late, recorder.started())).rejects.toThrow(
      /late: clipboard writes after it/
    );
  } finally {
    recorder.restore();
  }
});
