/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import {
  createServerAutomationHost,
  type AutomationHost,
  type AutomationOperation,
} from '@docx-editor.dev/core/automation';
import {
  createCollaborationState,
  createDocumentCollaboration,
  createServerCollaboration,
} from '../index.ts';
import { collaborationDocx } from './support.ts';

async function room() {
  const ydoc = new Y.Doc();
  const documentId = 'server-test';
  Y.applyUpdate(ydoc, await createCollaborationState(collaborationDocx(), { documentId }));
  return {
    ydoc,
    documentId,
    awareness: new Awareness(ydoc),
    identity: { name: 'Agent', actorId: 'agent' },
    bootstrap: { kind: 'join' as const },
  };
}

function handle(host: AutomationHost, operation: AutomationOperation) {
  const answer = host.execute({ operations: [operation] }).results[0];
  if (answer?.status !== 'ok' || answer.value.kind !== 'handle') throw Error('expected a handle');
  return answer.value.handle;
}

test('a server joins without writing and its tracked edit reaches a later byte-based replica', async () => {
  const options = await room();
  const before = Y.encodeStateAsUpdate(options.ydoc);
  try {
    const replica = await createServerCollaboration(options);
    if (!replica.ok) throw Error(replica.reason);
    try {
      expect(Y.encodeStateAsUpdate(options.ydoc)).toEqual(before);
      const host = replica.host;
      const document = handle(host, { op: 'getDocument' });
      const body = handle(host, { op: 'getBody', document });
      const paragraphs = host.execute({ operations: [{ op: 'getParagraphs', body }] }).results[0];
      if (paragraphs?.status !== 'ok' || paragraphs.value.kind !== 'handles')
        throw Error('expected paragraphs');
      const paragraph = paragraphs.value.handles[0]!;
      const edit = host.execute({
        operations: [
          {
            op: 'proposeInsertion',
            span: { paragraph },
            text: ' pending',
            where: 'After',
            author: 'Agent',
          },
        ],
      });
      expect(edit.changed).toBe(true);
    } finally {
      replica.destroy();
    }
    const peer = await createDocumentCollaboration(options);
    try {
      const opened = createServerAutomationHost(peer.document);
      if (!opened.ok) throw Error(opened.reason);
      try {
        const document = handle(opened.host, { op: 'getDocument' });
        const body = handle(opened.host, { op: 'getBody', document });
        const revisions = opened.host.execute({ operations: [{ op: 'getRevisions', body }] })
          .results[0];
        if (revisions?.status !== 'ok' || revisions.value.kind !== 'handles')
          throw Error('expected revisions');
        expect(revisions.value.handles).toHaveLength(1);
      } finally {
        opened.host.dispose();
      }
    } finally {
      peer.destroy();
    }
  } finally {
    options.awareness.destroy();
    options.ydoc.destroy();
  }
});

test('the replica enforces host limits and releases refused sessions for a retry', async () => {
  const options = await room();
  try {
    const peer = await createDocumentCollaboration(options);
    const bytes = peer.document;
    peer.destroy();
    for (const limits of [
      { maxRelationships: 0 },
      { maxXmlParts: 0 },
      { xml: { maxElements: 1 } },
      { zip: { maxEntries: 1 } },
      { zip: { maxTotalBytes: 1 } },
      { maxXmlParts: -1 },
    ]) {
      const standard = createServerAutomationHost(bytes, { limits });
      if (standard.ok) throw Error('expected a host limit refusal');
      expect(await createServerCollaboration(options, { limits })).toEqual(standard);
    }
    const retry = await createServerCollaboration(options);
    if (!retry.ok) throw Error(retry.reason);
    retry.destroy();
  } finally {
    options.awareness.destroy();
    options.ydoc.destroy();
  }
});
