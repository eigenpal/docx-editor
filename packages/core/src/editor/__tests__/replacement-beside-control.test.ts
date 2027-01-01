// Text and breaks that replace a selection directly before a content control.
//
// The selection holds nothing of the control (`w:sdt`, CT_SdtRun, ECMA-376 Part 1, §17.5.2.31),
// so what replaces it stays outside, for a control that holds a value and for one that shows its
// placeholder (`w:showingPlcHdr`, §17.5.2.39). Text that follows with no caret move stays there
// too. A control that is fully inside the selection goes with the selected text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const run = (text: string, properties = '') =>
  `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (content: string, properties = '<w:text/>') =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const inserted = (text: string, author: string) =>
  `<w:ins w:id="9" w:author="${author}" w:date="2026-12-01T10:00:00Z">${run(text)}</w:ins>`;
const field = (text: string) => `<w:fldSimple w:instr="DATE">${run(text)}</w:fldSimple>`;
const hint = (properties = '') =>
  control(
    run('Hint', '<w:rStyle w:val="PlaceholderText"/>'),
    `${properties}<w:showingPlcHdr/><w:text/>`
  );
const LABELLED = run('PName');
/** The controls that can follow the selection, and how a shape shows each one. */
const NEXT = [
  ['a plain text control', control(run('Ada')), '[Ada]'],
  ['a rich text control', control(run('Ada'), '<w:richText/>'), '[Ada]'],
  ['a dropdown', control(run('Ada'), '<w:dropDownList/>'), '[Ada]'],
  ['a locked control', control(run('Ada'), '<w:lock w:val="contentLocked"/><w:text/>'), '[Ada]'],
  ['a placeholder', hint(), '[~Hint]'],
] as const;

const SIGNS: [RegExp, string][] = [
  [/^<w:customXml /, '{'],
  [/^<\/w:customXml>$/, '}'],
  [/^<w:p[ >]/, '|'],
  [/^<w:hyperlink /, '('],
  [/^<\/w:hyperlink>$/, ')'],
  [/^<w:sdt>$/, '['],
  [/^<\/w:sdt>$/, ']'],
  [/^<w:rStyle w:val="PlaceholderText"\/>$/, '~'],
  [/^<w:del /, '<-'],
  [/^<w:ins [^>]*[^/]>$/, '<+'],
  [/^<\/w:(del|ins)>/, '>'],
  [/^<w:tab\/>$/, '→'],
  [/^<w:br\/>$/, '/'],
  [/^<w:br w:type="page"\/>$/, '='],
];

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

type Mode = 'editing' | 'suggesting';

function open(content: string, from: number, to: number, mode: Mode = 'editing') {
  const container = document.createElement('div');
  document.body.append(container);
  const load = (file: Uint8Array) =>
    createDocxEditor({
      container,
      document: file,
      fonts: [],
      author: 'Ada',
      modules: [stubReviewModule()],
    });
  const editor = load(docx(`${content}${paragraph('end')}`));
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  editor.setEditingMode(mode);
  const surface = editor.surface!;
  const ids = surface.session.paragraphIds();
  const select = (anchor: number, head = anchor, last = 0) =>
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: anchor },
      head: { paragraphId: ids[last]!, offset: head },
    });
  select(from, to);
  const type = (text: string) => [...text].forEach((letter) => surface.type(letter));
  /** The paragraphs before `end`, with each control in `[]` and each revision in `<>`. */
  const saved = async () => {
    const files = unzipSync(new Uint8Array(await editor.save()));
    const xml = strFromU8(files['word/document.xml']!);
    const shape = (xml.slice(xml.indexOf('<w:body>') + 8).match(/<[^>]*>|[^<]+/g) ?? [])
      .map((part) =>
        part.startsWith('<') ? (SIGNS.find(([tag]) => tag.test(part))?.[1] ?? '') : part
      )
      .join('');
    return shape.slice(1, shape.lastIndexOf('|end'));
  };
  return { container, editor, surface, select, type, saved };
}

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
  const range = selection.getRangeAt(0);
  if (range.startContainer !== range.endContainer) {
    const { startContainer: node, startOffset: start } = range;
    range.deleteContents();
    selection.collapse(node, start);
  }
  const { startContainer, startOffset, endOffset } = selection.getRangeAt(0);
  if (startContainer instanceof Text) {
    const { data } = startContainer;
    startContainer.data = data.slice(0, startOffset) + text + data.slice(endOffset);
    const end = startOffset + text.length;
    selection.setBaseAndExtent(startContainer, end, startContainer, end);
  }
  fire('compositionend', text);
}

const inline = (content: string) => `<w:p>${content}</w:p>`;

const BREAKS = [
  ['a line break', (surface: PaginatedSurface) => surface.insertLineBreak(), '/', '/'],
  ['a tab', (surface: PaginatedSurface) => surface.insertTab(), '→', '→'],
  ['a page break', (surface: PaginatedSurface) => surface.insertPageBreak(), '|=|', '|<+=>|'],
  ['Enter', (surface: PaginatedSurface) => surface.splitParagraph(), '|', '|'],
] as const;

describe.each(NEXT)('a selection that ends at %s', (_, next, shown) => {
  test.each([
    ['plain text', LABELLED],
    ["the author's suggested text", run('P') + inserted('Name', 'Ada')],
    ["another author's suggested text", run('P') + inserted('Name', 'Bob')],
    ['hidden text', run('P') + run('Name', '<w:vanish/>')],
  ])('typed text over %s stays outside', async (_name, before) => {
    const { surface, type, saved } = open(inline(before + next), 1, 5);
    const original = await saved();
    type('Bob');
    expect(await saved()).toBe(`PBob${shown}`);
    while (surface.state().canUndo) surface.undo();
    expect(await saved()).toBe(original);
    while (surface.state().canRedo) surface.redo();
    expect(await saved()).toBe(`PBob${shown}`);
  });

  test('typed text over a field stays outside', async () => {
    const { type, saved } = open(inline(run('P') + field('Name') + next), 1, 2);
    type('Bob');
    expect(await saved()).toBe(`PBob${shown}`);
  });

  test.each(BREAKS)('text after %s stays outside', async (_name, insert, edited) => {
    for (const first of ['', 'a']) {
      const { surface, type, saved } = open(inline(LABELLED + next), 1, 5);
      type(first);
      insert(surface);
      type('bc');
      expect(await saved()).toBe(`P${first}${edited}bc${shown}`);
    }
  });

  test.each(BREAKS)('suggested text after %s stays outside', async (_name, insert) => {
    const { surface, type, saved } = open(inline(LABELLED + next), 1, 5, 'suggesting');
    type('a');
    insert(surface);
    type('bc');
    const shape = await saved();
    expect(shape).toContain('<-Name>');
    expect(shape.slice(shape.lastIndexOf('bc'))).toBe(`bc>${shown}`);
  });

  test.each(['editing', 'suggesting'] as const)(
    'text typed after the first letter is removed stays outside, %s',
    async (mode) => {
      const { surface, type, saved } = open(inline(run('Name') + next), 0, 4, mode);
      type('X');
      surface.deleteBackward();
      type('YZ');
      expect(await saved()).toBe(mode === 'editing' ? `YZ${shown}` : `<-Name><+YZ>${shown}`);
    }
  );

  test('a removed line break keeps the text outside', async () => {
    const { surface, type, saved } = open(inline(LABELLED + next), 1, 5);
    type('a');
    surface.insertLineBreak();
    surface.deleteBackward();
    type('bc');
    expect(await saved()).toBe(`Pabc${shown}`);
  });

  test('pasted text and later letters are one suggestion', async () => {
    const { surface, type, saved } = open(inline(run('Name') + next), 0, 4, 'suggesting');
    surface.insertPlainText('Bo');
    type('b');
    expect(await saved()).toBe(`<-Name><+Bob>${shown}`);
  });

  test('a selection across two paragraphs', async () => {
    const { select, type, saved } = open(inline(run('Pa')) + inline(run('Name') + next), 1, 1);
    select(1, 4, 1);
    type('Bob');
    expect(await saved()).toBe(`PBob${shown}`);
  });

  test('a control inside the selection goes with it', async () => {
    for (const [inner, length] of [
      [control(run('Ada')), 3],
      [hint(), 4],
    ] as const) {
      const content = inline(run('PN') + inner + run('e') + next);
      const typed = open(content, 1, 3 + length);
      typed.type('Bob');
      expect(await typed.saved()).toBe(`PBob${shown}`);
      const broken = open(content, 1, 3 + length);
      broken.surface.insertLineBreak();
      broken.type('bc');
      expect(await broken.saved()).toBe(`P/bc${shown}`);
      const pasted = open(content, 1, 3 + length);
      pasted.surface.insertPlainText('Bob');
      expect(await pasted.saved()).toBe(`PBob${shown}`);
      pasted.surface.undo();
      expect(await pasted.saved()).toBe(`PN[${length === 4 ? '~Hint' : 'Ada'}]e${shown}`);
    }
  });
});

describe('a placeholder in the selection', () => {
  test('a placeholder at the end of the selection goes with the text before it', async () => {
    const { type, saved } = open(inline(run('PN') + hint() + run('z')), 1, 6);
    type('Bob');
    expect(await saved()).toBe('PBobz');
  });

  test('a placeholder at the start of the selection takes the text', async () => {
    const { type, saved } = open(inline(run('P') + hint() + run('ez')), 1, 6);
    type('Bob');
    expect(await saved()).toBe('P[Bob]z');
  });

  test('a placeholder that cannot be removed keeps the selection', async () => {
    const locked = hint('<w:lock w:val="sdtLocked"/>');
    const { surface, type, saved } = open(inline(run('PN') + locked + run('ez')), 1, 7);
    type('B');
    expect(await saved()).toBe('PN[~Hint]ez');
    expect(surface.state().lastRejection).toBeTruthy();
  });
});

const RICH = control(run('RI'), '<w:richText/>');
const START = '<w:commentRangeStart w:id="1"/>';
const END = '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>';
const SPELLING = '<w:proofErr w:type="spellEnd"/>';
const PASTED = (surface: PaginatedSurface) => surface.insertPlainText('Pq');
const LINE = (surface: PaginatedSurface) => surface.insertLineBreak();
const TAB = (surface: PaginatedSurface) => surface.insertTab();
const ENTER = (surface: PaginatedSurface) => surface.splitParagraph();

/** What a reader types, and the saved paragraph after it. */
type Gesture = readonly [(surface: PaginatedSurface) => void, string];
const typed =
  (text: string) =>
  (surface: PaginatedSurface): void =>
    [...text].forEach((letter) => surface.type(letter));

async function expectEach(
  content: string,
  from: number,
  to: number,
  gestures: readonly Gesture[],
  mode: Mode = 'editing'
) {
  for (const [insert, expected] of gestures) {
    const { surface, type, saved } = open(inline(content), from, to, mode);
    const original = await saved();
    insert(surface);
    expect(surface.state().lastRejection).toBeFalsy();
    type('Y');
    expect(await saved()).toBe(expected);
    while (surface.state().canUndo) surface.undo();
    expect(await saved()).toBe(original);
  }
}

describe('a control that the replacement leaves beside the selection', () => {
  test('an emptied control inside a locked control takes the text', async () => {
    const locked = control(
      run('k') + control(run('KN')),
      '<w:lock w:val="contentLocked"/><w:richText/>'
    );
    await expectEach(run('ab') + locked + RICH, 2, 5, [
      [typed('X'), 'ab[XY][RI]'],
      [PASTED, 'ab[PqY][RI]'],
      [TAB, 'ab[→Y][RI]'],
      [LINE, 'ab[/Y][RI]'],
    ]);
  });

  test('a placeholder between two placeholders takes the text', async () => {
    const hints = hint() + hint() + hint();
    for (const to of [8, 9]) await expectEach(hints, 4, to, [[typed('X'), '[~Hint][XY][~Hint]']]);
  });

  test('text that starts in a control stays there when the selection holds placeholders', async () => {
    const value = control(run('SL'));
    await expectEach(value + hint() + RICH, 1, 6, [
      [typed('X'), '[SXY][RI]'],
      [PASTED, '[SPqY][RI]'],
    ]);
    await expectEach(value + hint() + hint(), 1, 6, [
      [typed('X'), '[SXY][~Hint]'],
      [PASTED, '[SPqY][~Hint]'],
    ]);
    await expectEach(value + run('a') + hint() + run('bcd'), 1, 8, [
      [typed('X'), '[SXY]cd'],
      [PASTED, '[SPqY]cd'],
    ]);
  });

  test('the text keeps the formatting of the first replaced character', async () => {
    const { editor, type } = open(inline(run('a') + run('b', '<w:b/>') + hint() + run('cd')), 1, 7);
    type('X');
    const files = unzipSync(new Uint8Array(await editor.save()));
    const xml = strFromU8(files['word/document.xml']!);
    expect(xml).toMatch(/<w:b\/><\/w:rPr><w:t[^>]*>X</);
    expect(xml).not.toContain('<w:sdt>');
  });

  test('a label and a value before a control: the emptied control takes the text', async () => {
    await expectEach(run('Name') + control(run('Val')) + RICH, 0, 7, [
      [typed('X'), '[XY][RI]'],
      [PASTED, '[PqY][RI]'],
    ]);
  });
});

describe('a selection that ends inside a placeholder', () => {
  test('a control that the selection covers takes the text', async () => {
    await expectEach(control(run('abc')) + hint(), 0, 5, [
      [typed('X'), '[XY][~Hint]'],
      [PASTED, '[PqY][~Hint]'],
      [LINE, '[/Y][~Hint]'],
    ]);
  });

  test('text after a covered control keeps the order', async () => {
    await expectEach(control(run('ab')) + run('c') + hint(), 0, 5, [
      [typed('X'), '[XY][~Hint]'],
      [PASTED, '[PqY][~Hint]'],
    ]);
  });

  test('a temporary control that goes leaves the placeholder as it is', async () => {
    const temporary = control(run('def'), '<w:temporary/><w:text/>');
    const value = control(run('abc') + control(temporary, '<w:richText/>'), '<w:richText/>');
    await expectEach(value + hint(), 2, 6, [[typed('X'), '[abXY[]][~Hint]']]);
    await expectEach(value + hint(), 2, 7, [[typed('X'), '[ab[]]XY[~Hint]']]);
  });

  test('a control that holds the start of the selection takes only a suggestion', async () => {
    const content = control(run('abc')) + hint();
    await expectEach(content, 1, 5, [
      [typed('X'), '[a]XY[~Hint]'],
      [PASTED, '[a]PqY[~Hint]'],
      [LINE, '[a]/Y[~Hint]'],
      [ENTER, '[a]|Y[~Hint]'],
    ]);
    await expectEach(content, 1, 5, [[typed('X'), '[a<-bc><+XY>][~Hint]']], 'suggesting');
  });
});

describe('the next letter after text that replaces a control and its neighbors', () => {
  const INPUTS: readonly (readonly [(surface: PaginatedSurface) => void, string])[] = [
    [typed('X'), 'XY'],
    [PASTED, 'PqY'],
    [LINE, '/Y'],
    [TAB, '→Y'],
  ];
  const rows = (after: string) => INPUTS.map(([input, text]) => [input, text + after] as const);

  test('keeps the placeholder after a covered placeholder', async () => {
    await expectEach(run('A') + RICH + hint() + hint(), 0, 7, rows('[~Hint]'));
    await expectEach(run('LM') + hint() + hint(), 0, 6, rows('[~Hint]'));
  });

  test('stays outside a control that the selection ends in', async () => {
    const outer = control(run('LM') + hint(), '<w:richText/>');
    await expectEach(run('A') + RICH + outer, 0, 5, rows('[[~Hint]]'));
    await expectEach(run('A') + outer, 0, 3, rows('[[~Hint]]'));
  });
});

const LINK = (content: string) => `<w:hyperlink w:anchor="x">${content}</w:hyperlink>`;

describe('text that replaces a selection before a control in a control', () => {
  /** The content after `Name`, and its shape. The new text never goes into it. */
  const NESTED = [
    [control(RICH + run('t'), '<w:richText/>'), '[[RI]t]'],
    [control(hint() + run('t'), '<w:richText/>'), '[[~Hint]t]'],
    [control(LINK(run('RI')), '<w:richText/>'), '[(RI)]'],
    [control(inserted('RI', 'Bob'), '<w:richText/>'), '[<+RI>]'],
  ] as const;
  const INPUTS = [
    [typed('X'), 'XY'],
    [PASTED, 'PqY'],
    [LINE, '/Y'],
    [TAB, '→Y'],
  ] as const;

  for (const [content, shape] of NESTED) {
    test(`stays before ${shape}`, async () => {
      const edited = INPUTS.map(([input, text]) => [input, `P${text}${shape}`] as const);
      await expectEach(LABELLED + content, 1, 5, [...edited, [ENTER, `P|Y${shape}`]]);
      const suggested = INPUTS.map(
        ([input, text]) => [input, `P<-Name><+${text}>${shape}`] as const
      );
      await expectEach(LABELLED + content, 1, 5, suggested, 'suggesting');
    });
  }

  test('a suggestion that replaces an own pending insertion stays before the outer control', async () => {
    const content =
      run('P') + inserted('Name', 'Ada') + control(hint() + run('t'), '<w:richText/>');
    const rows = INPUTS.map(([input, text]) => [input, `P<+${text}>[[~Hint]t]`] as const);
    await expectEach(content, 1, 5, rows, 'suggesting');
  });

  test('later text stays there after undo and redo', async () => {
    const { surface, type, saved } = open(
      inline(LABELLED + control(RICH + run('t'), '<w:richText/>')),
      1,
      5,
      'suggesting'
    );
    surface.insertPlainText('Pq');
    surface.undo();
    surface.redo();
    type('Y');
    expect(await saved()).toBe('P<-Name><+PqY>[[RI]t]');
  });

  test('a tab or break replaces a selection that ends in a temporary control', async () => {
    const temporary = control(run('ef'), '<w:temporary/><w:text/>');
    await expectEach(run('abcd') + temporary + RICH, 1, 5, [
      [TAB, 'a→Yf[RI]'],
      [LINE, 'a/Yf[RI]'],
    ]);
  });

  test('a suggested break after a struck control stays before the next control', async () => {
    const content = run('P') + control(run('Q')) + run('Name') + RICH;
    await expectEach(
      content,
      1,
      6,
      [
        [TAB, 'P[<-Q>]<-Name><+→Y>[RI]'],
        [LINE, 'P[<-Q>]<-Name><+/Y>[RI]'],
      ],
      'suggesting'
    );
  });
});

describe('markers between the selection and the control', () => {
  SIGNS.push([/^<w:commentRangeStart /, '{'], [/^<w:commentRangeEnd /, '}']);

  test('later letters stay in the commented text', async () => {
    const content = run('a') + START + run('pqr') + END + RICH;
    await expectEach(content, 2, 4, [
      [typed('X'), 'a{pXY}[RI]'],
      [PASTED, 'a{pPqY}[RI]'],
      [TAB, 'a{p→Y}[RI]'],
      [LINE, 'a{p/Y}[RI]'],
    ]);
  });

  test('later letters join one suggestion', async () => {
    await expectEach(
      run('a') + START + run('pqr') + END + RICH,
      2,
      4,
      [
        [PASTED, 'a{p<-qr><+PqY>}[RI]'],
        [TAB, 'a{p<-qr><+→Y>}[RI]'],
        [LINE, 'a{p<-qr><+/Y>}[RI]'],
      ],
      'suggesting'
    );
    await expectEach(
      run('apqr') + SPELLING + RICH,
      2,
      4,
      [
        [PASTED, 'ap<-qr><+PqY>[RI]'],
        [TAB, 'ap<-qr><+→Y>[RI]'],
      ],
      'suggesting'
    );
  });
});

describe('a bookmark that ends in the selection', () => {
  // `w:bookmarkStart`/`w:bookmarkEnd`, §17.13.6.2, §17.13.6.1. The deletion keeps the bookmark.
  const MARKS = (content: string) =>
    `<w:bookmarkStart w:id="5" w:name="b"/>${content}<w:bookmarkEnd w:id="5"/>`;

  test('the text stays before a control in a control', async () => {
    const nested = control(RICH, '<w:richText/>');
    for (const [content, from, to] of [
      [run('PN') + MARKS('') + nested, 1, 2],
      [run('PN') + MARKS(run('a')) + run('me') + nested, 1, 5],
      [run('PN') + hint() + MARKS('') + nested, 1, 6],
    ] as const)
      await expectEach(content, from, to, [
        [typed('X'), 'PXY[[RI]]'],
        [PASTED, 'PPqY[[RI]]'],
        [TAB, 'P→Y[[RI]]'],
        [LINE, 'P/Y[[RI]]'],
        [ENTER, 'P|Y[[RI]]'],
      ]);
  });
});

describe('a selection that holds or cuts a control before the next control', () => {
  const NESTED = control(RICH, '<w:richText/>');
  const suggested = (start: string, next: string): readonly Gesture[] => [
    [typed('X'), `${start}<+XY>${next}`],
    [PASTED, `${start}<+PqY>${next}`],
    [TAB, `${start}<+→Y>${next}`],
    [LINE, `${start}<+/Y>${next}`],
  ];

  test('a suggestion after a struck control stays before a control in a control', async () => {
    const content = run('PN') + control(run('Q')) + NESTED;
    await expectEach(content, 1, 3, suggested('P<-N>[<-Q>]', '[[RI]]'), 'suggesting');
  });

  test('a suggested break after a struck control stays before a control directly after it', async () => {
    await expectEach(
      run('PN') + control(run('Q')) + RICH,
      1,
      3,
      suggested('P<-N>[<-Q>]', '[RI]').slice(2),
      'suggesting'
    );
  });

  test('a suggestion after the end of a control stays before a control in a control', async () => {
    const content = control(run('PN')) + run('a') + NESTED;
    await expectEach(content, 1, 3, suggested('[P<-N>]<-a>', '[[RI]]'), 'suggesting');
  });

  test('a break after the end of a control stays before the next control', async () => {
    await expectEach(control(run('PN')) + run('a') + RICH, 1, 3, [
      [TAB, '[P]→Y[RI]'],
      [LINE, '[P]/Y[RI]'],
      [ENTER, '[P]|Y[RI]'],
    ]);
  });
});

describe('a suggestion that replaces text of a link before a control', () => {
  const gestures = (struck: string, next: string): readonly Gesture[] => [
    [typed('X'), `${struck}<+XY>)${next}`],
    [PASTED, `${struck}<+Pq>)<+Y>${next}`],
    [TAB, `${struck}<+→>)<+Y>${next}`],
    [LINE, `${struck}<+/>)<+Y>${next}`],
  ];

  test.each([
    ['text', run('z'), 'z'],
    ['a control', RICH, '[RI]'],
    ['a control in a control', control(RICH, '<w:richText/>'), '[[RI]]'],
  ])('goes in the link before %s', async (_, next, shown) => {
    const whole = run('P') + LINK(run('Name')) + next;
    await expectEach(whole, 1, 5, gestures('P(<-Name>', shown), 'suggesting');
    const end = LINK(run('PName')) + next;
    await expectEach(end, 1, 5, gestures('(P<-Name>', shown), 'suggesting');
  });

  test('goes after the link when the selection starts before it', async () => {
    await expectEach(
      run('PN') + LINK(run('ame')) + RICH,
      1,
      5,
      [
        [typed('X'), 'P<-N>(<-ame>)<+XY>[RI]'],
        [PASTED, 'P<-N>(<-ame>)<+PqY>[RI]'],
        [TAB, 'P<-N>(<-ame>)<+→Y>[RI]'],
        [LINE, 'P<-N>(<-ame>)<+/Y>[RI]'],
      ],
      'suggesting'
    );
  });
});

describe('a suggestion over a control and the pending text of the same author', () => {
  const value = control(run('ab'));
  const pending = inserted('cd', 'Ada');

  // The pending text goes, so the control holds all the struck text and takes what replaces it.
  const CASES = [
    ['a whole control', run('P') + value, 1, 3, 'P[<-ab><+', '>]'],
    ['text after the control', run('P') + value + pending, 1, 5, 'P[<-ab><+', '>]'],
    ['text before the control', run('P') + pending + value, 1, 5, 'P[<-ab><+', '>]'],
    ['part of the control', run('P') + value + pending, 2, 5, 'P[a<-b><+', '>]'],
  ] as const;

  test.each(CASES)('keeps the new text together: %s', async (_, content, from, to, start, end) => {
    for (const [next, shown] of [
      [hint(), '[~Hint]'],
      [RICH, '[RI]'],
    ] as const) {
      const replaced = (text: string) => `${start}${text}${end}${shown}`;
      await expectEach(
        content + next,
        from,
        to,
        [
          [typed('X'), replaced('XY')],
          [PASTED, replaced('PqY')],
          [TAB, replaced('→Y')],
          [LINE, replaced('/Y')],
        ],
        'suggesting'
      );
    }
  });

  test.each(CASES)('puts composed text with the next letter: %s', async (_, ...shape) => {
    const [content, from, to, start, end] = shape;
    const { container, type, saved } = open(inline(content + hint()), from, to, 'suggesting');
    compose(container, 'X');
    type('Y');
    expect(await saved()).toBe(`${start}XY${end}[~Hint]`);
  });
});

describe('composed text that replaces a selection goes where typed text goes', () => {
  const rich = (content: string) => control(content, '<w:richText/>');
  const ada = control(run('Ada'));

  test.each([
    ['into a control next to another one', run('x') + ada + RICH, 0, 4, '[XY][RI]'],
    ['into a control before a placeholder', run('x') + ada + hint(), 0, 4, '[XY][~Hint]'],
    ['into a control before a cut placeholder', run('x') + ada + hint(), 0, 6, '[XY][~Hint]'],
    ['into a control in a control', run('x') + rich(run('a') + ada) + hint(), 0, 5, '[XY][~Hint]'],
    ['into a control before text', run('x') + ada + run('cd'), 0, 4, '[XY]cd'],
    ['into a placeholder before a cut one', hint() + hint(), 0, 6, '[XY][~Hint]'],
    ['before a control', run('xab') + ada, 1, 3, 'xXY[Ada]'],
    ['before a cut placeholder', run('xab') + hint(), 1, 5, 'xXY[~Hint]'],
  ])('%s', async (_, content, from, to, expected) => {
    const { container, surface, type, saved } = open(inline(content), from, to);
    const original = await saved();
    compose(container, 'X');
    type('Y');
    expect(await saved()).toBe(expected);
    while (surface.state().canUndo) surface.undo();
    expect(await saved()).toBe(original);
    surface.redo();
    expect(await saved()).toBe(expected.replace('XY', 'X'));
    await expectEach(content, from, to, [[typed('X'), expected]]);
  });

  test('letters keep their order in part of a temporary placeholder (§17.5.2.43)', async () => {
    const content = inline(run('a') + hint('<w:temporary/>') + run('b'));
    const { container, type, saved } = open(content, 2, 5);
    compose(container, 'X');
    type('Y');
    expect(await saved()).toEndWith('HXYb');
  });
});

describe('a selection that holds a whole control and the text after it', () => {
  const OUTER = control(RICH, '<w:richText/>');

  test.each([
    ['a control', RICH, 'P[', ']'],
    ['a control in a control', OUTER, 'P[[', ']]'],
  ])('the emptied control takes what replaces it: %s', async (_, whole, start, end) => {
    for (const [next, shown] of [
      [hint(), '[~Hint]'],
      [control(run('Ada')), '[Ada]'],
    ] as const) {
      const replaced = (text: string) => `${start}${text}${end}${shown}`;
      await expectEach(run('P') + whole + run('gh') + next, 1, 5, [
        [typed('X'), replaced('XY')],
        [PASTED, replaced('PqY')],
        [TAB, replaced('→Y')],
        [LINE, replaced('/Y')],
      ]);
    }
  });

  test('a placeholder that is cut stays, also after a placeholder that is selected', async () => {
    // The first placeholder goes only for text (`w:showingPlcHdr`, §17.5.2.39).
    const rich = (content: string) => control(content, '<w:richText/>');
    await expectEach(run('P') + hint() + hint(), 1, 7, [
      [typed('X'), 'P[XY][~Hint]'],
      [PASTED, 'P[PqY][~Hint]'],
      [TAB, 'P→Y[][~Hint]'],
      [LINE, 'P/Y[][~Hint]'],
      [ENTER, 'P|Y[][~Hint]'],
    ]);
    await expectEach(hint() + run('c') + rich(hint()), 0, 7, [
      [typed('X'), '[XY][[~Hint]]'],
      [TAB, '→Y[][[~Hint]]'],
      [LINE, '/Y[][[~Hint]]'],
      [ENTER, '|Y[][[~Hint]]'],
    ]);
    await expectEach(rich(hint()) + hint(), 0, 6, [
      [typed('X'), '[[XY]][~Hint]'],
      [TAB, '[→Y[]][~Hint]'],
      [LINE, '[/Y[]][~Hint]'],
      [ENTER, '|[Y[]][~Hint]'],
    ]);
    await expectEach(run('Pa') + rich(hint()) + hint(), 1, 8, [
      [typed('X'), 'P[[XY]][~Hint]'],
      [TAB, 'P[→Y[]][~Hint]'],
      [LINE, 'P[/Y[]][~Hint]'],
      [ENTER, 'P|[Y[]][~Hint]'],
    ]);
  });

  test.each([
    ['temporary (§17.5.2.43)', '<w:temporary/>'],
    ['locked (§17.5.2.23)', '<w:lock w:val="contentLocked"/>'],
  ])('a placeholder that is cut stays when a %s one goes', async (_, properties) => {
    await expectEach(run('P') + hint(properties) + hint(), 1, 7, [
      [typed('X'), 'PXY[~Hint]'],
      [PASTED, 'PPqY[~Hint]'],
      [TAB, 'P→Y[~Hint]'],
      [LINE, 'P/Y[~Hint]'],
    ]);
  });

  test('text that unwraps a temporary placeholder (§17.5.2.43) stays before a control', async () => {
    await expectEach(hint('<w:temporary/>') + hint() + control(run('ef')), 0, 8, [
      [typed('X'), 'XY[ef]'],
      [PASTED, 'PqY[ef]'],
      [TAB, '→Y[ef]'],
      [LINE, '/Y[ef]'],
      [ENTER, '|Y[ef]'],
    ]);
  });

  test('text in a control keeps a placeholder deeper in it, after another placeholder', async () => {
    const rich = (content: string) => control(content, '<w:richText/>');
    await expectEach(hint() + rich(run('c') + rich(run('d') + hint())), 4, 6, [
      [typed('X'), '[~Hint][XY[[~Hint]]]'],
      [PASTED, '[~Hint][PqY[[~Hint]]]'],
      [TAB, '[~Hint][→Y[[~Hint]]]'],
      [LINE, '[~Hint][/Y[[~Hint]]]'],
    ]);
  });

  test('a control in a temporary control (§17.5.2.43) leaves the next placeholder', async () => {
    const temporary = (content: string) => control(content, '<w:temporary/><w:richText/>');
    const inner = control(run('ij'));
    await expectEach(run('P') + temporary(inner) + run('k') + hint(), 1, 4, [
      [typed('X'), 'P[[XY]][~Hint]'],
      [PASTED, 'P[[PqY]][~Hint]'],
      [TAB, 'P[[→Y]][~Hint]'],
      [LINE, 'P[[/Y]][~Hint]'],
    ]);
    await expectEach(run('P') + temporary(run('h') + inner) + run('k') + hint(), 1, 5, [
      [typed('X'), 'PXY[][~Hint]'],
      [PASTED, 'PPqY[][~Hint]'],
      [TAB, 'P→Y[][~Hint]'],
      [LINE, 'P/Y[][~Hint]'],
      [ENTER, 'P|[]Y[~Hint]'],
    ]);
  });

  test('a suggestion over a temporary control (§17.5.2.43) stays in it', async () => {
    const whole = run('P') + control(run('ij'), '<w:temporary/><w:richText/>');
    for (const [next, shown] of [
      [hint(), '[~Hint]'],
      [control(run('Ada')), '[Ada]'],
    ] as const) {
      for (const [edit, sign] of [
        [PASTED, 'Pq'],
        [TAB, '→'],
        [LINE, '/'],
      ] as const) {
        const { surface, type, saved } = open(inline(whole + next), 1, 3, 'suggesting');
        edit(surface);
        type('Y');
        expect(await saved()).toBe(`P[<-ij><+${sign}Y>]${shown}`);
      }
    }
  });

  test('a suggestion over a placeholder and text stays before a control in a control', async () => {
    for (const [next, shown] of [
      [OUTER, '[[RI]]'],
      [control(hint(), '<w:richText/>'), '[[~Hint]]'],
    ] as const) {
      const { surface, type, saved } = open(
        inline(run('P') + hint() + run('b') + next),
        1,
        6,
        'suggesting'
      );
      const original = await saved();
      type('XY');
      const edited = await saved();
      expect(edited.endsWith(`XY>${shown}`)).toBe(true);
      while (surface.state().canUndo) surface.undo();
      expect(await saved()).toBe(original);
      surface.insertPlainText('Pq');
      type('Y');
      expect((await saved()).endsWith(`PqY>${shown}`)).toBe(true);
    }
  });
});

test('several pasted lines do not replace a placeholder before the selected one', async () => {
  const { surface, saved } = open(inline(hint() + hint()), 4, 8);
  surface.insertPlainText('a\nb');
  expect(await saved()).toBe('[~Hint][~Hint]');
  expect(surface.state().lastRejection).toContain('cannot be divided');
});

describe('Enter over a selection that holds a placeholder', () => {
  test.each([
    ['a control', RICH, '[RI]'],
    ['a placeholder', hint(), '[~Hint]'],
    ['text', run('z'), 'z'],
  ])('removes the placeholder before %s', async (_, next, shown) => {
    await expectEach(run('PN') + hint() + run('e') + next, 1, 7, [[ENTER, `P|Y${shown}`]]);
  });

  test('keeps a placeholder that the selection only starts in', async () => {
    await expectEach(run('PN') + hint() + RICH, 1, 4, [[ENTER, 'P|Y[~Hint][RI]']]);
  });
});

describe('a caret that the reader places before a control', () => {
  const content = inline(run('P') + control(run('Ada'), '<w:richText/>'));

  test('a break and the text after it go in the control', async () => {
    const { surface, type, saved } = open(content, 1, 1);
    surface.insertLineBreak();
    type('bc');
    expect(await saved()).toBe('P[/bcAda]');
  });

  test('a caret that moves away and back types in the control', async () => {
    const { surface, select, type, saved } = open(
      inline(LABELLED + control(run('Ada'), '<w:richText/>')),
      1,
      5
    );
    type('a');
    surface.insertLineBreak();
    select(0);
    select(3);
    type('b');
    expect(await saved()).toBe('Pa/[bAda]');
  });
});

// An inline XML element (`w:customXml`, CT_CustomXmlRun, §17.5.1.3) that holds the whole selection
// keeps the text that replaces it, also where a control starts at the end of the selection.
describe('a selection in an inline XML element beside a control', () => {
  const item = (content: string) =>
    `<w:customXml w:element="item" w:uri="urn:items">${content}</w:customXml>`;
  const ada = control(run('Ada'));
  test.each([
    ['before a control', item(run('Name')) + ada, 1, 5, '{XY}[Ada]', '{<-Name><+XY>}[Ada]'],
    [
      'before a placeholder',
      item(run('Name')) + hint(),
      1,
      5,
      '{XY}[~Hint]',
      '{<-Name><+XY>}[~Hint]',
    ],
    ['before a control in it', item(run('Name') + ada), 1, 5, '{XY[Ada]}', '{<-Name><+XY>[Ada]}'],
    [
      'with a control in it',
      item(run('Na') + ada + run('me')),
      1,
      8,
      '{XY}',
      '{<-Na[Ada]me><+XY>}',
    ],
  ])('%s', async (_, content, from, to, edited, suggested) => {
    for (const [mode, shown] of [
      ['editing', edited],
      ['suggesting', suggested],
    ] as const) {
      const typed = open(inline(run('P') + content + run('z')), from, to, mode);
      const original = await typed.saved();
      typed.type('XY');
      expect(await typed.saved()).toBe(`P${shown}z`);
      while (typed.surface.state().canUndo) typed.surface.undo();
      expect(await typed.saved()).toBe(original);
      const composed = open(inline(run('P') + content + run('z')), from, to, mode);
      compose(composed.container, 'XY');
      expect(await composed.saved()).toBe(`P${shown}z`);
    }
  });
});
