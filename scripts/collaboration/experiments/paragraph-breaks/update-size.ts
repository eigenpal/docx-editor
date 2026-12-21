// Fixed synthetic inputs only. Compare one edit in isolation. This is not a
// latency benchmark or a prediction of retained room size.
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { editorJoinBytes } from './editor.ts';
import { Writer, seed } from './sequence.ts';

function retainedJoinBytes(paragraphs: [string, string]) {
  const bob = new Writer(2, seed(paragraphs), 'retain');
  try {
    const before = Y.encodeStateVector(bob.doc);
    bob.apply(['join', 1]);
    const update = Y.encodeStateAsUpdate(bob.doc, before);
    assert.deepEqual(bob.paragraphs(), [paragraphs.join('')]);
    return update.byteLength;
  } finally {
    bob.close();
  }
}

const ownDom = !GlobalRegistrator.isRegistered;
if (ownDom) GlobalRegistrator.register();
try {
  for (const empty of ['left', 'right']) {
    for (const length of [1, 1000, 100000]) {
      const text = 'D'.repeat(length);
      const paragraphs: [string, string] = empty === 'left' ? ['', text] : [text, ''];
      const editor = await editorJoinBytes(paragraphs);
      const retained = retainedJoinBytes(paragraphs);
      process.stdout.write(JSON.stringify({ empty, length, editor, retained }) + '\n');
    }
  }
} finally {
  if (ownDom) await GlobalRegistrator.unregister();
}
