// Paragraph breaks in a write over an inline content control (`w:sdt`, CT_SdtRun, ECMA-376
// Part 1, 17.5.2.31). The write's own ops decide where its text lands. A tracked replacement of
// a whole prompt strikes the control and writes after it, so its breaks split nothing. Text
// written into a control that keeps its content is inside that control, so a break there would
// leave two controls with one `w:id` (Part 1, 17.5.2.18), and the write refuses.

import { describe, expect, test } from 'bun:test';
import type { AutomationBatchResponse, AutomationHost } from '../protocol.ts';
import {
  docx,
  open,
  paragraphTexts,
  reopen,
  roots,
  savedMainXml,
  spansAt,
} from './support/protocol.ts';

const TRACK = { op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author: 'Agent' } as const;

const PROMPT_PROPERTIES = '<w:sdtPr><w:id w:val="5"/><w:showingPlcHdr/><w:text/></w:sdtPr>';
const withControl = (properties: string) =>
  '<w:p><w:r><w:t xml:space="preserve">System: </w:t></w:r>' +
  `<w:sdt>${properties}<w:sdtContent><w:r><w:t>Enter a system</w:t></w:r></w:sdtContent></w:sdt></w:p>` +
  '<w:p><w:r><w:t>Signed</w:t></w:r></w:p>';
const PROMPT = withControl(PROMPT_PROPERTIES);
const CONTENT = withControl('<w:sdtPr><w:id w:val="5"/></w:sdtPr>');

/** Replaces `find`, inside the control, with `text`. */
function replace(host: AutomationHost, find: string, text: string, tracked: boolean) {
  const { body } = roots(host);
  const found = host.execute({ operations: [{ op: 'search', scope: { body }, text: find }] });
  const [span] = spansAt(found, 0);
  return host.execute({
    operations: [...(tracked ? [TRACK] : []), { op: 'replaceSpan', span: span!, text }],
  });
}

function refusalDetail(response: AutomationBatchResponse): string | undefined {
  for (const result of response.results) if (result.status === 'error') return result.error.detail;
  return undefined;
}

/** The saved document with every change accepted or rejected, as paragraph texts and XML. */
function decided(host: AutomationHost, decision: 'acceptAllRevisions' | 'rejectAllRevisions') {
  const reopened = reopen(host);
  const { body } = reopened;
  const operation =
    decision === 'acceptAllRevisions'
      ? ({ op: 'acceptAllRevisions', body } as const)
      : ({ op: 'rejectAllRevisions', body } as const);
  const response = reopened.host.execute({ operations: [operation] });
  expect(response.ok).toBe(true);
  return {
    texts: paragraphTexts(reopened.host, reopened.body),
    xml: savedMainXml(reopened.host),
  };
}

/** A control inside a tracked deletion. */
const STRUCK_CONTROL = /<w:del [^>]*>(?:(?!<\/w:del>).)*<w:sdt>/;

const proposedMarks = (xml: string) => xml.match(/<w:rPr><w:ins\b[^>]*\/><\/w:rPr>/g)?.length ?? 0;

describe('a tracked replacement of a whole prompt', () => {
  test('strikes the control and writes its paragraphs after it', () => {
    const host = open(docx(PROMPT));
    expect(replace(host, 'Enter a system', 'Salesforce\nSAP', true).ok).toBe(true);
    const xml = savedMainXml(host);
    expect(xml).toMatch(STRUCK_CONTROL);
    expect(xml.match(/<w:sdt>/g)).toHaveLength(1);
    expect(proposedMarks(xml)).toBe(1);

    const accepted = decided(host, 'acceptAllRevisions');
    expect(accepted.texts).toEqual(['System: Salesforce', 'SAP', 'Signed']);
    expect(accepted.xml).not.toContain('<w:sdt>');

    const rejected = decided(host, 'rejectAllRevisions');
    expect(rejected.texts).toEqual(['System: Enter a system', 'Signed']);
    expect(rejected.xml).toContain(PROMPT_PROPERTIES);
    expect(proposedMarks(rejected.xml)).toBe(0);
  });

  test('writes the same paragraphs with a leading or a trailing break', () => {
    for (const [text, expected] of [
      ['\nSAP', ['System: ', 'SAP', 'Signed']],
      ['Salesforce\n', ['System: Salesforce', '', 'Signed']],
    ] as const) {
      const host = open(docx(PROMPT));
      expect(replace(host, 'Enter a system', text, true).ok).toBe(true);
      expect(decided(host, 'acceptAllRevisions').texts).toEqual([...expected]);
      expect(decided(host, 'rejectAllRevisions').texts).toEqual([
        'System: Enter a system',
        'Signed',
      ]);
    }
  });
});

test('a tracked replacement that holds a whole control and more strikes it and writes after it', () => {
  const host = open(
    docx(
      '<w:p><w:r><w:t xml:space="preserve">System: </w:t></w:r><w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr>' +
        '<w:sdtContent><w:r><w:t>Salesforce</w:t></w:r></w:sdtContent></w:sdt>' +
        '<w:r><w:t xml:space="preserve"> today</w:t></w:r></w:p>'
    )
  );
  expect(replace(host, 'System: Salesforce today', 'SAP\nGong', true).ok).toBe(true);
  expect(savedMainXml(host)).toMatch(STRUCK_CONTROL);
  expect(decided(host, 'acceptAllRevisions').texts).toEqual(['SAP', 'Gong']);
  expect(decided(host, 'rejectAllRevisions').texts).toEqual(['System: Salesforce today']);
});

describe('a break in text written into a control that keeps its content', () => {
  for (const tracked of [true, false]) {
    for (const [name, find] of [
      ['all of its content', 'Enter a system'],
      ['part of its content', 'a system'],
    ] as const) {
      test(`refuses for ${name} (tracked: ${String(tracked)})`, () => {
        const host = open(docx(CONTENT));
        const before = savedMainXml(host);
        const response = replace(host, find, 'A\nB', tracked);
        expect(response.ok).toBe(false);
        expect(refusalDetail(response)).toBe('indivisible-content');
        expect(savedMainXml(host)).toBe(before);
      });
    }
  }
});

describe('a break at the edge of a control, with text that lands in the control', () => {
  for (const [name, body, find, text, tracked] of [
    ['a trailing break over a whole prompt', PROMPT, 'Enter a system', 'X\n', false],
    ['a leading break over a whole prompt', PROMPT, 'Enter a system', '\nX', false],
    ['a leading break over the start of its content', CONTENT, 'Enter', '\nX', false],
    ['a leading break over all of its content', CONTENT, 'Enter a system', '\nX', true],
    ['a trailing break over all of its content', CONTENT, 'Enter a system', 'X\n', false],
    ['a trailing break over all of its content', CONTENT, 'Enter a system', 'X\n', true],
    ['a trailing break over the end of its content', CONTENT, 'a system', 'X\n', true],
  ] as const)
    test(`refuses for ${name} (tracked: ${String(tracked)})`, () => {
      const host = open(docx(body));
      const before = savedMainXml(host);
      const response = replace(host, find, text, tracked);
      expect(refusalDetail(response)).toBe('indivisible-content');
      expect(savedMainXml(host)).toBe(before);
    });
});
