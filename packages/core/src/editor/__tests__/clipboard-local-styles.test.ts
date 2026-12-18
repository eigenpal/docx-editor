import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { createClipboardHandlers } from '../surface-input.ts';
import { forgetEditorCopy } from '../clipboard-editor-copy.ts';
import { formatDefaultsDocx, paragraph, putCaret } from './paginated-surface-fixtures.ts';

// Export resolves w:color (CT_Color, §17.3.2.6) to its cached literal.
// A fresh style id would change both the saved styles and every layout cache.
function doc(color = '204060') {
  const pkg = unzipSync(
    formatDefaultsDocx(
      '<w:p><w:pPr><w:pStyle w:val="Topic"/></w:pPr><w:r><w:t>Start</w:t></w:r></w:p>' +
        paragraph('Target') +
        '<w:sectPr/>'
    )
  );
  const key = 'word/styles.xml';
  pkg[key] = strToU8(
    strFromU8(pkg[key]!).replace(
      '</w:styles>',
      '<w:style w:type="paragraph" w:styleId="Topic"><w:name w:val="Topic"/>' +
        '<w:rPr><w:color w:val="' +
        color +
        '" w:themeColor="accent1"/></w:rPr></w:style></w:styles>'
    )
  );
  return zipSync(pkg);
}

const cleanups: (() => void)[] = [];
function open(color?: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const loaded = mountPaginatedSurface(container, doc(color));
  if (!loaded.ok) throw new Error(loaded.reason);
  const { surface } = loaded;
  cleanups.push(() => {
    surface.destroy();
    container.remove();
  });
  const session = surface.session;
  function take(action: 'copy' | 'cut') {
    const paragraphId = session.paragraphIds()[0]!;
    surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 5 } });
    const data = new Map<string, string>();
    const event = new Event(action, { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'target', { value: container });
    Object.defineProperty(event, 'clipboardData', {
      value: {
        setData: (name: string, value: string) => data.set(name, value),
        getData: (name: string) => data.get(name) ?? '',
      },
    });
    const handlers = createClipboardHandlers(surface);
    if (action === 'cut') handlers.onCut(event);
    else handlers.onCopy(event);
    const text = data.get('text/plain')!;
    const html = data.get('text/html')!;
    expect(text).toContain('Start');
    expect(html).toBeTruthy();
    return { text, html };
  }
  return { surface, session, take };
}

function paste(surface: PaginatedSurface, copy: { text: string; html: string }) {
  putCaret(surface, 0, 1);
  expect(surface.pasteRich(copy.text, copy.html)).toBe(true);
}
afterEach(() => {
  forgetEditorCopy(window);
  for (const close of cleanups.splice(0)) close();
});

for (const action of ['copy', 'cut'] as const) {
  test(
    action + ' and paste of a themed paragraph reuses its local style through undo, redo, and save',
    () => {
      const { surface, session, take } = open();
      const before = session.stylesRoot();
      const copy = take(action);
      const prior = session.bodyText();
      paste(surface, copy);
      expect(session.stylesRoot()).toBe(before);
      const pasted = session.bodyText();
      expect(pasted).not.toBe(prior);
      expect(pasted).toContain('Start');
      surface.undo();
      expect(session.bodyText()).toBe(prior);
      expect(session.stylesRoot()).toBe(before);
      surface.redo();
      expect(session.bodyText()).toBe(pasted);
      const pkg = unzipSync(surface.save());
      expect(strFromU8(pkg['word/styles.xml']!).match(/w:styleId="Topic[^"]*"/g)).toHaveLength(1);
      expect(strFromU8(pkg['word/document.xml']!)).toContain('w:pStyle w:val="Topic"');
    }
  );
}

test('a clipboard from a different editor keeps its original literal even with identical style ids', () => {
  const source = open();
  const target = open('804020');
  const copy = source.take('copy');
  const before = target.session.stylesRoot();
  paste(target.surface, copy);
  expect(target.session.stylesRoot()).not.toBe(before);
  const pkg = unzipSync(target.surface.save());
  expect(strFromU8(pkg['word/styles.xml']!)).toContain('204060');
});

test('a forgotten clipboard cannot claim a local theme match', () => {
  const { surface, session, take } = open();
  const copy = take('copy');
  forgetEditorCopy(window);
  const before = session.stylesRoot();
  paste(surface, copy);
  expect(session.stylesRoot()).not.toBe(before);
});

test('a replaced package ends local style reuse even with identical style ids', () => {
  const { surface, session, take } = open();
  const copy = take('copy');
  const other = open();
  session.replacePackage(other.session.currentPackage());
  const before = session.stylesRoot();
  paste(surface, copy);
  expect(session.stylesRoot()).not.toBe(before);
});
