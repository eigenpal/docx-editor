/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `localFonts` is client state: two peers whose installed fonts differ may break lines in other
// places, but the shared document must stay equal. Garamond is installed on this fake platform.
// One peer uses it (`'detect'`, or `'read'` with a stub installed file that HarfBuzz measures),
// the other renders it in its fallback face (`'off'`). They converge through concurrent typing,
// undo and redo, a deletion while the other peer types, a reconnect, and save and reopen.
// Nothing about installed fonts (bytes, hashes, face ids, modes) reaches the shared state.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { createDocxEditor, type LocalFontsMode } from '@docx-editor.dev/core/editor';
import { sha256FontBytes } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('font-tier-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

/** Families the fake canvas resolves: a shorthand that names one measures narrower. */
const INSTALLED = ['Garamond', 'Baskerville'];
const originalGetContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = function getContext(
    kind: string
  ) {
    if (kind !== '2d') return null;
    let font = '';
    return {
      set font(value: string) {
        font = value;
      },
      get font() {
        return font;
      },
      measureText(text: string) {
        const resolved = INSTALLED.some((family) => font.includes(`"${family}"`));
        return { width: text.length * (resolved ? 6 : 9) };
      },
    };
  };
});
afterAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = originalGetContext;
});

/** The stub installed file: a DejaVu Sans face that the platform lists as Garamond. */
const STUB_FACE = new Uint8Array(
  readFileSync(
    new URL('../../../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url)
  )
);
const STUB_HASH = sha256FontBytes(STUB_FACE);
/** How many times a peer called `queryLocalFonts()`. */
let queried = 0;
beforeAll(() => {
  Object.defineProperty(window, 'queryLocalFonts', {
    configurable: true,
    value: async () => {
      queried += 1;
      return INSTALLED.map((family) => ({
        family,
        fullName: family,
        postscriptName: 'DejaVuSans',
        blob: async () => new Blob([STUB_FACE]),
      }));
    },
  });
  Object.defineProperty(window.navigator, 'permissions', {
    configurable: true,
    value: {
      query: async () => ({ state: 'granted', addEventListener() {}, removeEventListener() {} }),
    },
  });
});
afterAll(() => {
  delete (window as { queryLocalFonts?: unknown }).queryLocalFonts;
  delete (window.navigator as { permissions?: unknown }).permissions;
});

/**
 * Let `'read'` mode offer its families, read the stub file, and lay out again. It never reads
 * `snapshot()`: the font pump and each publish start the reads.
 */
async function settleFonts(): Promise<void> {
  for (let tick = 0; tick < 60; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const TEXT = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron';
const BODY =
  '<w:p><w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/><w:sz w:val="22"/></w:rPr>' +
  `<w:t>${TEXT}</w:t></w:r></w:p>` +
  '<w:sectPr><w:pgSz w:w="6000" w:h="10000"/>' +
  '<w:pgMar w:top="600" w:bottom="600" w:left="600" w:right="600"/></w:sectPr>';

function lineTexts(editor: Editor): string[] {
  return editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    )
    .map((line) => line.spans.map((span) => span.text).join(''));
}

function select(editor: Editor, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

/** Text that would tell a peer about the other peer's installed fonts. */
const PRIVATE_MARKERS = [
  'local-font',
  'localFonts',
  'localFontAccess',
  'installed',
  STUB_HASH.slice(7),
];
/** A run of the stub file's bytes from the middle of its glyph data. */
const STUB_SAMPLE = STUB_FACE.subarray(4096, 4096 + 64);

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  for (let at = 0; at + needle.length <= haystack.length; at += 1) {
    if (needle.every((byte, index) => haystack[at + index] === byte)) return true;
  }
  return false;
}

function expectNoFontState(payload: Uint8Array | string) {
  const text = typeof payload === 'string' ? payload : new TextDecoder().decode(payload);
  for (const marker of PRIVATE_MARKERS) expect(text).not.toContain(marker);
  if (typeof payload !== 'string') expect(containsBytes(payload, STUB_SAMPLE)).toBe(false);
}

const PAIRS: readonly (readonly [LocalFontsMode, LocalFontsMode])[] = [
  ['detect', 'off'],
  ['read', 'off'],
  ['read', 'detect'],
];

describe('localFonts across peers', () => {
  for (const [aliceMode, bobMode] of PAIRS) {
    test(`'${aliceMode}' and '${bobMode}' peers converge on one document`, async () => {
      const peers = await harness.pair(zipDocument(BODY));
      const updates: Uint8Array[] = [];
      peers.alice.ydoc.on('update', (update: Uint8Array) => updates.push(update));
      peers.bob.ydoc.on('update', (update: Uint8Array) => updates.push(update));
      const [alice, bob] = (
        [
          [peers.alice, aliceMode],
          [peers.bob, bobMode],
        ] as const
      ).map(([peer, localFonts]) => {
        peer.detach();
        const editor = createDocxEditor({
          container: document.createElement('div'),
          document: peer.room.document,
          localFonts,
          modules: [collaborationModule({ session: peer.room.session })],
        });
        editors.push(editor);
        return editor;
      }) as [Editor, Editor];
      const converged = () => {
        peers.alice.room.session.flushPendingJournals();
        peers.bob.room.session.flushPendingJournals();
        const a = alice.surface!.session.currentPackage();
        const b = bob.surface!.session.currentPackage();
        expect(packageFingerprint(a)).toBe(packageFingerprint(b));
        expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
      };
      await settleFonts();
      expect(alice.fontMeasurement().measurer).toBe(aliceMode === 'read' ? 'shaped' : 'fixed');
      expect(bob.fontMeasurement().measurer).toBe('fixed');
      converged();
      // The modes really differ: the installed face is narrower, so its lines hold more words.
      // A 'read' peer and a 'detect' peer differ in the measurer, asserted above.
      if (bobMode === 'off') expect(lineTexts(alice).length).toBeLessThan(lineTexts(bob).length);
      expect(alice.snapshot().fontSubstitutions ?? []).toEqual([]);
      expect(bob.snapshot().fontSubstitutions ?? []).toEqual(bobMode === 'off' ? ['Garamond'] : []);

      // A remote caret lands on the same node and offset, whatever the line breaks are.
      select(alice, 17);
      applyAwarenessUpdate(
        peers.bob.awareness,
        encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
        'relay'
      );
      const [remote] = peers.bob.room.session.remoteSelections();
      expect(peers.bob.room.session.remoteSelections()).toHaveLength(1);
      expect(remote!.head.offset).toBe(17);

      // Concurrent typing in the affected paragraph, offline, then a reconnect.
      peers.pause();
      select(alice, 6);
      expect(alice.exec({ type: 'insertText', text: 'ALICE ' }).ok).toBe(true);
      select(bob, TEXT.length);
      expect(bob.exec({ type: 'insertText', text: ' BOB' }).ok).toBe(true);
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
      peers.resume();
      converged();
      expect(lineTexts(bob).join('')).toBe(`alpha ALICE ${TEXT.slice(6)} BOB`);
      expect(lineTexts(alice).join('')).toBe(lineTexts(bob).join(''));

      // Undo and redo on each side.
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converged();
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converged();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      converged();

      // Alice deletes a range while Bob types inside it.
      peers.pause();
      select(alice, 0, 12);
      expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
      select(bob, 8);
      expect(bob.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
      peers.resume();
      converged();

      // Save and reopen in each mode: one document, the same digest.
      const saved = new Uint8Array(await alice.save());
      for (const localFonts of [aliceMode, bobMode]) {
        const reopened = createDocxEditor({
          container: document.createElement('div'),
          document: saved,
          localFonts,
        });
        editors.push(reopened);
        expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
          saveReopenDigest(alice.surface!.session.currentPackage())
        );
      }

      // Nothing about installed fonts reaches awareness or the document updates.
      for (const awareness of [peers.alice.awareness, peers.bob.awareness]) {
        expectNoFontState(JSON.stringify([...awareness.getStates().values()]));
      }
      expect(updates.length).toBeGreaterThan(0);
      for (const update of updates) expectNoFontState(update);
      expectNoFontState(Y.encodeStateAsUpdate(peers.alice.ydoc));
    });
  }

  test('a live mode switch keeps the session, and a remote family is read on arrival', async () => {
    const peers = await harness.pair(zipDocument(BODY));
    const [alice, bob] = (
      [
        [peers.alice, 'detect'],
        [peers.bob, 'off'],
      ] as const
    ).map(([peer, localFonts]) => {
      peer.detach();
      const editor = createDocxEditor({
        container: document.createElement('div'),
        document: peer.room.document,
        localFonts,
        modules: [collaborationModule({ session: peer.room.session })],
      });
      editors.push(editor);
      return editor;
    }) as [Editor, Editor];
    const converged = () => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
      const a = alice.surface!.session.currentPackage();
      const b = bob.surface!.session.currentPackage();
      expect(packageFingerprint(a)).toBe(packageFingerprint(b));
      expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    };
    await settleFonts();
    const aliceSurface = alice.surface!;
    select(alice, 6);
    expect(alice.exec({ type: 'insertText', text: 'ALICE ' }).ok).toBe(true);
    converged();

    // Alice switches to 'read' and Bob to 'detect' while both stay in the session.
    queried = 0;
    await Promise.all([alice.setLocalFonts('read'), bob.setLocalFonts('detect')]);
    await settleFonts();
    expect(alice.surface).toBe(aliceSurface);
    expect(alice.fontMeasurement().measurer).toBe('shaped');
    expect(bob.snapshot().fontSubstitutions ?? []).toEqual([]);
    expect(queried).toBe(1);
    converged();
    // Undo still holds the edit made before the switch.
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converged();

    // Bob gives a word a family that no run used before: Alice reads its file on arrival.
    select(bob, 0, 5);
    expect(
      bob.exec({ type: 'setMarkAttr', mark: 'fontFamily', attr: 'family', value: 'Baskerville' }).ok
    ).toBe(true);
    converged();
    await settleFonts();
    expect(queried).toBe(2);
    expect(alice.fontMeasurement().measurer).toBe('shaped');

    // Bob types while Alice switches back to 'off'; the session still converges.
    peers.pause();
    const switching = alice.setLocalFonts('off');
    select(bob, 3);
    expect(bob.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    await switching;
    peers.bob.room.session.flushPendingJournals();
    peers.resume();
    await settleFonts();
    converged();
    expect(alice.fontMeasurement().measurer).toBe('fixed');
    expect(alice.snapshot().fontSubstitutions ?? []).toEqual(['Baskerville', 'Garamond']);
  });

  test('a grant from the Allow button mid-session changes one peer, and the peers converge', async () => {
    // The permission starts at 'prompt'; the request shows the prompt and the reader allows.
    let state: 'prompt' | 'granted' = 'prompt';
    const listeners = new Set<() => void>();
    const status = {
      get state() {
        return state;
      },
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    };
    const permissions = Object.getOwnPropertyDescriptor(window.navigator, 'permissions')!;
    const query = Object.getOwnPropertyDescriptor(window, 'queryLocalFonts')!;
    Object.defineProperty(window.navigator, 'permissions', {
      configurable: true,
      value: { query: async () => status },
    });
    Object.defineProperty(window, 'queryLocalFonts', {
      configurable: true,
      value: async () => {
        if (state === 'prompt') {
          state = 'granted';
          for (const listener of [...listeners]) listener();
        }
        return (query.value as () => Promise<unknown[]>)();
      },
    });
    try {
      const peers = await harness.pair(zipDocument(BODY));
      const updates: Uint8Array[] = [];
      peers.alice.ydoc.on('update', (update: Uint8Array) => updates.push(update));
      peers.bob.ydoc.on('update', (update: Uint8Array) => updates.push(update));
      const [alice, bob] = (
        [
          [peers.alice, 'read'],
          [peers.bob, 'detect'],
        ] as const
      ).map(([peer, localFonts]) => {
        peer.detach();
        const editor = createDocxEditor({
          container: document.createElement('div'),
          document: peer.room.document,
          localFonts,
          modules: [collaborationModule({ session: peer.room.session })],
        });
        editors.push(editor);
        return editor;
      }) as [Editor, Editor];
      const converged = () => {
        peers.alice.room.session.flushPendingJournals();
        peers.bob.room.session.flushPendingJournals();
        const a = alice.surface!.session.currentPackage();
        const b = bob.surface!.session.currentPackage();
        expect(packageFingerprint(a)).toBe(packageFingerprint(b));
        expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
      };
      await settleFonts();
      expect(alice.snapshot().localFontAccess).toBe('prompt');
      expect(alice.fontMeasurement().measurer).toBe('fixed');
      expect(bob.snapshot().localFontAccess).toBe('disabled');

      // Bob types while Alice grants access; Alice's pages lay out again with the read file.
      peers.pause();
      const granting = alice.requestLocalFontAccess();
      select(bob, 3);
      expect(bob.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
      expect(await granting).toBe('granted');
      peers.bob.room.session.flushPendingJournals();
      peers.resume();
      await settleFonts();
      expect(alice.snapshot().localFontAccess).toBe('granted');
      expect(alice.fontMeasurement().measurer).toBe('shaped');
      expect(bob.fontMeasurement().measurer).toBe('fixed');
      converged();

      // A remote caret lands on the same offset after the relayout.
      select(alice, 17);
      applyAwarenessUpdate(
        peers.bob.awareness,
        encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
        'relay'
      );
      expect(peers.bob.room.session.remoteSelections()[0]!.head.offset).toBe(17);

      // Undo and redo still work on both sides.
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      converged();
      select(alice, 6);
      expect(alice.exec({ type: 'insertText', text: 'ALICE ' }).ok).toBe(true);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converged();
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converged();

      // The permission state stays on Alice's computer.
      for (const awareness of [peers.alice.awareness, peers.bob.awareness]) {
        expectNoFontState(JSON.stringify([...awareness.getStates().values()]));
      }
      for (const update of updates) expectNoFontState(update);
    } finally {
      Object.defineProperty(window.navigator, 'permissions', permissions);
      Object.defineProperty(window, 'queryLocalFonts', query);
    }
  });
});
