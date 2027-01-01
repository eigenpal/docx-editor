// A comment on text in a content control, when a suggestion replaces the text.
//
// Accept removes a comment whose range (`w:commentRangeStart`, ECMA-376 Part 1 §17.13.4.4, to
// `w:commentRangeEnd`, §17.13.4.3) holds only struck text. The new text went after the range, so
// the comment went with the old text. It goes inside the range now, as it does outside a control.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const START = '<w:commentRangeStart w:id="3"/>';
const END = '<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r>';
const link = (content: string) => `<w:hyperlink w:anchor="x">${content}</w:hyperlink>`;
const control = (content: string) =>
  `<w:sdt><w:sdtPr><w:richText/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
/** `content` in the control, after two characters of text and before two. */
const inline = (content: string) => `<w:p>${run('A ')}${control(content)}${run(' Z')}</w:p>`;

function mount(body: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(body + paragraph('end')),
    author: 'Ada',
    fonts: [],
    modules: [stubReviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  editor.setEditingMode('suggesting');
  return editor;
}

const select = (editor: DocxEditorInstance, from: number, to: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  const at = (offset: number) => ({ paragraphId, offset });
  editor.surface!.setSelection({ anchor: at(from), head: at(to) });
};

const decide = (editor: DocxEditorInstance, op: 'acceptAllRevisions' | 'rejectAllRevisions') =>
  expect(editor.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);

/** The sign each tag gives in a shape; every other tag gives none. */
const SIGNS: [RegExp, string][] = [
  [/^<w:hyperlink[^>]*\/>$/, '()'],
  [/^<w:hyperlink[ >]/, '('],
  [/^<\/w:hyperlink>$/, ')'],
  [/^<w:sdt>$/, '['],
  [/^<\/w:sdt>$/, ']'],
  [/^<w:commentRangeStart /, '{'],
  [/^<w:commentRangeEnd /, '}'],
  [/^<w:commentReference /, '#'],
  [/^<\/?w:del[ >]/, '-'],
  [/^<\/?w:ins[ >]/, '+'],
];

/**
 * The first paragraph of the saved document in short form: `[ ]` a control, `( )` a link, `{ }`
 * the comment range, `#` its reference, `-old-` struck text, and `+new+` inserted text.
 */
async function shape(editor: DocxEditorInstance): Promise<string> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  const xml = strFromU8(files['word/document.xml']!);
  const first = xml.slice(xml.indexOf('<w:body>'), xml.indexOf('</w:p>'));
  return (first.match(/<[^>]*>|[^<]+/g) ?? [])
    .map((part) =>
      part.startsWith('<') ? (SIGNS.find(([tag]) => tag.test(part))?.[1] ?? '') : part
    )
    .join('');
}

/** The shapes of a suggestion, of its acceptance, and of its rejection. */
async function outcomes(body: string, edit: (editor: DocxEditorInstance) => void) {
  const editor = mount(body);
  const before = await shape(editor);
  edit(editor);
  const suggested = await shape(editor);
  decide(editor, 'acceptAllRevisions');
  const accepted = await shape(editor);
  editor.surface!.undo();
  decide(editor, 'rejectAllRevisions');
  return { before, suggested, accepted, rejected: await shape(editor) };
}

const typeOver = (editor: DocxEditorInstance) => {
  select(editor, 2, 6);
  for (const letter of 'New') editor.surface!.type(letter);
};
const setValue = (editor: DocxEditorInstance) => {
  select(editor, 3, 3);
  expect(editor.exec({ type: 'setContentControlValue', value: 'New' }).ok).toBe(true);
};

describe('text typed over commented text in a content control', () => {
  const COMMENTED = START + run('link') + END;
  const cases = {
    'the whole text': [COMMENTED, '[{-link-+New+}#]', '[{New}#]'],
    'the end of the text': [run('li') + START + run('nk') + END, '[-li-{-nk-+New+}#]', '[{New}#]'],
    'a link': [START + link(run('link')) + END, '[{(-link-+New+)}#]', '[{(New)}#]'],
    'text in a link': [link(START + run('link') + END), '[({-link-+New+}#)]', '[({New}#)]'],
  };
  for (const [name, [content, suggested, accepted]] of Object.entries(cases))
    test(`${name}: the comment covers the new text`, async () => {
      const result = await outcomes(inline(content!), typeOver);
      expect(result.suggested).toBe(`A ${suggested} Z`);
      expect(result.accepted).toBe(`A ${accepted} Z`);
      expect(result.rejected).toBe(result.before);
    });

  test('the control and the paragraph text give the same result', async () => {
    const inside = await outcomes(inline(COMMENTED), typeOver);
    const outside = await outcomes(`<w:p>${run('A ')}${COMMENTED}${run(' Z')}</w:p>`, typeOver);
    for (const key of ['suggested', 'accepted', 'rejected'] as const)
      expect(inside[key].replace(/[[\]]/g, '')).toBe(outside[key]);
  });

  test('a block control', async () => {
    const editor = mount(control(`<w:p>${COMMENTED}</w:p>`));
    select(editor, 0, 4);
    editor.surface!.type('New');
    decide(editor, 'acceptAllRevisions');
    expect(await shape(editor)).toContain('{New}#');
  });

  test('text after Backspace takes the same place', async () => {
    const result = await outcomes(inline(COMMENTED), (editor) => {
      typeOver(editor);
      for (let press = 0; press < 3; press++) editor.surface!.deleteBackward();
      editor.surface!.type('Bob');
    });
    expect(result.suggested).toBe('A [{-link-+Bob+}#] Z');
    expect(result.accepted).toBe('A [{Bob}#] Z');
    expect(result.rejected).toBe(result.before);
  });

  // Text typed again after a struck link goes beside the link, as it does outside a control.
  const retyped = {
    'the whole text': [COMMENTED, '[{-link-+Bob+}#]', '[{Bob}#]'],
    'a link': [START + link(run('link')) + END, '[{(-link-)+Bob+}#]', '[{Bob}#]'],
  };
  for (const [name, [content, suggested, accepted]] of Object.entries(retyped))
    test(`${name}: new text that is selected and typed again keeps the comment`, async () => {
      const result = await outcomes(inline(content!), (editor) => {
        typeOver(editor);
        select(editor, 6, 9);
        for (const letter of 'Bob') editor.surface!.type(letter);
      });
      expect(result.suggested).toBe(`A ${suggested} Z`);
      expect(result.accepted).toBe(`A ${accepted} Z`);
      expect(result.rejected).toBe(result.before);
    });

  test('text at the end of the control joins the comment that ends there', async () => {
    const result = await outcomes(inline(COMMENTED), (editor) => {
      select(editor, 6, 6);
      for (const letter of 'New') editor.surface!.type(letter);
    });
    expect(result.suggested).toBe('A [{link+New+}#] Z');
    expect(result.rejected).toBe(result.before);
  });

  test('text after uncommented text stays outside the comment, and Backspace removes it', async () => {
    const editor = mount(inline(START + run('ab') + END + run('cd')));
    typeOver(editor);
    expect(await shape(editor)).toBe('A [{-ab-}#-cd-+New+] Z');
    for (let press = 0; press < 3; press++) editor.surface!.deleteBackward();
    expect(await shape(editor)).toBe('A [{-ab-}#-cd-] Z');
  });
});

describe('a value set in a content control with a commented link', () => {
  const cases = {
    'the comment is in the link': [
      link(START + run('link') + END),
      '[{(-link-)+New+}#]',
      '[{New}#]',
      '[{(link)}#]',
    ],
    'the comment covers the start of the link': [
      link(START + run('li') + END + run('nk')),
      '[{(-li-)+New+}#(-nk-)]',
      '[{New}#]',
      '[{(li)}#(nk)]',
    ],
    'the comment covers the end of the link': [
      link(run('li') + START + run('nk') + END),
      '[(-li-{-nk-)+New+}#]',
      '[{New}#]',
      '[(li{nk)}#]',
    ],
    'the comment starts before the link': [
      START + run('li') + link(run('nk') + END),
      '[{-li-(-nk-)+New+}#]',
      '[{New}#]',
      '[{li(nk)}#]',
    ],
  };
  for (const [name, [content, suggested, accepted, rejected]] of Object.entries(cases))
    test(`${name}: it covers the value`, async () => {
      const result = await outcomes(inline(content!), setValue);
      expect(result.suggested).toBe(`A ${suggested} Z`);
      expect(result.accepted).toBe(`A ${accepted} Z`);
      expect(result.rejected).toBe(`A ${rejected} Z`);
    });
});
