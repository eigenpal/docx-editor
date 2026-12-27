/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A w:footnoteReference (§17.11.14) or w:endnoteReference (§17.11.7)
// uses CT_FtnEdnRef. Match its w:id (ST_DecimalNumber, §17.18.10) to
// the w:footnote (§17.11.10) or w:endnote (§17.11.2), both CT_FtnEdn.
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import {
  diagnoseNoteReferences,
  findNoteById,
  noteIdOf,
  noteKindOf,
  noteReferenceKindOf,
  readOoxmlPackage,
  resolveNotesPart,
  type OoxmlNode,
  type OoxmlPackage,
  type StoryScope,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { closePeers, para, peer, run } from './document-field-peers.ts';
import * as Y from 'yjs';
import { applyPackageUpdate } from '../../../../core/src/store/store/tree-package-update.ts';
import { readCollaborationDocument } from '../document-session.ts';
import {
  BODY,
  W,
  R,
  REL,
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

type Kind = 'footnote' | 'endnote';
const room = createPeerHarness('converted-note-redo', { offlineEditing: true });
afterEach(() => {
  setSystemTime();
  closePeers();
  room.cleanup();
});

function first(peer: Peer, kind: OoxmlNode['kind']) {
  const part = peer.store.partFor(BODY);
  if (part) {
    let found: OoxmlNode | undefined;
    walk(part.root, (node) => {
      if (node.kind === kind && !found) found = node;
    });
    if (found) return found;
  }
  throw new Error('Missing ' + kind);
}

function change(peer: Peer, op: TreeDocOp) {
  expect(peer.room.session.gateOperations([op], BODY)).toBeFalsy();
  const result = peer.store.applyLifecycleOp(op);
  if (!result.ok) throw new Error(result.reason);
  peer.port.flushPendingJournals();
}

function insert(peer: Peer, kind: Kind, index = 0) {
  change(peer, {
    op: 'insertNote',
    noteKind: kind,
    paragraphId: room.paragraphIdAt(peer, index),
    offset: 0,
  });
}

function convert(peer: Peer, fromKind: Kind): Kind {
  const noteId = noteIdOf(first(peer, 'noteReference'));
  if (noteId === null) throw new Error('Missing note ID');
  change(peer, { op: 'convertNote', fromKind, noteId });
  return fromKind === 'footnote' ? 'endnote' : 'footnote';
}

function check(pkg: OoxmlPackage, kind?: Kind, text = ' ', count = 1) {
  const links: [Kind, number | null][] = [];
  const bodies: [string, number | null, string][] = [];
  for (const part of pkg.parts.values()) {
    walk(part.root, (node) => {
      if (node.kind === 'noteReference') links.push([noteReferenceKindOf(node)!, noteIdOf(node)]);
      if (node.kind === 'note' && (noteIdOf(node) ?? 0) > 0)
        bodies.push([noteKindOf(node)!, noteIdOf(node), nodeText(node)]);
    });
  }
  expect(links).toHaveLength(kind ? count : 0);
  expect(bodies).toHaveLength(kind ? 1 : 0);
  if (!kind) return;
  for (const [type, id] of links) {
    expect(type).toBe(kind);
    expect(id).toBeGreaterThan(0);
    expect(bodies).toContainEqual([type, id, text]);
    const part = resolveNotesPart(pkg, type);
    expect(part && findNoteById(part.root, id!)).toBeTruthy();
  }
}

function verify(alice: Peer, bob: Peer, kind?: Kind, text?: string) {
  return verifyViews(alice, bob, (pkg) => check(pkg, kind, text));
}

async function verifyViews(alice: Peer, bob: Peer, inspect: (pkg: OoxmlPackage) => void) {
  const fresh = await room.joinDetached(alice, 'fresh');
  for (const peer of [alice, bob, fresh]) {
    room.expectConverged(alice, peer);
    inspect(room.packageOf(peer));
    const saved = readOoxmlPackage(await readCollaborationDocument(peer.ydoc));
    if (!saved.ok) throw new Error(saved.reason);
    inspect(saved.package);
  }
  room.leave(fresh);
}

// A reference can share a body with a reference in the same w:p
// (CT_P, §17.3.1.22). w:footnotes (CT_Footnotes, §17.11.15) contains
// the bodies in the Footnotes part (§11.3.7).
function footnotes(layout: 'shared' | 'pair' | 'one' | 'zero', body?: (ref: string) => string) {
  const mark = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
  const note = (id: number) =>
    `<w:footnote w:id="${id}"><w:p><w:r><w:t>Report</w:t></w:r></w:p></w:footnote>`;
  const first = layout === 'one' ? 1 : layout === 'zero' ? 0 : 2;
  return zipDocument(
    body?.(mark(first)) ??
      `<w:p>${mark(first)}${layout === 'shared' ? mark(first) : ''}</w:p><w:p>${layout === 'pair' ? mark(5) : ''}</w:p><w:p/>`,
    {
      overrides:
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
      extraXml: {
        'word/footnotes.xml': `<w:footnotes xmlns:w="${W}">${note(first)}${layout === 'pair' ? note(5) : ''}</w:footnotes>`,
      },
    }
  );
}

function remove(peer: Peer, start: number) {
  room.apply(peer, [
    { op: 'deleteText', paragraphId: room.paragraphIdAt(peer, 0), start, end: start + 1 },
  ]);
}

function review(peer: Peer, noteKind: Kind, offset = 0) {
  const scope: StoryScope = { kind: 'notesPart', noteKind };
  const body = peer.store.partFor(scope)!;
  const note = body.root.children.find(
    (child) => child.kind === 'note' && (noteIdOf(child) ?? 0) > 0
  );
  if (!note || note.kind !== 'note') throw new Error('Missing note');
  const paragraphId = note.children.find((child) => child.kind === 'paragraph')!.id;
  room.apply(peer, [{ op: 'insertText', paragraphId, offset, text: 'Review' }], scope);
}

test('redo can delete one shared reference when another still points to the converted note', async () => {
  const { alice, bob } = await room.pair(footnotes('shared'));
  remove(alice, 0);
  expect(alice.room.session.undo()).toBe(true);
  const target = convert(bob, 'footnote');
  review(bob, target);
  expect(alice.room.session.redo()).toBe(true);
  await verify(alice, bob, target, 'ReviewReport');
});

test('a deletion can leave the peer reference that took the same number', async () => {
  const { alice, bob } = await room.pair(footnotes('one'));
  remove(alice, 0);
  insert(bob, 'footnote', 1);
  review(bob, 'footnote');
  expect(alice.room.session.undo()).toBe(true);
  const target = convert(bob, 'footnote');
  expect(alice.room.session.redo()).toBe(true);
  await verify(alice, bob, target, 'Review ');
});

test('redo distinguishes a conversion from a deletion in the same step', async () => {
  const { alice, bob } = await room.pair(footnotes('pair'));
  const history = alice.room.session;
  const step = history.beginUndoGroup();
  remove(alice, 0);
  convert(alice, 'footnote');
  step.end();
  convert(bob, 'endnote');
  review(bob, 'footnote');
  await verify(alice, bob, 'footnote', 'ReviewReport');
  expect(history.undo()).toBe(true);
  // Redo removes the first reference. It must not suppress the second link.
  expect(history.canRedo()).toBe(true);
  expect(history.redo()).toBe(true);
  await verify(alice, bob, 'footnote', 'ReviewReport');
});

test('redo finds a surviving reference beyond the diagnostic scan limit', async () => {
  // A w:r (CT_R, §17.3.2.25) can contain a w:tab (CT_Empty, §17.3.3.32).
  // Each w:p and its three segments charge four visits to the scan.
  const paragraph = '<w:p><w:r><w:t>x</w:t><w:tab/><w:t>y</w:t></w:r></w:p>';
  const bytes = footnotes(
    'one',
    (ref) => '<w:p>' + ref + '</w:p>' + paragraph.repeat(5100) + '<w:p>' + ref + '</w:p>'
  );
  const { alice, bob } = await room.pair(bytes);
  expect(diagnoseNoteReferences(room.packageOf(alice))).toContainEqual({
    code: 'note-reference-scan-truncated',
  });
  const firstId = first(alice, 'noteReference').id;
  remove(alice, 0);
  const remaining = first(alice, 'noteReference').id;
  expect(remaining).not.toBe(firstId);
  const history = alice.room.session;
  expect(history.undo()).toBe(true);
  expect(history.canRedo()).toBe(true);
  expect(history.redo()).toBe(true);
  for (const peer of [alice, bob]) expect(first(peer, 'noteReference').id).toBe(remaining);
  await verify(alice, bob, 'footnote', 'Report');
}, 90_000);

test('redo can still delete a simple field with a reference in its result', async () => {
  // w:fldSimple (CT_SimpleField, §17.16.19) is one editable atom.
  const bytes = footnotes(
    'one',
    (ref) => '<w:p><w:fldSimple w:instr="REF a">' + ref + '</w:fldSimple></w:p><w:p/>'
  );
  const { alice, bob } = await room.pair(bytes);
  const verifyField = (present: boolean) =>
    verifyViews(alice, bob, (pkg) => {
      const found: string[] = [];
      walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
        if (node.kind === 'fldSimple' || node.kind === 'noteReference') found.push(node.kind);
      });
      expect(found).toEqual(present ? ['fldSimple', 'noteReference'] : []);
      if (present) check(pkg, 'footnote', 'Report');
    });
  remove(alice, 0);
  const history = alice.room.session;
  await verifyField(false);
  expect(history.undo()).toBe(true);
  await verifyField(true);
  expect(history.canRedo()).toBe(true);
  expect(history.redo()).toBe(true);
  await verifyField(false);
  expect(history.undo()).toBe(true);
  await verifyField(true);
});

test('redo can remove both references when the step also removes the converted note', async () => {
  const { alice, bob } = await room.pair(footnotes('shared'));
  const history = alice.room.session;
  const step = history.beginUndoGroup();
  convert(alice, 'footnote');
  remove(alice, 1);
  remove(alice, 0);
  step.end();
  await verify(alice, bob);
  expect(history.undo()).toBe(true);
  remove(bob, 0);
  await verify(alice, bob, 'footnote', 'Report');
  expect(history.canRedo()).toBe(true);
  expect(history.redo()).toBe(true);
  await verify(alice, bob);
});

test('redo can convert a shared note when a third reference remains', async () => {
  const { alice, bob } = await room.pair(
    footnotes('one', (ref) => '<w:p>' + ref + ref + ref + '</w:p><w:p/>')
  );
  const history = alice.room.session;
  const step = history.beginUndoGroup();
  convert(alice, 'footnote');
  remove(alice, 2);
  step.end();
  expect(history.undo()).toBe(true);
  remove(bob, 0);
  expect(history.canRedo()).toBe(true);
  expect(history.redo()).toBe(true);
  await verify(alice, bob, 'endnote', 'Report');
});

// Inline w:sdt (CT_SdtRun, §17.5.2.31) and block w:sdt (CT_SdtBlock,
// §17.5.2.29) store w:sdtContent (CT_SdtContentRun, §17.5.2.36, or
// CT_SdtContentBlock, §17.5.2.34). w:sdtPr (CT_SdtPr, §17.5.2.38)
// selects a plain text control with w:text (CT_SdtText, §17.5.2.44).
function controlWithNote(block: boolean) {
  return footnotes('one', (ref) => {
    const content = '<w:r><w:t>q</w:t></w:r>' + ref;
    const control =
      '<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent>' +
      (block ? '<w:p>' + content + '</w:p>' : content) +
      '</w:sdtContent></w:sdt>';
    return (block ? control : '<w:p><w:r><w:t>x</w:t></w:r>' + control + '</w:p>') + '<w:p/>';
  });
}

function fillControl(peer: Peer) {
  room.apply(peer, [
    { op: 'setContentControlValue', controlId: first(peer, 'contentControl').id, value: 'new' },
  ]);
}

for (const block of [false, true]) {
  test(`redo restores the control value and the following edit (block ${block})`, async () => {
    const { alice, bob } = await room.pair(controlWithNote(block));
    const history = alice.room.session;
    setSystemTime(new Date(1800000111222));
    fillControl(alice);
    setSystemTime(new Date(1800000114222));
    room.apply(alice, [
      { op: 'insertText', paragraphId: room.paragraphIdAt(alice, 1), offset: 0, text: 'Z' },
    ]);
    setSystemTime();
    const documentText = block ? 'newZ' : 'xnewZ';
    const inspect = (pkg: OoxmlPackage) => {
      expect(nodeText(pkg.parts.get(pkg.mainDocumentPart)!.root)).toBe(documentText);
      const part = resolveNotesPart(pkg, 'footnote')!;
      expect(nodeText(findNoteById(part.root, 1)!)).toBe('Report');
    };
    await verifyViews(alice, bob, inspect);
    expect(history.undo()).toBe(true);
    expect(history.undo()).toBe(true);
    await verify(alice, bob, 'footnote', 'Report');
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toBe(true);
    expect(history.redo()).toBe(true);
    await verifyViews(alice, bob, inspect);
  });
}

test('redo can remove a reference to note zero', async () => {
  const { alice, bob } = await room.pair(footnotes('zero'));
  const verifyLinks = (ids: number[]) =>
    verifyViews(alice, bob, (pkg) => {
      const links: (number | null)[] = [];
      walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
        if (node.kind !== 'noteReference') return;
        expect(noteReferenceKindOf(node)).toBe('footnote');
        links.push(noteIdOf(node));
      });
      expect(links).toEqual(ids);
    });
  remove(alice, 0);
  await verifyLinks([]);
  expect(alice.room.session.undo()).toBe(true);
  await verifyLinks([0]);
  expect(alice.room.session.redo()).toBe(true);
  await verifyLinks([]);
});

test('redo of a second local conversion follows the restored reference across history steps', async () => {
  const { alice, bob } = await room.pair(footnotes('shared'));
  const history = alice.room.session;
  const firstStep = history.beginUndoGroup();
  convert(alice, 'footnote');
  firstStep.end();
  const secondStep = history.beginUndoGroup();
  convert(alice, 'endnote');
  remove(alice, 1);
  secondStep.end();
  await verify(alice, bob, 'footnote', 'Report');
  for (let cycle = 0; cycle < 3; cycle++) {
    expect(history.undo()).toBe(true);
    expect(history.undo()).toBe(true);
    await verifyViews(alice, bob, (pkg) => {
      check(pkg, 'footnote', 'Report', 2);
      expect(findNoteById(resolveNotesPart(pkg, 'footnote')!.root, 2)).toBeDefined();
    });
    expect(history.redo()).toBe(true);
    await verifyViews(alice, bob, (pkg) => check(pkg, 'endnote', 'Report', 2));
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toBe(true);
    await verify(alice, bob, 'footnote', 'Report');
  }
});

// The model can reuse the same run while changing w:id on its reference
// (CT_FtnEdnRef, §17.11.14). The next edit must use the shared identity.
async function editorPair(docx: Uint8Array) {
  const alice = await peer('alice', undefined, docx);
  const bob = await peer('bob', alice);
  function inspect(pkg: OoxmlPackage) {
    const text: string[] = [];
    const links: string[] = [];
    walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
      if (node.kind === 'paragraph') text.push('');
      if (node.kind === 'noteReference') {
        const id = noteIdOf(node)!;
        expect(noteReferenceKindOf(node)).toBe('footnote');
        const target = findNoteById(resolveNotesPart(pkg, 'footnote')!.root, id);
        expect(nodeText(target!)).toBe('Report');
        text[text.length - 1] += '[' + id + ']';
        links.push(node.id);
      }
      if (node.kind === 'textValue') text[text.length - 1] += node.value;
    });
    return { text, links };
  }
  function send() {
    alice.session.flushPendingJournals();
    // Deliver only Alice's writes. An update in the other direction
    // would refresh Alice's view and mask a stale reference ID.
    Y.applyUpdate(
      bob.ydoc,
      Y.encodeStateAsUpdate(alice.ydoc, Y.encodeStateVector(bob.ydoc)),
      'relay'
    );
  }
  async function verify(expected: string[]) {
    send();
    const fresh = await peer('fresh', alice);
    for (const { editor, session } of [alice, bob, fresh]) {
      expect(session.statusSnapshot().status).toBe('ready');
      expect(inspect(editor.surface!.session.currentPackage()).text).toEqual(expected);
      const saved = readOoxmlPackage(new Uint8Array(await editor.save()));
      if (!saved.ok) throw new Error(saved.reason);
      expect(inspect(saved.package).text).toEqual(expected);
    }
    fresh.destroy();
  }
  function replace(docx: Uint8Array) {
    expect(alice.editor.exec({ type: 'replaceDocument', docx }).ok).toBe(true);
    send();
  }
  const links = (p: typeof alice) => inspect(p.editor.surface!.session.currentPackage()).links;
  return { alice, bob, verify, send, replace, links };
}

const five = '<w:r><w:footnoteReference w:id="5"/></w:r>';
test('deleting one reference keeps the other link through the next replacement', async () => {
  const aa = run('aa'),
    bb = run('bb'),
    cc = run('cc');
  const { alice, bob, verify, send, replace, links } = await editorPair(
    footnotes('pair', (two) => para(two + five) + para(aa + bb + cc) + para(''))
  );
  replace(footnotes('pair', (two) => para(bb + aa) + para(five + cc) + para(two) + para('')));
  const surface = alice.editor.surface!;
  const paragraphId = surface.session.paragraphIds()[2]!;
  surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 1 } });
  expect(surface.deleteSelection()).toBe(true);
  send();
  expect(links(alice)).toEqual(links(bob));
  replace(footnotes('pair', (two) => para(five + aa + bb) + para(two) + para(cc) + para('')));
  const after = ['[5]aabb', '[2]', 'cc', ''];
  await verify(after);
  expect(alice.session.undo()).toBe(true);
  await verify(['bbaa', '[5]cc', '', '']);
  expect(alice.session.redo()).toBe(true);
  await verify(after);
}, 30_000);

test('redo keeps a reference that takes the number of another link', async () => {
  const alpha = run('Alpha clause.'),
    beta = run('Beta clause.');
  const { alice, verify, replace } = await editorPair(
    footnotes('pair', (two) => para(alpha + two) + para(beta + five))
  );
  replace(footnotes('pair', () => para(alpha + five) + para(beta)));
  const after = ['Alpha clause.[5]', 'Beta clause.'];
  await verify(after);
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(alice.session.undo()).toBe(true);
    await verify(['Alpha clause.[2]', 'Beta clause.[5]']);
    expect(alice.session.canRedo()).toBe(true);
    expect(alice.session.redo()).toBe(true);
    await verify(after);
  }
}, 30_000);

// A replacement can reuse a note under another number and edit its text.
// Give each body distinct text. Endnotes use w:endnotes (CT_Endnotes,
// §17.11.8) in the Endnotes part (§11.3.4).
function reports(body: string, mixed = false) {
  const notes = (kind: Kind, ids: number[]) =>
    `<w:${kind}s xmlns:w="${W}">` +
    ids.map((id) => `<w:${kind} w:id="${id}">${para(run('Report' + id))}</w:${kind}>`).join('') +
    `</w:${kind}s>`;
  const parts = ['footnotes', ...(mixed ? ['endnotes'] : [])];
  return zipDocument(body, {
    overrides: parts
      .map(
        (part) =>
          `<Override PartName="/word/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${part}+xml"/>`
      )
      .join(''),
    documentRels:
      `<Relationships xmlns="${REL}">` +
      parts
        .map(
          (part, i) => `<Relationship Id="rId${i + 1}" Type="${R}/${part}" Target="${part}.xml"/>`
        )
        .join('') +
      '</Relationships>',
    extraXml: {
      'word/footnotes.xml': notes('footnote', mixed ? [2] : [2, 5]),
      ...(mixed ? { 'word/endnotes.xml': notes('endnote', [3]) } : {}),
    },
  });
}

function replaceReports(peer: Peer, bytes: Uint8Array) {
  const next = readOoxmlPackage(bytes);
  if (!next.ok) throw new Error(next.reason);
  const result = applyPackageUpdate(peer.store, next.package);
  if (!result.ok) throw new Error(result.reason);
  peer.port.flushPendingJournals();
}

function verifyReports(alice: Peer, bob: Peer, expected: string[]) {
  return verifyViews(alice, bob, (pkg) => {
    const text: string[] = [];
    walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
      if (node.kind === 'paragraph') text.push('');
      if (node.kind === 'textValue') text[text.length - 1] += node.value;
      if (node.kind !== 'noteReference') return;
      const kind = noteReferenceKindOf(node)!;
      const target = findNoteById(resolveNotesPart(pkg, kind)!.root, noteIdOf(node)!)!;
      text[text.length - 1] += `[${kind} ${nodeText(target)}]`;
    });
    expect(text).toEqual(expected);
  });
}

const two = '<w:r><w:footnoteReference w:id="2"/></w:r>';
test('redo restores the original text when a replacement reuses a converted endnote', async () => {
  const three = '<w:r><w:endnoteReference w:id="3"/></w:r>';
  const bytes = reports(
    para(run('Alpha') + three) + para(run('Beta') + two) + para(run('End')),
    true
  );
  const { alice, bob } = await room.pair(bytes);
  const history = alice.room.session;
  const initial = ['Alpha[endnote Report3]', 'Beta[footnote Report2]', 'End'];
  const converted = ['Alpha', 'Beta[endnote Report2]', 'End'];
  const step = history.beginUndoGroup();
  change(alice, { op: 'convertNote', fromKind: 'footnote', noteId: 2 });
  step.end();
  const deletion = history.beginUndoGroup();
  remove(alice, 5);
  deletion.end();
  await verifyReports(alice, bob, converted);
  const replacement = history.beginUndoGroup();
  replaceReports(alice, bytes);
  replacement.end();
  await verifyReports(alice, bob, initial);
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(history.undo()).toBe(true);
    await verifyReports(alice, bob, converted);
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toBe(true);
    await verifyReports(alice, bob, initial);
  }
}, 30_000);

test('one step can replace a reference and then convert its new target', async () => {
  const { alice, bob } = await room.pair(
    reports(para(run('aa') + two) + para(run('c') + two + five + run('b')))
  );
  const history = alice.room.session;
  const group = history.beginUndoGroup();
  replaceReports(alice, reports(para(run('aa') + five) + para(run('c') + two + run('b'))));
  change(alice, { op: 'convertNote', fromKind: 'footnote', noteId: 5 });
  group.end();
  const after = ['aa[endnote Report5]', 'c[footnote Report2]b'];
  await verifyReports(alice, bob, after);
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(history.undo()).toBe(true);
    await verifyReports(alice, bob, [
      'aa[footnote Report2]',
      'c[footnote Report2][footnote Report5]b',
    ]);
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toBe(true);
    await verifyReports(alice, bob, after);
  }
}, 30_000);
