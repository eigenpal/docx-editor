// Text replacements at inline XML boundaries through the mounted editor.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { bodyXml, mount } from './replace-all-matches-fixture.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const props = '<w:customXmlPr><w:attr w:name="state" w:val="draft"/></w:customXmlPr>';
const item = (content: string) =>
  `<w:customXml w:element="item" w:uri="urn:items">${props}${content}</w:customXml>`;

function open(body: string | Uint8Array) {
  const { editor, dispose } = mount(typeof body === 'string' ? `<w:p>${body}</w:p>` : body);
  cleanups.push(dispose);
  return editor;
}

type Editor = ReturnType<typeof open>;

function select(editor: Editor, from: number, to: number) {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

function runText(xml: string) {
  return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join('');
}

function within(editor: Editor, tag = 'customXml') {
  const content = new RegExp(`<w:${tag}\\b[^>]*>(.*?)</w:${tag}>`, 's').exec(bodyXml(editor));
  expect(content).not.toBeNull();
  return runText(content![1]!);
}

test('retyping a whole value keeps the format and the original XML element through undo and reopen', async () => {
  const bold = '<w:r><w:rPr><w:b/></w:rPr><w:t>Be</w:t></w:r>';
  const editor = open(run('Alpha ') + item(bold + run('ta')) + run(' Gamma'));
  select(editor, 10, 6);
  expect(editor.surface!.selectedText()).toBe('Beta');
  expect(editor.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
  expect(editor.surface!.session.bodyText()).toBe('Alpha Z Gamma');
  expect(within(editor)).toBe('Z');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(within(editor)).toBe('Beta');
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  const reopened = open(new Uint8Array(await editor.save()));
  expect(within(reopened)).toBe('Z');
  expect(bodyXml(reopened)).toContain(item('<w:r><w:rPr><w:b/></w:rPr><w:t>Z</w:t></w:r>'));
});

describe.each([
  ['customXml', item(run('Beta'))],
  ['smartTag', `<w:smartTag w:element="item">${run('Beta')}</w:smartTag>`],
  ['dir', `<w:dir w:val="ltr">${run('Beta')}</w:dir>`],
  ['bdo', `<w:bdo w:val="ltr">${run('Beta')}</w:bdo>`],
] as const)('replacing text in a %s', (tag, content) => {
  test('pasting over the first letter stays inside', () => {
    const editor = open(content + run(' Gamma'));
    select(editor, 0, 1);
    editor.surface!.insertPlainText('Z');
    expect(within(editor, tag)).toBe('Zeta');
  });

  test('subsequent keystrokes stay with the replacement', () => {
    const editor = open(run('A ') + content + run(' C'));
    select(editor, 2, 6);
    for (const letter of 'East') editor.surface!.type(letter);
    expect(within(editor, tag)).toBe('East');
    expect(editor.surface!.session.bodyText()).toBe('A East C');
  });
});

test('a range that ends outside does not enlarge the element', () => {
  const editor = open(run('A ') + item(run('Beta')) + run(' C'));
  select(editor, 2, 8);
  editor.surface!.type('Z');
  expect(editor.surface!.session.bodyText()).toBe('A Z');
  expect(within(editor)).toBe('');
});

test('placing the caret between adjacent values types outside both', () => {
  const editor = open(item(run('Alpha')) + item(run('Beta')));
  select(editor, 5, 5);
  editor.surface!.type('Z');
  expect(bodyXml(editor)).toMatch(/<\/w:customXml><w:r><w:t[^>]*>Z<\/w:t><\/w:r><w:customXml /);
});

test('a nested value keeps its name and parent after replacement', async () => {
  const editor = open(item(`<w:smartTag w:element="place">${run('Beta')}</w:smartTag>`));
  select(editor, 0, 4);
  editor.surface!.type('Z');
  expect(within(editor)).toBe('Z');
  const reopened = open(new Uint8Array(await editor.save()));
  expect(bodyXml(reopened)).toContain(
    item('<w:smartTag w:element="place"><w:r><w:t>Z</w:t></w:r></w:smartTag>')
  );
});

test('suggesting over an accepted value keeps both changes in the element', () => {
  const editor = open(run('A ') + item(run('Beta')) + run(' C'));
  expect(editor.setEditingMode('suggesting').ok).toBe(true);
  select(editor, 2, 6);
  editor.surface!.type('Z');
  expect(within(editor)).toBe('Z');
  const xml = bodyXml(editor).split('<w:customXml ')[1]!.split('</w:customXml>')[0]!;
  expect(xml).toContain('<w:delText>Beta</w:delText>');
  expect(xml).toContain('<w:ins ');
});

test('a multiline paste copies the properties to both parts and leaves the next control alone', () => {
  const tail =
    '<w:sdt><w:sdtPr><w:alias w:val="Time"/></w:sdtPr><w:sdtContent>' +
    run(' C') +
    '</w:sdtContent></w:sdt>';
  const editor = open(run('A ') + item(run('Beta')) + tail);
  select(editor, 2, 6);
  editor.surface!.insertPlainText('North\nEast');
  expect(editor.surface!.session.bodyText()).toBe('A North\nEast C');
  const xml = bodyXml(editor);
  expect(xml.split(props)).toHaveLength(3);
  const values = [...xml.matchAll(/<w:customXml [^>]+>(.*?)<\/w:customXml>/gs)].map((match) =>
    runText(match[1]!)
  );
  expect(values).toEqual(['North', 'East']);
  expect(within(editor, 'sdtContent')).toBe(' C');
});

test('a replacement across paragraphs does not take the first value as its owner', () => {
  const editor = open(run('A ') + item(run('Beta')) + '</w:p><w:p>' + run(' C'));
  const surface = editor.surface!;
  const [first, second] = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: first!, offset: 2 },
    head: { paragraphId: second!, offset: 1 },
  });
  surface.type('Z');
  expect(surface.session.bodyText()).toBe('A ZC');
  expect(within(editor)).toBe('');
});

test('replacing across a bookmark end keeps the replacement outside the bookmark', () => {
  const start = '<w:bookmarkStart w:id="1" w:name="Span"/>';
  const end = '<w:bookmarkEnd w:id="1"/>';
  const next = '<w:sdt><w:sdtPr/><w:sdtContent>' + run('ta') + '</w:sdtContent></w:sdt>';
  const editor = open(start + run('A ') + item(run('Be') + end + next) + run(' C'));
  select(editor, 2, 4);
  editor.surface!.type('Z');
  expect(editor.surface!.session.bodyText()).toBe('A Zta C');
  expect(editor.exec({ type: 'goToBookmark', name: 'Span' }).ok).toBe(true);
  expect(editor.surface!.selectedText()).toBe('A ');
});

test('replacing a pending insertion does not backdate the next suggestion', () => {
  const date = '2020-01-03T08:03:00Z';
  const proposal = `<w:ins w:id="7" w:author="Grace Hopper" w:date="${date}">${run('Beta')}</w:ins>`;
  const editor = open(run('A ') + item(proposal) + run(' C'));
  expect(editor.setEditingMode('suggesting').ok).toBe(true);
  select(editor, 2, 6);
  editor.surface!.type('Z');
  expect(within(editor, 'ins')).toBe('Z');
  expect(bodyXml(editor)).not.toContain(date);
});

const field =
  '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Text1"/>' +
  '<w:enabled/><w:calcOnExit w:val="0"/><w:textInput><w:default w:val="x"/></w:textInput>' +
  '</w:ffData></w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> FORMTEXT </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:t>x</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const boldValue = (text: string) => item(`<w:r><w:rPr><w:b/></w:rPr><w:t>${text}</w:t></w:r>`);

test('a replacement after a text field keeps the selected run and its bold formatting', async () => {
  const editor = open(field + boldValue('Beta') + run('C'));
  select(editor, 1, 5);
  expect(editor.surface!.selectedText()).toBe('Beta');
  editor.surface!.type('Z');
  const reopened = open(new Uint8Array(await editor.save()));
  expect(reopened.surface!.session.bodyText()).toBe('xZC');
  expect(bodyXml(reopened)).toContain(field + boldValue('Z'));
});

test.each(['tab', 'noBreakHyphen', 'softHyphen', 'br', 'cr'])(
  'pasting over a value that starts with w:%s after a field keeps the selected format',
  (name) => {
    const value = boldValue('Beta').replace('<w:t>Beta', `<w:${name}/><w:t>Beta`);
    const editor = open(field + value + run('C'));
    select(editor, 1, 6);
    editor.surface!.insertPlainText('Z');
    expect(editor.surface!.session.bodyText()).toBe('xZC');
    expect(bodyXml(editor)).toContain(field + boldValue('Z'));
  }
);

test('typing after a text field with no selection stays beside the value', () => {
  const editor = open(field + boldValue('Beta') + run('C'));
  select(editor, 1, 1);
  editor.surface!.type('Z');
  expect(editor.surface!.session.bodyText()).toBe('xZBetaC');
  expect(bodyXml(editor)).toContain(field);
  expect(bodyXml(editor)).toContain(boldValue('Beta'));
});
