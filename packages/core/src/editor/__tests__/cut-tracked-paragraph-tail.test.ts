// Joining paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) can leave deleted
// runs (w:del, CT_RunTrackChange, §17.13.5.14) after the last visible letter.
// Count w:delText (CT_Text, §17.3.3.7) in the saved document independently
// of the text on the clipboard.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { DEFERRED_COPY_PARAGRAPHS } from '../clipboard-copy-payload.ts';

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = (text: string) => `<w:p>${run(text)}</w:p>`;
const section = '<w:pPr><w:sectPr/></w:pPr>';
const deletion = (extra = '', id = 3) =>
  `<w:del w:id="${id}" w:author="Reviewer"><w:r><w:delText>Old</w:delText>${extra}</w:r></w:del>`;
const field = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const fieldStart = field('begin') + '<w:r><w:instrText> AUTOTEXT Sample </w:instrText></w:r>';
const fieldEnd = field('separate') + run('Result') + field('end');
const documentBody = (content: string, properties = section) =>
  `<w:p>${properties}${run('First')}</w:p><w:p>${run('Middle')}${content}</w:p>` +
  paragraph('Last');
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function open(body: string | Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: typeof body === 'string' ? docx(body) : body,
    fonts: [],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const selectAll = () => expect(editor.exec({ type: 'selectAll' }).ok).toBe(true);
  function transfer(type: 'cut' | 'paste' | 'copy', data = new Map<string, string>()) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: {
        setData: (kind: string, value: string) => data.set(kind, value),
        getData: (kind: string) => data.get(kind) ?? '',
        get types() {
          return [...data.keys()];
        },
        items: [],
      },
    });
    pages.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    return data;
  }
  const save = async () => new Uint8Array(await editor.save());
  const xml = async () => strFromU8(unzipSync(await save())['word/document.xml']!);
  const deletions = async () => (await xml()).match(/<w:delText>Old<\/w:delText>/g) ?? [];
  return { editor, selectAll, transfer, save, xml, deletions };
}

for (const [label, tail] of [
  ['a section break', deletion()],
  ['a comment reference in the deleted run', deletion('<w:commentReference w:id="7"/>')],
  ['a deleted line break', deletion('<w:br/>')],
  ['a field before the deletion', fieldStart + fieldEnd + deletion()],
  ['a deletion in the field instruction', fieldStart + deletion() + fieldEnd],
] as const) {
  test(`a cut and paste keeps one tracked deletion with ${label}`, async () => {
    const source = open(documentBody(tail));
    source.selectAll();
    const data = source.transfer('cut');
    expect(data.get('text/html')).toBeTruthy();
    source.transfer('paste', data);
    const reopened = open(await source.save());
    expect(await reopened.deletions()).toHaveLength(1);
    expect(await reopened.xml()).toContain('Middle');
    if (tail.includes('w:br')) expect((await reopened.xml()).match(/<w:br\b/g)).toHaveLength(1);
    for (const type of ['undo', 'undo', 'redo', 'redo'] as const)
      expect(source.editor.exec({ type }).ok).toBe(true);
    expect(await source.deletions()).toHaveLength(1);
  });
}

test('a whole paragraph that leaves the document takes its deletion along', async () => {
  const source = open(documentBody(deletion(), ''));
  source.selectAll();
  const data = source.transfer('cut');
  expect(await source.deletions()).toHaveLength(0);
  source.transfer('paste', data);
  expect(await source.deletions()).toHaveLength(1);
});

test('the cut still holds deleted runs for another document, even with the same revision ID', async () => {
  const source = open(documentBody(deletion()));
  const target = open(documentBody(deletion()));
  source.selectAll();
  const data = source.transfer('cut');
  target.transfer('paste', data);
  expect(await target.deletions()).toHaveLength(2);
  source.transfer('paste', data);
  expect(await source.deletions()).toHaveLength(1);
});

test('an ordinary copy still pastes a second instance of a deletion', async () => {
  const source = open(documentBody(deletion()));
  source.selectAll();
  const data = source.transfer('copy');
  const surface = source.editor.surface!;
  const at = { paragraphId: surface.session.paragraphIds().at(-1)!, offset: 4 };
  surface.setSelection({ anchor: at, head: at });
  source.transfer('paste', data);
  expect(await source.deletions()).toHaveLength(2);
});

test('a cut keeps distinct deletions with identical text', async () => {
  const source = open(documentBody(deletion() + run('After') + deletion('', 4)));
  source.selectAll();
  const data = source.transfer('cut');
  source.transfer('paste', data);
  expect(await source.deletions()).toHaveLength(2);
});

test('a second paste copies the deletion with the second copy of the text', async () => {
  const source = open(documentBody(deletion()));
  source.selectAll();
  const data = source.transfer('cut');
  source.transfer('paste', data);
  expect(await source.deletions()).toHaveLength(1);
  source.transfer('paste', data);
  expect((await source.xml()).match(/Middle/g)).toHaveLength(2);
  expect(await source.deletions()).toHaveLength(2);
});

test('a plain paste after a large cut still has the retained deletion', async () => {
  const source = open(
    documentBody(deletion()) + paragraph('More').repeat(DEFERRED_COPY_PARAGRAPHS - 3)
  );
  source.selectAll();
  const data = source.transfer('cut');
  data.delete('text/html');
  source.transfer('paste', data);
  expect(await source.deletions()).toHaveLength(1);
  expect(await source.xml()).toContain('Middle');
});

test('a cut moves only the removed runs when two deletions share a revision ID', async () => {
  const source = open(documentBody(deletion() + run('After') + deletion()));
  source.selectAll();
  const data = source.transfer('cut');
  expect(await source.deletions()).toHaveLength(1);
  source.transfer('paste', data);
  expect(await source.deletions()).toHaveLength(2);
});

test.each(['', section])(
  'a paste after undoing the cut copies the deleted runs too (%s)',
  async (properties) => {
    const source = open(documentBody(deletion(), properties));
    source.selectAll();
    const data = source.transfer('cut');
    expect(source.editor.exec({ type: 'undo' }).ok).toBe(true);
    const surface = source.editor.surface!;
    const at = { paragraphId: surface.session.paragraphIds().at(-1)!, offset: 4 };
    surface.setSelection({ anchor: at, head: at });
    source.transfer('paste', data);
    expect(await source.deletions()).toHaveLength(2);
  }
);
