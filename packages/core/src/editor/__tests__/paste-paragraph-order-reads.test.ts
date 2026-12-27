// A paste without a line break stays in its paragraph (`w:p`, CT_P, ECMA-376 Part 1, 17.3.1.22),
// so its caret is known before the edit and it needs no list of the story's paragraphs. A line
// break adds paragraphs, and the paste compares the lists before and after to find the last one.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as tree from '../../binding/tree-session.ts';
import { documentOrder } from '../../layout/document-order.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { textboxDocx } from './textbox-editing-fixture.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** Open an editor that records the length of each new paragraph list during a paste. */
function open(bytes: Uint8Array, mode: 'edit' | 'view' = 'edit') {
  const container = document.body.appendChild(document.createElement('div'));
  let copies: number[] | null = null;
  const seen = new WeakSet<object>();
  // The surface keeps its own references to the session methods, so replace them before the mount.
  const openSession = tree.openTreeSessionView;
  const intercept = spyOn(tree, 'openTreeSessionView').mockImplementation((...args) => {
    const result = openSession(...args);
    if (!result.ok) return result;
    const { session } = result;
    const { paragraphIds, paragraphIdsIn } = session;
    const record = (ids: string[]) => {
      if (!seen.has(ids)) copies?.push(ids.length);
      seen.add(ids);
      return ids;
    };
    session.paragraphIds = () => record(paragraphIds());
    session.paragraphIdsIn = (scope) => record(paragraphIdsIn(scope));
    return result;
  });
  let editor: ReturnType<typeof createDocxEditor>;
  try {
    editor = createDocxEditor({ container, document: bytes, mode, fonts: [] });
  } finally {
    intercept.mockRestore();
  }
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  return {
    editor,
    surface,
    // Read targets from the layout, so that the setup does not request the list under test.
    id: (index: number) => documentOrder(surface.layout())[index]!,
    lines: () => surface.session.bodyText().split('\n'),
    select(from: string, start: number, to = from, end = start) {
      surface.setSelection({
        anchor: { paragraphId: from, offset: start },
        head: { paragraphId: to, offset: end },
      });
    },
    caret: () => surface.state().selection!.head,
    /** Paste through the `paste` event and return the lengths of the lists that it copied. */
    paste(text: string) {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', text);
      const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
      copies = [];
      try {
        pages.dispatchEvent(event);
        surface.flushPendingInput();
        return copies;
      } finally {
        copies = null;
      }
    },
  };
}

describe.each([8, 64])('paste in a document of %d paragraphs', (size) => {
  const plain = Array<string>(size).fill('abcdef');
  const start = () => open(docx(paragraph('abcdef').repeat(size)));

  test('one line copies no paragraph list, also right after an edit', () => {
    const host = start();
    const id = host.id(1);
    host.select(id, 3);
    expect(host.paste('X')).toEqual([]);
    expect(host.paste('Y')).toEqual([]);
    expect(host.caret()).toEqual({ paragraphId: id, offset: 5 });
    expect(host.lines()).toEqual(['abcdef', 'abcXYdef', ...plain.slice(2)]);
  });

  test('one line over three paragraphs copies no paragraph list', () => {
    const host = start();
    const first = host.id(1);
    host.select(host.id(3), 4, first, 2);
    expect(host.paste('XY')).toEqual([]);
    expect(host.caret()).toEqual({ paragraphId: first, offset: 4 });
    expect(host.lines()).toEqual(['abcdef', 'abXYef', ...plain.slice(4)]);
    expect(host.editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(host.lines()).toEqual(plain);
  });

  // The control: the same counter sees both lists that a new paragraph needs.
  test.each([
    ['LF', 'X\nY', ['abcX', 'Ydef']],
    ['CR', 'X\rY', ['abcX', 'Ydef']],
    ['CRLF', 'X\r\nY\r\nZ', ['abcX', 'Y', 'Zdef']],
    ['form feed', 'X\fY', ['abcX', 'Ydef']],
    ['final LF', 'X\n', ['abcX', 'def']],
  ] as const)('%s copies the list before and after', (_, text, lines) => {
    const host = start();
    host.select(host.id(1), 3);
    expect(host.paste(text)).toEqual([size, size + lines.length - 1]);
    expect(host.lines()).toEqual(['abcdef', ...lines, ...plain.slice(2)]);
    expect(host.caret()).toEqual({
      paragraphId: host.id(lines.length),
      offset: lines.at(-1)!.length - 'def'.length,
    });
  });
});

// Run text (`w:t`, CT_Text, ECMA-376 Part 1, 17.3.3.31) can hold these characters.
test.each(['\u2028', '\u2029', '\u0085'])('the separator %j stays in the line', (separator) => {
  const host = open(docx(paragraph('abcdef').repeat(4)));
  const id = host.id(1);
  host.select(id, 3);
  expect(host.paste(`X${separator}Y`)).toEqual([]);
  expect(host.caret()).toEqual({ paragraphId: id, offset: 6 });
  expect(host.lines()[1]).toBe(`abcX${separator}Ydef`);
});

test('one line in a header copies no paragraph list, and a text box takes one line', () => {
  const host = open(textboxDocx(true, false));
  expect(host.surface.enterHeaderFooter({ rId: 'rHeader' })).toBe(true);
  host.select(host.caret().paragraphId, 0);
  expect(host.paste('Head')).toEqual([]);
  expect(host.editor.findMatches('Head')).toHaveLength(1);
  expect(host.surface.setActiveScope(host.editor.findMatches('boxed needle')[0]!.scope!)).toBe(
    true
  );
  host.select(host.caret().paragraphId, 5);
  // A text box builds its own list, which this counter does not see.
  host.paste('XY');
  expect(host.editor.findMatches('boxedXY needle')).toHaveLength(1);
});

test('a refused line copies no paragraph list', () => {
  const locked =
    '<w:sdt><w:sdtPr><w:id w:val="9"/><w:lock w:val="contentLocked"/></w:sdtPr>' +
    `<w:sdtContent>${paragraph('locked')}</w:sdtContent></w:sdt>`;
  for (const mode of ['edit', 'view'] as const) {
    const host = open(docx(locked + paragraph('end')), mode);
    host.select(host.id(0), 2);
    expect(host.paste('XY')).toEqual([]);
    expect(host.surface.state().lastRejection).not.toBeNull();
    expect(host.lines()).toEqual(['locked', 'end']);
  }
});
