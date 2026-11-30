// Unlinking through the automation API takes the link's character style off its runs.
//
// A link marks its runs with the hyperlink character style (`w:rStyle`, ECMA-376
// §17.3.2.29). When the link (`w:hyperlink`, §17.16.22) goes, the text must stop looking like
// a link: the hyperlink and followed hyperlink styles go too. Direct formatting and other
// character styles stay.

import { describe, expect, test } from 'bun:test';
import { docx, open, roots, savedMainXml } from './support/protocol.ts';
import type { AutomationHandle, AutomationHost, AutomationSpan } from '../protocol.ts';

const STYLES =
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>' +
  '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="FollowedHyperlink"><w:name w:val="FollowedHyperlink"/>' +
  '<w:rPr><w:color w:val="954F72"/><w:u w:val="single"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/>' +
  '<w:rPr><w:b/></w:rPr></w:style>';

const link = (rPr: string, text: string) =>
  `<w:hyperlink w:anchor="target"><w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r></w:hyperlink>`;

function withLink(rPr: string, text = 'linked'): AutomationHost {
  return open(
    docx(
      `<w:p><w:r><w:t xml:space="preserve">see </w:t></w:r>${link(rPr, text)}` +
        `<w:r><w:t xml:space="preserve"> now</w:t></w:r></w:p>` +
        `<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>place</w:t></w:r>` +
        `<w:bookmarkEnd w:id="1"/></w:p>`,
      STYLES
    )
  );
}

function spanOf(host: AutomationHost, body: AutomationHandle, needle: string): AutomationSpan {
  const found = host.execute({ operations: [{ op: 'search', scope: { body }, text: needle }] });
  const result = found.results[0];
  if (result?.status !== 'ok' || result.value.kind !== 'spans' || !result.value.spans[0])
    throw new Error(`no match for ${needle}`);
  return result.value.spans[0];
}

function unlink(host: AutomationHost, needle: string): void {
  const { body } = roots(host);
  const response = host.execute({
    operations: [{ op: 'setHyperlink', span: spanOf(host, body, needle), target: '' }],
  });
  expect(response.ok).toBe(true);
}

/** The saved run that holds `text`. */
function runOf(xml: string, text: string): string {
  const match = new RegExp(`<w:r>(?:(?!</w:r>).)*<w:t[^>]*>${text}</w:t></w:r>`, 's').exec(xml);
  return match?.[0] ?? '';
}

describe('an empty hyperlink target', () => {
  test('takes the hyperlink style off the unlinked runs', () => {
    const host = withLink('<w:rStyle w:val="Hyperlink"/>');
    unlink(host, 'linked');
    const xml = savedMainXml(host);
    expect(xml).not.toContain('<w:hyperlink');
    expect(runOf(xml, 'linked')).not.toContain('rStyle');
    expect(runOf(xml, 'linked')).not.toContain('<w:rPr');
  });

  test('takes the followed hyperlink style off too', () => {
    const host = withLink('<w:rStyle w:val="FollowedHyperlink"/>');
    unlink(host, 'linked');
    expect(runOf(savedMainXml(host), 'linked')).not.toContain('rStyle');
  });

  test('keeps direct formatting', () => {
    const host = withLink('<w:rStyle w:val="Hyperlink"/><w:b/>');
    unlink(host, 'linked');
    const run = runOf(savedMainXml(host), 'linked');
    expect(run).not.toContain('rStyle');
    expect(run).toContain('<w:b/>');
  });

  test('keeps another character style', () => {
    const host = withLink('<w:rStyle w:val="Strong"/>');
    unlink(host, 'linked');
    expect(runOf(savedMainXml(host), 'linked')).toContain('<w:rStyle w:val="Strong"/>');
  });

  test('a part of a link loses the style only where it is unlinked', () => {
    const host = withLink('<w:rStyle w:val="Hyperlink"/>', 'one two');
    unlink(host, 'two');
    const xml = savedMainXml(host);
    expect(xml).toMatch(/<w:hyperlink[^>]*>.*Hyperlink.*one .*<\/w:hyperlink>/s);
    expect(runOf(xml, 'two')).not.toContain('rStyle');
  });
});
