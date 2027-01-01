import { expect, test } from 'bun:test';
import { exportMarkdown } from '../src/index.ts';
import { docx } from './fixture.ts';

const paragraph = (annotation: string) =>
  '<w:p><w:r><w:t>ab</w:t><w:ruby><w:rubyPr><w:rubyAlign w:val="center"/>' +
  '<w:hps w:val="12"/><w:hpsRaise w:val="24"/><w:hpsBaseText w:val="24"/>' +
  '<w:lid w:val="en-US"/></w:rubyPr><w:rt>' +
  annotation +
  '</w:rt>' +
  '<w:rubyBase><w:r><w:t>wil</w:t></w:r><w:r><w:t>low</w:t></w:r></w:rubyBase>' +
  '</w:ruby><w:t>cd</w:t></w:r></w:p>';

test('put an escaped phonetic guide after its base without repeating the base', async () => {
  const text = '<w:r><w:t>WIL-[oh](x)</w:t></w:r>';
  const { markdown } = await exportMarkdown(docx(paragraph(text)));
  expect(markdown.trim()).toBe('abwillow \\(WIL\\-\\[oh\\]\\(x\\)\\)cd');
});
test('leave out hidden guides and their punctuation', async () => {
  const hidden = '<w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r>';
  const { markdown } = await exportMarkdown(docx(paragraph(hidden)));
  expect(markdown.trim()).toBe('abwillowcd');
});
