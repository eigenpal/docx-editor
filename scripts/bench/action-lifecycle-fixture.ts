import { docx } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';

// Open, replace, and save a generated document through the public editor
// lifecycle. The fixture is a main document part (ECMA-376 Part 1, 11.3.10).
// Its root w:document (CT_Document, ECMA-376 Part 1, 17.2.3) holds one
// w:body (CT_Body, ECMA-376 Part 1, 17.2.2).
// Each w:p (CT_P, ECMA-376 Part 1, 17.3.1.22) has one w:r
// (CT_R, ECMA-376 Part 1, 17.3.2.25) with one w:t
// (CT_Text, ECMA-376 Part 1, 17.3.3.31).
export const LOAD = 'handler:docx-editor.ts:load';
export const LOAD_BYTES = 'handler:docx-editor.ts:loadBytes';
export const SAVE = 'handler:docx-editor.ts:save';

export const lines = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => prefix + ' ' + i);
export const fixture = (texts: readonly string[]) =>
  docx(texts.map((text) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>').join(''));

export function mount(document: Uint8Array | undefined) {
  const container = globalThis.document.body.appendChild(globalThis.document.createElement('div'));
  const editor = createDocxEditor({ container, fonts: [], ...(document ? { document } : {}) });
  return {
    editor,
    text: () => editor.surface?.session.storyText({ kind: 'body' }),
    painted: () => container.textContent ?? '',
    close() {
      editor.destroy();
      container.remove();
    },
  };
}

// Listeners for the lifecycle events. A capture inside a listener records the
// stack of the handler that emitted the event.
export function observe(editor: ReturnType<typeof mount>['editor']) {
  const events = {
    changes: [] as unknown[],
    errors: [] as { code?: string }[],
    change(event: unknown) {
      events.changes.push(event);
    },
    error(event: { code?: string }) {
      events.errors.push(event);
    },
  };
  editor.on('change', (event) => events.change(event));
  editor.on('error', (event) => events.error(event as { code?: string }));
  return events;
}
