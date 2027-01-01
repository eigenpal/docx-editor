// An insertion with `shown` stays visible when the run it joins is hidden text (`w:vanish`,
// `CT_OnOff`, ECMA-376 Part 1 §17.3.2.41). Without `shown` the store keeps its boundary rule.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart } from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string, properties = '') =>
  `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t>${text}</w:t></w:r>`;
const REVISION = { author: 'Ada', date: '2026-12-01T10:00:00Z' };

function insert(content: string, offset: number, extra: object) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p>${content}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const body = read.part.root.children[0]!;
  const paragraphId = (body.kind === 'textValue' ? body : body.children[0]!).id;
  const op = { op: 'insertText', text: 'X', paragraphId, offset, ...extra } as TreeDocOp;
  const refusal = validateTreeOp(read.part, op);
  if (refusal) return refusal;
  const applied = applyTreeOp(read.part, op);
  if (!applied.ok) throw new Error(applied.reason);
  return serializeOoxmlPart(applied.part)
    .replace(/^.*?<w:p>|<\/w:p>.*$/gs, '')
    .replace(/ xml:space="preserve"/g, '');
}

describe('shown', () => {
  const hidden = '<w:b/><w:vanish/>';
  test('keeps the other formatting of the hidden run', () => {
    const content = run('a') + run('dd', hidden);
    expect(insert(content, 3, {})).toBe(run('a') + run('ddX', hidden));
    expect(insert(content, 3, { shown: [] })).toBe(
      run('a') + run('dd', hidden) + run('X', '<w:b/>')
    );
    expect(insert(content, 2, { shown: [] })).toBe(
      run('a') + run('d', hidden) + run('X', '<w:b/>') + run('d', hidden)
    );
  });

  test.each([
    ['insertTab', '<w:tab/>'],
    ['insertHardBreak', '<w:br/>'],
    ['insertPageBreak', '<w:br w:type="page"/>'],
  ])('%s', (op, element) => {
    expect(insert(run('d', '<w:vanish/>'), 1, { op, text: undefined, shown: [] })).toBe(
      `${run('d', '<w:vanish/>')}<w:r>${element}</w:r>`
    );
  });

  test('a tracked insertion', () => {
    const shown = insert(run('d', '<w:vanish/>'), 1, { shown: [], revision: REVISION });
    expect(shown).toStartWith(run('d', '<w:vanish/>') + '<w:ins ');
    expect(shown).toEndWith(`${run('X')}</w:ins>`);
  });

  test('turns the property off when a named character style sets it (§17.7.3)', () => {
    const quiet = '<w:rStyle w:val="Quiet"/>';
    const off = `${quiet}<w:vanish w:val="0"/>`;
    expect(insert(run('d', quiet), 1, { shown: ['quiet'] })).toBe(run('d', quiet) + run('X', off));
    expect(insert(run('d', quiet), 1, { shown: ['other'] })).toBe(run('dX', quiet));
    expect(insert(run('d', off), 1, { shown: ['quiet'] })).toBe(run('dX', off));
  });

  test('changes nothing beside visible text', () => {
    expect(insert(run('ab', '<w:b/>'), 1, { shown: [] })).toBe(run('aXb', '<w:b/>'));
  });

  test('refuses a value that is not a list', () => {
    expect(insert(run('d'), 1, { shown: true })).toBe('invalidArgs');
  });
});
