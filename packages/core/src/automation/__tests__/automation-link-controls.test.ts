// A new link over an inline content control (`w:sdt`, CT_SdtRun, ECMA-376 Part 1, 17.5.2.31).
// The control stays one element with one `w:id` (17.5.2.18): the link wraps the whole control,
// goes inside a rich text control, or is refused before its relationship is written.

import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import type { AutomationBatchResponse, AutomationHost } from '../protocol.ts';
import { docx, open, roots, savedMainXml, spansAt } from './support/protocol.ts';

const URL = 'https://example.com/terms';

const withControl = (properties: string) =>
  docx(
    '<w:p><w:r><w:t xml:space="preserve">Buyer: </w:t></w:r>' +
      `<w:sdt><w:sdtPr><w:id w:val="5"/>${properties}</w:sdtPr>` +
      '<w:sdtContent><w:r><w:t>Example Company</w:t></w:r></w:sdtContent></w:sdt>' +
      '<w:r><w:t xml:space="preserve"> signs</w:t></w:r></w:p>'
  );

function link(host: AutomationHost, find: string) {
  const { body } = roots(host);
  const found = host.execute({ operations: [{ op: 'search', scope: { body }, text: find }] });
  const [span] = spansAt(found, 0);
  return host.execute({ operations: [{ op: 'setHyperlink', span: span!, target: URL }] });
}

function savedRelationships(host: AutomationHost): string {
  const saved = host.save();
  if (!saved.ok) throw new Error(`save refused: ${saved.error.code}`);
  return Object.entries(unzipSync(saved.bytes))
    .filter(([name]) => name.endsWith('.rels'))
    .map(([, bytes]) => strFromU8(bytes))
    .join('');
}

function refusal(response: AutomationBatchResponse) {
  for (const result of response.results) if (result.status === 'error') return result.error;
  throw new Error('the batch reported no failure');
}

const controls = (xml: string) => xml.match(/<w:sdt>/g)?.length ?? 0;

describe('a link and an inline content control', () => {
  for (const [kind, properties] of [
    ['plain text', '<w:text/>'],
    ['date', '<w:date/>'],
    ['prompt', '<w:showingPlcHdr/>'],
  ] as const) {
    test(`part of a ${kind} control refuses and writes nothing`, () => {
      const host = open(withControl(properties));
      const before = savedMainXml(host);
      const response = link(host, 'Company');
      expect(response.ok).toBe(false);
      expect(refusal(response)).toMatchObject({
        code: 'unsupported-capability',
        detail: 'indivisible-content',
      });
      expect(savedMainXml(host)).toBe(before);
      expect(savedRelationships(host)).not.toContain(URL);
    });
  }

  test('text across the edge of a rich text control refuses', () => {
    const host = open(withControl('<w:richText/>'));
    expect(refusal(link(host, 'Company signs')).detail).toBe('indivisible-content');
    expect(savedRelationships(host)).not.toContain(URL);
  });

  test('part of a rich text control is linked inside the control', () => {
    const host = open(withControl('<w:richText/>'));
    expect(link(host, 'Company').ok).toBe(true);
    const xml = savedMainXml(host);
    expect(controls(xml)).toBe(1);
    expect(xml).toMatch(
      /<w:sdtContent>.*<w:hyperlink [^>]*>.*Company.*<\/w:hyperlink><\/w:sdtContent>/
    );
    expect(savedRelationships(host)).toContain(URL);
  });

  test('a whole plain text control is linked as one unit', () => {
    const host = open(withControl('<w:text/>'));
    expect(link(host, 'Example Company').ok).toBe(true);
    const xml = savedMainXml(host);
    expect(controls(xml)).toBe(1);
    expect(xml).toMatch(/<w:hyperlink [^>]*><w:sdt>.*<\/w:sdt><\/w:hyperlink>/);
  });

  test('a content lock keeps its own answer', () => {
    const host = open(withControl('<w:lock w:val="contentLocked"/><w:text/>'));
    const response = link(host, 'Company');
    expect(response.ok).toBe(false);
    expect(refusal(response).detail).not.toBe('indivisible-content');
  });
});
