// The `limits` option of `createDocxEditor`: package-reader budgets for every read of host
// bytes, checked once at creation.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { createDocxEditor } from '../docx-editor.ts';
import type { DocxEditorConfig } from '../docx-editor-types.ts';
import { createPreparedOpens } from '../docx-editor-prepared-open.ts';
import { createDocumentRefresh } from '../document-refresh.ts';
import { fragmentCellShape } from '../cell-rectangle-paste.ts';
import { checkedPackageLimits, packageLimitsProblem } from '../package-limits-option.ts';
import { manyHeadersPackage } from '../../store/__tests__/many-headers-package.fixture.ts';

const MANY_HEADERS = manyHeadersPackage(510);

function editorWith(limits: DocxEditorConfig['limits']) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    ...(limits === undefined ? {} : { limits }),
  });
  editor.on('error', () => {});
  return editor;
}

describe('createDocxEditor limits', () => {
  test('the defaults open a document with 510 header parts', () => {
    const editor = editorWith(undefined);
    editor.load(MANY_HEADERS);
    expect(editor.snapshot().openFailure).toBeNull();
    expect(editor.surface!.session.currentPackage().parts.size).toBe(513);
    editor.destroy();
  });

  test('a lower part limit refuses the same document with a typed code', () => {
    const editor = editorWith({ maxXmlParts: 100 });
    editor.load(MANY_HEADERS);
    expect(editor.snapshot().openFailure).toEqual({ code: 'open.part-limit', reason: 'too-large' });
    expect(editor.surface).toBeNull();
    editor.destroy();
  });

  test('a lower relationship limit refuses with a typed code', () => {
    const editor = editorWith({ maxRelationships: 100 });
    editor.load(MANY_HEADERS);
    expect(editor.snapshot().openFailure?.code).toBe('open.relationship-limit');
    editor.destroy();
  });

  test('a document passed at creation is read with the limits', () => {
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: MANY_HEADERS,
      limits: { maxXmlParts: 100 },
    });
    expect(editor.snapshot().openFailure?.code).toBe('open.part-limit');
    editor.destroy();
  });

  test('replaceDocument reads the incoming bytes with the same limits', () => {
    const editor = editorWith({ maxXmlParts: 20 });
    editor.load(manyHeadersPackage(10));
    expect(editor.snapshot().openFailure).toBeNull();
    const result = editor.exec({ type: 'replaceDocument', docx: MANY_HEADERS });
    expect(result.ok).toBe(false);
    // The refusal names the limit with the same code and group that a load reports.
    expect(result.replaceDocument).toMatchObject({
      ok: false,
      code: 'invalidDocument',
      openFailure: { code: 'open.part-limit', reason: 'too-large' },
    });
    expect(editor.surface!.session.currentPackage().parts.size).toBe(13);
    editor.destroy();
    // The same replacement lands under the defaults.
    const open = editorWith(undefined);
    open.load(manyHeadersPackage(10));
    expect(open.exec({ type: 'replaceDocument', docx: MANY_HEADERS }).ok).toBe(true);
    open.destroy();
  });

  test('a change to the host object after creation does not reach a later load', () => {
    const limits = { maxXmlParts: 100 };
    const editor = editorWith(limits);
    limits.maxXmlParts = 10_000;
    editor.load(MANY_HEADERS);
    expect(editor.snapshot().openFailure?.code).toBe('open.part-limit');
    editor.destroy();
  });

  const invalid: readonly [string, unknown, string][] = [
    ['null', null, 'limits'],
    ['a number', 5, 'limits'],
    ['NaN parts', { maxXmlParts: Number.NaN }, 'maxXmlParts'],
    ['infinite parts', { maxXmlParts: Number.POSITIVE_INFINITY }, 'maxXmlParts'],
    ['negative relationships', { maxRelationships: -1 }, 'maxRelationships'],
    ['fractional parts', { maxXmlParts: 1.5 }, 'maxXmlParts'],
    ['string parts', { maxXmlParts: '600' }, 'maxXmlParts'],
    ['negative zip entries', { zip: { maxEntries: -1 } }, 'zip.maxEntries'],
    ['an infinite ratio', { zip: { maxRatio: Number.POSITIVE_INFINITY } }, 'zip.maxRatio'],
    ['NaN xml bytes', { xml: { maxBytes: Number.NaN } }, 'xml.maxBytes'],
    ['negative xml elements', { xml: { maxElements: -1 } }, 'xml.maxElements'],
  ];
  for (const [name, limits, field] of invalid) {
    test(`refuses ${name} with a TypeError that names ${field}`, () => {
      expect(packageLimitsProblem(limits)).toBe(field);
      expect(() => createDocxEditor({ limits: limits as DocxEditorConfig['limits'] })).toThrow(
        new TypeError(`Invalid limits: ${field}`)
      );
    });
  }

  test('accepts the values createServer accepts: zero and partial zip and xml objects', () => {
    for (const limits of [
      { maxXmlParts: 0 },
      { zip: { maxEntries: 20_000 } },
      { xml: { maxElements: 1_000 } },
    ]) {
      expect(() => createDocxEditor({ limits })).not.toThrow();
    }
    // Zero refuses every document.
    const editor = editorWith({ maxXmlParts: 0 });
    editor.load(manyHeadersPackage(1));
    expect(editor.snapshot().openFailure?.code).toBe('open.part-limit');
    editor.destroy();
  });

  test('a partial zip object keeps the other archive caps', () => {
    // 14 archive entries: a lower entry cap refuses, and only that field changes.
    const editor = editorWith({ zip: { maxEntries: 13 } });
    editor.load(manyHeadersPackage(10));
    expect(editor.snapshot().openFailure?.code).toBe('open.zip-entry-limit');
    editor.destroy();
    const raised = editorWith({ zip: { maxEntries: 14 } });
    raised.load(manyHeadersPackage(10));
    expect(raised.snapshot().openFailure).toBeNull();
    raised.destroy();
  });

  test('a reload refresh over a limit reports the open code', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: manyHeadersPackage(10),
      limits: { maxXmlParts: 20 },
    });
    const refresh = createDocumentRefresh(editor);
    const submission = await refresh.capture();
    const result = await refresh.applyUpdate({ submission, sequence: 1, bytes: MANY_HEADERS });
    expect(result).toMatchObject({
      ok: false,
      code: 'invalid-document',
      openFailure: { code: 'open.part-limit', reason: 'too-large' },
    });
    expect(editor.surface!.session.currentPackage().parts.size).toBe(13);
    editor.destroy();
    container.remove();
  });

  test('an edit-mode refresh over a limit reports the open code', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: manyHeadersPackage(10),
      limits: { maxXmlParts: 20 },
    });
    const refresh = createDocumentRefresh(editor);
    const submission = await refresh.capture();
    const result = await refresh.applyUpdate({
      submission,
      sequence: 1,
      bytes: MANY_HEADERS,
      mode: 'edit',
    });
    expect(result).toMatchObject({
      ok: false,
      code: 'invalid-document',
      openFailure: { code: 'open.part-limit', reason: 'too-large' },
    });
    editor.destroy();
    container.remove();
  });

  test('accepts valid limits and keeps only the known fields', () => {
    const checked = checkedPackageLimits({
      maxXmlParts: 600,
      zip: { maxEntries: 20_000, maxTotalBytes: 1024, maxRatio: 50, extra: 1 },
      xml: { maxBytes: 4096 },
    });
    expect(checked).toEqual({
      maxXmlParts: 600,
      zip: { maxEntries: 20_000, maxTotalBytes: 1024, maxRatio: 50 },
      xml: { maxBytes: 4096 },
    });
    expect(Object.isFrozen(checked)).toBe(true);
    expect(Object.isFrozen(checked!.zip)).toBe(true);
    expect(packageLimitsProblem(undefined)).toBeNull();
    expect(packageLimitsProblem({})).toBeNull();
  });
});

describe('prepared open', () => {
  const { prepareOpen, prepareOpenSteps, takePreparedOpen } = createPreparedOpens();

  // A large document opens through the prepare steps; they read with the mount's limits.
  function runSteps(limits: DocxEditorConfig['limits']) {
    let outcome: { ok: boolean; reason?: string } | null = null;
    let step: unknown = prepareOpenSteps(MANY_HEADERS, limits ? { limits } : {}, (opened) => {
      outcome = opened.ok ? { ok: true } : { ok: false, reason: opened.reason };
      return undefined;
    });
    while (typeof step === 'function') step = (step as () => unknown)();
    return outcome!;
  }

  test('the defaults open the document', () => {
    expect(runSteps(undefined)).toEqual({ ok: true });
  });

  test('a lower part limit refuses it', () => {
    expect(runSteps({ maxXmlParts: 100 })).toEqual({ ok: false, reason: 'too-many-xml-parts' });
  });

  test('a mount takes a prepared open only with the same limits', () => {
    const bytes = manyHeadersPackage(10);
    const opened = prepareOpen(bytes, { limits: { maxXmlParts: 100 } });
    expect(opened.ok).toBe(true);
    // Another editor with other limits opens the bytes itself.
    expect(takePreparedOpen(bytes, { limits: { maxXmlParts: 5 } }).openedSession).toBeUndefined();
    expect(takePreparedOpen(bytes).openedSession).toBeUndefined();
    // Equal values in another object are the same limits.
    expect(takePreparedOpen(bytes, { limits: { maxXmlParts: 100 } }).openedSession).toBe(opened);
    expect(takePreparedOpen(bytes, { limits: { maxXmlParts: 100 } }).openedSession).toBeUndefined();
  });

  test('a mount takes a prepared open only with the same lock policy', () => {
    const bytes = manyHeadersPackage(2);
    const opened = prepareOpen(bytes, {
      contentLockPolicy: { allowFormattingInLockedContent: true },
    });
    expect(takePreparedOpen(bytes).openedSession).toBeUndefined();
    expect(
      takePreparedOpen(bytes, { contentLockPolicy: { allowFormattingInLockedContent: true } })
        .openedSession
    ).toBe(opened);
  });
});

describe('clipboard fragments', () => {
  test('a pasted fragment reads with the fixed fragment budgets, not the document defaults', () => {
    // 512 header parts open as a document, but a fragment holds far fewer parts.
    expect(fragmentCellShape(manyHeadersPackage(512))).toBeNull();
    expect(fragmentCellShape(manyHeadersPackage(2))).not.toBeNull();
  });
});
