import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { exportMarkdown } from '@docx-editor.dev/docx-to-markdown';
import { docx } from '../../../packages/docx-to-markdown/test/fixture';
import { MarkdownBlock } from './MarkdownBlock';
import { indexPageReviewSelections, pageReviewSelectionKey } from './review-presentation';

test('the preview links plain addresses and preserves bookmark labels as text', async () => {
  const address = 'https://www.example.org/a_b';
  const run = `<w:r><w:t>${address}</w:t></w:r>`;
  const result = await exportMarkdown(
    docx(`<w:p>${run}</w:p><w:p><w:hyperlink w:anchor="local">${run}</w:hyperlink></w:p>`)
  );
  const html = renderToStaticMarkup(<MarkdownBlock>{result.markdown}</MarkdownBlock>);
  expect(html).toContain(`<a href="${address}">${address}</a>`);
  expect(html).toContain(`<p>${address}</p>`);
  expect(html.match(/<a /g)).toHaveLength(1);
});

test('the preview keeps a reviewed sentence together across link syntax', async () => {
  for (const kind of ['paragraph', 'bookmark', 'table']) {
    const bookmark = kind === 'bookmark';
    const address = kind === 'table' ? 'https://a.example/x|y|z' : 'https://a.example/path';
    const run = `<w:r><w:t>${address}</w:t></w:r>`;
    const label = bookmark ? `<w:hyperlink w:anchor="local">${run}</w:hyperlink>` : run;
    const paragraph =
      '<w:p><w:ins w:id="1" w:author="QA"><w:r><w:t xml:space="preserve">See </w:t></w:r>' +
      label +
      '<w:r><w:t xml:space="preserve"> now</w:t></w:r></w:ins></w:p>';
    const body =
      kind === 'table'
        ? '<w:tbl><w:tblGrid><w:gridCol w:w="6400"/></w:tblGrid>' +
          `<w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>`
        : paragraph;
    const result = await exportMarkdown(docx(body), { displayMode: 'proposed' });
    const selections = indexPageReviewSelections(result.pages, result.reviewBindings);
    const selected = selections.get(pageReviewSelectionKey(1, result.reviewArtifacts[0]!.id))!;
    expect(selected.label).toBe('Selected text');
    const html = renderToStaticMarkup(<MarkdownBlock>{selected.markdown}</MarkdownBlock>);
    const href = kind === 'table' ? 'https://a.example/x%7Cy%7Cz' : address;
    const expected = bookmark ? address : `<a href="${href}">${address}</a>`;
    expect(html).toContain(`<p>See ${expected} now</p>`);
  }
});

test('the preview shows a selected part of a URL as literal text', async () => {
  for (const [before, selection, after] of [
    ['https://a.example/', '*draft*', '/end'],
    ['https://a.example/', '[draft](other)', '/end'],
    ['https://a.example/', '---', '/end'],
    ['https://', 'www.example.org', '/end'],
    ['https://a.example/', 'name@example.org', '/end'],
    ['', 'https://a.example', '/end'],
    ['', 'https://a.example', '/x|y'],
  ] as const) {
    const body =
      `<w:p><w:r><w:t>${before}</w:t></w:r>` +
      `<w:ins w:id="1" w:author="QA"><w:r><w:t>${selection}</w:t></w:r></w:ins>` +
      `<w:r><w:t>${after}</w:t></w:r></w:p>`;
    const input = after.includes('|')
      ? `<w:tbl><w:tblGrid><w:gridCol w:w="6400"/></w:tblGrid><w:tr><w:tc>${body}</w:tc></w:tr></w:tbl>`
      : body;
    const result = await exportMarkdown(docx(input), { displayMode: 'proposed' });
    const selections = indexPageReviewSelections(result.pages, result.reviewBindings);
    const selected = selections.get(pageReviewSelectionKey(1, result.reviewArtifacts[0]!.id))!;
    if (!after.includes('|')) expect(selected.source).toBe(selection);
    const html = renderToStaticMarkup(<MarkdownBlock>{selected.markdown}</MarkdownBlock>);
    expect(html).toContain(`<p>${selection}</p>`);
  }
});
