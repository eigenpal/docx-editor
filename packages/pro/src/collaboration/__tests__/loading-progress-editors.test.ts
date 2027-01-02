/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The loading progress in two collaborating editors. Each editor reports its own open: Alice's
// bar moves while her later pages load, and Bob, who opened first, sees none. Edits from both
// during that time reach both, move the progress forward only, and leave it at null at the end.
//
// A SYMBOL field (ECMA-376 Part 1 §17.16.5.61) in w:fldSimple (CT_SimpleField, §17.16.19) names
// a font. The test holds that font request, so Alice's open stays pending at a known block.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

type Editor = ReturnType<typeof createDocxEditor>;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const paras = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => para(`Body ${from + index}`)).join('');
/** Past the 64 blocks of the first layout. */
const HELD_AT = 70;
/** A part outside the body takes the file past the size that opens in slices. */
const FILLER = `<filler>${Array.from({ length: 9000 }, (_, line) => `<l>filler line ${line} with a little ordinary sentence text.</l>`).join('')}</filler>`;
const BYTES = zipDocument(
  paras(0, HELD_AT) +
    `<w:p><w:fldSimple w:instr='SYMBOL 74 \\f "Held Face"'><w:r><w:t>J</w:t></w:r></w:fldSimple></w:p>` +
    paras(HELD_AT + 1, 300) +
    '<w:sectPr/>',
  { extraXml: { 'customXml/item1.xml': FILLER } }
);

async function until(check: () => boolean, timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const progress = (editor: Editor) => editor.snapshot().loadingProgress ?? null;
const ids = (editor: Editor) => editor.surface!.session.paragraphIds();
const text = (editor: Editor) => editor.surface!.session.storyText({ kind: 'body' }) ?? '';
const typeAt = (editor: Editor, index: number, value: string) => {
  const at = { paragraphId: ids(editor)[index]!, offset: 0 };
  editor.surface!.setSelection({ anchor: at, head: at });
  expect(editor.exec({ type: 'insertText', text: value }).ok).toBe(true);
};

test('each editor reports its own loading progress while both participants edit', async () => {
  const harness = createPeerHarness('loading-progress', { offlineEditing: true });
  cleanups.push(() => harness.cleanup());
  const pair = await harness.pair(BYTES);
  const asked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const mount = (peer: Peer, hold: boolean) => {
    peer.detach();
    const container = document.body.appendChild(document.createElement('div'));
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
      fonts: hold
        ? async (request: { readonly families: readonly string[] }) => {
            if (!request.families.includes('Held Face')) return undefined;
            asked.resolve();
            await release.promise;
            return undefined;
          }
        : [],
    });
    cleanups.push(() => (editor.destroy(), container.remove()));
    return editor;
  };
  const bob = mount(pair.bob, false);
  await until(() => bob.surface !== null && progress(bob) === null);
  const alice = mount(pair.alice, true);
  const heard: (number | null)[] = [];
  alice.on('change', () => heard.push(progress(alice)));
  alice.on('selectionChange', () => heard.push(progress(alice)));
  const converged = () => {
    for (const peer of [pair.alice, pair.bob]) peer.room.session.flushPendingJournals();
    const [left, right] = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
    expect(packageFingerprint(right!)).toBe(packageFingerprint(left!));
    expect(saveReopenDigest(right!)).toEqual(saveReopenDigest(left!));
  };
  try {
    await asked.promise;
    await until(() => progress(alice) !== null);
    const started = progress(alice)!;
    expect(started).toBeLessThan(1);
    expect(progress(bob)).toBeNull();

    // Both edit while Alice's later pages still load.
    typeAt(bob, 200, 'Bob ');
    typeAt(alice, 2, 'Alice ');
    converged();
    expect(text(alice)).toContain('\nBob Body 200\n');
    expect(text(bob)).toContain('\nAlice Body 2\n');
    expect(progress(alice)).toBeGreaterThanOrEqual(started);
    expect(progress(bob)).toBeNull();

    // Undo and redo, and a deletion by Bob of text that Alice has no pages for.
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    bob.surface!.setSelection({
      anchor: { paragraphId: ids(bob)[120]!, offset: 0 },
      head: { paragraphId: ids(bob)[280]!, offset: 0 },
    });
    expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
    converged();
    expect(text(alice)).not.toContain('\nBody 150\n');
    expect(progress(alice)).toBeGreaterThanOrEqual(started);
  } finally {
    release.resolve();
  }
  await until(() => heard.at(-1) === null && progress(alice) === null);
  const values = heard.filter((value) => value !== null);
  expect(values).toEqual([...values].sort((a, b) => a - b));
  expect(progress(bob)).toBeNull();
  converged();
  expect(text(alice)).toBe(text(bob));
}, 60_000);
