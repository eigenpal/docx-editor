import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import {
  chunk,
  directions,
  importPackage,
  start,
  withMarker,
} from '../../layout/__tests__/document-import-fixtures.ts';
import { putCaret } from './paginated-surface-fixtures.ts';

const clean: Array<() => void> = [];
afterEach(() => {
  for (const dispose of clean.splice(0)) dispose();
});

function open(source: Uint8Array | ArrayBuffer = directions()) {
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, fonts: [], document: source });
  clean.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const preview = () => container.querySelector<HTMLElement>('[data-docx-unsupported="altChunk"]')!;
  const notice = () =>
    container.querySelector<HTMLElement>('[data-docx-unsupported="contentPart"]')!;
  return { container, editor, surface, preview, notice };
}

test('show imported text and a named notice without adding selection or clipboard characters', () => {
  const { preview, notice, surface } = open();
  expect(preview().textContent).toBe('Cross the bridge.');
  expect(notice().textContent).toBe('[XML]');
  expect(notice().getAttribute('aria-label')).toBe('XML content not shown');
  for (const item of [notice(), preview()]) {
    expect(item.getAttribute('contenteditable')).toBe('false');
    expect(item.hasAttribute('data-start')).toBe(false);
  }
  expect(surface.session.paragraphIds()).toHaveLength(2);
  expect(surface.session.bodyText()).toBe('Begin\nUphill');
  surface.selectAll();
  expect(surface.selectedText()).toBe('Begin\nUphill');
  expect(surface.copyFlavours().text).toBe('Begin\nUphill');
});

test('typing after imported text keeps both original relationships and parts on undo, redo, and reopen', async () => {
  const source = directions();
  const { editor, surface } = open(source);
  putCaret(surface, 4, 1);
  surface.type('X');
  expect(surface.session.bodyText()).toBe('Begin\nUphiXll');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(surface.session.bodyText()).toBe('Begin\nUphill');
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  const bytes = await editor.save();
  const original = unzipSync(source);
  const saved = unzipSync(new Uint8Array(bytes));
  expect(saved['word/steps.data']).toEqual(original['word/steps.data']);
  expect(strFromU8(saved['word/sign.xml']!)).toContain('Map');
  const rels = strFromU8(saved['word/_rels/document.xml.rels']!);
  expect(rels).toContain('Target="steps.data"');
  expect(rels).toContain('Target="sign.xml"');
  const xml = strFromU8(saved['word/document.xml']!);
  expect(xml).toContain('<w:altChunk ');
  expect(xml).toContain('<w:contentPart ');
  expect(xml).not.toContain('Cross the bridge.');
  expect(xml).not.toContain('[XML]');
  const reopened = open(bytes);
  expect(reopened.surface.session.bodyText()).toBe('Begin\nUphiXll');
  expect(reopened.preview().textContent).toBe('Cross the bridge.');
  expect(reopened.notice().textContent).toBe('[XML]');
});

for (const [action, expected] of [
  ['bold', 'Up*hill'],
  ['break', 'U|p*hill'],
  ['paste', 'Ua|b|cp*hill'],
] as const) {
  test(
    action + ' before an XML reference keeps its position on undo, redo, and reopen',
    async () => {
      const { editor, surface } = open();
      putCaret(surface, 1, 1);
      if (action === 'bold') {
        const paragraphId = surface.session.paragraphIds()[1]!;
        surface.setSelection({
          anchor: { paragraphId, offset: 0 },
          head: { paragraphId, offset: 1 },
        });
        expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
      } else if (action === 'break') surface.splitParagraph();
      else surface.type('a\nb\nc');

      const order = (data: ArrayBuffer) => {
        const parts = unzipSync(new Uint8Array(data));
        expect(strFromU8(parts['word/sign.xml']!)).toContain('Map');
        return strFromU8(parts['word/document.xml']!)
          .replace(/<w:contentPart r:id="sign"\/>/g, '*')
          .replace(/<\/w:p>/g, '|')
          .replace(/<[^>]+>/g, '');
      };
      const edited = 'Begin|' + expected + '|';
      expect(order(await editor.save())).toBe(edited);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(order(await editor.save())).toBe('Begin|Up*hill|');
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      const reopened = open(await editor.save());
      expect(order(await reopened.editor.save())).toBe(edited);
      expect(reopened.notice().textContent).toBe('[XML]');
    }
  );
}

test('adding and removing a custom renderer restores the document preview', () => {
  const { editor, preview, notice } = open();
  editor.setUnsupportedElementRules([
    { match: (item) => item.localName === 'altChunk', layout: { width: 70, height: 14 } },
  ]);
  expect(preview().textContent).toBe('altChunk');
  expect(notice().textContent).toBe('[XML]');
  editor.setUnsupportedElementRules([]);
  expect(preview().textContent).toBe('Cross the bridge.');
});

test('markup is literal text and never becomes a DOM node', () => {
  const encoded = '&lt;img src="https://example.org/"&gt;';
  const source = importPackage(start + chunk() + start, {
    data: strToU8(
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>' + encoded + '</p></body></html>'
    ),
    type: 'application/xhtml+xml',
  });
  const { preview } = open(source);
  expect(preview().textContent).toBe('<img src="https://example.org/">');
  expect(preview().querySelector('img')).toBeNull();
});

const traces = '<trace>0 0, 12.5 32, 48 4</trace><trace>54 2, 60 8</trace>';

test('show two explicit ink strokes unless the document hides them, without changing offsets', async () => {
  for (const visibility of [undefined, '1', 'true', 'on', '0', 'off', 'false']) {
    const source = importPackage(start + withMarker, undefined, 'Path', { traces, visibility });
    const { container, surface, notice, editor } = open(source);
    const visible = visibility === undefined || ['true', '1', 'on'].includes(visibility);
    expect(notice()).toBeNull();
    const ink = container.querySelector('[data-docx-ink]');
    expect(!!ink).toBe(visible);
    if (visible) {
      expect(ink!.getAttribute('aria-label')).toBe('Ink annotation');
      expect(ink!.querySelector('path')?.getAttribute('d')?.split('M')).toHaveLength(3);
    }
    putCaret(surface, 4, 1);
    surface.type('Y');
    expect(surface.session.bodyText()).toBe('Begin\nUphiYll');
    const saved = await editor.save();
    const xml = strFromU8(unzipSync(new Uint8Array(saved))['word/sign.xml']!);
    expect(xml).toContain(traces);
    expect(!!open(saved).container.querySelector('[data-docx-ink]')).toBe(visible);
  }
});

test('reject unsupported traces or channel instructions without emitting a source URL or drawing', () => {
  for (const value of [
    '<trace>1 2, 3 4</trace><annotation>url(https://example.org)</annotation>',
    '<trace brushRef="https://example.org/brush">1 2, 3 4</trace>',
    '<trace>1 2, 3 4, Infinity 5</trace>',
    '<trace>0 0, 1 1 2</trace>',
    '<trace>0 0, 1 1, 2e50 3</trace>',
    '<trace>' + Array(257).fill('1 2').join(',') + '</trace>',
  ]) {
    const { container, notice } = open(
      importPackage(withMarker, undefined, 'Path', { traces: value })
    );
    expect(notice().textContent).toBe('[XML]');
    expect(container.querySelector('[data-docx-ink]')).toBeNull();
    expect(container.textContent).not.toContain('example.org');
  }
});

test('state the omission visibly for a missing import', () => {
  const { preview } = open(importPackage(start + chunk() + start));
  expect(preview().textContent).toBe('Embedded content not shown');
  expect(preview().getAttribute('aria-label')).toBe(preview().textContent);
});
