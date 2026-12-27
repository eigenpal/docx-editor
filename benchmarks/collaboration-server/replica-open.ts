// Run with bun benchmarks/collaboration-server/replica-open.ts file.docx.
// Compare server joins against one seed. Exclude transport and applying the saved state.
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createServerAutomationHost } from '@docx-editor.dev/core/automation';
import {
  createCollaborationState,
  createDocumentCollaboration,
  createServerCollaboration,
  prepareCollaborationServerDocument,
} from '@docx-editor.dev/pro/collaboration';

const path = process.argv[2];
if (!path) throw Error('Pass the path to a DOCX file');
const documentId = 'replica-open';
const state = await createCollaborationState(readFileSync(path), { documentId });

async function join(direct: boolean): Promise<number> {
  const ydoc = new Y.Doc();
  const stop = prepareCollaborationServerDocument(ydoc);
  const awareness = new Awareness(ydoc);
  try {
    Y.applyUpdate(ydoc, state);
    const options = {
      ydoc,
      awareness,
      documentId,
      identity: { actorId: 'server', name: 'Server' },
      bootstrap: { kind: 'join' as const },
    };
    const start = performance.now();
    if (direct) {
      const replica = await createServerCollaboration(options);
      if (!replica.ok) throw Error(replica.reason);
      const elapsed = performance.now() - start;
      replica.destroy();
      return elapsed;
    }
    const room = await createDocumentCollaboration(options);
    try {
      const opened = createServerAutomationHost(room.document, {
        collaborationModel: { session: room.session },
      });
      if (!opened.ok) throw Error(opened.reason);
      const elapsed = performance.now() - start;
      opened.host.dispose();
      return elapsed;
    } finally {
      room.destroy();
    }
  } finally {
    awareness.destroy();
    stop();
    ydoc.destroy();
  }
}

const bytes: number[] = [];
const parts: number[] = [];
for (let i = 0; i < 11; i++) {
  for (const direct of [i % 2 === 0, i % 2 !== 0]) {
    const elapsed = await join(direct);
    if (i >= 2) (direct ? parts : bytes).push(elapsed);
  }
}
const median = (samples: number[]) => samples.sort((a, b) => a - b)[4]!.toFixed(1);
console.log(
  `Median of nine opens in ms. DOCX bytes ${median(bytes)}, room parts ${median(parts)}.`
);
