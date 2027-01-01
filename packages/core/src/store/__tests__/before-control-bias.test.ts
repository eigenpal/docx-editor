// An insertion with `bias: { before: controlId }` goes directly before that content control
// (`w:sdt`, `CT_SdtRun`, ECMA-376 Part 1 §17.5.2.31), for every kind of control. The store refuses
// the op when the control is not there, so an edit never goes to a place that the op did not name.
// `{ after: controlId }` is the same for a control that ends at the offset.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const control = (content: string, properties = '<w:richText/>') =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const REVISION = { author: 'Ada', date: '2026-12-01T10:00:00Z' };
const INSERTED = 'w:id="1" w:author="Ada" w:date="2026-12-01T10:00:00Z"';

function load(content: string) {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p>${content}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const nodes: OoxmlNode[] = [];
  const walk = (node: OoxmlNode): void => {
    nodes.push(node);
    if (node.kind !== 'textValue') node.children.forEach(walk);
  };
  walk(result.part.root);
  const ids = (kind: OoxmlNode['kind']) =>
    nodes.filter((node) => node.kind === kind).map((node) => node.id);
  return {
    part: result.part,
    paragraphId: ids('paragraph')[0]!,
    controls: ids('contentControl'),
    runs: ids('run'),
  };
}

type Loaded = ReturnType<typeof load>;
type Inserted = Extract<
  TreeDocOp,
  { op: 'insertText' | 'insertTab' | 'insertHardBreak' | 'insertPageBreak' }
>;

const op = ({ paragraphId }: Loaded, offset: number, extra: object) =>
  ({ op: 'insertText', text: 'X', paragraphId, offset, ...extra }) as Inserted;

const shape = (part: OoxmlPart) =>
  serializeOoxmlPart(part)
    .replace(/^.*?<w:p>|<\/w:p>.*$/gs, '')
    .replace(/<w:sdtPr>.*?<\/w:sdtPr>/gs, '')
    .replace(/<w:sdt>/g, '[')
    .replace(/<\/w:sdt>/g, ']')
    .replace(/<w:hyperlink [^>]*>/g, '(')
    .replace(/<\/w:hyperlink>/g, ')')
    .replace(/<w:ins [^>]*>/g, '{')
    .replace(/<\/w:ins>/g, '}')
    .replace(/<w:tab\/>/g, '→')
    .replace(/<w:br\/>/g, '/')
    .replace(/<\/?w:(r|t|sdtContent)( [^>]*)?>/g, '');

function insert(loaded: Loaded, offset: number, extra: object): string {
  const applied = applyTreeOp(loaded.part, op(loaded, offset, extra));
  if (!applied.ok) throw new Error(applied.reason);
  return shape(applied.part);
}

describe('bias: { before: controlId }', () => {
  test.each([
    '<w:richText/>',
    '<w:text/>',
    '<w:dropDownList/>',
    '<w:lock w:val="sdtContentLocked"/>',
    '<w:showingPlcHdr/><w:text/>',
  ])('%s keeps its content', (properties) => {
    const loaded = load(run('ab') + control(run('cd'), properties));
    const bias = { before: loaded.controls[0]! };
    expect(insert(loaded, 2, { bias })).toBe('abX[cd]');
    expect(insert(loaded, 2, { bias, op: 'insertTab', text: undefined })).toBe('ab→[cd]');
    expect(insert(loaded, 2, { bias, op: 'insertHardBreak', text: undefined })).toBe('ab/[cd]');
  });

  test('an outer and an inner control that start at one offset', () => {
    const loaded = load(run('a') + control(control(run('bc'))));
    expect(insert(loaded, 1, { bias: { before: loaded.controls[0]! } })).toBe('aX[[bc]]');
    expect(insert(loaded, 1, { bias: { before: loaded.controls[1]! } })).toBe('a[X[bc]]');
  });

  test('the second of two adjacent controls', () => {
    const loaded = load(control(run('ab')) + control(run('cd')));
    expect(insert(loaded, 2, { bias: { before: loaded.controls[1]! } })).toBe('[ab]X[cd]');
  });

  test('a link that starts with the control does not take the text', () => {
    const link = `<w:hyperlink w:anchor="x">${control(run('cd'))}</w:hyperlink>`;
    const loaded = load(run('ab') + link);
    expect(insert(loaded, 2, { bias: { before: loaded.controls[0]! } })).toBe('abX([cd])');
  });

  test('a tracked insertion extends the insertion of the same author and moment', () => {
    for (const [date, expected] of [
      [REVISION.date, 'a{bX}[cd]'],
      ['2026-12-05T10:00:00Z', 'a{b}{X}[cd]'],
    ] as const) {
      const loaded = load(`${run('a')}<w:ins ${INSERTED}>${run('b')}</w:ins>${control(run('cd'))}`);
      const bias = { before: loaded.controls[0]! };
      expect(insert(loaded, 2, { bias, revision: { ...REVISION, date } })).toBe(expected);
    }
  });

  test('refuses a place that the control does not name', () => {
    const loaded = load(run('ab') + control(run('cd')) + run('ef'));
    const [controlId] = loaded.controls as [string];
    const refusal = (offset: number, extra: object) =>
      validateTreeOp(loaded.part, op(loaded, offset, extra));
    expect(refusal(2, { bias: { before: controlId } })).toBeNull();
    for (const offset of [0, 1, 3, 4])
      expect(refusal(offset, { bias: { before: controlId } })).toBe('offset-out-of-range');
    expect(refusal(2, { bias: { before: 'gone' } })).toBe('unknown-content-control');
    expect(refusal(2, { bias: { before: loaded.runs[0]! } })).toBe('not-a-content-control');
    expect(refusal(2, { bias: { before: controlId }, inside: controlId })).toBe('invalidArgs');
    for (const bias of ['before', {}, { before: '' }, { before: 1 }, null, 1])
      expect(refusal(2, { bias })).toBe('invalidArgs');
    expect(refusal(2, { op: 'insertTab', text: undefined, bias: 'preceding' })).toBe('invalidArgs');
  });

  test('the lock of an outer control still refuses the text', () => {
    const outer = control(run('a') + control(run('bc')), '<w:lock w:val="contentLocked"/>');
    const loaded = load(outer);
    const bias = { before: loaded.controls[1]! };
    expect(validateTreeOp(loaded.part, op(loaded, 1, { bias }))).toBe('locked');
  });
});

describe('bias: { after: controlId }', () => {
  test.each([
    '<w:richText/>',
    '<w:text/>',
    '<w:dropDownList/>',
    '<w:lock w:val="sdtContentLocked"/>',
    '<w:showingPlcHdr/><w:text/>',
  ])('%s keeps its content', (properties) => {
    const loaded = load(control(run('ab'), properties) + run('cd'));
    const bias = { after: loaded.controls[0]! };
    expect(insert(loaded, 2, { bias })).toBe('[ab]Xcd');
    expect(insert(loaded, 2, { bias, op: 'insertTab', text: undefined })).toBe('[ab]→cd');
    expect(insert(loaded, 2, { bias, op: 'insertHardBreak', text: undefined })).toBe('[ab]/cd');
    expect(insert(loaded, 2, { bias, revision: REVISION })).toBe('[ab]{X}cd');
  });

  test('an outer and an inner control that end at one offset', () => {
    const loaded = load(control(control(run('ab'))) + run('c'));
    expect(insert(loaded, 2, { bias: { after: loaded.controls[0]! } })).toBe('[[ab]]Xc');
    expect(insert(loaded, 2, { bias: { after: loaded.controls[1]! } })).toBe('[[ab]X]c');
  });

  test('the first of two adjacent controls', () => {
    const loaded = load(control(run('ab')) + control(run('cd')));
    expect(insert(loaded, 2, { bias: { after: loaded.controls[0]! } })).toBe('[ab]X[cd]');
  });

  test('a link that ends with the control does not take the text', () => {
    const link = `<w:hyperlink w:anchor="x">${control(run('ab'))}</w:hyperlink>`;
    const loaded = load(link + run('cd'));
    expect(insert(loaded, 2, { bias: { after: loaded.controls[0]! } })).toBe('([ab])Xcd');
  });

  test('refuses a place that the control does not name', () => {
    const loaded = load(run('ab') + control(run('cd')) + run('ef'));
    const [controlId] = loaded.controls as [string];
    const refusal = (offset: number, extra: object) =>
      validateTreeOp(loaded.part, op(loaded, offset, extra));
    expect(refusal(4, { bias: { after: controlId } })).toBeNull();
    for (const offset of [0, 2, 3, 5])
      expect(refusal(offset, { bias: { after: controlId } })).toBe('offset-out-of-range');
    expect(refusal(4, { bias: { after: 'gone' } })).toBe('unknown-content-control');
    expect(refusal(4, { bias: { after: loaded.runs[0]! } })).toBe('not-a-content-control');
    expect(refusal(4, { bias: { after: controlId }, inside: controlId })).toBe('invalidArgs');
    for (const bias of ['after', { after: '' }, { after: 1 }])
      expect(refusal(4, { bias })).toBe('invalidArgs');
  });

  test('the lock of an outer control still refuses the text', () => {
    const outer = control(control(run('ab')) + run('c'), '<w:lock w:val="contentLocked"/>');
    const loaded = load(outer);
    const bias = { after: loaded.controls[1]! };
    expect(validateTreeOp(loaded.part, op(loaded, 2, { bias }))).toBe('locked');
  });
});
