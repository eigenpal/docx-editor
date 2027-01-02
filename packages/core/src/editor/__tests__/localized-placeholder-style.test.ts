// A document names the "Placeholder Text" character style with an id of its own.
//
// The style name (`w:name`, CT_String, ECMA-376 Part 1 §17.7.4.9) is fixed, but a localized
// application writes another `w:styleId` (CT_Style, §17.7.4.17). A prompt (`w:showingPlcHdr`,
// §17.5.2.39) that the editor writes has to name the style the document defines, or it shows in
// the formatting of normal text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { zipDoc } from '../../store/__tests__/canonical-primitive-journal-coverage-support.ts';
import { readOoxmlPackage, withPart } from '../../store/package/ooxml-package.ts';
import { TreePackageStore } from '../../store/store/tree-package-store.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TYPES = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const LOCAL_ID = 'Platzhaltertext';
const USUAL_ID = 'PlaceholderText';

const style = (id: string, name: string, type = 'character') =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>` +
  '<w:rPr><w:color w:val="666666"/></w:rPr></w:style>';
const run = (text: string, id?: string) =>
  `<w:r>${id ? `<w:rPr><w:rStyle w:val="${id}"/></w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (content: string, properties = '<w:text/>') =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const line = (content: string) => `<w:p>${run('ab')}${content}${run('ef')}</w:p>`;
const VALUE = line(control(run('cd')));
const PROMPT = line(control(run('cd', LOCAL_ID), '<w:showingPlcHdr/><w:text/>'));

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

/** A document with `content` in the body and the header. */
const fileOf = (content: string, styles: string) =>
  zipDoc({
    body:
      `${content}<w:p>${run('end')}</w:p>` +
      `<w:sectPr><w:headerReference xmlns:r="${R}" w:type="default" r:id="rHeader"/></w:sectPr>`,
    rels:
      `<Relationship Id="rHeader" Type="${R}/header" Target="header1.xml"/>` +
      `<Relationship Id="rStyles" Type="${R}/styles" Target="styles.xml"/>`,
    overrides:
      `<Override PartName="/word/header1.xml" ContentType="${TYPES}.header+xml"/>` +
      `<Override PartName="/word/styles.xml" ContentType="${TYPES}.styles+xml"/>`,
    extraXml: {
      'word/header1.xml': `<w:hdr xmlns:w="${W}">${content}</w:hdr>`,
      'word/styles.xml': `<w:styles xmlns:w="${W}">${styles}</w:styles>`,
    },
  });

/** Opens `content` in the body and the header, with the header open when `header` is set. */
function open(
  content: string,
  { styles = style(LOCAL_ID, 'Placeholder Text'), header = false } = {}
) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    fonts: [],
    author: 'Ada',
    modules: [stubReviewModule()],
    document: fileOf(content, styles),
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  if (header)
    editor.exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 0 } as const);
  const scope = header ? 'headerFooter' : undefined;
  const paragraphId = editor
    .findMatches('ab')
    .find((match) => match.scope?.kind === scope)!.blockId;
  const surface = editor.surface!;
  const select = (anchor: number, head: number) =>
    surface.setSelection({
      anchor: { paragraphId, offset: anchor },
      head: { paragraphId, offset: head },
    });
  const saved = async () => {
    const files = unzipSync(new Uint8Array(await editor.save()));
    return strFromU8(files[header ? 'word/header1.xml' : 'word/document.xml']!);
  };
  /** The first control of the story: its flag, and each run's style and text. */
  const shown = async () => {
    const sdt = /<w:sdt>.*?<\/w:sdt>/s.exec(await saved())![0];
    return {
      flag: sdt.includes('<w:showingPlcHdr/>'),
      runs: [...sdt.matchAll(/<w:r>(.*?)<\/w:r>/gs)].map(([, inner]) => [
        /<w:rStyle w:val="([^"]*)"/.exec(inner!)?.[1] ?? null,
        /<w:(?:t|delText)[^>]*>([^<]*)</.exec(inner!)?.[1] ?? '',
      ]),
    };
  };
  return { editor, surface, select, saved, shown };
}

const PROMPT_TEXT = 'Click here to enter text.';

for (const header of [false, true])
  describe(`in the ${header ? 'header' : 'body'}`, () => {
    test('an emptied control shows its prompt in the style of the document', async () => {
      const { surface, select, shown } = open(VALUE, { header });
      select(2, 4);
      surface.deleteBackward();
      expect(await shown()).toEqual({ flag: true, runs: [[LOCAL_ID, PROMPT_TEXT]] });
    });

    for (const mode of ['editing', 'suggesting'] as const)
      test(`a value typed over the prompt does not keep its style, ${mode}`, async () => {
        const { editor, surface, select, shown } = open(PROMPT, { header });
        editor.setEditingMode(mode);
        select(2, 2);
        surface.type('x');
        surface.type('y');
        const values = (await shown()).runs.filter(([, text]) => text !== 'cd');
        expect(values.map(([, text]) => text).join('')).toBe('xy');
        expect(values.every(([id]) => id === null)).toBe(true);
      });

    test('a rejected value shows the prompt as a prompt again', async () => {
      const { editor, surface, select, shown } = open(PROMPT, { header });
      editor.setEditingMode('suggesting');
      select(2, 2);
      surface.type('x');
      expect((await shown()).flag).toBe(false);
      editor.exec({ type: 'rejectAllRevisions' });
      expect(await shown()).toEqual({ flag: true, runs: [[LOCAL_ID, 'cd']] });
    });
  });

test('a control that opens without content shows its prompt in the style of the document', async () => {
  const { shown } = open(line(control('')));
  expect(await shown()).toEqual({ flag: true, runs: [[LOCAL_ID, PROMPT_TEXT]] });
});

describe('an edit gives the same document as with the usual id', () => {
  const flagged = (content: string, type = '') => control(content, `<w:showingPlcHdr/>${type}`);
  const prompt = (id: string) => `<w:p>${run('cd', id)}</w:p>`;
  const mixed = (id: string) => `<w:p>${run('ab')}</w:p>${prompt(id)}`;
  const cell = (content: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
  const table = (rows: string) =>
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
  const CONTENT: Record<string, [content: (id: string) => string, caret: number]> = {
    inline: [(id) => line(flagged(run('cd', id), '<w:text/>')), 2],
    'inline at the end': [
      (id) => `<w:p>${run('ab')}${flagged(run('cd', id), '<w:text/>')}</w:p>`,
      4,
    ],
    nested: [(id) => line(control(flagged(run('cd', id)), '')), 3],
    block: [(id) => flagged(`<w:p>${run('ab', id)}</w:p><w:p>${run('cd', id)}</w:p>`), 1],
    'a value above a prompt': [(id) => flagged(mixed(id)), 1],
    'a value above a struck prompt': [
      (id) =>
        flagged(
          `<w:p>${run('ab')}</w:p><w:p><w:del w:id="9" w:author="Bo">` +
            `${run('cd', id).replaceAll('w:t', 'w:delText')}</w:del></w:p>`
        ),
      1,
    ],
    'a prompt below a value': [
      (id) => flagged(`<w:p>${run('cd')}</w:p><w:p>${run('ab', id)}</w:p>`),
      1,
    ],
    'a value in a cell': [(id) => table(`<w:tr>${flagged(cell(mixed(id)))}</w:tr>`), 1],
    'a value in a row': [
      (id) => table(flagged(`<w:tr>${cell(`<w:p>${run('ab')}</w:p>`)}${cell(prompt(id))}</w:tr>`)),
      1,
    ],
  };
  type Opened = ReturnType<typeof open>;
  const EDITS: Record<string, (opened: Opened) => void> = {
    text: ({ surface }) => surface.type('x'),
    'a tab and text': ({ surface }) => {
      surface.insertTab();
      surface.type('x');
    },
    'Backspace and text': ({ surface }) => {
      surface.deleteBackward();
      surface.type('x');
    },
    'Enter and text': ({ surface }) => {
      surface.splitParagraph();
      surface.type('x');
    },
    'text, Undo and text': ({ surface }) => {
      surface.type('x');
      surface.undo();
      surface.type('y');
    },
    'all the text and new text': ({ surface, select }) => {
      select(0, 2);
      surface.deleteBackward();
      surface.type('x');
    },
  };
  for (const [place, [content, caret]] of Object.entries(CONTENT))
    for (const [name, edit] of Object.entries(EDITS))
      for (const [mode, header] of [
        ['editing', false],
        ['suggesting', false],
        ['editing', true],
        ['suggesting', true],
      ] as const)
        test(`${name}, ${place}, ${mode}${header ? ', header' : ''}`, async () => {
          const results: string[] = [];
          for (const id of [USUAL_ID, LOCAL_ID]) {
            const opened = open(content(id), { styles: style(id, 'Placeholder Text'), header });
            opened.editor.setEditingMode(mode);
            opened.select(caret, caret);
            edit(opened);
            const xml = await opened.saved();
            results.push(xml.replaceAll(LOCAL_ID, USUAL_ID).replace(/ w:date="[^"]*"/g, ''));
          }
          expect(results[1]).toBe(results[0]!);
        });
});

describe('a control with a value beside its prompt', () => {
  const MIXED = control(
    `<w:p>${run('Hint', LOCAL_ID)}</w:p><w:p>${run('ab')}</w:p>`,
    '<w:showingPlcHdr/>'
  );

  for (const header of [false, true])
    for (const mode of ['editing', 'suggesting'] as const)
      test(`keeps both when text goes into the value, ${mode}${header ? ', header' : ''}`, async () => {
        const { editor, surface, select, shown } = open(MIXED, { header });
        editor.setEditingMode(mode);
        const before = await shown();
        select(1, 1);
        surface.type('x');
        const { flag, runs } = await shown();
        // A direct value takes the flag from the whole control, also with the usual id.
        expect(flag).toBe(mode === 'suggesting');
        expect(runs[0]).toEqual([LOCAL_ID, 'Hint']);
        expect(runs.slice(1).every(([id]) => id === null)).toBe(true);
        expect(runs.slice(1).map(([, text]) => text)).toEqual(
          ['axb'].flatMap((text) => (mode === 'editing' ? [text] : [...text]))
        );
        surface.undo();
        expect(await shown()).toEqual(before);
      });

  test('keeps both after a remote change, which brings parts without the style', () => {
    const read = readOoxmlPackage(fileOf(MIXED, style(LOCAL_ID, 'Placeholder Text')));
    if (!read.ok) throw new Error(read.reason);
    const main = read.package.mainDocumentPart;
    const store = new TreePackageStore(read.package, read.package.parts.get(main)!);
    const part = () => store.currentPackage().parts.get(main)!;
    const marked = part().placeholderStyleId;
    expect(marked).toBe(LOCAL_ID);
    const { placeholderStyleId: _, ...plain } = part();
    const remote = { ...plain, root: { ...plain.root, children: plain.root.children.slice() } };
    const styles = store.currentPackage().parts.get('/word/styles.xml')!;
    const incoming = withPart(store.currentPackage(), remote);
    expect(store.publishRemotePackage(incoming, { origin: 'remote-collaboration' }).ok).toBe(true);
    expect(part().placeholderStyleId).toBe(marked);
    // A part that did not change stays the same object, so that its caches stay valid.
    expect(store.currentPackage().parts.get('/word/styles.xml')).toBe(styles);
  });
});

test('a header that the editor creates knows the style of the document', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    fonts: [],
    document: zipDoc({
      body: `<w:p>${run('end')}</w:p><w:sectPr/>`,
      rels: `<Relationship Id="rStyles" Type="${R}/styles" Target="styles.xml"/>`,
      overrides: `<Override PartName="/word/styles.xml" ContentType="${TYPES}.styles+xml"/>`,
      extraXml: {
        'word/styles.xml': `<w:styles xmlns:w="${W}">${style(LOCAL_ID, 'Placeholder Text')}</w:styles>`,
      },
    }),
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  editor.exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 0 } as const);
  editor.surface!.type('x');
  const parts = [...editor.surface!.session.currentPackage().parts.values()];
  const headers = parts.filter((part) => part.contentType.endsWith('header+xml'));
  expect(headers.map((part) => part.placeholderStyleId)).toEqual([LOCAL_ID]);
});

describe('the style of an emptied control', () => {
  const CASES: Record<string, [styles: string, id: string]> = {
    'a name in other letter case': [style('A1', 'placeholder text'), 'A1'],
    'no style with the name': [style('A1', 'Emphasis'), USUAL_ID],
    'a paragraph style with the name': [style('A1', 'Placeholder Text', 'paragraph'), USUAL_ID],
    'the usual id': [style(USUAL_ID, 'Placeholder Text'), USUAL_ID],
    'the first of two styles': [
      style('A1', 'Placeholder Text') + style('A2', 'Placeholder Text'),
      'A1',
    ],
  };
  for (const [name, [styles, id]] of Object.entries(CASES))
    test(name, async () => {
      const { surface, select, shown } = open(VALUE, { styles });
      select(2, 4);
      surface.deleteBackward();
      expect(await shown()).toEqual({ flag: true, runs: [[id, PROMPT_TEXT]] });
    });
});
