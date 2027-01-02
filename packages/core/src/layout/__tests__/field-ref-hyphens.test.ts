// REF text with hyphen elements (issue #1071).
//
// A REF result is read as one string: a non-breaking hyphen is U+2011 and an optional hyphen
// shows nothing. The cached result and the bookmarked text use the same rule, so a cache can
// match its source, and deleted content joins neither.

import { expect, test } from 'bun:test';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
} from '../../store/package/ooxml-tree.ts';
import { bookmarkRangeText, fldSimpleCachedText } from '../../store/package/field-ref-text.ts';
import { createScanBudget, MAX_FIELD_INSTRUCTION_CHARS } from '../field-instruction.ts';

function paragraph(xml: string): OoxmlElement {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${xml}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const body = read.part.root.children[0] as OoxmlElement;
  return body.children[0] as OoxmlElement;
}

test('a simple REF cache and its bookmark read hyphens the same way', () => {
  const p = paragraph(
    '<w:p><w:bookmarkStart w:id="1" w:name="bm"/><w:r><w:t>co</w:t><w:noBreakHyphen/>' +
      '<w:t>op rate</w:t><w:softHyphen/><w:t>s</w:t></w:r><w:bookmarkEnd w:id="1"/>' +
      '<w:fldSimple w:instr=" REF bm "><w:r><w:t>co</w:t><w:noBreakHyphen/><w:t>op rate</w:t>' +
      '<w:softHyphen/><w:t>s</w:t></w:r></w:fldSimple></w:p>'
  );
  const simple = p.children.find(
    (child) => child.kind !== 'textValue' && child.localName === 'fldSimple'
  ) as OoxmlElement;
  expect(bookmarkRangeText(p, 'bm')).toBe('co‑op rates');
  expect(fldSimpleCachedText(simple, createScanBudget())).toBe('co‑op rates');
});

test('deleted hyphens do not join bookmarked text', () => {
  const p = paragraph(
    '<w:p><w:bookmarkStart w:id="1" w:name="bm"/><w:del w:id="2" w:author="A"><w:r>' +
      '<w:delText>co</w:delText><w:noBreakHyphen/><w:delText>op</w:delText></w:r></w:del>' +
      '<w:r><w:t>new</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>'
  );
  expect(bookmarkRangeText(p, 'bm')).toBe('new');
});

test('bookmark markers inside a deletion still bound the text', () => {
  const endInside = paragraph(
    '<w:p><w:bookmarkStart w:id="1" w:name="bm"/><w:r><w:t>keep</w:t></w:r><w:del w:id="2" ' +
      'w:author="A"><w:r><w:delText>x</w:delText></w:r><w:bookmarkEnd w:id="1"/></w:del><w:r>' +
      '<w:t> tail</w:t></w:r></w:p>'
  );
  expect(bookmarkRangeText(endInside, 'bm')).toBe('keep');
  const startInside = paragraph(
    '<w:p><w:del w:id="2" w:author="A"><w:bookmarkStart w:id="1" w:name="bm"/><w:r>' +
      '<w:delText>x</w:delText></w:r></w:del><w:r><w:t>live</w:t></w:r><w:bookmarkEnd w:id="1"/>' +
      '<w:r><w:t> tail</w:t></w:r></w:p>'
  );
  expect(bookmarkRangeText(startInside, 'bm')).toBe('live');
});

test('a cross-reference reads individual form placeholder spaces without changing other bookmark text', () => {
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const space = run('\u2002');
  const pair = run('\u2002\u2002');
  const source = paragraph(
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:bookmarkStart w:id="1" w:name="bm"/>' +
      '<w:r><w:instrText> FORMTEXT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      space +
      space +
      pair +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
      space +
      '<w:bookmarkEnd w:id="1"/></w:p>'
  );
  expect(bookmarkRangeText(source, 'bm')).toBe('  \u2002\u2002\u2002');
});

test('a bookmark can start inside a split form instruction or its result', () => {
  const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>';
  const separate = '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const code = (s: string) => `<w:r><w:instrText>${s}</w:instrText></w:r>`;
  const start = '<w:bookmarkStart w:id="1" w:name="bm"/>';
  const stop = '<w:bookmarkEnd w:id="1"/>';
  const space = '<w:r><w:t>\u2002</w:t></w:r>';
  const value = (body: string) => bookmarkRangeText(paragraph(`<w:p>${body}</w:p>`), 'bm');
  expect(value(begin + code('FORM') + start + code('TEXT') + separate + space + stop + end)).toBe(
    ' '
  );
  const input = begin + code('FORMTEXT') + separate;
  const overlong = code(' '.repeat(MAX_FIELD_INSTRUCTION_CHARS)) + code('FORMTEXT');
  expect(value(start + begin + overlong + separate + space + end + stop)).toBe('\u2002');
  expect(value(input + start + space + stop + end)).toBe(' ');
  expect(value(start + input + '<w:r><w:t>abc</w:t></w:r>' + space + end + stop)).toBe('abc\u2002');
  expect(value(start + input + space + stop)).toBe('\u2002');
  expect(
    value(start + begin + code('REF ') + code('FORMTEXT') + separate + space + end + stop)
  ).toBe('\u2002');
  expect(
    value(start + input + begin + code('DATE') + separate + space + end + space + end + stop)
  ).toBe('\u2002\u2002');
});
