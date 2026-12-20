import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { runCases } from './action-coverage.ts';
import { editorFrames } from './action-evidence.ts';
import {
  CLIPBOARD,
  clipboardEvent,
  clipboardLimits,
  expectFlavours,
  expectViewingRefusal,
  mountClipboard,
  recordClipboard,
  transferFlavours,
} from './action-clipboard-pages.ts';
import { TEXT, type PageBudget } from './action-gesture-pages.ts';
import { handlerWitness } from './action-handler-witness.ts';

// Negative controls for the clipboard checks. Each one injects a fault into a
// real editor run on the generated fixture and expects the check to fail.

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
    const other = /page\[0\] = 3 \(limit 1\)\. Reads by line:/;
    expect(() => copy('other page')).toThrow(other);
    // The report names the engine line that read and the handler that called it.
    expect(() => copy('other page')).toThrow(
      /\n {2}2 × packages\/core\/src\/editor\/surface-input\.ts:\d+ via packages\/core\/src\/editor\/surface-input\.ts:\d+\n/
    );
    expect(() => copy('other page')).toThrow(/otherReads = 3 \(limit 1\)/);
    expect(() => copy('other page')).toThrow(
      'bun test ./scripts/bench/action-clipboard-witness.test.ts'
    );
    // Duplicate: the target page.
    inject = () => void pages[1];
    expect(() => copy('target page')).toThrow(/page\[1\] = 2 \(limit 1\)/);
    // Order scan: two more full scans of the layout paragraph order.
    const order = documentOrder(layout);
    inject = () => void [Array.from(order), Array.from(order)];
    expect(() => copy('order')).toThrow(/displayIds = \d+ \(limit 64\)/);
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
    // the total fail, although the limit of a placed caret allows them.
    inject = () => {
      const read = pages();
      for (let i = 0; i < 7; i++) void [read[i], read[i]];
    };
    expect(() => paste('after edit spread', limits.pasteAfterEdit)).toThrow(
      /page\[0\] = 15 \(limit 13\)\. Reads by line:/
    );
    // The report names the engine line that read the transfer and the handler.
    expect(() => paste('after edit spread', limits.pasteAfterEdit)).toThrow(
      /otherReads = 105 \(limit 91\)\. Reads outside the target by line:\n {2}14 × packages\/core\/src\/editor\/clipboard-plain-text\.ts:\d+ via packages\/core\/src\/editor\/surface-input\.ts:\d+\n/
    );
    // A paste at a placed caret: one more read of the target page.
    inject = () => void pages()[7];
    place();
    expect(() => paste('placed target', limits.pasteAtPlacedCaret)).toThrow(
      /page\[7\] = 27 \(limit 26\)/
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
