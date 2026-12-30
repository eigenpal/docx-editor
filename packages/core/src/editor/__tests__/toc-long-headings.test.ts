// Rows of a table of contents (TOC field, ECMA-376 Part 1, 17.16.5.68) built from long headings
// and long TC entries (17.16.5.63) hold the whole text.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';

import { createDocxEditor } from '../docx-editor.ts';
import { TOC_ENTRY_TEXT_MAX } from '../../store/package/toc-instruction.ts';
import { docx } from './toc-refresh-fixtures.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string) => `<w:p>${content}</w:p>`;
const heading = (content: string) => p(`<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${content}`);
const field = (instruction: string, result = '') =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${instruction}</w:instrText></w:r>` +
  (result ? `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${result}` : '') +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const toc = (instruction: string, row = 'Old row') =>
  p(
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`
  ) +
  p(`<w:pPr><w:pStyle w:val="TOC1"/></w:pPr>${run(row)}<w:r><w:tab/></w:r>${run('9')}`) +
  p('<w:r><w:fldChar w:fldCharType="end"/></w:r>');
const OUTLINE_TOC = 'TOC \\o &quot;1-1&quot; \\h';

/** Distinct words, so a cut or a repeat anywhere changes the text. */
function words(length: number): string {
  let text = '';
  for (let at = 0; text.length < length; at += 1) text += `${at === 0 ? '' : ' '}word${at}`;
  return text.slice(0, length).replace(/ $/, 'x');
}

function mounted(body: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container });
  editor.load(docx(body));
  const saved = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  const close = () => {
    editor.destroy();
    container.remove();
  };
  return { editor, saved, close };
}

/** The text of each result row, without its page number. */
function rowTexts(xml: string): string[] {
  return [
    ...xml.matchAll(/<w:p(?: [^>]*)?>(?:(?!<\/w:p>).)*w:val="TOC1"(?:(?!<\/w:p>).)*<\/w:p>/gs),
  ]
    .map((match) => match[0].split(/<w:tab\/>|<w:ptab /)[0]!)
    .map((row) => [...row.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(''));
}

for (const mode of ['refresh', 'insert'] as const) {
  test(`${mode} keeps the whole text of a long heading`, async () => {
    const long = words(1500);
    const { editor, saved, close } = mounted(
      (mode === 'refresh' ? toc(OUTLINE_TOC) : '') + heading(run(long)) + p(run('Body'))
    );
    const command =
      mode === 'refresh' ? ({ type: 'refreshToc' } as const) : ({ type: 'insertToc' } as const);
    expect(editor.exec(command)).toEqual({ ok: true, changed: true });
    expect(rowTexts(await saved())).toEqual([long]);
    // The navigation outline keeps its own, shorter bound.
    expect(editor.getOutline()[0]!.text).toBe(long.slice(0, 200));
    close();
  });
}

test('a long heading keeps the symbol that follows its first 200 characters', async () => {
  const long = words(260);
  const { editor, saved, close } = mounted(
    toc(OUTLINE_TOC) +
      heading(`${run(long)}<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>${run(' end')}`)
  );
  expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  const xml = await saved();
  expect(rowTexts(xml)).toEqual([`${long} end`]);
  expect(xml.slice(0, xml.indexOf('"Heading1"'))).toContain('F0FC');
  close();
});

test('a row stops at the entry bound and never inside a surrogate pair', async () => {
  const { editor, saved, close } = mounted(
    toc(OUTLINE_TOC) + heading(run(`${'A'.repeat(TOC_ENTRY_TEXT_MAX - 1)}\u{1f600}tail`))
  );
  expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  expect(rowTexts(await saved())).toEqual(['A'.repeat(TOC_ENTRY_TEXT_MAX - 1)]);
  close();
});

test('a row cut before a surrogate pair keeps its symbols', async () => {
  const text = 'A'.repeat(TOC_ENTRY_TEXT_MAX - 1);
  const { editor, saved, close } = mounted(
    toc(OUTLINE_TOC) +
      heading(`<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>${run(`${text}\u{1f600}tail`)}`)
  );
  expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  const xml = await saved();
  expect(rowTexts(xml)).toEqual([text]);
  expect(xml.slice(0, xml.indexOf('"Heading1"'))).toContain('F0FC');
  close();
});

test('the navigation outline never ends inside a surrogate pair', () => {
  const { editor, close } = mounted(heading(run(`${'A'.repeat(199)}\u{1f600}tail`)));
  expect(editor.getOutline()[0]!.text).toBe('A'.repeat(199));
  close();
});

test('a page number update finds a long heading by the title of its row', async () => {
  const shared = words(260);
  // Two titles that differ only after their first 200 characters.
  const { editor, saved, close } = mounted(
    toc(OUTLINE_TOC, `${shared} second`) +
      heading(run(`${shared} first`)) +
      p('<w:r><w:br w:type="page"/></w:r>') +
      heading(run(`${shared} second`))
  );
  expect(editor.exec({ type: 'refreshToc', mode: 'pageNumbers' })).toEqual({
    ok: true,
    changed: true,
  });
  const xml = await saved();
  expect(rowTexts(xml)).toEqual([`${shared} second`]);
  expect(xml.slice(0, xml.indexOf('"Heading1"'))).toContain('<w:t>2</w:t>');
  close();
});

test('a page number update finds a row that holds only the start of a long heading', async () => {
  const long = words(260);
  const { editor, saved, close } = mounted(
    toc(OUTLINE_TOC, long.slice(0, 200)) +
      p('<w:r><w:br w:type="page"/></w:r>') +
      heading(run(long))
  );
  expect(editor.exec({ type: 'refreshToc', mode: 'pageNumbers' })).toEqual({
    ok: true,
    changed: true,
  });
  const xml = await saved();
  expect(rowTexts(xml)).toEqual([long.slice(0, 200)]);
  expect(xml.slice(0, xml.indexOf('"Heading1"'))).toContain('<w:t>2</w:t>');
  close();
});

test('a TC entry longer than 200 characters fills its row', async () => {
  const long = words(900);
  const { editor, saved, close } = mounted(
    toc('TOC \\f') + p(run('Source') + field(`TC &quot;${long}&quot; \\l 1`))
  );
  expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  expect(rowTexts(await saved())).toEqual([long]);
  close();
});

for (const length of [TOC_ENTRY_TEXT_MAX + 1, TOC_ENTRY_TEXT_MAX * 2]) {
  test(`a TC entry of ${length} characters refuses the refresh and keeps the saved rows`, async () => {
    const entry = field(`TC &quot;${'A'.repeat(length)}&quot; \\l 1`);
    const { editor, saved, close } = mounted(toc('TOC \\f') + p(run('Source') + entry));
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(false);
    expect(rowTexts(await saved())).toEqual(['Old row']);
    close();
  });
}
