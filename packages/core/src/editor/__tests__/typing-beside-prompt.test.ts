// Text that replaces a range beside a placeholder.
//
// A content control that shows its placeholder (`w:showingPlcHdr`, ECMA-376 Part 1,
// §17.5.2.39) holds no value. A range that ends or starts at the placeholder's edge selects
// nothing of it, so the text that replaces the range must leave the placeholder as it is. A
// range that a control (`w:sdt`, CT_SdtRun, §17.5.2.31) holds is that control's value, so the
// new text goes in that control.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const run = (text: string, properties = '') =>
  `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (content: string, properties = '<w:text/>') =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const prompt = (text: string, properties = '') =>
  control(
    run(text, '<w:rStyle w:val="PlaceholderText"/>'),
    `${properties}<w:showingPlcHdr/><w:text/>`
  );
const link = (content: string) => `<w:hyperlink w:anchor="x">${content}</w:hyperlink>`;
const mark = 'w:id="9" w:author="Bob" w:date="2026-12-01T10:00:00Z"';
const inserted = (text: string) => `<w:ins ${mark}>${run(text)}</w:ins>`;
const LABEL = run('Name');
const HINT = prompt('Hint');
/** A control that goes at its first edit (`w:temporary`, §17.5.2.43). */
const TEMPORARY = '<w:temporary/><w:text/>';

/** The sign each tag gives in a shape; every other tag gives none. */
const SIGNS: [RegExp, string][] = [
  [/^<w:p[ >]/, '|'],
  [/^<w:sdt>$/, '['],
  [/^<\/w:sdt>$/, ']'],
  [/^<w:showingPlcHdr\/>$/, 'prompt:'],
  [/^<w:rStyle w:val="PlaceholderText"\/>$/, '~'],
  [/^<w:hyperlink[ >]/, '('],
  [/^<\/w:hyperlink>$/, ')'],
  [/^<w:commentRangeStart /, '{'],
  [/^<w:commentRangeEnd /, '}'],
  [/^<w:tab\/>$/, '>'],
  [/^<w:br\/>$/, '/'],
];

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function open(content: string, from: number, to = from) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(`<w:p>${content}</w:p>${paragraph('end')}`),
    fonts: [],
    author: 'Ada',
    modules: [stubReviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  const select = (anchor: number, head = anchor) =>
    surface.setSelection({
      anchor: { paragraphId, offset: anchor },
      head: { paragraphId, offset: head },
    });
  select(from, to);
  const type = (text: string) => [...text].forEach((letter) => surface.type(letter));
  const documentXml = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  /** The first paragraph: a control in `[]`, a link in `()`, a commented range in `{}`. */
  const saved = async () => {
    const xml = await documentXml();
    const shape = (xml.slice(xml.indexOf('<w:body>') + 8).match(/<[^>]*>|[^<]+/g) ?? [])
      .map((part) =>
        part.startsWith('<') ? (SIGNS.find(([tag]) => tag.test(part))?.[1] ?? '') : part
      )
      .join('');
    return shape.slice(1, shape.lastIndexOf('|end'));
  };
  const caret = () => surface.state().selection.head.offset;
  return { container, editor, surface, select, type, documentXml, saved, caret };
}

type Typed = ReturnType<typeof open>;

/** An input method that writes `text` over the native selection and then commits it. */
function compose(container: HTMLElement, text: string) {
  const pages = container.querySelector('.docx-pages')!;
  const fire = (type: string, data = '') => {
    const event = new CompositionEvent(type, { bubbles: true });
    Object.defineProperty(event, 'data', { value: data });
    pages.dispatchEvent(event);
  };
  fire('compositionstart');
  fire('compositionupdate', text);
  const selection = document.getSelection()!;
  const { startContainer, startOffset, endOffset } = selection.getRangeAt(0);
  if (startContainer instanceof Text) {
    const { data } = startContainer;
    startContainer.data = data.slice(0, startOffset) + text + data.slice(endOffset);
    const end = startOffset + text.length;
    selection.setBaseAndExtent(startContainer, end, startContainer, end);
  }
  fire('compositionend', text);
}

describe('text that replaces a range that ends at a placeholder', () => {
  /** The content, the range, the content with `Bob` typed, and with it pasted if that differs. */
  const cases: Record<string, [string, number, number, string, string?]> = {
    'a label': [LABEL + HINT, 0, 4, 'Bob[prompt:~Hint]'],
    'a part of a label': [LABEL + HINT, 2, 4, 'NaBob[prompt:~Hint]'],
    'a bold label': [run('Name', '<w:b/>') + HINT, 0, 4, 'Bob[prompt:~Hint]'],
    'a link': [link(LABEL) + HINT, 0, 4, '(Bob)[prompt:~Hint]', '(Bo)b[prompt:~Hint]'],
    'a commented label': [
      `<w:commentRangeStart w:id="3"/>${LABEL}<w:commentRangeEnd w:id="3"/>${HINT}`,
      0,
      4,
      '{Bob}[prompt:~Hint]',
      '{Bo}b[prompt:~Hint]',
    ],
    'a bookmarked label': [
      `<w:bookmarkStart w:id="5" w:name="b"/>${LABEL}<w:bookmarkEnd w:id="5"/>${HINT}`,
      0,
      4,
      'Bob[prompt:~Hint]',
    ],
    'a tracked insertion': [inserted('Name') + HINT, 0, 4, 'Bob[prompt:~Hint]'],
    'a label between two placeholders': [
      prompt('One') + LABEL + HINT,
      3,
      7,
      '[prompt:~One]Bob[prompt:~Hint]',
    ],
    'a label in an outer control': [
      control(LABEL + HINT, '<w:richText/>'),
      0,
      4,
      '[Bob[prompt:~Hint]]',
    ],
    'a label before a locked placeholder': [
      LABEL + prompt('Hint', '<w:lock w:val="contentLocked"/>'),
      0,
      4,
      'Bob[prompt:~Hint]',
    ],
    'a label before a temporary placeholder': [
      LABEL + prompt('Hint', '<w:temporary/>'),
      0,
      4,
      'Bob[prompt:~Hint]',
    ],
    'the value of another control': [control(LABEL) + HINT, 0, 4, '[Bob][prompt:~Hint]'],
    'a temporary value': [control(LABEL, TEMPORARY) + HINT, 0, 4, 'Bob[prompt:~Hint]'],
    'a value and a label': [control(run('Val')) + LABEL + HINT, 0, 7, '[Bob][prompt:~Hint]'],
    'a part of a value and a label': [
      control(run('Val')) + LABEL + HINT,
      1,
      7,
      '[VBob][prompt:~Hint]',
    ],
    'a label that starts an outer control after a placeholder': [
      prompt('One') + control(LABEL + HINT, '<w:richText/>'),
      3,
      7,
      '[prompt:~One][Bob[prompt:~Hint]]',
    ],
    'a label in two outer controls after a placeholder': [
      prompt('One') + control(control(LABEL + HINT, '<w:richText/>'), '<w:richText/>'),
      3,
      7,
      '[prompt:~One][[Bob[prompt:~Hint]]]',
    ],
    'a label and a value': [LABEL + control(run('Val')) + HINT, 0, 7, '[Bob][prompt:~Hint]'],
  };
  for (const [name, [content, from, to, typed, pasted = typed]] of Object.entries(cases)) {
    test(`${name}: typed`, async () => {
      const { surface, type, saved, caret } = open(content, from, to);
      const before = await saved();
      type('Bob');
      expect(await saved()).toBe(typed);
      expect(caret()).toBe(from + 3);
      for (let i = 0; i < 3 && (await saved()) !== before; i += 1) surface.undo();
      expect(await saved()).toBe(before);
      for (let i = 0; i < 3; i += 1) surface.redo();
      expect(await saved()).toBe(typed);
    });

    test(`${name}: pasted, then typed`, async () => {
      const { surface, type, saved, caret } = open(content, from, to);
      surface.insertPlainText('Bo');
      type('b');
      expect(await saved()).toBe(pasted);
      expect(caret()).toBe(from + 3);
    });
  }

  test('a tab or a line break, then typed text', async () => {
    const tab = open(LABEL + HINT, 0, 4);
    tab.surface.insertTab();
    tab.type('b');
    expect(await tab.saved()).toBe('>b[prompt:~Hint]');
    const lineBreak = open(LABEL + HINT, 0, 4);
    lineBreak.surface.insertLineBreak();
    lineBreak.type('b');
    expect(await lineBreak.saved()).toBe('/b[prompt:~Hint]');
  });

  test('a corrected letter stays before the placeholder', async () => {
    for (const [content, expected] of [
      [LABEL + HINT, 'Bob[prompt:~Hint]'],
      [link(LABEL) + HINT, '(Bob)[prompt:~Hint]'],
    ] as const) {
      const { surface, type, saved } = open(content, 0, 4);
      type('Box');
      surface.deleteBackward();
      type('b');
      expect(await saved()).toBe(expected);
    }
  });

  test('text typed after a removed letter does not take the placeholder style', async () => {
    for (const [content, expected] of [
      [prompt('One') + LABEL + HINT, '[prompt:~One]Bob[prompt:~Hint]'],
      [prompt('One') + control(LABEL + HINT, '<w:richText/>'), '[prompt:~One][Bob[prompt:~Hint]]'],
    ] as const) {
      const { surface, type, saved } = open(content, 3, 7);
      type('x');
      surface.deleteBackward();
      type('Bob');
      expect(await saved()).toBe(expected);
    }
  });

  test('text after a placeholder in an outer control, once its last letter is removed', async () => {
    const outer = (content: string) => control(content, '<w:richText/>');
    for (const [content, from, expected] of [
      [outer(HINT + LABEL), 4, '[[prompt:~Hint]Bob]'],
      [outer(HINT + LABEL) + run('more'), 4, '[[prompt:~Hint]Bob]more'],
      [outer(run('Co') + outer(HINT + LABEL)), 6, '[Co[[prompt:~Hint]Bob]]'],
      [outer(link(HINT) + LABEL), 4, '[([prompt:~Hint])Bob]'],
      [outer(prompt('Hint', '<w:temporary/>') + LABEL), 4, '[[prompt:~Hint]Bob]'],
    ] as const) {
      const corrected = open(content, from, from + 4);
      corrected.type('x');
      corrected.surface.deleteBackward();
      corrected.type('Bob');
      expect(await corrected.saved()).toBe(expected);
      const deleted = open(content, from, from + 4);
      deleted.surface.deleteBackward();
      deleted.type('Bob');
      expect(await deleted.saved()).toBe(expected);
    }
  });

  test('composed text over a label that starts an outer control', async () => {
    const content = prompt('One') + control(LABEL + HINT, '<w:richText/>');
    const { container, surface, saved } = open(content, 3, 7);
    compose(container, 'Bo');
    await new Promise((resolve) => setTimeout(resolve, 0));
    surface.type('b');
    expect(await saved()).toBe('[prompt:~One][Bob[prompt:~Hint]]');
  });

  test('a caret that moves away and back types in the placeholder again', async () => {
    const { select, type, saved } = open(LABEL + HINT, 0, 4);
    type('Bo');
    select(0);
    select(2);
    type('b');
    expect(await saved()).toBe('Bo[b]');
  });
});

describe('text that replaces a range that starts at the end of a placeholder', () => {
  const ONE = prompt('One');
  const cases: Record<string, [string, number, number, string]> = {
    'the next placeholder': [ONE + HINT, 3, 7, '[prompt:~One][Bob]'],
    'the first placeholder': [ONE + HINT, 0, 3, '[Bob][prompt:~Hint]'],
    'the next value': [ONE + control(LABEL), 3, 7, '[prompt:~One][Bob]'],
    'a part of the next value': [ONE + control(LABEL), 3, 5, '[prompt:~One][Bobme]'],
    'a value between two placeholders': [
      ONE + control(LABEL) + HINT,
      3,
      7,
      '[prompt:~One][Bob][prompt:~Hint]',
    ],
    'text after it': [ONE + run('Names'), 3, 7, '[prompt:~One]Bobs'],
    'a value and text after it': [
      ONE + control(LABEL) + run(' more'),
      3,
      10,
      '[prompt:~One][Bob]re',
    ],
    'a temporary value': [ONE + control(LABEL, TEMPORARY), 3, 7, '[prompt:~One]Bob'],
    'a part of a temporary value': [ONE + control(LABEL, TEMPORARY), 3, 5, '[prompt:~One]Bobme'],
    'a temporary value and text after it': [
      ONE + control(LABEL, TEMPORARY) + run(' more'),
      3,
      10,
      '[prompt:~One]Bobre',
    ],
    'a temporary value between two placeholders': [
      ONE + control(LABEL, TEMPORARY) + HINT,
      3,
      7,
      '[prompt:~One]Bob[prompt:~Hint]',
    ],
    'a temporary value in an outer control': [
      control(ONE + control(LABEL, TEMPORARY), '<w:richText/>'),
      3,
      7,
      '[[prompt:~One]Bob]',
    ],
    'a temporary value that fills a control': [
      ONE + control(control(LABEL, TEMPORARY)),
      3,
      7,
      '[prompt:~One][Bob]',
    ],
  };
  for (const [name, [content, from, to, expected]] of Object.entries(cases)) {
    test(`${name}: typed or pasted`, async () => {
      const typed = open(content, from, to);
      typed.type('Bob');
      expect(await typed.saved()).toBe(expected);
      expect(typed.caret()).toBe(from + 3);
      const pasted = open(content, from, to);
      const before = await pasted.saved();
      pasted.surface.insertPlainText('Bob');
      expect(await pasted.saved()).toBe(expected);
      expect(pasted.caret()).toBe(from + 3);
      pasted.surface.undo();
      expect(await pasted.saved()).toBe(before);
    });
  }
});

describe('text typed at the end of a temporary control', () => {
  // The first edit unwraps the control, so the caret is then outside every control before HINT.
  const temporary = control(LABEL, TEMPORARY);
  const cases: Record<string, [string, string]> = {
    'before a placeholder': [temporary + HINT, 'NameBob[prompt:~Hint]'],
    'before a placeholder in an outer control': [
      control(temporary + HINT),
      '[NameBob[prompt:~Hint]]',
    ],
    'before a control with a value': [temporary + control(run('Ada')), 'NameBob[Ada]'],
  };
  for (const [name, [content, expected]] of Object.entries(cases)) {
    test(name, async () => {
      const typed = open(content, 4);
      typed.type('Bob');
      expect(await typed.saved()).toBe(expected);
      expect(typed.caret()).toBe(7);
      typed.surface.undo();
      expect(await typed.saved()).not.toContain('Bob');
    });
  }

  test('pasted, then typed, before a placeholder', async () => {
    const pasted = open(temporary + HINT, 4);
    pasted.surface.insertPlainText('Bo');
    pasted.type('b');
    expect(await pasted.saved()).toBe('NameBob[prompt:~Hint]');
  });

  test('composed, then typed, before a placeholder', async () => {
    const composed = open(temporary + HINT, 4);
    compose(composed.container, 'Bo');
    composed.type('b');
    expect(await composed.saved()).toBe('NameBob[prompt:~Hint]');
  });

  test('a caret set again at the same position types in the placeholder', async () => {
    const editing = open(temporary + HINT, 4);
    editing.type('B');
    editing.select(5);
    editing.type('ob');
    expect(await editing.saved()).toBe('NameB[ob]');
  });

  test('a caret that moves away and back types in the placeholder again', async () => {
    const editing = open(temporary + HINT, 4);
    editing.type('B');
    editing.select(0);
    editing.select(5);
    editing.type('ob');
    expect(await editing.saved()).toBe('NameB[ob]');
  });

  const between: Record<string, [string, (typed: ReturnType<typeof open>) => void]> = {
    'bold is set': ['NameBob[prompt:~Hint]', ({ surface }) => surface.toggleRunProperty('b')],
    'text is pasted': ['NameBxob[prompt:~Hint]', ({ surface }) => surface.insertPlainText('x')],
    'a letter is undone': [
      'NameBob[prompt:~Hint]',
      ({ surface, type }) => {
        type('x');
        surface.undo();
      },
    ],
    'the first letter is undone': ['Nameob[prompt:~Hint]', ({ surface }) => surface.undo()],
    'the first letter is undone and redone': [
      'NameBob[prompt:~Hint]',
      ({ surface }) => {
        surface.undo();
        surface.redo();
      },
    ],
  };
  for (const [name, [expected, act]] of Object.entries(between)) {
    test(`typing goes on before a placeholder after ${name}`, async () => {
      const typed = open(temporary + HINT, 4);
      typed.type('B');
      act(typed);
      typed.type('o');
      typed.type('b');
      expect(await typed.saved()).toBe(expected);
    });
  }
});

describe('Backspace after text typed beside a control with a value', () => {
  // Backspace at the start of a value stops there. Text typed before the control is not in it.
  const VALUE = control(run('Ada'));
  const cases: Record<string, [string, number, number]> = {
    'over a label': [run('Name') + VALUE, 0, 4],
    'at the end of a temporary control': [control(run('Name'), TEMPORARY) + VALUE, 4, 4],
  };
  for (const mode of ['editing', 'suggesting'] as const)
    for (const [name, [content, from, to]] of Object.entries(cases))
      test(`${name}, ${mode}`, async () => {
        const typed = open(content, from, to);
        typed.editor.setEditingMode(mode);
        typed.select(from, to);
        typed.type('B');
        const first = typed.caret();
        typed.type('ox');
        typed.surface.deleteBackward();
        typed.surface.deleteBackward();
        expect(typed.caret()).toBe(first);
        typed.type('ob');
        expect(typed.caret()).toBe(first + 2);
        expect((await typed.saved()).includes('Bob')).toBe(true);
        expect((await typed.documentXml()).includes('<w:ins ')).toBe(mode === 'suggesting');
        for (let i = 0; i < 3; i++) typed.surface.deleteBackward();
        expect(typed.caret()).toBe(first - 1);
      });

  test('a caret the reader places before the value stops', async () => {
    const placed = open(run('Name') + VALUE, 4);
    placed.surface.deleteBackward();
    expect(await placed.saved()).toBe('Name[Ada]');
  });

  test('a typo is corrected before the value', async () => {
    const typed = open(run('Name') + VALUE, 0, 4);
    typed.type('Box');
    typed.surface.deleteBackward();
    typed.type('b');
    expect(await typed.saved()).toBe('Bob[Ada]');
  });

  /** What happens between the typed text and the next key, and the text it leaves. */
  const between: Record<string, [string, (surface: Typed['surface']) => void, string]> = {
    'a deleted word': ['John Doe', (surface) => surface.deleteWordBackward(), 'John '],
    'an undo and a redo': [
      'Joe',
      (surface) => {
        surface.undo();
        surface.redo();
      },
      'Joe',
    ],
    'a paste and an undo': [
      'Joe',
      (surface) => {
        surface.insertPlainText('pp');
        surface.undo();
      },
      'Joe',
    ],
    'a paste': ['Joe', (surface) => surface.insertPlainText('pp'), 'Joepp'],
    bold: ['Joe', (surface) => surface.toggleRunProperty('b'), 'Joe'],
  };
  const RICH = control(run('Ada'), '<w:richText/>');
  for (const [kind, value, mode] of [
    ['plain text', VALUE, 'editing'],
    ['plain text', VALUE, 'suggesting'],
    ['rich text', RICH, 'editing'],
    ['rich text', RICH, 'suggesting'],
  ] as const)
    for (const [name, [text, act, left]] of Object.entries(between))
      test(`after ${name}, ${kind}, ${mode}`, async () => {
        const start = () => {
          const typed = open(run('Name') + value, 0, 4);
          typed.editor.setEditingMode(mode);
          typed.type(text);
          act(typed.surface);
          return typed;
        };
        const struck = mode === 'suggesting' ? 'Name' : '';
        const deleted = start();
        deleted.surface.deleteBackward();
        expect(await deleted.saved()).toBe(`${struck}${left.slice(0, -1)}[Ada]`);
        deleted.type('xy');
        expect(await deleted.saved()).toBe(`${struck}${left.slice(0, -1)}xy[Ada]`);
        const typed = start();
        typed.type('xy');
        expect(await typed.saved()).toBe(`${struck}${left}xy[Ada]`);
      });

  test('a caret the reader places again after a deleted word goes in the value', async () => {
    const typed = open(run('Name') + VALUE, 0, 4);
    typed.type('John Doe');
    typed.surface.deleteWordBackward();
    typed.select(typed.caret());
    typed.type('x');
    expect(await typed.saved()).toBe('John [xAda]');
  });

  /** A label and what it is in, the label's offset, and the text around `Bob` typed over it. */
  const labels: Record<string, [(value: string) => string, number, string, string]> = {
    'a label that starts an outer control': [
      (value) => control(LABEL + value, '<w:richText/>'),
      0,
      '[',
      '[Ada]]',
    ],
    'a bookmarked label': [
      (value) =>
        `${run('P')}<w:bookmarkStart w:id="5" w:name="b"/>${LABEL}<w:bookmarkEnd w:id="5"/>${value}`,
      1,
      'P',
      '[Ada]',
    ],
  };
  for (const mode of ['editing', 'suggesting'] as const)
    for (const [name, [content, at, before, after]] of Object.entries(labels))
      test.each([VALUE, RICH])(`${name}, ${mode}, %#`, async (value) => {
        const struck = mode === 'suggesting' ? 'Name' : '';
        const over = () => {
          const typed = open(content(value), at, at + 4);
          typed.editor.setEditingMode(mode);
          return typed;
        };
        const typed = over();
        typed.type('Bob');
        expect(await typed.saved()).toBe(`${before}${struck}Bob${after}`);
        const pasted = over();
        pasted.surface.insertPlainText('Bo');
        pasted.type('b');
        expect(await pasted.saved()).toBe(`${before}${struck}Bob${after}`);
      });

  test('a link that starts a control', async () => {
    const typed = open(control(link(LABEL) + run('rest'), '<w:richText/>'), 0, 4);
    typed.type('Bob');
    expect(await typed.saved()).toBe('[Bobrest]');
  });

  test('a commented label that starts a control', async () => {
    const commented = `<w:commentRangeStart w:id="3"/>${LABEL}<w:commentRangeEnd w:id="3"/>`;
    const typed = open(control(commented + run('rest'), '<w:richText/>'), 0, 4);
    typed.type('Bob');
    expect(await typed.saved()).toBe('[{}Bobrest]');
  });

  const LIST = control(run('Ada'), '<w:dropDownList/>');
  const LOCKED = control(run('Ada'), '<w:lock w:val="contentLocked"/><w:text/>');
  test.each([HINT, VALUE, RICH, LIST, LOCKED])(
    'an own suggestion that starts a control or a link, %#',
    async (next) => {
      const mine = 'w:id="9" w:author="Ada" w:date="2026-12-01T10:00:00Z"';
      const nested = `<w:ins ${mine}>${LABEL}</w:ins>${next}`;
      const after = next === HINT ? '[prompt:~Hint]' : '[Ada]';
      for (const [content, before, end] of [
        [control(nested, '<w:richText/>'), '[', ']'],
        [link(nested), '(', ')'],
      ] as const) {
        const typed = open(run('P') + content, 1, 5);
        typed.editor.setEditingMode('suggesting');
        typed.type('Bob');
        expect(await typed.saved()).toBe(`P${before}Bob${after}${end}`);
        while (typed.surface.state().canUndo) typed.surface.undo();
        expect(await typed.saved()).toBe(`P${before}Name${after}${end}`);
      }
    }
  );

  /** A tracked change by `author` around `content`; deleted text is `w:delText`. */
  const change = (tag: 'ins' | 'del', author: string, content: string, id = 9) => {
    const text = tag === 'del' ? content.replaceAll('w:t', 'w:delText') : content;
    return `<w:${tag} w:id="${id}" w:author="${author}" w:date="2026-12-01T10:00:00Z">${text}</w:${tag}>`;
  };
  const struck = (author: string, text: string) => change('del', author, run(text), 10);
  /** An own suggestion that also holds another change, and the text that stays in it. */
  const mixed: Record<string, [string, number, string]> = {
    'a deletion in the middle': [run('Na') + struck('Bob', 'XX') + run('me'), 6, 'XX'],
    'a deletion at the start': [struck('Bob', 'XX') + run('Name'), 6, 'XX'],
    'a deletion at the end': [run('Name') + struck('Bob', 'XX'), 6, 'XX'],
    'an own deletion': [run('Na') + struck('Ada', 'XX') + run('me'), 6, 'XX'],
    'a deletion of the whole suggestion': [struck('Bob', 'Name'), 4, 'Name'],
    'an insertion by another author': [run('Na') + change('ins', 'Bob', run('XX'), 10), 4, 'XX'],
  };
  for (const [name, [content, length, stays]] of Object.entries(mixed))
    test.each([HINT, VALUE, RICH, LOCKED])(`an own suggestion with ${name}, %#`, async (next) => {
      const nested = change('ins', 'Ada', content) + next;
      const after = next === HINT ? '[prompt:~Hint]' : '[Ada]';
      for (const [holder, before, end] of [
        [control(nested, '<w:richText/>'), '[', ']'],
        [link(nested), '(', ')'],
      ] as const)
        for (const enter of ['type', 'paste']) {
          const typed = open(run('P') + holder, 1, 1 + length);
          typed.editor.setEditingMode('suggesting');
          if (enter === 'type') typed.type('Bob');
          else typed.surface.insertPlainText('Bob');
          expect(await typed.saved()).toBe(`P${before}${stays}Bob${after}${end}`);
        }
    });

  test.each([
    [HINT, '[prompt:~Bob~Hint]'],
    [VALUE, '[BobAda]'],
    [RICH, '[BobAda]'],
    [LOCKED, 'Bob[Ada]'],
  ])('an own suggestion that starts hidden, %#', async (next, content) => {
    const nested = change('ins', 'Ada', run('Na', '<w:vanish/>') + run('me')) + next;
    const typed = open(run('P') + control(nested, '<w:richText/>'), 1, 5);
    typed.editor.setEditingMode('suggesting');
    typed.type('Bob');
    expect(await typed.documentXml()).not.toContain('<w:vanish');
    expect(await typed.saved()).toBe(`P[${content}]`);
  });

  test.each([HINT, VALUE, RICH, LOCKED])(
    'a bookmark edge in an outer control, %#',
    async (next) => {
      const label = `${run('Na')}<w:bookmarkStart w:id="5" w:name="b"/>${run('me')}<w:bookmarkEnd w:id="5"/>`;
      const after = next === HINT ? '[prompt:~Hint]' : '[Ada]';
      for (const [holder, before, end] of [
        [control(label + next, '<w:richText/>'), '[', ']'],
        [link(label + next), '(', ')'],
      ] as const) {
        const typed = open(run('P') + holder, 1, 5);
        typed.type('Bob');
        expect(await typed.saved()).toBe(`P${before}Bob${after}${end}`);
        const pasted = open(run('P') + holder, 1, 5);
        pasted.surface.insertPlainText('Bo');
        pasted.type('b');
        expect(await pasted.saved()).toBe(`P${before}Bob${after}${end}`);
      }
    }
  );

  test.each([HINT, VALUE, RICH])('a bookmark edge at the end of a control, %#', async (next) => {
    const marked = `${run('N')}<w:bookmarkStart w:id="5" w:name="b"/>${run('ame')}<w:bookmarkEnd w:id="5"/>`;
    const after = next === HINT ? '[prompt:~Hint]' : '[Ada]';
    const typed = open(control(marked) + next, 1, 4);
    typed.type('Bob');
    expect(await typed.saved()).toBe(`[NBob]${after}`);
    const pasted = open(control(marked) + next, 1, 4);
    pasted.surface.insertPlainText('Bo');
    pasted.type('b');
    expect(await pasted.saved()).toBe(`[NBob]${after}`);
  });

  test('composed text after a paste', async () => {
    const typed = open(LABEL + VALUE, 0, 4);
    typed.surface.insertPlainText('Bo');
    compose(typed.container, 'han');
    expect(await typed.saved()).toBe('Bohan[Ada]');
  });

  test('after a paste of two lines', async () => {
    const start = () => {
      const typed = open(run('Name') + VALUE, 0, 4);
      typed.surface.insertPlainText('one\ntwo');
      return typed;
    };
    const deleted = start();
    deleted.surface.deleteBackward();
    expect(await deleted.saved()).toBe('one|tw[Ada]');
    const typed = start();
    typed.type('x');
    expect(await typed.saved()).toBe('one|twox[Ada]');
  });
});
