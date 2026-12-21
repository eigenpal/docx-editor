/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Repeated tracked clauses can reuse one line break, and each clause keeps its own w:ins and
// w:del records (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18 and §17.13.5.14). A local
// editor reuses the break. A collaboration session keeps its breaks by content instead, so
// each clause, with its own records, breaks once. In both: open, decide, type a suggestion,
// undo, redo, and join late. After each step every editor shows the layout of the saved
// document opened again, every span names records of its own paragraph, and peers converge.

import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  canonicalOoxmlFingerprint,
  readOoxmlPackage,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import { measuredParagraphTestRecorder } from '../../../../core/src/layout/paragraph-break-request.ts';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createDocumentCollaboration } from '../document-session.ts';
import { zipDocument } from './document-peer-support.ts';

setDefaultTimeout(60_000);

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const CLAUSES = 12;
const LEAD =
  'The Supplier shall ensure that the monthly availability of the service, measured during supported hours, ';
const TAIL =
  ' excluding planned maintenance windows that were announced in advance, and reported in accordance with this Schedule.';
const stamp = (index: number) =>
  `w:author="${index % 2 ? 'Reviewer A' : 'Reviewer B'}" w:date="2026-01-${String(index + 1).padStart(2, '0')}T10:00:00Z"`;
const clause = (index: number) =>
  `<w:p><w:r><w:t xml:space="preserve">${LEAD}</w:t></w:r>` +
  `<w:del w:id="${index * 2 + 1}" ${stamp(index)}><w:r><w:delText xml:space="preserve">shall not exceed 3 hours</w:delText></w:r></w:del>` +
  `<w:ins w:id="${index * 2 + 2}" ${stamp(index)}><w:r><w:t xml:space="preserve">shall not exceed 4 hours</w:t></w:r></w:ins>` +
  `<w:r><w:t xml:space="preserve">${TAIL}</w:t></w:r></w:p>`;
const fixture = zipDocument(Array.from({ length: CLAUSES }, (_, index) => clause(index)).join(''));

async function peer(name: string, host?: { ydoc: Y.Doc }, shared = true) {
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc));
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: 'repeated-tracked-layout',
    identity: { actorId: name, name },
    bootstrap: host ? { kind: 'join' } : { kind: 'create', document: fixture },
    offlineEditing: true,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const measured = measuredParagraphTestRecorder();
  let opened: number;
  let editor: ReturnType<typeof createDocxEditor>;
  try {
    editor = createDocxEditor({
      container,
      document: room.document,
      author: name,
      modules: [
        reviewModule(),
        ...(shared ? [collaborationModule({ session: room.session })] : []),
      ],
    });
    editor.surface!.layout();
    opened = measured.paragraphIds.length;
  } finally {
    measured.dispose();
  }
  return {
    ydoc,
    room,
    editor,
    container,
    opened,
    surface: editor.surface!,
    close() {
      editor.destroy();
      container.remove();
      room.destroy();
      awareness.destroy();
      ydoc.destroy();
    },
  };
}
type Peer = Awaited<ReturnType<typeof peer>>;

function sync(a: Peer, b: Peer) {
  a.room.session.flushPendingJournals();
  b.room.session.flushPendingJournals();
  Y.applyUpdate(b.ydoc, Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc)), 'relay');
  Y.applyUpdate(a.ydoc, Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc)), 'relay');
  a.surface.layout();
  b.surface.layout();
}

async function fingerprint(peer: Peer): Promise<string> {
  const result = readOoxmlPackage(new Uint8Array(await peer.editor.save()));
  if (!result.ok) throw new Error(result.reason);
  return canonicalOoxmlFingerprint(result.package.parts.get(result.package.mainDocumentPart)!);
}

const round = (value: number): number => Math.round(value * 100) / 100;
/** Keys that name a node or a record. A document opened again gives its nodes other ids. */
const NAMES = /^(id|range|revision|date|key)$|Id$|Ids$|Key$/;

function geometryOf(value: unknown, out: string[], depth = 0): string[] {
  if (depth > 64 || value === null || value === undefined) return out;
  if (typeof value === 'number') out.push(String(round(value)));
  else if (typeof value === 'string' || typeof value === 'boolean') out.push(String(value));
  else if (Array.isArray(value)) for (const item of value) geometryOf(item, out, depth + 1);
  else if (typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [key, item] of entries) {
      if (NAMES.test(key)) continue;
      out.push(key);
      geometryOf(item, out, depth + 1);
    }
  }
  return out;
}

const markupOf = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('.docx-revision')].map(
    (element) => element.textContent ?? ''
  );

/** The live layout equals the layout of the saved document opened again. */
function compareFresh(peer: Peer): void {
  const live = peer.surface.layout();
  const container = document.createElement('div');
  document.body.append(container);
  const fresh = createDocxEditor({
    container,
    document: peer.surface.save(),
    author: 'Reader',
    modules: [reviewModule()],
  });
  try {
    const geometry = geometryOf(live.pages, []);
    expect(geometry.filter((entry) => entry === 'baseline').length).toBeGreaterThanOrEqual(
      CLAUSES * 2
    );
    expect(geometry.join('\n')).toBe(geometryOf(fresh.surface!.layout().pages, []).join('\n'));
    expect(markupOf(peer.container)).toEqual(markupOf(container));
  } finally {
    fresh.destroy();
    container.remove();
  }
}

/** Every record on a span or a line belongs to a w:ins or w:del of that paragraph. */
function expectOwnRecords(peer: Peer): void {
  const session = peer.surface.session;
  const pkg = session.currentPackage();
  const owner = new Map<string, string>();
  const visit = (node: OoxmlNode, paragraph: string | undefined) => {
    if (node.kind === 'textValue') return;
    const here = node.kind === 'paragraph' ? node.id : paragraph;
    if ((node.kind === 'revisionInsert' || node.kind === 'revisionDelete') && here)
      owner.set(node.id, here);
    for (const child of node.children) visit(child, here);
  };
  visit(pkg.parts.get(pkg.mainDocumentPart)!.root, undefined);
  let checked = 0;
  const reviewKeys = new Set(
    session.reviewItems().flatMap((item) => (item.kind === 'revision' ? [item.id] : []))
  );
  for (const page of peer.surface.layout().pages)
    for (const fragment of page.fragments) {
      if (!('lines' in fragment)) continue;
      for (const line of fragment.lines) {
        for (const span of line.spans)
          for (const record of [...(span.revisions ?? []), ...(span.changeSites ?? [])]) {
            expect(owner.get(record.nodeId)).toBe(span.range.paragraphId);
            checked++;
          }
        for (const record of line.changeSites ?? []) {
          expect(owner.get(record.nodeId)).toBe(line.range.paragraphId);
          checked++;
        }
      }
    }
  expect(checked).toBeGreaterThan(0);
  expect(reviewKeys.size).toBeGreaterThan(0);
}

async function check(a: Peer, b?: Peer): Promise<void> {
  if (!b) {
    compareFresh(a);
    expectOwnRecords(a);
    return;
  }
  sync(a, b);
  for (const each of [a, b]) {
    compareFresh(each);
    expectOwnRecords(each);
  }
  expect(b.surface.session.reviewItems().length).toBe(a.surface.session.reviewItems().length);
  expect(await fingerprint(b)).toBe(await fingerprint(a));
}

const revisions = (peer: Peer, kind: 'insert' | 'delete') =>
  peer.editor
    .getReviewItems({ pairReplacements: false })
    .filter((item) => item.kind === 'revision' && item.revisionKind === kind);

/** Decide, suggest, undo, and redo on two peers, or on one local editor. */
async function edit(a: Peer, b?: Peer): Promise<void> {
  const other = b ?? a;
  await check(a, b);
  expect(revisions(a, 'insert')).toHaveLength(CLAUSES);

  // One editor accepts the third insertion. The other rejects the fifth deletion.
  expect(a.editor.acceptReviewItem(revisions(a, 'insert')[2]!.key).ok).toBe(true);
  expect(other.editor.rejectReviewItem(revisions(other, 'delete')[4]!.key).ok).toBe(true);
  await check(a, b);
  expect(revisions(other, 'insert')).toHaveLength(CLAUSES - 1);

  // The other editor suggests text at the start of the eighth clause.
  const paragraphId = other.surface.session.paragraphIds()[7]!;
  const at = { paragraphId, offset: 0 };
  other.surface.setEditingMode('suggest');
  other.surface.setSelection({ anchor: at, head: at });
  other.surface.type('Each month, ');
  await check(a, b);

  // The first editor undoes and redoes its last change.
  expect(a.editor.exec({ type: 'undo' }).ok).toBe(true);
  await check(a, b);
  expect(a.editor.exec({ type: 'redo' }).ok).toBe(true);
  await check(a, b);
}

test('a local editor reuses one break for repeated tracked clauses', async () => {
  const local = await peer('Alice', undefined, false);
  try {
    // One clause breaks for the probe and placement widths. The others reuse it.
    expect(local.opened).toBeLessThan(CLAUSES);
    await edit(local);
  } finally {
    local.close();
  }
});

test('repeated tracked clauses keep their own records across two peers', async () => {
  const a = await peer('Alice');
  const b = await peer('Bob', a);
  try {
    // The shared cache keys breaks by content, and the records differ.
    expect(a.opened).toBeGreaterThanOrEqual(CLAUSES);
    await edit(a, b);
    // A late peer opens the shared state.
    const c = await peer('Carol', a);
    try {
      expect(c.opened).toBeGreaterThanOrEqual(CLAUSES);
      await check(a, c);
      // The saved document opens again with the same records.
      const reopened = readOoxmlPackage(new Uint8Array(await c.editor.save()));
      expect(reopened.ok).toBe(true);
    } finally {
      c.close();
    }
  } finally {
    b.close();
    a.close();
  }
});
