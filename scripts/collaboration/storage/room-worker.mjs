// Run in the selected isolated npm installation. Use its SDK and its copy of Yjs.
import { once } from 'node:events';
import * as Y from 'yjs';
import { collaborationServerExtension } from '@docx-editor.dev/pro/collaboration';

async function request(method, ...args) {
  const reply = once(process, 'message');
  process.send({ method, args });
  const [result] = await reply;
  return result.value;
}

const [input] = await once(process, 'message');
const events = [];
const extension = collaborationServerExtension({
  storage: {
    load: (...args) => request('load', ...args),
    save: (...args) => request('save', ...args),
    backUp(...args) {
      if (input.failBackup) throw new Error('backup unavailable');
      return request('backUp', ...args);
    },
  },
  onEvent: (event) => events.push(event),
});
const document = new Y.Doc();
const payload = { documentName: input.name, document, clientsCount: 0 };
try {
  await extension.onLoadDocument(payload);
  if (input.update) {
    Y.applyUpdate(document, input.update);
    await extension.onStoreDocument(payload);
  }
  await extension.beforeUnloadDocument(payload);
  await extension.afterUnloadDocument(payload);
  process.send({ events });
} catch (error) {
  process.send({ events, error: error?.reason ?? error?.message ?? String(error) });
} finally {
  document.destroy();
  process.disconnect();
}
