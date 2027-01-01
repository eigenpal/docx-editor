// In a header, a footer or a note, an inline content control (`w:sdt`, CT_SdtRun, ECMA-376
// Part 1 §17.5.2.31) owns only its own text, so text typed beside it stays beside it.
//
// The caret there resolved to any control in the paragraph, so the engine refused every
// keystroke outside the control with `offset-out-of-range`. The body is the reference: the same
// paragraph gives the same control and the same text in every story.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipDoc } from '../../store/__tests__/canonical-primitive-journal-coverage-support.ts';
import { findNode } from '../../store/package/ooxml-edit.ts';
import type { OoxmlNode } from '../../store/package/ooxml-tree.ts';
import { createDocxEditor } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPES = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (tag: string, content: string, properties = '') =>
  `<w:sdt><w:sdtPr><w:tag w:val="${tag}"/>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const PROMPT = '<w:showingPlcHdr/><w:text/>';
/** A tracked deletion (`w:del`, §17.13.5.14), which an editor without a review module hides. */
const DELETED =
  '<w:del w:id="7" w:author="Bob" w:date="2026-12-01T10:00:00Z">' +
  '<w:r><w:delText>xy</w:delText></w:r></w:del>';

const PARAGRAPHS: Record<string, string> = {
  value: `${run('ab')}${control('one', run('cd'), '<w:text/>')}${run('ef')}`,
  prompt: `${run('ab')}${control('one', run('cd'), PROMPT)}${run('ef')}`,
  'two adjacent': `${run('a')}${control('one', run('bc'), '<w:text/>')}${control('two', run('de'), '<w:text/>')}${run('f')}`,
  'value then prompt': `${control('one', run('bc'), '<w:text/>')}${control('two', run('de'), PROMPT)}`,
  nested: `${run('a')}${control('outer', `${run('b')}${control('inner', run('cd'), '<w:text/>')}${run('e')}`)}${run('f')}`,
  'value then deleted text': `${run('ab')}${control('one', run('cd'), '<w:text/>')}${DELETED}${run('ef')}`,
  'deleted text then value': `${run('ab')}${DELETED}${control('one', run('cd'), '<w:text/>')}${run('ef')}`,
  'prompt then deleted text': `${run('ab')}${control('one', run('cd'), PROMPT)}${DELETED}${run('ef')}`,
  'deleted text then prompt': `${run('ab')}${DELETED}${control('one', run('cd'), PROMPT)}${run('ef')}`,
  'content locked': `${run('ab')}${control('one', run('cd'), '<w:lock w:val="contentLocked"/><w:text/>')}${run('ef')}`,
};

const paragraph = (name: string) => `<w:p>${PARAGRAPHS[name]!}</w:p>`;

function file(content: string): Uint8Array {
  return zipDoc({
    body:
      `${content}<w:p>${run('Note')}<w:r><w:footnoteReference w:id="1"/></w:r></w:p>` +
      `<w:sectPr><w:headerReference xmlns:r="${R}" w:type="default" r:id="rHeader"/></w:sectPr>`,
    rels:
      `<Relationship Id="rHeader" Type="${R}/header" Target="header1.xml"/>` +
      `<Relationship Id="rNotes" Type="${R}/footnotes" Target="footnotes.xml"/>`,
    overrides:
      `<Override PartName="/word/header1.xml" ContentType="${TYPES}.header+xml"/>` +
      `<Override PartName="/word/footnotes.xml" ContentType="${TYPES}.footnotes+xml"/>`,
    extraXml: {
      'word/header1.xml': `<w:hdr xmlns:w="${W}">${content}</w:hdr>`,
      'word/footnotes.xml': `<w:footnotes xmlns:w="${W}"><w:footnote w:id="1">${content}</w:footnote></w:footnotes>`,
    },
  });
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

type Story = 'body' | 'header' | 'footnote';
type Surface = ReturnType<typeof openIn>['surface'];

/** An editor with the caret's story open, and the paragraph under test in that story. */
function openIn(story: Story, content: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: file(content), fonts: [] });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  if (story === 'header') {
    const command = { type: 'editHeaderFooter', position: 'header', sectionIndex: 0 } as const;
    expect(editor.exec(command).ok).toBe(true);
  }
  if (story === 'footnote') expect(surface.enterNote('footnote:1')).toBe(true);
  const scope = { body: undefined, header: 'headerFooter', footnote: 'note' }[story];
  const paragraphId = editor.findMatches('b').find((match) => match.scope?.kind === scope)!.blockId;
  const select = (anchor: number, head: number) =>
    surface.setSelection({
      anchor: { paragraphId, offset: anchor },
      head: { paragraphId, offset: head },
    });
  const text = () => {
    const part = surface.session
      .currentPackage()
      .parts.get(paragraphId.slice(0, paragraphId.indexOf('#')))!;
    return textOf(findNode(part, paragraphId)!);
  };
  return { editor, surface, select, text };
}

function textOf(node: OoxmlNode): string {
  if (node.kind === 'textValue') return node.value;
  const inner = node.children.map(textOf).join('');
  // Brackets show which side of a control's edge the text is on.
  return node.kind === 'contentControl' ? `[${inner}]` : inner;
}

const LENGTH: Record<string, number> = {
  'value then prompt': 4,
  'value then deleted text': 8,
  'deleted text then value': 8,
  'prompt then deleted text': 8,
  'deleted text then prompt': 8,
};

/** What each caret and range in the paragraph gives: the control there, and the typed text. */
function answers(story: Story, name: string) {
  const length = LENGTH[name] ?? 6;
  const found: Record<string, unknown> = {};
  const { surface, select } = openIn(story, paragraph(name));
  for (let anchor = 0; anchor <= length; anchor += 1) {
    for (let head = 0; head <= length; head += 1) {
      select(anchor, head);
      found[`${anchor}-${head}`] = surface.contentControls.atCaret()?.tag ?? null;
    }
  }
  for (let offset = 0; offset <= length; offset += 1) {
    const opened = openIn(story, paragraph(name));
    opened.select(offset, offset);
    const { ok } = opened.editor.exec({ type: 'insertText', text: 'X' });
    found[`type ${offset}`] = `${ok} ${opened.text()}`;
  }
  return found;
}

/** The control for every range that crosses the edge between the two paragraphs in a block. */
function rangesInBlock(story: Story) {
  const block =
    `<w:sdt><w:sdtPr><w:tag w:val="block"/></w:sdtPr><w:sdtContent><w:p>${run('bbbb')}</w:p>` +
    `${paragraph('value')}</w:sdtContent></w:sdt><w:p>${run('bail')}</w:p>`;
  const { editor, surface } = openIn(story, block);
  const scope = { body: undefined, header: 'headerFooter', footnote: 'note' }[story];
  const ids = new Set(
    editor
      .findMatches('b')
      .filter((match) => match.scope?.kind === scope)
      .map((match) => match.blockId)
  );
  const [first, second, after] = [...ids] as [string, string, string];
  const found: Record<string, unknown> = {};
  const ask = (name: string, anchor: [string, number], head: [string, number]) => {
    surface.setSelection({
      anchor: { paragraphId: anchor[0], offset: anchor[1] },
      head: { paragraphId: head[0], offset: head[1] },
    });
    found[name] = surface.contentControls.atCaret()?.tag ?? null;
  };
  for (const near of [0, 2, 4]) {
    for (let inside = 0; inside <= 6; inside += 1) {
      ask(`first ${near} to second ${inside}`, [first, near], [second, inside]);
      ask(`second ${inside} to first ${near}`, [second, inside], [first, near]);
      ask(`after ${near} to second ${inside}`, [after, near], [second, inside]);
      ask(`second ${inside} to after ${near}`, [second, inside], [after, near]);
    }
  }
  return found;
}

describe.each(['header', 'footnote'] as const)(
  'a paragraph with inline controls in a %s',
  (story) => {
    test.each(Object.keys(PARAGRAPHS))('%s: every caret gives what the body gives', (name) => {
      expect(answers(story, name)).toEqual(answers('body', name));
    });

    test('text and a break that replace a range before a control stay beside it', () => {
      const { editor, surface, select, text } = openIn(story, paragraph('value'));
      select(1, 2);
      for (const letter of 'XY') editor.exec({ type: 'insertText', text: letter });
      surface.insertLineBreak();
      editor.exec({ type: 'insertText', text: 'Z' });
      expect(text()).toBe('aXYZ[cd]ef');
    });

    test('text typed before and after a control stays beside it', () => {
      const { editor, select, text } = openIn(story, paragraph('value'));
      select(0, 0);
      expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
      select(7, 7);
      expect(editor.exec({ type: 'insertText', text: 'Y' }).ok).toBe(true);
      expect(text()).toBe('Xab[cd]efY');
    });

    test('a range over two paragraphs names the control that the body names', () => {
      const expected = rangesInBlock('body');
      expect(expected['second 2 to first 0']).toBe('block');
      expect(expected['second 3 to after 2']).toBe('one');
      expect(rangesInBlock(story)).toEqual(expected);
    });

    test('text beside an inline control in a block control still belongs to the block control', () => {
      const block =
        `<w:sdt><w:sdtPr><w:tag w:val="block"/></w:sdtPr><w:sdtContent>${paragraph('value')}` +
        '</w:sdtContent></w:sdt>';
      const { surface, select } = openIn(story, block);
      select(1, 1);
      expect(surface.contentControls.atCaret()?.tag).toBe('block');
      select(3, 3);
      expect(surface.contentControls.atCaret()?.tag).toBe('one');
    });
  }
);

describe.each(['body', 'header', 'footnote'] as const)(
  'a control beside hidden deleted text in a %s',
  (story) => {
    test.each([
      // Text in or after the deletion goes after it, and outside the control.
      ['value then deleted text', ['ab[cdX]xyef', 'ab[cd]xyXef', 'ab[cd]xyXef']],
      ['deleted text then value', ['abxy[Xcd]ef', 'abxy[cXd]ef', 'abxy[cdX]ef']],
    ])('%s: text goes where the caret is', (name, expected) => {
      const typed = [4, 5, 6].map((offset) => {
        const opened = openIn(story, paragraph(name));
        opened.select(offset, offset);
        expect(opened.editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
        return opened.text();
      });
      expect(typed).toEqual(expected);
    });
  }
);

describe.each(['body', 'header', 'footnote'] as const)(
  'text typed over a label before a control in a %s',
  (story) => {
    test.each([
      ['a deleted word', 'ab cd', (surface: Surface) => surface.deleteWordBackward(), 'ab '],
      ['bold', 'abc', (surface: Surface) => surface.toggleRunProperty('b'), 'abc'],
    ] as const)('stays before the control after %s', (_name, typed, act, left) => {
      const { surface, select, text } = openIn(story, paragraph('value'));
      select(0, 2);
      [...typed].forEach((letter) => surface.type(letter));
      act(surface);
      surface.type('x');
      expect(text()).toBe(`${left}x[cd]ef`);
      surface.deleteBackward();
      surface.deleteBackward();
      expect(text()).toBe(`${left.slice(0, -1)}[cd]ef`);
    });
  }
);
