/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The editor `limits` option with two editors in a real collaboration room. Each editor reads
// the room's document and every `replaceDocument` file with its own budgets. A replacement
// within them synchronizes, converges with a concurrent edit, and undoes as one step. One over
// them is refused with the open code, and the room stays as it was for both participants.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type OoxmlPackageLimits } from '@docx-editor.dev/core/editor';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness } from './document-peer-support';
import { manyHeadersPackage } from '../../../../core/src/store/__tests__/many-headers-package.fixture.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** 20 sections with their own headers: 23 XML parts. */
const BASE = manyHeadersPackage(20);
/** Budgets above the room document, below the oversized replacement. */
const LIMITS: OoxmlPackageLimits = { maxXmlParts: 40 };

/** `BASE` with the text of section 1 changed: a replacement within the limits. */
function edited(): Uint8Array {
  const files = unzipSync(BASE);
  const xml = strFromU8(files['word/document.xml']!);
  files['word/document.xml'] = strToU8(xml.replace('Section 1<', 'Section one<'));
  return zipSync(files);
}

function mount(
  document: Uint8Array,
  session: Parameters<typeof collaborationModule>[0]['session'],
  limits: OoxmlPackageLimits = LIMITS
): Editor {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const editor = createDocxEditor({
    container,
    document,
    author: 'Writer',
    limits,
    modules: [reviewModule(), collaborationModule({ session })],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}

async function room() {
  const harness = createPeerHarness('package-limits', { offlineEditing: true });
  const pair = await harness.pair(BASE);
  pair.alice.detach();
  pair.bob.detach();
  const alice = mount(pair.alice.room.document, pair.alice.room.session);
  const bob = mount(pair.bob.room.document, pair.bob.room.session);
  cleanups.push(() => harness.cleanup());
  const sync = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  return { alice, bob, pair, sync };
}

async function savedXml(editor: Editor): Promise<Record<string, string>> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  return Object.fromEntries(
    Object.entries(files)
      .filter(([name]) => name.endsWith('.xml') || name.endsWith('.rels'))
      .map(([name, bytes]) => {
        const xml = strFromU8(bytes);
        // Content types compare as a set: replicas may record overrides in another order.
        if (name === '[Content_Types].xml')
          return [name, (xml.match(/<(Default|Override) [^>]*\/>/g) ?? []).sort().join('\n')];
        return [name, xml];
      })
  );
}

const text = (editor: Editor) => editor.surface!.session.bodyText();

test('both editors open the room document with their limits', async () => {
  const r = await room();
  expect(r.alice.snapshot().openFailure).toBeNull();
  expect(r.bob.snapshot().openFailure).toBeNull();
  expect(r.alice.surface!.session.currentPackage().parts.size).toBe(23);
});

test('a replacement within the limits synchronizes, and undo and redo move both', async () => {
  const r = await room();
  const before = await savedXml(r.alice);
  expect(r.alice.exec({ type: 'replaceDocument', docx: edited() })).toMatchObject({
    ok: true,
    replaceDocument: { ok: true, changed: true },
  });
  r.sync();
  expect(text(r.bob)).toContain('Section one');
  const after = await savedXml(r.alice);
  expect(await savedXml(r.bob)).toEqual(after);
  expect(r.alice.exec({ type: 'undo' }).ok).toBe(true);
  r.sync();
  expect(await savedXml(r.bob)).toEqual(before);
  expect(r.alice.exec({ type: 'redo' }).ok).toBe(true);
  r.sync();
  expect(await savedXml(r.bob)).toEqual(after);
});

test('a replacement over the limits is refused with the open code, and nothing syncs', async () => {
  const r = await room();
  const before = await savedXml(r.bob);
  const result = r.alice.exec({ type: 'replaceDocument', docx: manyHeadersPackage(60) });
  expect(result.replaceDocument).toMatchObject({
    ok: false,
    code: 'invalidDocument',
    openFailure: { code: 'open.part-limit', reason: 'too-large' },
  });
  r.sync();
  expect(await savedXml(r.alice)).toEqual(before);
  expect(await savedXml(r.bob)).toEqual(before);
  expect(r.alice.snapshot().canUndo).toBe(false);
});

test('a concurrent edit converges across a reconnect, and save and reopen agree', async () => {
  const r = await room();
  r.pair.pause();
  expect(r.alice.exec({ type: 'replaceDocument', docx: edited() }).ok).toBe(true);
  const paragraphs = r.bob.surface!.session.paragraphIds();
  const last = paragraphs[paragraphs.length - 2]!;
  r.bob.surface!.setSelection({
    anchor: { paragraphId: last, offset: 0 },
    head: { paragraphId: last, offset: 0 },
  });
  r.bob.surface!.type('Peer ');
  // Bob also deletes text in the paragraph that Alice's replacement changes.
  const first = paragraphs[0]!;
  r.bob.surface!.setSelection({
    anchor: { paragraphId: first, offset: 0 },
    head: { paragraphId: first, offset: 3 },
  });
  r.bob.surface!.deleteBackward();
  r.sync();
  r.pair.resume();
  r.sync();
  expect(text(r.alice)).toBe(text(r.bob));
  // Both edits stay: Bob's typing, and Bob's deletion inside Alice's changed text.
  expect(text(r.alice)).toContain('Peer Section 18');
  expect(text(r.alice).startsWith('tion one\n')).toBe(true);
  const saved = new Uint8Array(await r.alice.save());
  expect(await savedXml(r.bob)).toEqual(await savedXml(r.alice));
  // The saved file reopens under the same limits.
  const reopened = createDocxEditor({
    container: globalThis.document.createElement('div'),
    document: saved,
    limits: LIMITS,
  });
  expect(reopened.snapshot().openFailure).toBeNull();
  expect(reopened.surface!.session.bodyText()).toBe(text(r.alice));
  reopened.destroy();
});

test('a participant with lower limits does not open the room document', async () => {
  const r = await room();
  const harnessDocument = r.pair.bob.room.document;
  const container = globalThis.document.createElement('div');
  const low = createDocxEditor({
    container,
    document: harnessDocument,
    limits: { maxXmlParts: 10 },
  });
  expect(low.snapshot().openFailure).toEqual({ code: 'open.part-limit', reason: 'too-large' });
  low.destroy();
});

/** Editors with the default `limits`: the reader admits more parts than the room. */
async function defaultLimitsRoom() {
  const harness = createPeerHarness('package-limits-room-caps', { offlineEditing: true });
  const pair = await harness.pair(BASE);
  pair.alice.detach();
  pair.bob.detach();
  const alice = mount(pair.alice.room.document, pair.alice.room.session, {});
  const bob = mount(pair.bob.room.document, pair.bob.room.session, {});
  cleanups.push(() => harness.cleanup());
  const sync = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  return { alice, bob, pair, sync, harness };
}

// The room holds at most 512 XML parts and 10,000 relationships (`DEFAULT_LIMITS`). The editor
// reads a file with up to 10,000 parts by default, so a replacement can pass the reader and
// still go over the room caps. One journal adds all its parts, so the room refuses the whole
// journal before it writes anything, and the room stays usable for every participant.
for (const [label, docx, code] of [
  ['parts', manyHeadersPackage(520), 'too-many-parts'],
  ['relationships', manyHeadersPackage(1, 10_001), 'too-many-relationships'],
] as const) {
  test(`a replacement over the room ${label} cap is refused, and the room stays ready`, async () => {
    const r = await defaultLimitsRoom();
    const before = await savedXml(r.bob);
    const result = r.alice.exec({ type: 'replaceDocument', docx });
    expect(result.replaceDocument).toMatchObject({
      ok: false,
      code: 'editUnsupported',
      reason: 'collaborationRefused',
    });
    r.sync();
    const aliceSession = r.pair.alice.room.session;
    const bobSession = r.pair.bob.room.session;
    expect(aliceSession.status()).toBe('ready');
    expect(bobSession.status()).toBe('ready');
    expect(aliceSession.statusSnapshot().lastFailure?.code).toBe(code);
    expect(aliceSession.resourceUsage().parts).toBe(23);
    expect(await savedXml(r.alice)).toEqual(before);
    expect(await savedXml(r.bob)).toEqual(before);
    expect(r.alice.snapshot().canUndo).toBe(false);

    const carol = await r.harness.join(r.pair.alice, 'carol');
    expect(carol.room.session.status()).toBe('ready');

    const first = r.alice.surface!.session.paragraphIds()[0]!;
    r.alice.surface!.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
    r.alice.surface!.type('Later ');
    r.sync();
    expect(text(r.bob)).toContain('Later Section 1');
    expect(await savedXml(r.bob)).toEqual(await savedXml(r.alice));
  });
}

/** `docx` with each header part under another name: the same number of parts, no shared name. */
function withRenamedHeaders(docx: Uint8Array): Uint8Array {
  const renamed: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(unzipSync(docx))) {
    const text = /\.(?:rels|xml)$/.test(name);
    renamed[name.replace(/^word\/header(\d+)\.xml$/, 'word/hdr$1.xml')] = text
      ? strToU8(strFromU8(data).replace(/header(\d+)\.xml/g, 'hdr$1.xml'))
      : data;
  }
  return zipSync(renamed);
}

// The replacement adds 300 parts and removes 300 parts in one journal. The count in the middle
// of the journal is over the room cap of 512. The state that the journal leaves is not, so the
// room accepts it.
test('a replacement within the room cap synchronizes when no part name stays', async () => {
  const harness = createPeerHarness('package-limits-renamed', { offlineEditing: true });
  const pair = await harness.pair(manyHeadersPackage(300));
  pair.alice.detach();
  pair.bob.detach();
  const alice = mount(pair.alice.room.document, pair.alice.room.session, {});
  const bob = mount(pair.bob.room.document, pair.bob.room.session, {});
  cleanups.push(() => harness.cleanup());
  const parts = pair.alice.room.session.resourceUsage().parts;

  const result = alice.exec({
    type: 'replaceDocument',
    docx: withRenamedHeaders(manyHeadersPackage(300)),
  });
  expect(result.replaceDocument).toMatchObject({ ok: true, changed: true });
  pair.alice.room.session.flushPendingJournals();
  pair.bob.room.session.flushPendingJournals();
  for (const peer of [pair.alice, pair.bob]) {
    expect(peer.room.session.status()).toBe('ready');
    expect(peer.room.session.resourceUsage().parts).toBe(parts);
  }
  const saved = unzipSync(new Uint8Array(await bob.save()));
  expect(Object.keys(saved)).toContain('word/hdr300.xml');
  expect(Object.keys(saved)).not.toContain('word/header300.xml');
  expect(await savedXml(bob)).toEqual(await savedXml(alice));
});
