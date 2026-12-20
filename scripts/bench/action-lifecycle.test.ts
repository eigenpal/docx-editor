import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { refreshHostFor } from '../../packages/core/src/editor/document-refresh-host.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import {
  ooxmlPackageReadCount,
  readOoxmlPackage,
} from '../../packages/core/src/store/package/ooxml-package.ts';
import {
  canonicalFingerprintNodeVisits,
  canonicalSerializeNodeVisits,
  serializeOoxmlPart,
} from '../../packages/core/src/store/package/ooxml-serialize.ts';
import { runCases } from './action-coverage.ts';
import { checked } from './action-evidence.ts';
import { handlerWitness } from './action-handler-witness.ts';

// Open, replace, and save a generated document through the public editor
// lifecycle. The fixture is a main document part (ECMA-376 Part 1, 11.3.10).
// Its root w:document (CT_Document, ECMA-376 Part 1, 17.2.3) holds one
// w:body (CT_Body, ECMA-376 Part 1, 17.2.2).
// Each w:p (CT_P, ECMA-376 Part 1, 17.3.1.22) has one w:r
// (CT_R, ECMA-376 Part 1, 17.3.2.25) with one w:t
// (CT_Text, ECMA-376 Part 1, 17.3.3.31).
// The large fixture has 80 runs in each w:p. It adds the editing-session ids
// rsidR, rsidRDefault, rsidP, and rsidRPr to each w:p and w:r
// (ST_LongHexNumber, ECMA-376 Part 1, 17.18.50).
// Each w:r also has a w:rPr (CT_RPr, ECMA-376 Part 1, 17.3.2.28)
// with w:color (CT_Color, ECMA-376 Part 1, 17.3.2.6), w:sz and w:szCs
// (CT_HpsMeasure, ECMA-376 Part 1, 17.3.2.38 and 17.3.2.39), and w:lang
// (CT_Language, ECMA-376 Part 1, 17.3.2.20).
const LOAD = 'handler:docx-editor.ts:load';
const LOAD_BYTES = 'handler:docx-editor.ts:loadBytes';
const SAVE = 'handler:docx-editor.ts:save';
const MAIN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const lines = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => prefix + ' ' + i);
const fixture = (texts: readonly string[]) =>
  docx(texts.map((text) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>').join(''));
// A main document part of about 280 KiB: 16 paragraphs of 80 formatted runs.
// A main part of 256 KiB or more makes a mounted editor defer the open behind
// a painted frame and read the package in steps.
const RUN_PROPERTIES =
  '<w:rPr><w:color w:val="1F3864"/><w:sz w:val="22"/><w:szCs w:val="22"/>' +
  '<w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr>';
const largeWords = (paragraph: number) =>
  Array.from({ length: 80 }, (_, word) => (word ? ' w' + word : 'Line ' + paragraph));
const largeTexts = Array.from({ length: 16 }, (_, i) => largeWords(i).join(''));
const largeFixture = () =>
  docx(
    largeTexts
      .map(
        (_, i) =>
          '<w:p w:rsidR="00A1B2C3" w:rsidRDefault="00A1B2C3" w:rsidP="00D4E5F6">' +
          largeWords(i)
            .map(
              (word) =>
                '<w:r w:rsidR="00A1B2C3" w:rsidRPr="00D4E5F6">' +
                RUN_PROPERTIES +
                '<w:t xml:space="preserve">' +
                word +
                '</w:t></w:r>'
            )
            .join('') +
          '</w:p>'
      )
      .join('')
  );

// Deterministic work counters. Unspecified counters have a zero limit.
type Work = { reads: number; visits: number; fingerprints: number };
const counters = (): Work => ({
  reads: ooxmlPackageReadCount(),
  visits: canonicalSerializeNodeVisits(),
  fingerprints: canonicalFingerprintNodeVisits(),
});
function since(start: Work): Work {
  const now = counters();
  return {
    reads: now.reads - start.reads,
    visits: now.visits - start.visits,
    fingerprints: now.fingerprints - start.fingerprints,
  };
}
function withinLimits(label: string, work: Work, limits: Partial<Work>) {
  for (const key of ['reads', 'visits', 'fingerprints'] as const)
    expect(work[key], label + ' ' + key).toBeLessThanOrEqual(limits[key] ?? 0);
}
// A load parses the package exactly once and walks no XML for output.
// The counter counts each package read that starts, stepped or not.
function loadLimits(label: string, work: Work) {
  expect(work.reads, label + ' positive control').toBeGreaterThan(0);
  withinLimits(label, work, { reads: 1 });
}
// A save never parses the package again. It visits each element and text
// node of the saved XML parts once, and each paragraph once more for its
// cache entry. A second walk of the document part exceeds the limit, also for
// a blank document.
function saveLimits(label: string, work: Work, nodes: number, paragraphs: number) {
  expect(work.visits, label + ' positive control').toBeGreaterThan(0);
  withinLimits(label, work, { visits: nodes + paragraphs });
}
// A save after one edit visits each paragraph at most twice, plus its body
// and document. It reuses the other parts, so a walk of all nodes fails.
function editedSaveLimits(label: string, work: Work, paragraphs: number) {
  expect(work.visits, label + ' positive control').toBeGreaterThan(0);
  withinLimits(label, work, { visits: 2 * paragraphs + 8 });
}

// Read the saved package without the engine: unzip it and match the markup.
function savedParts(buffer: ArrayBuffer) {
  const parts = new Map<string, string>();
  for (const [name, data] of Object.entries(unzipSync(new Uint8Array(buffer))))
    parts.set(name, strFromU8(data));
  return parts;
}
function savedText(parts: Map<string, string>) {
  const xml = parts.get('word/document.xml')!;
  expect(xml).toMatch(
    new RegExp('^(<\\?xml[^>]*\\?>\\s*)?<w:document\\b[^>]*xmlns:w="' + MAIN + '"')
  );
  expect(xml.match(/<w:body>/g)?.length).toBe(1);
  expect(parts.get('_rels/.rels')).toMatch(/Target="\/?word\/document\.xml"/);
  expect(parts.get('[Content_Types].xml')).toContain(
    'PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"'
  );
  return {
    paragraphs: xml.match(/<w:p[\s>/]/g)?.length ?? 0,
    texts: [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]),
  };
}
// Elements and text nodes in every saved XML part.
function savedNodes(parts: Map<string, string>) {
  let total = 0;
  for (const [name, xml] of parts) {
    if (!/\.(xml|rels)$/.test(name)) continue;
    total += (xml.match(/<[A-Za-z]/g)?.length ?? 0) + (xml.match(/>[^<]+</g)?.length ?? 0);
  }
  return total;
}

function mount(document: Uint8Array | undefined) {
  const container = globalThis.document.body.appendChild(globalThis.document.createElement('div'));
  const editor = createDocxEditor({ container, fonts: [], ...(document ? { document } : {}) });
  return {
    editor,
    text: () => editor.surface?.session.storyText({ kind: 'body' }),
    painted: () => container.textContent ?? '',
    close() {
      editor.destroy();
      container.remove();
    },
  };
}

// Listeners for the lifecycle events. A capture inside a listener records the
// stack of the handler that emitted the event.
function observe(editor: ReturnType<typeof mount>['editor']) {
  const events = {
    changes: [] as unknown[],
    errors: [] as { code?: string }[],
    change(event: unknown) {
      events.changes.push(event);
    },
    error(event: { code?: string }) {
      events.errors.push(event);
    },
  };
  editor.on('change', (event) => events.change(event));
  editor.on('error', (event) => events.error(event as { code?: string }));
  return events;
}

for (const size of [8, 256]) {
  test('lifecycle read limits with ' + size + ' paragraphs', async () => {
    const first = mount(fixture(lines(2, 'First')));
    const witness = handlerWitness(size + ' paragraphs');
    const reopened: ReturnType<typeof mount>[] = [];
    try {
      const { editor } = first;
      // An edit before the load, so that the load must discard a history.
      const old = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId: old, offset: 0 },
        head: { paragraphId: old, offset: 0 },
      });
      expect(editor.exec({ type: 'insertText', text: 'Q' })).toMatchObject({ changed: true });
      expect(first.text()).toBe('QFirst 0\nFirst 1');
      const events = observe(editor);
      witness.capture(events, 'change');
      witness.capture(events, 'error');
      // load() invalidates the refresh host directly, before it calls loadBytes.
      witness.capture(refreshHostFor(editor), 'invalidate');

      // Replace the document. The change event comes from loadBytes.
      const expected = lines(size, 'Line');
      const before = editor.surface;
      let start = counters();
      editor.load(fixture(expected));
      loadLimits('load', since(start));
      witness.expect('load', [LOAD, LOAD_BYTES]);
      expect(editor.surface).not.toBe(before);
      expect(first.text()).toBe(expected.join('\n'));
      // The painted pages show the new document and none of the old one.
      expect(first.painted()).toContain(expected[0]);
      expect(first.painted()).not.toContain('First');
      expect(events.changes).toEqual([{ revision: expect.any(Number), source: 'load' }]);
      expect(events.errors).toEqual([]);
      // A new document starts with an empty history: Undo cannot restore the old edit.
      expect(editor.exec({ type: 'undo' })).not.toMatchObject({ changed: true });
      expect(first.text()).toBe(expected.join('\n'));

      // A supported edit, Undo, and Redo before the save.
      const surface = editor.surface!;
      // save() returns the serializer call in tail position, so the serializer
      // stack has no save frame. The host element read in its own body does.
      witness.capture(surface, 'hostElement');
      const ids = surface.session.paragraphIds();
      expect(ids.length).toBe(size);
      const target = size >> 1;
      const at = { paragraphId: ids[target]!, offset: 0 };
      surface.setSelection({ anchor: at, head: at });
      const edited = expected.map((text, i) => (i === target ? 'Z' + text : text));
      expect(editor.exec({ type: 'insertText', text: 'Z' })).toMatchObject({
        ok: true,
        changed: true,
      });
      expect(first.text()).toBe(edited.join('\n'));
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(first.text()).toBe(expected.join('\n'));
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(first.text()).toBe(edited.join('\n'));
      // The edit and history notify listeners, but they call no lifecycle handler.
      witness.expect('edit', []);

      // Save the edited document and check the returned bytes.
      start = counters();
      const saved = await editor.save();
      const work = since(start);
      witness.expect('save', [SAVE]);
      const parts = savedParts(saved);
      saveLimits('save', work, savedNodes(parts), size);
      expect(savedText(parts)).toEqual({ paragraphs: size, texts: edited });

      // A second save without an edit reuses the saved package and walks nothing.
      start = counters();
      const again = await editor.save();
      withinLimits('repeated save', since(start), {});
      witness.expect('repeated save', [SAVE]);
      expect(new Uint8Array(again)).toEqual(new Uint8Array(saved));

      // An edit after a save. The next save has the new text and serializes
      // again only the changed paragraph and its ancestors.
      const head = { paragraphId: ids[0]!, offset: 0 };
      surface.setSelection({ anchor: head, head });
      expect(editor.exec({ type: 'insertText', text: 'Y' })).toMatchObject({ changed: true });
      const later = edited.map((text, i) => (i === 0 ? 'Y' + text : text));
      start = counters();
      const laterParts = savedParts(await editor.save());
      const laterWork = since(start);
      // Check the text first: a save that returns stale bytes fails here.
      expect(savedText(laterParts)).toEqual({ paragraphs: size, texts: later });
      editedSaveLimits('save after a later edit', laterWork, size);
      witness.expect('save after a later edit', [SAVE]);
      // Undo the later edit. The save returns the bytes of the first save.
      expect(editor.exec({ type: 'undo' })).toMatchObject({ changed: true });
      start = counters();
      const undone = await editor.save();
      editedSaveLimits('save after Undo', since(start), size);
      witness.expect('save after Undo', [SAVE]);
      expect(new Uint8Array(undone)).toEqual(new Uint8Array(saved));

      // A fresh editor opens the saved bytes with an empty history.
      start = counters();
      const fresh = mount(new Uint8Array(saved));
      reopened.push(fresh);
      loadLimits('reopen', since(start));
      expect(fresh.text()).toBe(edited.join('\n'));
      expect(fresh.editor.exec({ type: 'undo' })).not.toMatchObject({ changed: true });
      expect(fresh.text()).toBe(edited.join('\n'));

      // A string source is refused. The document stays, and nothing is read.
      start = counters();
      // An untyped host can pass any string.
      editor.load('report.docx' as unknown as Parameters<typeof editor.load>[0]);
      withinLimits('refused load', since(start), {});
      witness.expect('refused load', [LOAD]);
      expect(events.errors.map((error) => error.code)).toEqual(['unsupported']);
      expect(first.text()).toBe(edited.join('\n'));

      // A zero-byte source opens a blank document.
      events.changes.length = 0;
      start = counters();
      editor.load(new Uint8Array(0));
      const blank = since(start);
      expect(blank.reads).toBe(1);
      // The blank template contributes one table style. Each of the two style builds
      // fingerprints seven nodes: table properties, indent, margins and four sides.
      withinLimits('blank load', blank, { reads: 1, fingerprints: 2 * 7 });
      witness.expect('blank load', [LOAD, LOAD_BYTES]);
      expect(first.text()).toBe('');
      expect(events.changes).toEqual([{ revision: expect.any(Number), source: 'load' }]);
      witness.capture(editor.surface!, 'hostElement');
      start = counters();
      const empty = savedParts(await editor.save());
      const blankSave = since(start);
      witness.expect('blank save', [SAVE]);
      saveLimits('blank save', blankSave, savedNodes(empty), 1);
      expect(savedText(empty)).toEqual({ paragraphs: 1, texts: [] });

      checked('lifecycle-load-' + size, [LOAD], witness.proof(LOAD));
      checked('lifecycle-load-bytes-' + size, [LOAD_BYTES], witness.proof(LOAD_BYTES));
      checked('lifecycle-save-' + size, [SAVE], witness.proof(SAVE));
      witness.done();
    } finally {
      witness.restore();
      for (const editor of reopened) editor.close();
      first.close();
    }
  });
}

// Wait for a deferred open to mount. It takes a few tasks.
async function opened(editor: ReturnType<typeof mount>['editor']) {
  for (let task = 0; editor.snapshot().isOpening; task += 1) {
    if (task === 200) throw new Error('The deferred open did not mount after 200 tasks');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('deferred load read limits with a large main document part', async () => {
  const first = mount(fixture(lines(2, 'First')));
  try {
    const { editor } = first;
    const old = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId: old, offset: 0 },
      head: { paragraphId: old, offset: 0 },
    });
    expect(editor.exec({ type: 'insertText', text: 'Q' })).toMatchObject({ changed: true });
    const events = observe(editor);
    const bytes = largeFixture();
    expect(unzipSync(bytes)['word/document.xml']!.byteLength).toBeGreaterThan(256 * 1024);
    // The load drops the old document and reads nothing before the painted frame.
    let start = counters();
    editor.load(bytes);
    expect(editor.snapshot().isOpening, 'the load defers the open').toBe(true);
    expect(editor.surface).toBeNull();
    withinLimits('deferred load before the frame', since(start), {});
    // The open reads the package in steps, and the mount takes that session.
    await opened(editor);
    loadLimits('deferred load', since(start));
    expect(first.text()).toBe(largeTexts.join('\n'));
    expect(first.painted()).toContain(largeTexts[0]);
    expect(first.painted()).not.toContain('First');
    expect(events.changes).toEqual([{ revision: expect.any(Number), source: 'load' }]);
    expect(events.errors).toEqual([]);
    start = counters();
    expect(editor.exec({ type: 'undo' })).not.toMatchObject({ changed: true });
    expect(first.text()).toBe(largeTexts.join('\n'));
    withinLimits('undo after a deferred load', since(start), {});
  } finally {
    first.close();
  }
});

test('save read limits during a deferred open', async () => {
  const first = mount(fixture(lines(2, 'First')));
  try {
    const { editor } = first;
    const start = counters();
    editor.load(largeFixture());
    expect(editor.snapshot().isOpening, 'the load defers the open').toBe(true);
    // The save mounts the scheduled document at once and saves it.
    const parts = savedParts(await editor.save());
    const work = since(start);
    expect(editor.snapshot().isOpening).toBe(false);
    expect(work.reads, 'deferred load and save reads').toBe(1);
    // The one read belongs to the open, so the save limits get no reads.
    saveLimits('save during a deferred open', { ...work, reads: 0 }, savedNodes(parts), 16);
    const { paragraphs, texts } = savedText(parts);
    expect(paragraphs).toBe(16);
    expect(texts.join('')).toBe(largeTexts.join(''));
    expect(first.text()).toBe(largeTexts.join('\n'));
  } finally {
    first.close();
  }
});

test('save read limits when no document is open', async () => {
  const { editor, close } = mount(undefined);
  try {
    const start = counters();
    await expect(editor.save()).rejects.toMatchObject({ code: 'notFound' });
    withinLimits('save without a document', since(start), {});
  } finally {
    close();
  }
});

// Negative controls. Each one bypasses a handler or injects work into a real
// editor run and expects the check to fail.
test('a bypassed lifecycle handler earns no credit', async () => {
  const { editor, close } = mount(fixture(lines(8, 'First')));
  const witness = handlerWitness('bypass');
  try {
    const events = observe(editor);
    witness.capture(events, 'change');
    witness.capture(refreshHostFor(editor), 'invalidate');
    // The refresh host keeps its dependencies, so its load calls loadBytes without load.
    const host = refreshHostFor(editor) as ReturnType<typeof refreshHostFor> & {
      load(bytes: Uint8Array): void;
    };
    host.load(fixture(lines(8, 'Second')));
    expect(() => witness.expect('load', [LOAD, LOAD_BYTES])).toThrow(/bypass load/);
    host.load(fixture(lines(8, 'Third')));
    witness.expect('load', [LOAD_BYTES]);
    expect(() => witness.proof(LOAD)).toThrow(/No verified step/);
    // Saving the surface directly runs the serializer without the save handler.
    const surface = editor.surface!;
    witness.capture(surface, 'hostElement');
    witness.capture(surface, 'saveSteps');
    const steps = surface.saveSteps();
    while (!steps.next().done);
    expect(() => witness.expect('save', [SAVE])).toThrow(/bypass save/);
    expect(() => witness.proof(SAVE)).toThrow(/No verified step/);
    // The coverage run gives the bypass frames no credit for load or save.
    const frames = witness.proof(LOAD_BYTES);
    const dir = mkdtempSync(join(tmpdir(), 'lifecycle-run-'));
    try {
      const { results, missing } = runCases(dir, ['reads'], (_, output) =>
        writeFileSync(
          join(output, 'results'),
          JSON.stringify({ action: 'claimed', routes: [LOAD_BYTES, LOAD, SAVE], frames })
        )
      );
      expect([...results.get('reads')!.get('claimed')!]).toEqual([LOAD_BYTES]);
      expect(missing).toEqual(
        [LOAD, SAVE].map(
          (route) =>
            'No frame for ' +
            route +
            ' in reads check claimed. Pass editorFrames() from a spy reached by this handler to checked().'
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    witness.done();
  } finally {
    witness.restore();
    close();
  }
});

test('the lifecycle limits fail on an extra parse or serialization', async () => {
  const { editor, close } = mount(fixture(lines(2, 'First')));
  const bytes = fixture(lines(8, 'Line'));
  try {
    // A listener that parses the loaded bytes again runs inside load.
    let parse = false;
    editor.on('change', () => {
      if (parse) readOoxmlPackage(bytes);
    });
    parse = true;
    let start = counters();
    editor.load(bytes);
    parse = false;
    expect(() => loadLimits('load', since(start))).toThrow(/load reads/);

    // An extra parse or a second walk of an uncached part inside the save.
    // Each save starts from a fresh load, so the real save walks every node.
    const fresh = () => {
      editor.load(bytes);
      const copy = readOoxmlPackage(bytes);
      if (!copy.ok) throw new Error('Cannot read the fixture');
      return { surface: editor.surface!, part: copy.package.parts.get('/word/document.xml')! };
    };
    const injections = [
      () => readOoxmlPackage(bytes),
      (part: Parameters<typeof serializeOoxmlPart>[0]) => serializeOoxmlPart(part),
    ];
    for (const inject of injections) {
      const { surface, part } = fresh();
      const original = surface.saveSteps;
      surface.saveSteps = () => {
        inject(part);
        return original.call(surface);
      };
      start = counters();
      const parts = savedParts(await editor.save());
      const work = since(start);
      expect(() => saveLimits('save', work, savedNodes(parts), 8)).toThrow(/save (reads|visits)/);
    }
    // The same save passes without the injected work.
    fresh();
    start = counters();
    const parts = savedParts(await editor.save());
    saveLimits('save', since(start), savedNodes(parts), 8);
  } finally {
    close();
  }
});
