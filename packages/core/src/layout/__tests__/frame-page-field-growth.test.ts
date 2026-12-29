// The room a self-sized text frame keeps for longer page numbers, and the field count it is
// computed from. The count reads field instructions only to classify them.

import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { countFrameFields } from '../frame-page-field-growth.ts';

const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>';
const separate = '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const instruction = (value: string) =>
  `<w:r><w:instrText xml:space="preserve">${value}</w:instrText></w:r>`;
const result = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const field = (value: string, cached = '1') =>
  begin + instruction(value) + separate + result(cached) + end;

function count(content: string) {
  const parsed = readOoxmlPart(
    `<w:hdr xmlns:w="${WML_NAMESPACE_URI}"><w:p>${content}</w:p></w:hdr>`,
    { name: '/word/header1.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  const [paragraph] = parsed.part.root.children;
  return countFrameFields(paragraph!);
}

test('each page field counts once, and every other field counts apart', () => {
  expect(count(result('Draft'))).toEqual({ page: 0, other: 0 });
  expect(count(field(' PAGE '))).toEqual({ page: 1, other: 0 });
  expect(count(field(' PAGE ') + result(' - ') + field(' PAGE '))).toEqual({ page: 2, other: 0 });
  expect(count(field(' PAGE ') + field(' NUMPAGES ') + field(' SECTIONPAGES '))).toEqual({
    page: 3,
    other: 0,
    totals: 2,
  });
  expect(count(field(' AUTHOR ', 'Editor') + field(' PAGE '))).toEqual({ page: 1, other: 1 });
  expect(count('<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>')).toEqual({
    page: 1,
    other: 0,
  });
  expect(count('<w:fldSimple w:instr=" DATE "><w:r><w:t>1</w:t></w:r></w:fldSimple>')).toEqual({
    page: 0,
    other: 1,
  });
});

test('an instruction split over runs, a tracked insertion and a missing separator still count', () => {
  expect(
    count(begin + instruction(' PA') + instruction('GE ') + separate + result('1') + end)
  ).toEqual({ page: 1, other: 0 });
  const inserted = `<w:ins w:id="1" w:author="Reviewer" w:date="2026-01-01T00:00:00Z">${field(' PAGE ')}</w:ins>`;
  expect(count(inserted)).toEqual({ page: 1, other: 0 });
  // A field without a separator is classified at its end.
  expect(count(begin + instruction(' PAGE ') + end)).toEqual({ page: 1, other: 0 });
});

test('a nested field and a field without an end never count as a page field of their own line', () => {
  // The outer field is not a page field; the PAGE inside its instruction is counted apart.
  const nested =
    begin +
    instruction(' IF ') +
    field(' PAGE ') +
    instruction(' = 1 "a" "b" ') +
    separate +
    result('a') +
    end;
  const counted = count(nested);
  expect(counted.page).toBe(1);
  expect(counted.other).toBe(1);
  // A field that never ends shows no result that could grow.
  expect(count(begin + instruction(' PAGE '))).toEqual({ page: 0, other: 1 });
});

test('a paragraph past the walk bound keeps the full room', () => {
  const many = '<w:r><w:t>x</w:t></w:r>'.repeat(3000);
  const counted = count(many + field(' PAGE '));
  expect(counted.page).toBeGreaterThanOrEqual(1);
  expect(counted.other).toBeGreaterThanOrEqual(1);
});
