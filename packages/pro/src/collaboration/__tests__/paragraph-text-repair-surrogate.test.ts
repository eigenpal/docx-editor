/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Characters that arrive with no run take one from a neighbor. The two halves of a surrogate
// pair have different nearest neighbors, and split between two text elements, neither half is
// a character XML can hold: the document could not be saved.
//
// Any participant can write such characters, so the repair must stay fast for many of them.
import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement, type OoxmlNode } from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import { linearizeParagraph, materializeParagraph } from '../document/paragraph-linear.ts';
import { decodeItems, encodeItems } from '../document/paragraph-text.ts';
import { DEFAULT_DOCUMENT_LIMITS } from '../document/limits.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function paragraphOf(xml: string): OoxmlElement {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p>${xml}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  const body = parsed.part.root.children[0];
  const paragraph = body && body.kind !== 'textValue' ? body.children[0] : null;
  if (!paragraph || paragraph.kind === 'textValue') throw new Error('no paragraph');
  return paragraph as OoxmlElement;
}

function textValues(node: OoxmlNode, into: string[] = []): string[] {
  if (node.kind === 'textValue') into.push(node.value);
  else for (const child of node.children) textValues(child, into);
  return into;
}

/** The text values of a paragraph whose shared text gains a peer's emoji with no run. */
function repairedValues(split: (text: Y.Text) => void): string[] {
  const paragraph = paragraphOf(
    '<w:r><w:t>ab</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>cd</w:t></w:r>'
  );
  const linear = linearizeParagraph(paragraph);
  const text = new Y.Doc().getText('inline');
  let at = 0;
  for (const op of encodeItems(linear.items, paragraph.id, DEFAULT_DOCUMENT_LIMITS)) {
    if (typeof op.insert !== 'string') throw new Error('unexpected embed');
    text.insert(at, op.insert, { ...op.attributes });
    at += op.insert.length;
  }
  text.insert(2, ' \u{1F603}', {});
  split(text);
  const items = decodeItems(text.toDelta(), () => null, DEFAULT_DOCUMENT_LIMITS, paragraph.id);
  return textValues(materializeParagraph({ shell: linear.shell, items }));
}

const CASES: readonly (readonly [string, (text: Y.Text) => void])[] = [
  ['with one set of attributes', () => {}],
  // A format over the pair and its neighbor gives it attributes of its own.
  ['with attributes of its own', (text) => text.format(2, 3, { x: '1' })],
];

for (const [name, split] of CASES) {
  test(`a repaired surrogate pair stays in one text element, ${name}`, () => {
    const values = repairedValues(split);
    expect(values.join('')).toBe('ab \u{1F603}cd');
    for (const value of values) expect(value).not.toMatch(LONE_SURROGATE);
  });
}

test('each character without a run takes the closest one, the earlier at equal distance', () => {
  const linear = linearizeParagraph(
    paragraphOf(
      '<w:r><w:t>a</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>b</w:t></w:r><w:r><w:t>c</w:t></w:r>'
    )
  );
  const [a, b, c] = encodeItems(linear.items, 'p', DEFAULT_DOCUMENT_LIMITS);
  const none = (insert: string) => ({ insert });
  const read = (delta: Parameters<typeof decodeItems>[0]) =>
    textValues(
      materializeParagraph({
        shell: linear.shell,
        items: decodeItems(delta, () => null, DEFAULT_DOCUMENT_LIMITS, 'p'),
      })
    );
  expect(read([none('12'), a!, none('345'), b!, none('67'), c!, none('8')])).toEqual([
    '12a34',
    '5b6',
    '7c8',
  ]);
});

test('a paragraph with many characters without a run is read in linear time', () => {
  const { shell } = linearizeParagraph(paragraphOf('<w:r><w:t>a</w:t></w:r>'));
  // Each format ends a piece of the text, so every character needs its own repair.
  const delta = Array.from({ length: 100_000 }, (_, at) => ({
    insert: 'x',
    attributes: { x: String(at % 2) },
  }));
  const started = performance.now();
  const items = decodeItems(delta, () => null, DEFAULT_DOCUMENT_LIMITS, shell.id);
  expect(items).toHaveLength(100_000);
  expect(performance.now() - started).toBeLessThan(4_000);
});
