/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A link inside an inline content control reaches the peer inside that control, and both peers
// keep one control with one `w:id` (CT_SdtPr, ECMA-376 Part 1, 17.5.2.18).

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('control-hyperlink', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

function select(editor: Editor, start: number, end = start) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

const markup = (editor: Editor) =>
  serializeOoxmlPart(mainPart(editor.surface!.session.currentPackage()));
const controls = (editor: Editor) => markup(editor).split('<w:sdt>').length - 1;
const ids = (editor: Editor) => markup(editor).split('<w:id w:val="5"/>').length - 1;

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
// `A ` + control(`value`) + ` B`: the control covers offsets 2 to 7.
const documentWith = (type: string) =>
  '<w:p>' +
  run('A ') +
  `<w:sdt><w:sdtPr><w:id w:val="5"/><w:tag w:val="value"/>${type}</w:sdtPr><w:sdtContent>` +
  run('value') +
  '</w:sdtContent></w:sdt>' +
  run(' B') +
  '</w:p>';

/** A styles part that declares the hyperlink style, which a new link then uses. */
const LINK_STYLE = {
  overrides:
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>',
  extraXml: {
    'word/styles.xml':
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>' +
      '<w:rPr><w:u w:val="single"/></w:rPr></w:style></w:styles>',
  },
};

async function connectedPair(type = '', parts?: typeof LINK_STYLE) {
  const pair = await harness.pair(zipDocument(documentWith(type), parts));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  return { pair, alice, bob, flush, converge };
}

const HREF = 'https://example.com/terms';
const LINK_IN_CONTROL = /<w:sdtContent>.*<w:hyperlink .*<\/w:hyperlink>.*<\/w:sdtContent>/;

// The link style goes on the runs in the control (`w:rStyle`, 17.3.2.29), which the peer edits.
test('a link over a whole control styles its text while the peer types in it', async () => {
  const { pair, alice, bob, flush, converge } = await connectedPair('<w:text/>', LINK_STYLE);
  pair.pause();
  select(alice, 0, 9);
  expect(alice.exec({ type: 'insertHyperlink', href: HREF }).ok).toBe(true);
  select(bob, 4);
  bob.surface!.type('Y');
  flush();
  pair.resume();
  converge();
  const styled = /<w:sdtContent><w:r><w:rPr><w:rStyle w:val="Hyperlink"\/>/;
  expect(markup(bob)).toMatch(styled);
  expect(bob.surface!.session.bodyText()).toBe('A vaYlue B');
  expect([controls(alice), controls(bob), ids(alice), ids(bob)]).toEqual([1, 1, 1, 1]);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(markup(bob)).not.toContain('w:rStyle');
  expect(bob.surface!.session.bodyText()).toContain('Y');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(markup(mount({ document: await bob.save() }))).toMatch(styled);
});

for (const mode of ['edit', 'suggest'] as const) {
  test(`${mode}: a link inside a rich text control converges while the peer types in it`, async () => {
    const { pair, alice, bob, flush, converge } = await connectedPair();
    for (const editor of [alice, bob]) {
      editor.surface!.setAuthor(editor === alice ? 'Alice' : 'Bob');
      editor.surface!.setEditingMode(mode);
    }

    pair.pause();
    select(alice, 3, 5);
    expect(alice.exec({ type: 'insertHyperlink', href: HREF }).ok).toBe(true);
    select(bob, 7);
    bob.surface!.type('Y');
    flush();
    pair.resume();
    converge();
    expect([controls(alice), controls(bob), ids(alice), ids(bob)]).toEqual([1, 1, 1, 1]);
    expect(markup(bob)).toMatch(LINK_IN_CONTROL);
    expect(markup(bob).split('<w:hyperlink ')).toHaveLength(2);

    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge();
    expect(markup(bob)).not.toContain('<w:hyperlink');
    expect(bob.surface!.session.bodyText()).toContain('Y');
    expect([controls(bob), ids(bob)]).toEqual([1, 1]);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converge();
    expect(markup(bob)).toMatch(LINK_IN_CONTROL);
    expect([controls(bob), ids(bob)]).toEqual([1, 1]);

    // What the peer saves opens with the same control and link.
    const reopened = mount({ document: await bob.save() });
    expect([controls(reopened), ids(reopened)]).toEqual([1, 1]);
    expect(markup(reopened)).toMatch(LINK_IN_CONTROL);
  });

  test(`${mode}: a refused link in a plain text control leaves the peer's edit`, async () => {
    const { pair, alice, bob, flush, converge } = await connectedPair('<w:text/>');
    for (const editor of [alice, bob]) {
      editor.surface!.setAuthor(editor === alice ? 'Alice' : 'Bob');
      editor.surface!.setEditingMode(mode);
    }

    pair.pause();
    select(alice, 3, 5);
    expect(alice.exec({ type: 'insertHyperlink', href: HREF })).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    select(bob, 4);
    bob.surface!.type('Y');
    flush();
    pair.resume();
    converge();
    expect(bob.surface!.session.bodyText()).toBe('A vaYlue B');
    expect([controls(alice), controls(bob)]).toEqual([1, 1]);
    expect(alice.exec({ type: 'undo' })).toMatchObject({ ok: false, reason: 'nothing to undo' });
  });
}
