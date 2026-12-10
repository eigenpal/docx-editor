/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants edit two-way bound plain text controls (`w:dataBinding`, ECMA-376 Part 1,
// §17.5.2.6; `w:text`, §17.5.2.44). The typed value and its store write reach the other
// participant, concurrent edits converge, undo and redo replay both sides, and the store value
// survives a save and reopen.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { strFromU8, unzipSync } from 'fflate';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('session-bound-value-write-back', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STORE_ID = '{11111111-2222-3333-4444-555555555555}';
const NS = 'urn:example:form';
const STORE_PART = '/customXml/item1.xml';

function bound(tag: string, xpath: string, text: string): string {
  return (
    `<w:p><w:r><w:t xml:space="preserve">${tag}: </w:t></w:r>` +
    `<w:sdt><w:sdtPr><w:tag w:val="${tag}"/>` +
    `<w:dataBinding w:prefixMappings="xmlns:ns0='${NS}'" w:xpath="${xpath}" w:storeItemID="${STORE_ID}"/>` +
    `<w:text/></w:sdtPr><w:sdtContent><w:r><w:t>${text}</w:t></w:r></w:sdtContent></w:sdt>` +
    `<w:r><w:t xml:space="preserve"> end</w:t></w:r></w:p>`
  );
}

const fixture = () =>
  zipDocument(
    bound('Name', '/ns0:form/ns0:name', 'Ann') +
      bound('Copy', '/ns0:form/ns0:name', 'Ann') +
      bound('City', '/ns0:form/ns0:city', 'Leeds') +
      '<w:p><w:r><w:t>outside</w:t></w:r></w:p><w:sectPr/>',
    {
      overrides:
        '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>',
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId2" Type="${OFFICE}/customXml" Target="../customXml/item1.xml"/></Relationships>`,
      extraXml: {
        'customXml/item1.xml': `<ns0:form xmlns:ns0="${NS}"><ns0:name>Ann</ns0:name><ns0:city>Leeds</ns0:city></ns0:form>`,
        'customXml/itemProps1.xml': `<ds:datastoreItem ds:itemID="${STORE_ID}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>`,
        'customXml/_rels/item1.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/customXmlProps" Target="itemProps1.xml"/></Relationships>`,
      },
    }
  );

function mount(peer: Peer, author: string) {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    author,
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  return editor;
}

async function pairUp() {
  const pair = await harness.pair(fixture());
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  const flush = async () => {
    for (let round = 0; round < 3; round += 1) {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  return { pair, alice, bob, flush };
}

function lines(editor: DocxEditorInstance): string[] {
  return editor.surface!.session.bodyText().split('\n');
}

function caretAt(editor: DocxEditorInstance, prefix: string, offset: number): void {
  const index = lines(editor).findIndex((line) => line.startsWith(prefix));
  expect(index).toBeGreaterThanOrEqual(0);
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  const point = { paragraphId, offset };
  editor.surface!.setSelection({ anchor: point, head: point });
}

function store(editor: DocxEditorInstance): string {
  const part = editor.surface!.session.currentPackage().parts.get(STORE_PART);
  return part ? serializeOoxmlPart(part) : '';
}

function expectConverged(alice: DocxEditorInstance, bob: DocxEditorInstance) {
  const left = alice.surface!.session.currentPackage();
  const right = bob.surface!.session.currentPackage();
  expect(lines(alice)).toEqual(lines(bob));
  expect(store(alice)).toBe(store(bob));
  expect(packageFingerprint(left)).toBe(packageFingerprint(right));
  expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
}

test('a typed value and its store write reach the other participant', async () => {
  const { alice, bob, flush } = await pairUp();
  caretAt(alice, 'City', 11);
  expect(alice.exec({ type: 'insertText', text: 'shire' }).ok).toBe(true);
  await flush();
  expectConverged(alice, bob);
  expect(lines(bob)).toContain('City: Leedsshire end');
  expect(store(bob)).toContain('<ns0:city>Leedsshire</ns0:city>');
});

test('the other control bound to the same node follows on both participants', async () => {
  const { alice, bob, flush } = await pairUp();
  caretAt(bob, 'Name', 9);
  expect(bob.exec({ type: 'insertText', text: 'e' }).ok).toBe(true);
  await flush();
  expectConverged(alice, bob);
  expect(lines(alice).slice(0, 2)).toEqual(['Name: Anne end', 'Copy: Anne end']);
  expect(store(alice)).toContain('<ns0:name>Anne</ns0:name>');
});

test('concurrent edits to two bound controls converge with both store values', async () => {
  const { pair, alice, bob, flush } = await pairUp();
  pair.pause();
  caretAt(alice, 'Name', 9);
  expect(alice.exec({ type: 'insertText', text: 'a' }).ok).toBe(true);
  caretAt(bob, 'City', 11);
  expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  pair.resume();
  await flush();
  expectConverged(alice, bob);
  expect(store(alice)).toContain('<ns0:name>Anna</ns0:name>');
  expect(store(alice)).toContain('<ns0:city>Leeds!</ns0:city>');
});

test('concurrent edits to the same bound control converge, with the store matching the text', async () => {
  const { pair, alice, bob, flush } = await pairUp();
  pair.pause();
  caretAt(alice, 'City', 11);
  expect(alice.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
  caretAt(bob, 'City', 6);
  expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
  pair.resume();
  await flush();
  expectConverged(alice, bob);
  const city = lines(alice).find((line) => line.startsWith('City'))!;
  const value = city.slice('City: '.length, -' end'.length);
  expect(value).toContain('A');
  expect(value).toContain('B');
  expect(store(alice)).toContain(`<ns0:city>${value}</ns0:city>`);
});

test('undo and redo replay the control and the store on both participants', async () => {
  const { alice, bob, flush } = await pairUp();
  caretAt(alice, 'City', 11);
  expect(alice.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
  await flush();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await flush();
  expectConverged(alice, bob);
  expect(store(bob)).toContain('<ns0:city>Leeds</ns0:city>');
  expect(lines(bob)).toContain('City: Leeds end');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await flush();
  expectConverged(alice, bob);
  expect(store(bob)).toContain('<ns0:city>LeedsX</ns0:city>');
});

test('deleting the paragraph while the other participant types in its control converges', async () => {
  const { pair, alice, bob, flush } = await pairUp();
  pair.pause();
  caretAt(alice, 'City', 11);
  expect(alice.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
  const index = lines(bob).findIndex((line) => line.startsWith('City'));
  const paragraphId = bob.surface!.session.paragraphIds()[index]!;
  const end = lines(bob)[index]!.length;
  bob.surface!.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: end },
  });
  bob.exec({ type: 'deleteText' });
  pair.resume();
  await flush();
  expectConverged(alice, bob);
});

test('the store value survives a save and reopen', async () => {
  const { alice, bob, flush } = await pairUp();
  caretAt(alice, 'City', 11);
  expect(alice.exec({ type: 'insertText', text: ' West' }).ok).toBe(true);
  await flush();
  const bytes = new Uint8Array(await bob.save());
  expect(strFromU8(unzipSync(bytes)['customXml/item1.xml']!)).toContain(
    '<ns0:city>Leeds West</ns0:city>'
  );
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const reopened = createDocxEditor({ container, fonts: [] });
  editors.push(reopened);
  reopened.load(bytes);
  expect(lines(reopened)).toContain('City: Leeds West end');
});
