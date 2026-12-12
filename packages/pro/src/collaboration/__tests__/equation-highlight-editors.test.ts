/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A highlight over an equation (`m:oMath`, ECMA-376 Part 1, 22.1.2.77) writes `w:highlight`
// (17.3.2.15) into the `w:rPr` of each math run (`m:r`, 22.1.2.87). In a session it reaches
// the other participant, survives a concurrent edit or delete, and undoes as one step.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('equation-highlight', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(document: Uint8Array, peer?: Peer): Editor {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    document,
    container,
    modules: peer ? [collaborationModule({ session: peer.room.session })] : [],
  });
  editors.push(editor);
  return editor;
}

const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
/** "Ratio " (offsets 0-6), an equation x + a/b (offset 6), " end" (offsets 7-11). */
const DOCUMENT = zipDocument(
  '<w:p><w:r><w:t xml:space="preserve">Ratio </w:t></w:r>' +
    `<m:oMath xmlns:m="${M}"><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>x</m:t></m:r>` +
    '<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>' +
    '</m:oMath><w:r><w:t xml:space="preserve"> end</w:t></w:r></w:p>'
);

async function pairOfEditors() {
  const pair = await harness.pair(DOCUMENT);
  pair.alice.detach();
  pair.bob.detach();
  const alice = mount(pair.alice.room.document, pair.alice);
  const bob = mount(pair.bob.room.document, pair.bob);
  const converge = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  return { alice, bob, converge };
}

function select(editor: Editor, start: number, end: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

const highlight = (editor: Editor, value: string) =>
  editor.exec({ type: 'setMarkAttr', mark: 'highlight', attr: 'val', value });

async function documentXml(editor: Editor): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The `w:highlight` value of each math run, or '-' for a run without one. */
async function mathHighlights(editor: Editor): Promise<string[]> {
  return [...(await documentXml(editor)).matchAll(/<m:r>(.*?)<\/m:r>/g)].map(
    (match) => /<w:highlight w:val="(\w+)"/.exec(match[1]!)?.[1] ?? '-'
  );
}

test('a highlight over an equation reaches the other participant and undoes there too', async () => {
  const { alice, bob, converge } = await pairOfEditors();
  select(alice, 0, 11);
  expect(highlight(alice, 'yellow').ok).toBe(true);
  // Bob types after the equation at the same time.
  select(bob, 11, 11);
  expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  converge();
  expect(await mathHighlights(bob)).toEqual(['yellow', 'yellow', 'yellow']);
  expect(await documentXml(bob)).toContain('end!');

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await mathHighlights(bob)).toEqual(['-', '-', '-']);
  expect(await documentXml(bob)).toContain('end!');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(await mathHighlights(bob)).toEqual(['yellow', 'yellow', 'yellow']);

  // The saved highlight survives a reopen.
  const reopened = mount(new Uint8Array(await bob.save()));
  expect(await mathHighlights(reopened)).toEqual(['yellow', 'yellow', 'yellow']);
});

test('a highlight and a concurrent delete of the equation converge', async () => {
  const { alice, bob, converge } = await pairOfEditors();
  select(alice, 0, 11);
  expect(highlight(alice, 'yellow').ok).toBe(true);
  select(bob, 6, 7);
  expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
  converge();
  const xml = await documentXml(alice);
  expect(xml).not.toContain('<m:oMath');
  expect(xml).toContain('w:val="yellow"');
  // Undo of the highlight leaves Bob's delete in place.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await documentXml(bob)).not.toContain('<m:oMath');
  expect(await documentXml(bob)).not.toContain('w:val="yellow"');
});

test('no highlight against a concurrent highlight, then undo, keeps one w:rPr per math run', async () => {
  // `CT_R` (22.1.2.87) and each `CT_*Pr` hold at most one `w:rPr` and one `m:ctrlPr`.
  const { alice, bob, converge } = await pairOfEditors();
  select(alice, 0, 11);
  highlight(alice, 'yellow');
  converge();
  select(alice, 0, 11);
  select(bob, 0, 11);
  expect(highlight(alice, 'none').ok).toBe(true);
  expect(highlight(bob, 'red').ok).toBe(true);
  converge();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  const xml = await documentXml(bob);
  for (const [, run] of xml.matchAll(/<m:r>(.*?)<\/m:r>/g))
    expect(run!.match(/<w:rPr[ />]/g)?.length ?? 0).toBeLessThanOrEqual(1);
  for (const [, property] of xml.matchAll(/<m:fPr>(.*?)<\/m:fPr>/g))
    expect(property!.match(/<m:ctrlPr[ />]/g)?.length ?? 0).toBeLessThanOrEqual(1);
});
