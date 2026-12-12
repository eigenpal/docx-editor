/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Insert › Table inside a paragraph splits it and puts the table between the halves
// (issue #2229). The split and the table are one edit, so peers converge on one shape.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';

const body = '<w:p><w:r><w:t>abcdef</w:t></w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p>';

async function xml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

async function converge(left: DocxEditorInstance, right: DocxEditorInstance): Promise<string> {
  for (let attempt = 0; attempt < 200 && (await xml(left)) !== (await xml(right)); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const saved = await xml(left);
  expect(await xml(right)).toBe(saved);
  return saved;
}

/** Body text of each top-level block in order, with `[table]` for a table. */
function shape(saved: string): string[] {
  const inner = saved.slice(saved.indexOf('<w:body>') + 8, saved.lastIndexOf('</w:body>'));
  const out: string[] = [];
  const pattern = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*\/>|<w:p\b[\s\S]*?<\/w:p>/g;
  for (const match of inner.matchAll(pattern)) {
    if (match[0].startsWith('<w:tbl')) out.push('[table]');
    else
      out.push([...match[0].matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(''));
  }
  return out;
}

async function scenario(
  room: string,
  concurrent: (right: DocxEditorInstance, paragraphId: string) => void,
  suggesting = false
): Promise<{ left: DocxEditorInstance; right: DocxEditorInstance; cleanup: () => void }> {
  const harness = createPeerHarness(room);
  const editors: DocxEditorInstance[] = [];
  const pair = await harness.pair(zipDocument(body));
  const [left, right] = [pair.alice, pair.bob].map((peer, index) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      author: index === 0 ? 'Alice' : 'Bob',
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [DocxEditorInstance, DocxEditorInstance];
  for (let attempt = 0; attempt < 200 && !(left.surface && right.surface); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const id = harness.paragraphIdAt(pair.alice, 0);
  if (suggesting) {
    expect(left.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  }
  left.surface!.setSelection({
    anchor: { paragraphId: id, offset: 3 },
    head: { paragraphId: id, offset: 3 },
  });
  pair.pause();
  expect(left.exec({ type: 'insertTable', rows: 1, cols: 1 })).toMatchObject({ ok: true });
  concurrent(right, id);
  pair.alice.room.session.flushPendingJournals();
  pair.bob.room.session.flushPendingJournals();
  pair.resume();
  return {
    left,
    right,
    cleanup: () => {
      for (const editor of editors) editor.destroy();
      harness.cleanup();
    },
  };
}

test('a table inserted inside a paragraph converges beside a concurrent edit at its end', async () => {
  const run = await scenario('insert-table-split-typing', (right, id) => {
    right.surface!.setSelection({
      anchor: { paragraphId: id, offset: 6 },
      head: { paragraphId: id, offset: 6 },
    });
    expect(right.exec({ type: 'insertText', text: 'X' })).toMatchObject({ ok: true });
  });
  try {
    const saved = await converge(run.left, run.right);
    expect(shape(saved)).toEqual(['abc', '[table]', 'defX', 'After']);
    // Undo on the inserting peer removes the table and rejoins the halves on both peers.
    expect(run.left.exec({ type: 'undo' })).toMatchObject({ ok: true });
    const undone = await converge(run.left, run.right);
    expect(shape(undone)).toEqual(['abcdefX', 'After']);
    expect(run.left.exec({ type: 'redo' })).toMatchObject({ ok: true });
    expect(shape(await converge(run.left, run.right))).toEqual(['abc', '[table]', 'defX', 'After']);
  } finally {
    run.cleanup();
  }
}, 15000);

test('a table inserted inside a paragraph converges while a peer deletes the split text', async () => {
  const run = await scenario('insert-table-split-delete', (right, id) => {
    right.surface!.setSelection({
      anchor: { paragraphId: id, offset: 1 },
      head: { paragraphId: id, offset: 5 },
    });
    expect(right.exec({ type: 'deleteText' })).toMatchObject({ ok: true });
  });
  try {
    const saved = await converge(run.left, run.right);
    const blocks = shape(saved);
    // The table survives between the two remaining halves of the paragraph.
    expect(blocks).toEqual(['a', '[table]', 'f', 'After']);
    // The converged bytes reopen to the same shape.
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(await run.left.save()),
    });
    try {
      expect(shape(await xml(reopened))).toEqual(blocks);
    } finally {
      reopened.destroy();
    }
  } finally {
    run.cleanup();
  }
}, 15000);

test('a tracked table inside a paragraph converges, and rejecting it on the other peer rejoins the text', async () => {
  const run = await scenario(
    'insert-table-split-tracked',
    (right, id) => {
      right.surface!.setSelection({
        anchor: { paragraphId: id, offset: 6 },
        head: { paragraphId: id, offset: 6 },
      });
      expect(right.exec({ type: 'insertText', text: 'X' })).toMatchObject({ ok: true });
    },
    true
  );
  try {
    const saved = await converge(run.left, run.right);
    expect(shape(saved)).toEqual(['abc', '[table]', 'defX', 'After']);
    // The new paragraph mark and the row are proposed by Alice.
    expect(saved).toMatch(/<w:pPr><w:rPr><w:ins [^>]*w:author="Alice"/);
    expect(saved).toMatch(/<w:trPr><w:ins [^>]*w:author="Alice"/);
    expect(run.right.exec({ type: 'rejectAllRevisions' } as never)).toMatchObject({ ok: true });
    const rejected = await converge(run.left, run.right);
    expect(shape(rejected)).toEqual(['abcdefX', 'After']);
    expect(rejected).not.toContain('<w:ins ');
  } finally {
    run.cleanup();
  }
}, 15000);
