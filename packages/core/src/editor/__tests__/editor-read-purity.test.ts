// No public read notifies a listener inside itself. A read can land typed keys that wait in
// the input buffer; React calls reads while a component renders, and a listener that ran
// inside one would update another component during that render. This walks every public
// read, so a new read that lands typing without holding its notifications fails here.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { IMAGE_INSERT_PROBE } from '../toolbar-commands.ts';

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p('Hello world')}</w:tc>`;
const BODIES = {
  paragraph: p('Hello world'),
  table: `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell}</w:tr></w:tbl>${p('')}`,
};
/** Public members that read, by name. Writes and subscriptions are out of scope. */
const READ = /^(get|is|can|query$|find|snapshot$|has)/;
/** Arguments for reads that need one; the others run with none. */
const ARGUMENTS: Record<string, readonly unknown[]> = {
  can: [{ type: 'toggleList', kind: 'bullet' }],
  canExecuteImageCommand: [IMAGE_INSERT_PROBE],
  isActive: [{ type: 'toggleList', kind: 'bullet' }],
  query: [{ type: 'paragraphs' }],
  findMatches: ['Hello'],
};

function readNames(): string[] {
  const container = document.createElement('div');
  const editor = createDocxEditor({ document: docx(p('x')), container }) as unknown as Record<
    string,
    unknown
  > & { destroy(): void };
  const names = Object.keys(editor).filter(
    (name) => READ.test(name) && typeof editor[name] === 'function'
  );
  editor.destroy();
  return names;
}

for (const [shape, body] of Object.entries(BODIES)) {
  test(`no public read notifies inside itself (${shape})`, () => {
    const names = readNames();
    expect(names.length).toBeGreaterThan(20);
    const notified: string[] = [];
    for (const name of names) {
      const container = document.createElement('div');
      document.body.append(container);
      const editor = createDocxEditor({ document: docx(body), container }) as DocxEditorInstance;
      try {
        const [first] = editor.surface!.session.paragraphIds();
        editor.exec({
          type: 'setSelection',
          range: { anchor: { blockId: first!, offset: 5 }, head: { blockId: first!, offset: 5 } },
        });
        editor.snapshot();
        let reading = false;
        const heard = () => {
          if (reading) notified.push(name);
        };
        editor.on('change', heard);
        editor.on('error', heard);
        editor.surface!.enqueueType('XYZ');
        // A state tick that derives nothing, so a read that derives lands the keys.
        editor.setZoom(1.5);
        // After the tick: a `selectionChange` listener makes the tick itself derive.
        editor.on('selectionChange', heard);
        editor.on('paragraphsChange', heard);
        editor.on('revisionMarkupChange', heard);
        editor.on('diagnostic', heard);
        reading = true;
        try {
          const read = (editor as unknown as Record<string, (...args: unknown[]) => unknown>)[
            name
          ]!;
          read.apply(editor, [...(ARGUMENTS[name] ?? [])]);
        } catch {
          // A read that refuses these arguments still must not notify.
        } finally {
          reading = false;
        }
      } finally {
        editor.destroy();
        container.remove();
      }
    }
    expect(notified).toEqual([]);
  });
}
