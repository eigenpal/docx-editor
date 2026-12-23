/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants edit a form that repeats one value in several content controls bound to the
// same store node (`w:dataBinding`, CT_DataBinding, ECMA-376 Part 1, §17.5.2.6). The copies sit
// in run content (CT_SdtContentRun, §17.5.2.36) and at block level (CT_SdtContentBlock,
// §17.5.2.34). Every copy follows an edit on both sides, each in the shape its position allows.
import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart, type OoxmlNode } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harnesses: ReturnType<typeof createPeerHarness>[] = [];
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  for (const harness of harnesses.splice(0)) harness.cleanup();
});

const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STORE_ID = '{11111111-2222-3333-4444-555555555555}';
const NS = 'urn:example:form';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (field: string, content: string) =>
  `<w:sdt><w:sdtPr><w:tag w:val="${field}"/>` +
  `<w:dataBinding w:prefixMappings="xmlns:n='${NS}'" w:xpath="/n:form/n:${field}" w:storeItemID="${STORE_ID}"/>` +
  `<w:text/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const inline = (label: string, field: string, text: string) =>
  `<w:p>${run(`${label}: `)}${control(field, run(text))}${run(' end')}</w:p>`;
const block = (field: string, text: string) => control(field, `<w:p>${run(text)}</w:p>`);

const BODY =
  inline('First', 'name', 'Ann') +
  block('name', 'Ann') +
  `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>` +
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${inline('Cell', 'name', 'Ann')}</w:tc></w:tr></w:tbl>` +
  inline('City', 'city', 'Leeds') +
  inline('Last', 'name', 'Ann') +
  `<w:p>${run('outside')}</w:p><w:sectPr/>`;

const fixture = () =>
  zipDocument(BODY, {
    overrides:
      '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>',
    documentRels:
      `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rId2" Type="${OFFICE}/customXml" Target="../customXml/item1.xml"/></Relationships>`,
    extraXml: {
      'customXml/item1.xml': `<n:form xmlns:n="${NS}"><n:name>Ann</n:name><n:city>Leeds</n:city></n:form>`,
      'customXml/itemProps1.xml': `<ds:datastoreItem ds:itemID="${STORE_ID}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>`,
      'customXml/_rels/item1.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/customXmlProps" Target="itemProps1.xml"/></Relationships>`,
    },
  });

function mount(options: Omit<Parameters<typeof createDocxEditor>[0], 'container'>) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

async function pairUp(clientIds?: Readonly<Record<string, number>>) {
  const options = { offlineEditing: true };
  const harness = createPeerHarness('session-bound-control-copies', options, clientIds);
  harnesses.push(harness);
  const pair = await harness.pair(fixture());
  const join = (peer: Peer, author: string) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      author,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
  };
  const alice = join(pair.alice, 'Alice');
  const bob = join(pair.bob, 'Bob');
  const flush = async () => {
    for (let round = 0; round < 3; round += 1) {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  return { pair, alice, bob, flush };
}

const lines = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');

/** The lines with every copy of the name showing `name`. */
const showing = (name: string, city = 'Leeds') => [
  `First: ${name} end`,
  name,
  `Cell: ${name} end`,
  `City: ${city} end`,
  `Last: ${name} end`,
  'outside',
];

/** Insert `text` at `offset` in line `index` through the editor's own typing command. */
function typeAt(editor: DocxEditorInstance, index: number, offset: number, text: string): void {
  const point = { paragraphId: editor.surface!.session.paragraphIds()[index]!, offset };
  editor.surface!.setSelection({ anchor: point, head: point });
  expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
}

const storeOf = (editor: DocxEditorInstance) =>
  serializeOoxmlPart(editor.surface!.session.currentPackage().parts.get('/customXml/item1.xml')!);

/**
 * What each control shows and holds, by its own node id. The nodes a rebuild creates can have
 * other ids on each side, so only the ids of the controls are compared.
 */
function byOwner(editor: DocxEditorInstance) {
  const found: [id: string, holds: string[], shows: string][] = [];
  const text = (node: OoxmlNode): string =>
    node.kind === 'textValue' ? node.value : node.children.map(text).join('');
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'contentControl') {
      const content = node.children.find((child) => child.kind === 'contentControlContent');
      const holds = content?.children ?? [];
      found.push([node.id, holds.map((child) => child.kind), holds.map(text).join('')]);
    }
    node.children.forEach(visit);
  };
  visit(editor.surface!.session.part().root);
  return found;
}

const controlIds = (editor: DocxEditorInstance) => byOwner(editor).map(([id]) => id);

function expectConverged(alice: DocxEditorInstance, bob: DocxEditorInstance): void {
  expect(byOwner(alice)).toEqual(byOwner(bob));
  const left = alice.surface!.session.currentPackage();
  const right = bob.surface!.session.currentPackage();
  expect(lines(alice)).toEqual(lines(bob));
  expect(storeOf(alice)).toBe(storeOf(bob));
  expect(packageFingerprint(left)).toBe(packageFingerprint(right));
  expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
}

test('typing in an inline, a block and a cell copy updates every copy on both sides', async () => {
  const { alice, bob, flush } = await pairUp();
  typeAt(alice, 0, 10, 'a');
  await flush();
  expectConverged(alice, bob);
  expect(lines(bob)).toEqual(showing('Anna'));
  typeAt(bob, 1, 4, 'l');
  await flush();
  expectConverged(alice, bob);
  expect(lines(alice)).toEqual(showing('Annal'));
  typeAt(alice, 2, 11, 'e');
  await flush();
  expectConverged(alice, bob);
  expect(lines(bob)).toEqual(showing('Annale'));
  expect(storeOf(bob)).toContain('<n:name>Annale</n:name>');
});

test('undo and redo move every copy and the store on both sides', async () => {
  const { alice, bob, flush } = await pairUp();
  typeAt(alice, 4, 9, 'X');
  await flush();
  expect(lines(bob)).toEqual(showing('AnnX'));
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await flush();
  expectConverged(alice, bob);
  expect(lines(bob)).toEqual(showing('Ann'));
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await flush();
  expectConverged(alice, bob);
  expect(lines(bob)).toEqual(showing('AnnX'));
  expect(storeOf(bob)).toContain('<n:name>AnnX</n:name>');
});

test('concurrent edits to a copy and to another value converge', async () => {
  const { pair, alice, bob, flush } = await pairUp();
  pair.pause();
  typeAt(alice, 0, 10, 'a');
  typeAt(bob, 3, 11, '!');
  pair.resume();
  await flush();
  expectConverged(alice, bob);
  expect(lines(alice)).toEqual(showing('Anna', 'Leeds!'));
});

// Letters typed at the same place sort by client id, so each case runs with both orders.
const ORDERS = [
  ['Alice has the lower client id', { alice: 1, bob: 2 }, 'AnnAB'],
  ['Bob has the lower client id', { alice: 2, bob: 1 }, 'AnnBA'],
] as const;

describe.each(ORDERS)('%s', (_, clientIds, both) => {
  test('concurrent edits to two copies of one value keep both letters in every copy', async () => {
    const { pair, alice, bob, flush } = await pairUp(clientIds);
    pair.pause();
    typeAt(alice, 0, 10, 'A');
    typeAt(bob, 4, 9, 'B');
    expect(lines(alice)).toEqual(showing('AnnA'));
    expect(lines(bob)).toEqual(showing('AnnB'));
    pair.resume();
    await flush();
    expectConverged(alice, bob);
    expect(lines(alice)).toEqual(showing(both));
    expect(storeOf(alice)).toContain(`<n:name>${both}</n:name>`);
    // Undo takes back only the letter of the participant who asks for it.
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    await flush();
    expectConverged(alice, bob);
    expect(lines(alice)).toEqual(showing('AnnB'));
    expect(storeOf(alice)).toContain('<n:name>AnnB</n:name>');
  });

  test('deleting the paragraph of one copy leaves the other copies with the typed letter', async () => {
    const { pair, alice, bob, flush } = await pairUp(clientIds);
    const ids = controlIds(bob);
    pair.pause();
    typeAt(alice, 0, 10, 'a');
    // From the end of the City line to the end of the last copy's line: its text and one mark.
    const [city, last] = bob.surface!.session.paragraphIds().slice(3, 5);
    bob.surface!.setSelection({
      anchor: { paragraphId: city!, offset: 'City: Leeds end'.length },
      head: { paragraphId: last!, offset: 'Last: Ann end'.length },
    });
    expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
    pair.resume();
    await flush();
    expectConverged(alice, bob);
    const left = ['First: Anna end', 'Anna', 'Cell: Anna end', 'City: Leeds end', 'outside'];
    const controls: ReturnType<typeof byOwner> = [
      [ids[0]!, ['run'], 'Anna'],
      [ids[1]!, ['paragraph'], 'Anna'],
      [ids[2]!, ['run'], 'Anna'],
      [ids[3]!, ['run'], 'Leeds'],
    ];
    expect(lines(alice)).toEqual(left);
    expect(byOwner(alice)).toEqual(controls);
    expect(storeOf(alice)).toContain('<n:name>Anna</n:name><n:city>Leeds</n:city>');
    const reopened = mount({ fonts: [] });
    reopened.load(new Uint8Array(await bob.save()));
    expect(lines(reopened)).toEqual(left);
    expect(controlIds(reopened)).toHaveLength(4);
    // The copy that Undo brings back shows the stored value, with the letter typed meanwhile.
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    await flush();
    expectConverged(alice, bob);
    expect(lines(alice)).toEqual(showing('Anna'));
    expect(controlIds(alice)).toHaveLength(5);
  });
});

test('a file saved by one participant reopens with every copy in step', async () => {
  const { alice, bob, flush } = await pairUp();
  typeAt(alice, 1, 0, 'Jo');
  await flush();
  const reopened = mount({ fonts: [] });
  reopened.load(new Uint8Array(await bob.save()));
  expect(lines(reopened)).toEqual(showing('JoAnn'));
});
