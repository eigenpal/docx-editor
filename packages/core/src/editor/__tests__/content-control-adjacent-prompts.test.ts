import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// A row of inline controls that each show a one-character placeholder (`w:showingPlcHdr`,
// ECMA-376 Part 1, §17.5.2.39). Form templates write a zero-width space as that placeholder,
// so the controls share their edges. Each control must still take its own keystrokes, and
// the arrow keys must reach each one.

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { applyTreeOp } from '../../store/store/tree-op-apply.ts';
import { readOoxmlPackage } from '../../store/index.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-serialize.ts';
import type { OoxmlNode } from '../../store/package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ZWSP = '​';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const prompt = (tag: string) =>
  `<w:sdt><w:sdtPr><w:tag w:val="${tag}"/><w:showingPlcHdr/><w:text/></w:sdtPr>` +
  `<w:sdtContent>${run(ZWSP)}</w:sdtContent></w:sdt>`;

/** "Case " (offsets 0 to 5), then D1 to D4 at offsets 5 to 9, then " end". */
const BODY = `<w:p>${run('Case ')}${['D1', 'D2', 'D3', 'D4'].map(prompt).join('')}${run(' end')}</w:p>`;

function docx(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${BODY}<w:sectPr/></w:body></w:document>`
    ),
  });
}

const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

function mount() {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, fonts: [] });
  editor.load(docx());
  opened.push(() => {
    editor.destroy();
    container.remove();
  });
  return { editor, container };
}

/** Each control's tag and text, in document order, with the placeholder written as `·`. */
function controls(xml: string): string[] {
  return xml
    .split('<w:tag w:val="')
    .slice(1)
    .map((control) => {
      const [tag = ''] = control.split('"', 1);
      if (control.startsWith(`${tag}"/><w:showingPlcHdr/>`)) return `${tag}:prompt`;
      const start = control.indexOf('<w:t>') + '<w:t>'.length;
      const text = control.slice(start, control.indexOf('</w:t>', start));
      return `${tag}:${text.replaceAll(ZWSP, '·')}`;
    });
}

describe('adjacent one-character prompts', () => {
  test('typing at each shared edge fills one control and leaves the others showing their prompt', () => {
    const expected = [
      ['D1:X', 'D2:prompt', 'D3:prompt', 'D4:prompt'],
      ['D1:prompt', 'D2:X', 'D3:prompt', 'D4:prompt'],
      ['D1:prompt', 'D2:prompt', 'D3:X', 'D4:prompt'],
      ['D1:prompt', 'D2:prompt', 'D3:prompt', 'D4:X'],
    ];
    expected.forEach((want, index) => {
      const { editor } = mount();
      const surface = editor.surface!;
      const point = { paragraphId: surface.session.paragraphIds()[0]!, offset: 5 + index };
      surface.setSelection({ anchor: point, head: point });
      surface.type('X');
      const part = surface.session.currentPackage().parts.get('/word/document.xml')!;
      expect(controls(serializeOoxmlPart(part))).toEqual(want);
      // The caret follows the typed letter.
      expect(surface.state().selection.head.offset).toBe(6 + index);
    });
  });

  test('typing over a selected prompt fills that control, not the untouched one before it', () => {
    for (const [index, want] of [
      [1, ['D1:prompt', 'D2:Ann', 'D3:prompt', 'D4:prompt']],
      [3, ['D1:prompt', 'D2:prompt', 'D3:prompt', 'D4:Ann']],
    ] as const) {
      const { editor } = mount();
      const surface = editor.surface!;
      const paragraphId = surface.session.paragraphIds()[0]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 5 + index },
        head: { paragraphId, offset: 6 + index },
      });
      for (const letter of 'Ann') surface.type(letter);
      const part = surface.session.currentPackage().parts.get('/word/document.xml')!;
      expect(controls(serializeOoxmlPart(part))).toEqual([...want]);
      expect(surface.state().selection.head.offset).toBe(8 + index);
    }
  });

  test('pasting plain text over the second prompt fills only that control', () => {
    const { editor } = mount();
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 6 },
      head: { paragraphId, offset: 7 },
    });
    surface.pasteRich('Bob', null);
    const part = surface.session.currentPackage().parts.get('/word/document.xml')!;
    expect(controls(serializeOoxmlPart(part))).toEqual([
      'D1:prompt',
      'D2:Bob',
      'D3:prompt',
      'D4:prompt',
    ]);
    expect(surface.state().selection.head.offset).toBe(9);
  });

  test('an insert that names its control replaces only that prompt', () => {
    const loaded = readOoxmlPackage(docx());
    if (!loaded.ok) throw new Error(loaded.reason);
    const part = loaded.package.parts.get('/word/document.xml')!;
    const paragraph = (part.root as { children: OoxmlNode[] }).children[0]!;
    const paragraphNode = (paragraph as { children: OoxmlNode[] }).children[0]!;
    const ids: string[] = [];
    const walk = (node: OoxmlNode): void => {
      if (node.kind === 'contentControl') ids.push(node.id);
      for (const child of (node as { children?: OoxmlNode[] }).children ?? []) walk(child);
    };
    walk(paragraphNode);
    const named = applyTreeOp(part, {
      op: 'insertText',
      paragraphId: paragraphNode.id,
      offset: 6,
      text: 'X',
      inside: ids[1]!,
    });
    if (!named.ok) throw new Error(named.reason);
    expect(controls(serializeOoxmlPart(named.part))).toEqual([
      'D1:prompt',
      'D2:X',
      'D3:prompt',
      'D4:prompt',
    ]);
    // Unnamed, the offset rule picks the first prompt at that offset, and only that one.
    const unnamed = applyTreeOp(part, {
      op: 'insertText',
      paragraphId: paragraphNode.id,
      offset: 5,
      text: 'X',
    });
    if (!unnamed.ok) throw new Error(unnamed.reason);
    expect(controls(serializeOoxmlPart(unnamed.part))).toEqual([
      'D1:X',
      'D2:prompt',
      'D3:prompt',
      'D4:prompt',
    ]);
  });

  test('the arrow keys select each prompt in turn', () => {
    const { editor, container } = mount();
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({ anchor: { paragraphId, offset: 4 }, head: { paragraphId, offset: 4 } });
    const pages = container.querySelector('.docx-pages')!;
    const press = (key: string): string => {
      pages.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      const { anchor, head } = surface.state().selection;
      return `${anchor.offset}-${head.offset}`;
    };
    const right = Array.from({ length: 9 }, () => press('ArrowRight'));
    // A selected prompt collapses to its end, then the next step selects the next prompt.
    expect(right).toEqual(['5-6', '6-6', '6-7', '7-7', '7-8', '8-8', '8-9', '9-9', '10-10']);
    const left = Array.from({ length: 9 }, () => press('ArrowLeft'));
    expect(left).toEqual(['9-9', '8-9', '8-8', '7-8', '7-7', '6-7', '6-6', '5-6', '5-5']);
  });

  test('Tab and Shift+Tab walk the prompts one by one, and change nothing', () => {
    const { editor } = mount();
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    const before = serializeOoxmlPart(
      surface.session.currentPackage().parts.get('/word/document.xml')!
    );
    surface.setSelection({
      anchor: { paragraphId, offset: 5 },
      head: { paragraphId, offset: 6 },
    });
    const at = () => {
      const { anchor, head } = surface.state().selection;
      return [Math.min(anchor.offset, head.offset), Math.max(anchor.offset, head.offset)];
    };
    for (const want of [6, 7, 8, 5]) {
      expect(surface.contentControls.tab('next')).toBe(true);
      expect(at()).toEqual([want, want + 1]);
    }
    expect(surface.contentControls.tab('previous')).toBe(true);
    expect(at()).toEqual([8, 9]);
    // A caret at the start of a prompt is in that control.
    const caret = { paragraphId, offset: 6 };
    surface.setSelection({ anchor: caret, head: caret });
    expect(surface.contentControls.tab('next')).toBe(true);
    expect(at()).toEqual([7, 8]);
    const after = serializeOoxmlPart(
      surface.session.currentPackage().parts.get('/word/document.xml')!
    );
    expect(after).toBe(before);
  });

  test('typed values with Tab between them fill the prompts in turn, keys queued or not', () => {
    for (const queued of [true, false]) {
      const { editor, container } = mount();
      const surface = editor.surface!;
      const paragraphId = surface.session.paragraphIds()[0]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 5 },
        head: { paragraphId, offset: 6 },
      });
      const pages = container.querySelector('.docx-pages')!;
      const tab = () =>
        pages.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
        );
      for (const word of ['Xx', 'Yy', 'Zz']) {
        for (const letter of word) {
          if (queued) surface.enqueueType(letter);
          else surface.type(letter);
        }
        if (word !== 'Zz') tab();
      }
      surface.flushPendingInput();
      const part = surface.session.currentPackage().parts.get('/word/document.xml')!;
      expect(controls(serializeOoxmlPart(part))).toEqual(['D1:Xx', 'D2:Yy', 'D3:Zz', 'D4:prompt']);
      editor.destroy();
    }
  });
});
