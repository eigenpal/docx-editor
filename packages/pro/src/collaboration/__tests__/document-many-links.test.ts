/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Many `w:hyperlink` elements (CT_Hyperlink, ECMA-376 Part 1, 17.16.22) in a shared document.
// The body and the header use the same relationship ids for different targets (CT_Relationship,
// Part 2, 6.5.3.4). Both peers have to show the target of the part that holds the link while
// links are added, deleted, undone, and reopened.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { relationshipTargetIn } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('many-links-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const mounted: { readonly editor: Editor; readonly container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor } of mounted.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const LINKS = 30;
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const NAMES = `xmlns:w="${W}" xmlns:r="${R}"`;

const linked = (story: string) =>
  Array.from(
    { length: LINKS },
    (_, i) =>
      `<w:p><w:hyperlink r:id="rLink${i}"><w:r><w:t>${story} ${i}</w:t></w:r></w:hyperlink></w:p>`
  );
const rels = (story: string, extra = '') =>
  strToU8(
    `<Relationships xmlns="${PACKAGE}/relationships">${extra}${Array.from(
      { length: LINKS },
      (_, i) =>
        `<Relationship Id="rLink${i}" Type="${R}/hyperlink" Target="https://${story}.example/${i}" TargetMode="External"/>`
    ).join('')}</Relationships>`
  );

const source = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
      `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/></Types>`
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
  ),
  'word/_rels/document.xml.rels': rels(
    'body',
    `<Relationship Id="rHead" Type="${R}/header" Target="header1.xml"/>`
  ),
  'word/_rels/header1.xml.rels': rels('header'),
  'word/header1.xml': strToU8(`<w:hdr ${NAMES}>${linked('header').slice(0, 2).join('')}</w:hdr>`),
  'word/document.xml': strToU8(
    `<w:document ${NAMES}><w:body><w:p><w:r><w:t>first plain</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t>second plain</w:t></w:r></w:p>${linked('body').join('')}` +
      '<w:sectPr><w:headerReference w:type="default" r:id="rHead"/></w:sectPr></w:body></w:document>'
  ),
});

function mount(input: Omit<Parameters<typeof createDocxEditor>[0], 'container'>): Editor {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ ...input, container });
  mounted.push({ editor, container });
  return editor;
}

/**
 * The text and target of each painted body link, and the targets of the header. A header link
 * has no `href` on the page while the body is open, so its target comes from the package.
 */
function links(editor: Editor): string[] {
  const { container } = mounted.find((entry) => entry.editor === editor)!;
  const pkg = editor.surface!.session.currentPackage();
  return [
    ...[...container.querySelectorAll('a[href]')].map(
      (link) => `${link.textContent} -> ${link.getAttribute('href')}`
    ),
    ...Array.from(
      { length: LINKS },
      (_, i) =>
        `header ${i} -> ${relationshipTargetIn(pkg, '/word/header1.xml', `rLink${i}`)?.target}`
    ),
  ].sort();
}

const expected = (skip?: number) =>
  [
    ...Array.from({ length: LINKS }, (_, i) => `header ${i} -> https://header.example/${i}`),
    ...Array.from({ length: LINKS }, (_, i) => `body ${i} -> https://body.example/${i}`).filter(
      (_, i) => i !== skip
    ),
  ].sort();

test('both peers keep the target of each link through concurrent edits, undo, and reopen', async () => {
  const peers = await harness.pair(source);
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  const sync = () => {
    for (const peer of [peers.alice, peers.bob]) peer.room.session.flushPendingJournals();
    for (const editor of [alice, bob]) editor.surface!.layout();
  };
  const select = (editor: Editor, index: number, start: number, end: number) => {
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: end },
    });
  };
  const both = (wanted: string[]) => {
    sync();
    for (const editor of [alice, bob]) expect(links(editor)).toEqual([...wanted].sort());
  };
  both(expected());

  // The peers cannot see each other here. Both add a link, and each one edits the text
  // of another link.
  peers.pause();
  select(alice, 10, 1, 1);
  expect(alice.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
  select(alice, 0, 0, 5);
  expect(alice.exec({ type: 'insertHyperlink', href: 'https://alice.example/' }).ok).toBe(true);
  select(bob, 1, 0, 6);
  expect(bob.exec({ type: 'insertHyperlink', href: 'https://bob.example/' }).ok).toBe(true);
  select(bob, 9, 0, 'body 7'.length);
  bob.surface!.deleteSelection();
  sync();
  expect(links(bob)).not.toContain('first -> https://alice.example/');
  peers.resume();
  const added = ['first -> https://alice.example/', 'second -> https://bob.example/'];
  const typed = (list: string[]) => list.map((link) => link.replace(/^body 8 /, 'bxody 8 '));
  both([...typed(expected(7)), ...added]);

  bob.surface!.undo();
  both([...typed(expected()), ...added]);
  bob.surface!.redo();
  both([...typed(expected(7)), ...added]);
  alice.surface!.undo();
  both([...typed(expected(7)), added[1]!]);
  alice.surface!.redo();
  both([...typed(expected(7)), ...added]);

  for (const editor of [alice, bob]) {
    const reopened = mount({ document: new Uint8Array(await editor.save()) });
    expect(links(reopened)).toEqual([...typed(expected(7)), ...added].sort());
  }
}, 30_000);
