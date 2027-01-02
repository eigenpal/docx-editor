import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { projectExternalHtml } from '../clipboard-html-read.ts';
import {
  chunk,
  directions,
  directionsOrder,
  importPackage,
  marker,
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
        return directionsOrder(strFromU8(parts['word/document.xml']!));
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

test('prevent blank compact input from replacing an equation with an unsupported text run', () => {
  const content = '<m:r><m:rPr><m:brk/></m:rPr><m:t>x</m:t></m:r>';
  const { surface } = open(importPackage(`<w:p><m:oMath>${content}</m:oMath></w:p>`));
  putCaret(surface, 0);
  const equation = surface.equations.equationAtCaret()!;
  expect(equation).toMatchObject({ fallbackText: 'x', linear: '', supported: false });
  expect(surface.equations.can(equation.id, 'replace', 'a')).toMatchObject({
    ok: false,
    code: 'unsupported',
    reason: 'compact linear text cannot spell this equation',
  });
  expect(surface.equations.can(equation.id, 'remove')).toEqual({ ok: true });
});

test('retain formatted variables and the XML notice when editing beside a fraction', async () => {
  const numerator = `<m:r><m:t>x</m:t>${marker}<m:t>y</m:t></m:r>`;
  const fraction = `<m:f><m:num>${numerator}</m:num><m:den><m:r><m:t>z</m:t></m:r></m:den></m:f>`;
  const { editor, surface, container } = open(
    importPackage(`<w:p><m:oMath>${fraction}</m:oMath></w:p>`)
  );
  const rendered = (root: HTMLElement) => {
    const group = root.querySelector('[data-docx-equation]')!;
    expect(group.textContent).toBe('𝑥[XML]𝑦𝑧');
    expect(group.querySelector('.docx-equation-fraction-bar')).not.toBeNull();
    expect(group.querySelector('.docx-equation-fallback')?.textContent).toBe('[XML]');
    expect(group.getAttribute('aria-label')).toBe('x[XML]yz');
  };
  rendered(container);
  putCaret(surface, 0);
  const ops = surface.equations;
  const equation = ops.equationAtCaret()!;
  expect(equation).toMatchObject({ start: 0, end: 1, supported: false, linear: '' });
  expect(ops.can(equation.id, 'replace')).toMatchObject({ ok: false, code: 'unsupported' });
  expect(ops.applyEquation(equation.id, 'x+y')).toBe(false);
  expect(ops.can(equation.id, 'replaceExpression', equation.expression).ok).toBe(false);
  surface.selectAll();
  expect(surface.copyFlavours().text).toBe('x[XML]yz');
  putCaret(surface, 1);
  surface.type('!');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  const bytes = await editor.save();
  const saved = unzipSync(new Uint8Array(bytes));
  expect(strFromU8(saved['word/document.xml']!)).toContain(numerator);
  expect(strFromU8(saved['word/_rels/document.xml.rels']!)).toContain('Target="sign.xml"');
  expect(strFromU8(saved['word/sign.xml']!)).toContain('Map');
  const reopened = open(bytes);
  expect(reopened.surface.session.bodyText()).toBe('\uFFFC!');
  rendered(reopened.container);
});

test('keep each XML notice in external equation formats without exposing its relationship', () => {
  const properties = '<m:rPr><m:sty m:val="bi"/></m:rPr>';
  const content = `${marker}<m:t>x</m:t>${marker}${marker}<m:t>y</m:t>${marker}`;
  const { surface } = open(
    importPackage(`<w:p><m:oMath><m:r>${properties}${content}</m:r></m:oMath></w:p>`)
  );
  surface.selectAll();
  const { text, html } = surface.copyFlavours();
  expect(text).toBe('[XML]x[XML][XML]y[XML]');
  const notice = '<m:r><m:rPr><m:nor/></m:rPr>[XML]</m:r>';
  expect(html).toContain(
    `${notice}<b><i><m:r>x</m:r></i></b>${notice}${notice}<b><i><m:r>y</m:r></i></b>${notice}`
  );
  expect(html?.match(/<mtext>\[XML\]<\/mtext>/g)).toHaveLength(4);
  const external = projectExternalHtml(html!);
  if (!external.ok) throw new Error(external.reason);
  const xml = strFromU8(unzipSync(external.fragmentBytes)['word/document.xml']!);
  expect(xml).not.toContain('w:contentPart');
  expect(xml.match(/\[XML\]/g)).toHaveLength(4);
});

test.each([
  ['<m:sty m:val="p"/>', 'x[XML]y'],
  ['<m:sty m:val="b"/>', '𝐱[XML]𝐲'],
  ['<m:sty m:val="i"/>', '𝑥[XML]𝑦'],
  ['<m:sty m:val="bi"/>', '𝒙[XML]𝒚'],
  ['<m:nor/>', 'x[XML]y'],
  ['<m:nor m:val="0"/>', '𝑥[XML]𝑦'],
  ['<m:nor m:val="false"/>', '𝑥[XML]𝑦'],
  ['<m:nor m:val="off"/>', '𝑥[XML]𝑦'],
])('keep %s on external paste with and without a content part', (style, expected) => {
  for (const part of [marker, '']) {
    const run = `<m:r><m:rPr>${style}</m:rPr><m:t>x</m:t>${part}<m:t>y</m:t></m:r>`;
    const { surface } = open(importPackage(`<w:p><m:oMath>${run}</m:oMath></w:p>`));
    surface.selectAll();
    const { html } = surface.copyFlavours();
    const mathml = html?.match(/<math\b.*?<\/math>/)?.[0];
    for (const markup of [html, mathml]) {
      if (!markup) throw new Error('Missing equation on copy');
      const external = projectExternalHtml(markup);
      if (!external.ok) throw new Error(external.reason);
      const { container } = open(external.fragmentBytes);
      expect(container.querySelector('[data-docx-equation]')?.textContent).toBe(
        part ? expected : expected.replace('[XML]', '')
      );
    }
  }
});
