// A value suggested in a content control that shows its prompt.
//
// A deletion over such a control strikes the control whole, so the new value sat inside the
// deletion (`w:del`, ECMA-376 Part 1 §17.13.5.14) that removed the control: accepting the
// suggestion lost both. The prompt is struck from inside now, and a rejection shows it as the
// prompt again (`w:showingPlcHdr`, §17.5.2.39).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { contentControlsIn } from '../../store/package/content-control-nodes.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const PLAIN = '';
const STYLED = '<w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr>';
const run = (text: string, properties = PLAIN) =>
  `<w:r>${properties}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (properties: string, content: string) =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const prompted = (properties: string, content: string) =>
  control(`<w:showingPlcHdr/>${properties}`, content);
const ITEMS =
  '<w:listItem w:displayText="One" w:value="1"/><w:listItem w:displayText="Two" w:value="2"/>';

/** Each control type with the prompt of its type, the value to set, and the text it shows. */
const KINDS = {
  text: { properties: '<w:text/>', prompt: 'Click here to enter text.', value: 'A', shows: 'A' },
  richText: {
    properties: '<w:richText/>',
    prompt: 'Click here to enter text.',
    value: 'A',
    shows: 'A',
  },
  untyped: { properties: '', prompt: '     ', value: 'A', shows: 'A' },
  dropdown: {
    properties: `<w:dropDownList>${ITEMS}</w:dropDownList>`,
    prompt: 'Choose an item.',
    value: '2',
    shows: 'Two',
  },
  combo: {
    properties: `<w:comboBox>${ITEMS}</w:comboBox>`,
    prompt: 'Choose an item.',
    value: 'Other',
    shows: 'Other',
  },
  date: {
    properties: '<w:date><w:dateFormat w:val="yyyy-MM-dd"/></w:date>',
    prompt: 'Click here to enter a date.',
    value: '2026-03-04',
    shows: '2026-03-04',
  },
} as const;

const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
});

/** Mount `body` in suggesting mode with the caret in the control at the start of the document. */
function mount(body: string, bytes = docx(body + paragraph('end'))): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: bytes,
    author: 'Ada',
    modules: [stubReviewModule()],
  });
  editors.push(editor);
  const point = { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset: 0 };
  editor.surface!.setSelection({ anchor: point, head: point });
  expect(editor.setEditingMode('suggesting').ok).toBe(true);
  return editor;
}

const partOf = async (editor: DocxEditorInstance, name: string): Promise<string> =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))[name]!);
const xmlOf = (editor: DocxEditorInstance): Promise<string> => partOf(editor, 'word/document.xml');
const set = (editor: DocxEditorInstance, value: string) => {
  const command = { type: 'setContentControlValue', value } as const;
  expect(editor.can(command)).toEqual({ ok: true });
  expect(editor.exec(command)).toEqual({ ok: true, changed: true });
};
const decide = (editor: DocxEditorInstance, op: 'acceptAllRevisions' | 'rejectAllRevisions') =>
  expect(editor.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
/** The text left when every struck run is dropped: a struck run holds `w:delText`, not `w:t`. */
const proposedText = (xml: string): string =>
  [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(([, text]) => text).join('');

const PLACES = {
  inline: (control: string) => `<w:p>${control}${run(' tail')}</w:p>`,
  block: (control: string) => control,
};

for (const [kind, { properties, prompt, value, shows }] of Object.entries(KINDS))
  for (const place of ['inline', 'block'] as const)
    for (const [face, runProperties] of [
      ['styled', STYLED],
      ['plain', PLAIN],
    ] as const)
      test(`${place} ${kind} with a ${face} prompt keeps the control in every decision`, async () => {
        const shown = run(prompt, runProperties);
        const body = PLACES[place](
          prompted(properties, place === 'block' ? `<w:p>${shown}</w:p>` : shown)
        );
        const editor = mount(body);
        const before = await xmlOf(editor);
        set(editor, value);
        const suggested = await xmlOf(editor);
        // The deletion holds the prompt alone, and the control holds both halves.
        const content = suggested.match(/<w:sdtContent>.*<\/w:sdtContent>/s)![0];
        expect(content).toContain(`${prompt}</w:delText>`);
        expect(content).toMatch(new RegExp(`<w:ins [^>]*>.*${shows}</w:t>.*</w:ins>`, 's'));
        expect(suggested).not.toContain('showingPlcHdr');

        expect(editor.exec({ type: 'undo' })).toEqual({ ok: true, changed: true });
        expect(await xmlOf(editor)).toBe(before);
        expect(editor.exec({ type: 'redo' })).toEqual({ ok: true, changed: true });
        expect(await xmlOf(editor)).toBe(suggested);

        decide(editor, 'rejectAllRevisions');
        const rejected = await xmlOf(editor);
        expect(rejected).toContain('<w:showingPlcHdr/>');
        expect(proposedText(rejected)).toBe(proposedText(before));

        set(editor, value);
        decide(editor, 'acceptAllRevisions');
        const accepted = await xmlOf(editor);
        expect(accepted).toContain('<w:sdt>');
        expect(accepted).not.toContain('showingPlcHdr');
        expect(accepted).toMatch(new RegExp(`<w:sdtContent>.*${shows}.*</w:sdtContent>`, 's'));
        expect(accepted).not.toContain(prompt);
      });

test('the control’s menu suggests over the prompt as the command does', async () => {
  const body = PLACES.inline(prompted('<w:text/>', run('Type here', STYLED)));
  const command = mount(body);
  set(command, 'New');
  const menu = mount(body);
  const id = menu.surface!.contentControls.atCaret()!.id;
  expect(menu.surface!.contentControls.setValue(id, 'New')).toBe(true);
  const withoutDates = (xml: string) => xml.replace(/ w:date="[^"]*"/g, '');
  expect(withoutDates(await xmlOf(menu))).toBe(withoutDates(await xmlOf(command)));
});

describe('a second value over a suggestion in a prompt', () => {
  const body = PLACES.inline(prompted('<w:text/>', run('Type here', STYLED)));

  test('by the same author replaces the first', async () => {
    const editor = mount(body);
    set(editor, 'First');
    set(editor, 'Second');
    const suggested = await xmlOf(editor);
    expect(suggested).not.toContain('First');
    expect(suggested.split('<w:del ')).toHaveLength(2);
    decide(editor, 'rejectAllRevisions');
    expect(await xmlOf(editor)).toContain('<w:showingPlcHdr/>');
    expect(proposedText(await xmlOf(editor))).toContain('Type here');
  });

  test('by another author stays beside it, and accept keeps the last', async () => {
    const editor = mount(body);
    set(editor, 'First');
    editor.setAuthor('Ben');
    set(editor, 'Second');
    const suggested = await xmlOf(editor);
    expect(suggested).toMatch(/<w:ins [^>]*w:author="Ada"/);
    expect(suggested).toMatch(/<w:ins [^>]*w:author="Ben"/);
    decide(editor, 'acceptAllRevisions');
    const accepted = await xmlOf(editor);
    expect(proposedText(accepted)).toBe('Second tailend');
    expect(accepted).toContain('<w:sdt>');
  });
});

describe('a control that is empty or holds a bookmark', () => {
  test('an empty inline control takes a suggestion', async () => {
    const editor = mount(PLACES.inline(prompted('<w:text/>', '')));
    set(editor, 'New');
    decide(editor, 'acceptAllRevisions');
    expect(proposedText(await xmlOf(editor))).toBe('New tailend');
    expect(await xmlOf(editor)).toContain('<w:sdt>');
  });

  const START = '<w:bookmarkStart w:id="7" w:name="field"/>';
  const END = '<w:bookmarkEnd w:id="7"/>';
  const bookmarked = {
    'a whole bookmark': (shown: string) =>
      PLACES.inline(prompted('<w:text/>', START + shown + END)),
    'the start of a bookmark': (shown: string) =>
      `<w:p>${prompted('<w:text/>', START + shown)}${run(' tail')}${END}</w:p>`,
    'the end of a bookmark': (shown: string) =>
      `<w:p>${START}${prompted('<w:text/>', shown + END)}${run(' tail')}</w:p>`,
  };
  for (const [name, body] of Object.entries(bookmarked))
    for (const flag of ['<w:showingPlcHdr/>', ''])
      test(`${name} stays once ${flag ? 'under a prompt' : 'under a value'}`, async () => {
        for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
          const editor = mount(body(run('Type here')).replace('<w:showingPlcHdr/>', flag));
          set(editor, 'New');
          const suggested = await xmlOf(editor);
          decide(editor, op);
          for (const xml of [suggested, await xmlOf(editor)]) {
            expect(xml.split('<w:bookmarkStart ')).toHaveLength(2);
            expect(xml.split('<w:bookmarkEnd ')).toHaveLength(2);
            // The bookmark still covers the value.
            const covered = xml.slice(
              xml.indexOf('<w:bookmarkStart'),
              xml.indexOf('<w:bookmarkEnd')
            );
            expect(covered).toContain(op === 'rejectAllRevisions' ? 'Type here' : 'New');
          }
        }
      });
});

const NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** A document of `body` that has `xml` as its comments or its glossary part. */
function withPart(body: string, kind: 'comments' | 'glossary', xml: string): Uint8Array {
  const files = unzipSync(docx(body + paragraph('end')));
  const edit = (name: string, find: string, add: string) => {
    files[name] = strToU8(strFromU8(files[name]!).replace(find, add + find));
  };
  const [target, contentType, relationship] =
    kind === 'comments'
      ? ['comments.xml', 'comments', 'comments']
      : ['glossary/document.xml', 'document.glossary', 'glossaryDocument'];
  edit(
    '[Content_Types].xml',
    '</Types>',
    `<Override PartName="/word/${target}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${contentType}+xml"/>`
  );
  const rels = `<Relationship Id="rIdPart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${relationship}" Target="${target}"/>`;
  if (files['word/_rels/document.xml.rels'])
    edit('word/_rels/document.xml.rels', '</Relationships>', rels);
  else
    files['word/_rels/document.xml.rels'] = strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`
    );
  files[`word/${target}`] = strToU8(xml);
  return zipSync(files);
}

describe('a control that holds a comment', () => {
  const START = '<w:commentRangeStart w:id="3"/>';
  const END = '<w:commentRangeEnd w:id="3"/>';
  const REFERENCE = '<w:r><w:commentReference w:id="3"/></w:r>';
  const PROOF_START = '<w:proofErr w:type="spellStart"/>';
  const PROOF_END = '<w:proofErr w:type="spellEnd"/>';

  /** `body` with comment 3 in `word/comments.xml`. */
  const commented = (body: string): Uint8Array =>
    withPart(
      body,
      'comments',
      `<w:comments xmlns:w="${NS}"><w:comment w:id="3" w:author="Cy" w:initials="C"><w:p><w:r><w:t>Note</w:t></w:r></w:p></w:comment></w:comments>`
    );

  const anchored = START + run('Old') + END + REFERENCE;
  const bodies = {
    'inline text': PLACES.inline(control('<w:text/>', anchored)),
    'inline text after a lead': `<w:p>${run('lead ')}${control('<w:text/>', anchored)}</w:p>`,
    'block text': control('<w:text/>', `<w:p>${anchored}</w:p>`),
    dropdown: PLACES.inline(control(`<w:dropDownList>${ITEMS}</w:dropDownList>`, anchored)),
    prompt: PLACES.inline(control('<w:showingPlcHdr/><w:text/>', anchored)),
    'part of the value': PLACES.inline(
      control('<w:text/>', START + run('Ol') + END + REFERENCE + run('d'))
    ),
    'proofing marks inline': PLACES.inline(
      control('<w:text/>', PROOF_START + anchored + PROOF_END)
    ),
    'proofing marks in a block': control(
      '<w:text/>',
      `<w:p>${PROOF_START}${START}${run('Old')}${END}${PROOF_END}${REFERENCE}</w:p>`
    ),
  };
  for (const [name, body] of Object.entries(bodies))
    for (const second of [false, true])
      test(`${name}: ${second ? 'two values keep' : 'a value keeps'} the comment once`, async () => {
        for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
          const editor = mount(body, commented(body));
          if (name.endsWith('lead')) {
            const point = { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset: 6 };
            editor.surface!.setSelection({ anchor: point, head: point });
          }
          const [first, last] = name === 'dropdown' ? ['1', '2'] : ['New', 'Newer'];
          set(editor, second ? first! : last!);
          if (second) {
            editor.setAuthor('Ben');
            set(editor, last!);
          }
          const suggested = await xmlOf(editor);
          decide(editor, op);
          const decided = await xmlOf(editor);
          for (const xml of [suggested, decided])
            for (const marker of ['commentRangeStart ', 'commentRangeEnd ', 'commentReference '])
              expect(xml.split(`<w:${marker}`)).toHaveLength(2);
          expect(await partOf(editor, 'word/comments.xml')).toContain('Note');
          const shown = op === 'rejectAllRevisions' ? 'Old' : name === 'dropdown' ? 'Two' : 'Newer';
          expect(proposedText(decided)).toContain(shown);
          const covered = decided.slice(
            decided.indexOf('<w:commentRangeStart'),
            decided.indexOf('<w:commentRangeEnd')
          );
          expect(covered).toContain(name === 'part of the value' && shown === 'Old' ? 'Ol' : shown);
        }
      });

  const markers = START + END + REFERENCE;
  const PROPERTIES = '<w:pPr><w:jc w:val="center"/></w:pPr>';
  const other = (marker: string) => marker.replace('w:id="3"', 'w:id="4" w:name="b"');
  const emptyRanges = {
    'before the value': PLACES.inline(control('<w:text/>', markers + run('Old'))),
    'after the value': PLACES.inline(control('<w:text/>', run('Old') + markers)),
    'in an empty control': PLACES.inline(prompted('<w:text/>', markers)),
    'in a formatted paragraph': control('<w:text/>', `<w:p>${PROPERTIES}${markers}</w:p>`),
    'around a bookmark': PLACES.inline(
      control(
        '<w:text/>',
        `${START}${other('<w:bookmarkStart w:id="3"/>')}<w:bookmarkEnd w:id="4"/>${END}${REFERENCE}${run('Old')}`
      )
    ),
    'across the end of a bookmark': PLACES.inline(
      control(
        '<w:text/>',
        `${other('<w:bookmarkStart w:id="3"/>')}${run('Old')}${START}<w:bookmarkEnd w:id="4"/>${END}${REFERENCE}`
      )
    ),
  };
  for (const [name, body] of Object.entries(emptyRanges))
    test(`a comment without text ${name} stays in every decision`, async () => {
      for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
        const editor = mount(body, commented(body));
        const before = await xmlOf(editor);
        // No caret position is inside an empty inline control, so the store takes the value.
        if (name === 'in an empty control') {
          const { session } = editor.surface!;
          const revision = { author: 'Ada', date: '2026-01-02T03:04:05Z' };
          const [control] = contentControlsIn(session.part().root);
          expect(
            session.applyTreeOps([
              { op: 'setContentControlValue', controlId: control!.node.id, value: 'New', revision },
            ]).committed
          ).toBe(true);
        } else set(editor, 'New');
        const suggested = await xmlOf(editor);
        decide(editor, op);
        const decided = await xmlOf(editor);
        for (const xml of [suggested, decided]) {
          for (const marker of ['commentRangeStart ', 'commentRangeEnd ', 'commentReference '])
            expect(xml.split(`<w:${marker}`)).toHaveLength(2);
          for (const marker of ['bookmarkStart ', 'bookmarkEnd '])
            expect(xml.split(`<w:${marker}`)).toHaveLength(before.split(`<w:${marker}`).length);
        }
        expect(await partOf(editor, 'word/comments.xml')).toContain('Note');
        const old = body.includes('Old') ? 'Old' : '';
        expect(proposedText(decided)).toContain(op === 'rejectAllRevisions' ? old : 'New');
        if (op === 'rejectAllRevisions' && old) expect(decided).toBe(before);
      }
    });

  // The strike removes the author's own pending value, so the range has no text for a moment.
  const pending = (range: string) =>
    '<w:del w:id="8" w:author="Ada" w:date="2026-01-02T03:04:05Z"><w:r><w:delText>Old</w:delText>' +
    `</w:r></w:del>${range}`;
  const first =
    '<w:ins w:id="9" w:author="Ada" w:date="2026-01-02T03:04:05Z"><w:r><w:t>First</w:t></w:r></w:ins>';
  for (const [place, wrap] of Object.entries(PLACES))
    for (const [name, content] of [
      ['a struck value', pending(START + first + END + REFERENCE)],
      ['nothing', START + first + END + REFERENCE],
    ] as const)
      test(`${place}: a comment on a pending value over ${name} covers the next value`, async () => {
        const body = wrap(
          control('<w:text/>', place === 'block' ? `<w:p>${content}</w:p>` : content)
        );
        const editor = mount(body, commented(body));
        set(editor, 'Second');
        const covered = (xml: string) =>
          xml.slice(xml.indexOf('<w:commentRangeStart'), xml.indexOf('<w:commentRangeEnd'));
        expect(covered(await xmlOf(editor))).toContain('Second');
        expect(await xmlOf(editor)).not.toContain('First');
        decide(editor, 'acceptAllRevisions');
        expect(covered(await xmlOf(editor))).toContain('Second');
        expect(await partOf(editor, 'word/comments.xml')).toContain('Note');
      });

  // A comment on part of a pending value puts its markers inside the insertion.
  const END_AND_REFERENCE = END + REFERENCE;
  const parts = {
    'the first word': ['', START + run('First') + END_AND_REFERENCE + run(' one')],
    'the middle': ['', run('Fir') + START + run('st o') + END_AND_REFERENCE + run('ne')],
    'the last word': ['', run('First ') + START + run('one') + END_AND_REFERENCE],
    'text before the control and the first word': [
      START + run('text '),
      run('First') + END_AND_REFERENCE + run(' one'),
    ],
  } as const;
  for (const [name, [lead, inserted]] of Object.entries(parts))
    for (const author of ['Ada', 'Bea'])
      for (const place of lead ? ['inline'] : Object.keys(PLACES))
        test(`${place}: a comment on ${name} of a value by ${author} covers the next value`, async () => {
          const content =
            '<w:del w:id="8" w:author="Bea" w:date="2026-01-02T03:04:05Z"><w:r><w:delText>Old</w:delText></w:r></w:del>' +
            `<w:ins w:id="9" w:author="${author}" w:date="2026-01-02T03:04:05Z">${inserted}</w:ins>`;
          const body =
            place === 'block'
              ? control('<w:text/>', `<w:p>${content}</w:p>`)
              : `<w:p>${lead}${control('<w:text/>', content)}</w:p>`;
          const editor = mount(body, commented(body));
          const paragraphId = editor.surface!.session.paragraphIds()[0]!;
          const point = { paragraphId, offset: lead ? 9 : 4 };
          editor.surface!.setSelection({ anchor: point, head: point });
          set(editor, 'Second');
          const suggested = await xmlOf(editor);
          decide(editor, 'acceptAllRevisions');
          for (const xml of [suggested, await xmlOf(editor)]) {
            const from = xml.indexOf('<w:commentRangeStart');
            const to = xml.indexOf('<w:commentRangeEnd');
            expect(xml.slice(from, to)).toContain('Second');
            for (const marker of ['commentRangeStart ', 'commentRangeEnd ', 'commentReference '])
              expect(xml.split(`<w:${marker}`)).toHaveLength(2);
            expect(xml).not.toContain('<w:ins w:id="9" w:author="Ada"');
          }
          expect(await partOf(editor, 'word/comments.xml')).toContain('Note');
        });

  // `[` and `]` are the edges of the control. The range covers none of the control's text.
  const crossing = {
    'S[ER Old]': [START, END + REFERENCE + run('Old'), ''],
    'S[E Old]R': [START, END + run('Old'), REFERENCE],
    'S[E Old R]': [START, END + run('Old') + REFERENCE, ''],
    '[Old S]ER': ['', run('Old') + START, END + REFERENCE],
    'S text [E Old]R': [START + run('text '), END + run('Old'), REFERENCE],
    '[Old S] text ER': ['', run('Old') + START, run(' text') + END + REFERENCE],
  } as const;
  for (const [name, [lead, content, tail]] of Object.entries(crossing))
    test(`a comment that only touches the control stays as it is: ${name}`, async () => {
      const body = `<w:p>${lead}${control('<w:text/>', content)}${tail}</w:p>`;
      for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
        const editor = mount(body, commented(body));
        const offset = lead.includes('text') ? 6 : 0;
        const paragraphId = editor.surface!.session.paragraphIds()[0]!;
        const point = { paragraphId, offset };
        editor.surface!.setSelection({ anchor: point, head: point });
        const before = await xmlOf(editor);
        set(editor, 'New');
        decide(editor, op);
        const expected = op === 'rejectAllRevisions' ? before : before.replace('Old', 'New');
        const textOnly = (xml: string) => xml.replace(/ xml:space="preserve"/g, '');
        expect(textOnly(await xmlOf(editor))).toBe(textOnly(expected));
        expect(await partOf(editor, 'word/comments.xml')).toContain('Note');
      }
    });
});

describe('a value that reads as the prompt does', () => {
  const NA =
    '<w:listItem w:displayText="N/A" w:value="none"/><w:listItem w:displayText="Two" w:value="2"/>';
  const list = (type: string, lastValue: string, shown: string) =>
    PLACES.inline(
      `<w:sdt><w:sdtPr><w:${type} w:lastValue="${lastValue}">${NA}</w:${type}></w:sdtPr><w:sdtContent>${run(shown)}</w:sdtContent></w:sdt>`
    );

  test('a rejected choice restores the item it struck, with its value', async () => {
    const body = list('dropDownList', 'none', 'N/A').replaceAll('N/A', 'Choose an item.');
    const editor = mount(body);
    set(editor, '2');
    expect(await xmlOf(editor)).toContain('w:lastValue="2"');
    decide(editor, 'rejectAllRevisions');
    const xml = await xmlOf(editor);
    expect(xml).toContain('w:lastValue="none"');
    expect(xml).not.toContain('showingPlcHdr');
  });

  // `w:displayText` defaults to `w:value` (§17.5.2.21), and the first item is the prompt.
  const LOCAL = 'Wählen Sie ein Element aus.';
  const LOCAL_STYLE = '<w:rPr><w:rStyle w:val="Platzhaltertext"/></w:rPr>';
  for (const type of ['dropDownList', 'comboBox'])
    for (const [name, prompt, face] of [
      ['a localized prompt', LOCAL, LOCAL_STYLE],
      ['a prompt without a style', 'Choose an item.', PLAIN],
    ] as const)
      test(`a rejected ${type} choice restores ${name} that a list item repeats`, async () => {
        const body = PLACES.inline(
          control(
            `<w:placeholder><w:docPart w:val="PH1"/></w:placeholder><w:showingPlcHdr/><w:${type}><w:listItem w:value="${prompt}"/><w:listItem w:displayText="Two" w:value="2"/></w:${type}>`,
            run(prompt, face)
          )
        );
        const editor = mount(
          body,
          withPart(
            body,
            'glossary',
            `<w:glossaryDocument xmlns:w="${NS}"><w:docParts><w:docPart><w:docPartPr><w:name w:val="PH1"/><w:category><w:name w:val="General"/><w:gallery w:val="placeholder"/></w:category></w:docPartPr><w:docPartBody><w:p>${run(prompt, face)}</w:p></w:docPartBody></w:docPart></w:docParts></w:glossaryDocument>`
          )
        );
        const before = await xmlOf(editor);
        set(editor, '2');
        decide(editor, 'rejectAllRevisions');
        expect(await xmlOf(editor)).toBe(before);
      });

  for (const text of ['Click here to enter text.', '     '])
    test(`an accepted value ${JSON.stringify(text)} stays a value`, async () => {
      const editor = mount(PLACES.inline(prompted('<w:text/>', run('Type here', STYLED))));
      set(editor, text);
      decide(editor, 'acceptAllRevisions');
      const xml = await xmlOf(editor);
      expect(proposedText(xml)).toBe(`${text} tailend`);
      expect(xml).not.toContain('showingPlcHdr');
    });
});

describe('a prompt that a rejection restores', () => {
  for (const kind of ['dropdown', 'combo', 'date'] as const)
    test(`records no ${kind} value`, async () => {
      const { properties, prompt, value } = KINDS[kind];
      const editor = mount(PLACES.inline(prompted(properties, run(prompt, STYLED))));
      set(editor, value);
      expect(await xmlOf(editor)).toMatch(/w:(lastValue|fullDate)=/);
      decide(editor, 'rejectAllRevisions');
      const xml = await xmlOf(editor);
      expect(xml).toContain('<w:showingPlcHdr/>');
      expect(xml).not.toMatch(/w:(lastValue|fullDate)=/);
    });
});
