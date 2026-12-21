// The projection token of a paragraph depends on document properties only through a field.
// Finding that dependency projects the paragraph's fields, so a paragraph that holds no field
// must not be projected, and one that holds a field must keep its dependency.

import { expect, test } from 'bun:test';
import {
  readOoxmlPart,
  type DocumentProperties,
  type HeadlessDocumentView,
  type OoxmlNode,
} from '@docx-editor.dev/core/store';
import {
  createStoryProjectionDependencies,
  projectionDescriptorTestRecorder,
} from '../text-projection-epoch.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PART = '/word/document.xml';

const complexField = (instruction: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  `<w:r><w:instrText> ${instruction} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

function paragraphsOf(body: string): OoxmlNode[] {
  const parsed = readOoxmlPart(`<w:body xmlns:w="${W}">${body}</w:body>`, {
    name: PART,
    contentType: 'application/xml',
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part.root.children.filter((child) => child.kind === 'paragraph');
}

function dependencies(properties: () => DocumentProperties) {
  let revision = 1;
  const pkg = { relationships: new Map(), externalTargets: [] };
  const view = {
    packageRevision: () => revision,
    currentPackage: () => pkg,
    documentProperties: properties,
  } as unknown as HeadlessDocumentView;
  return {
    token: createStoryProjectionDependencies(view, () => () => null).tokenForParagraphForPart,
    /** A property change publishes a new package revision. */
    bump: () => {
      revision += 1;
    },
  };
}

test('paragraphs without a field are not projected to find property fields', () => {
  const plain = paragraphsOf(
    Array.from(
      { length: 50 },
      (_, index) =>
        `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Paragraph ${index}</w:t></w:r>` +
        '<w:r><w:tab/><w:t xml:space="preserve"> TITLE </w:t></w:r></w:p>'
    ).join('')
  );
  const { token } = dependencies(() => ({ title: 'A title' }));
  const recorder = projectionDescriptorTestRecorder();
  recorder.reset();
  for (const paragraph of plain) expect(token(PART, paragraph)).toBe('');
  expect(recorder.fieldProjections).toBe(0);
});

test('a property field keeps its dependency, in each field form', () => {
  const [complex, simple, cached, other, nested] = paragraphsOf(
    `<w:p>${complexField('TITLE')}</w:p>` +
      '<w:p><w:fldSimple w:instr=" AUTHOR "/></w:p>' +
      '<w:p><w:fldSimple w:instr=" TITLE "><w:r><w:t>Saved</w:t></w:r></w:fldSimple></w:p>' +
      `<w:p>${complexField('PAGE')}</w:p>` +
      `<w:p><w:ins w:id="1" w:author="a"><w:r><w:t>x</w:t></w:r>${complexField('SUBJECT')}</w:ins></w:p>`
  );
  let properties: DocumentProperties = { title: 'One', creator: 'Ann', subject: 'S' };
  const { token, bump } = dependencies(() => properties);
  const recorder = projectionDescriptorTestRecorder();
  recorder.reset();
  const before = [complex, simple, cached, other, nested].map((p) => token(PART, p!));
  // Each paragraph whose instruction can name a property is projected once; the answer is
  // kept per node. The PAGE field names no property, so its paragraph is not projected.
  expect(recorder.fieldProjections).toBe(4);
  expect(before[0]).not.toBe('');
  expect(before[1]).not.toBe('');
  expect(before[4]).not.toBe('');
  // A saved result paints as saved, and a page field reads no property: no dependency.
  expect(before[2]).toBe('');
  expect(before[3]).toBe('');

  properties = { title: 'Two', creator: 'Bob', subject: 'T' };
  bump();
  const after = [complex, simple, cached, other, nested].map((p) => token(PART, p!));
  expect(recorder.fieldProjections).toBe(4);
  expect(after[0]).not.toBe(before[0]);
  expect(after[1]).not.toBe(before[1]);
  expect(after[4]).not.toBe(before[4]);
  expect(after[2]).toBe('');
  expect(after[3]).toBe('');
});

test('a field that began in an earlier paragraph gives the later paragraphs no dependency', () => {
  // A complex field can span paragraphs. The projection reads one paragraph at a time, so
  // only the paragraph that holds the field begin can paint the property value.
  const [begin, instruction, end] = paragraphsOf(
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:instrText> TITLE </w:instrText></w:r></w:p>' +
      '<w:p><w:r><w:instrText> TITLE </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
      '<w:p><w:r><w:t>result</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
  );
  const { token } = dependencies(() => ({ title: 'A title' }));
  const recorder = projectionDescriptorTestRecorder();
  recorder.reset();
  token(PART, begin!);
  expect(recorder.fieldProjections).toBe(1);
  expect(token(PART, instruction!)).toBe('');
  expect(token(PART, end!)).toBe('');
  expect(recorder.fieldProjections).toBe(1);
});

test('a property field inside a nested text box paragraph keeps the host dependency', () => {
  const V = 'urn:schemas-microsoft-com:vml';
  const [host] = paragraphsOf(
    `<w:p><w:r><w:t>host</w:t></w:r><w:r><w:pict><v:shape xmlns:v="${V}"><v:textbox>` +
      `<w:txbxContent><w:p>${complexField('TITLE')}</w:p></w:txbxContent>` +
      '</v:textbox></v:shape></w:pict></w:r></w:p>'
  );
  let properties: DocumentProperties = { title: 'One' };
  const { token, bump } = dependencies(() => properties);
  const before = token(PART, host!);
  expect(before).not.toBe('');
  properties = { title: 'Two' };
  bump();
  expect(token(PART, host!)).not.toBe(before);
});

const simpleField = (instruction: string) =>
  `<w:fldSimple w:instr=" ${instruction} "><w:r><w:t>cached</w:t></w:r></w:fldSimple>`;

test('cross-reference paragraphs are not projected to find property fields', () => {
  // REF (ECMA-376 Part 1, §17.16.5.51), PAGEREF (§17.16.5.45), and NOTEREF (§17.16.5.40)
  // read bookmarks, not document properties. Result text that looks like a keyword is not
  // instruction text.
  const paragraphs = paragraphsOf(
    Array.from(
      { length: 40 },
      (_, index) =>
        `<w:p><w:bookmarkStart w:id="${index}" w:name="_Ref${index}"/><w:r><w:t>Title ${index}</w:t></w:r>` +
        `<w:bookmarkEnd w:id="${index}"/>${complexField(`REF _Ref${index} \\r \\h`)}` +
        `${simpleField(`PAGEREF _Ref${index} \\h`)}${simpleField(`NOTEREF _Ref${index}`)}</w:p>`
    ).join('')
  );
  const { token } = dependencies(() => ({ title: 'A title', creator: 'Ann' }));
  const recorder = projectionDescriptorTestRecorder();
  recorder.reset();
  for (const paragraph of paragraphs) expect(token(PART, paragraph)).toBe('');
  expect(recorder.fieldProjections).toBe(0);
});

test('a property keyword in any instruction form keeps the dependency', () => {
  const split =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve"> TI</w:instrText></w:r>' +
    '<w:r><w:instrText xml:space="preserve">TLE </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  // A tracked deletion (w:del, CT_RunTrackChange, §17.13.5.14) carries w:delInstrText (CT_Text, §17.16.13).
  const deleted =
    '<w:del w:id="2" w:author="a"><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:delInstrText xml:space="preserve"> AUTHOR </w:delInstrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:del>';
  const paragraphs = paragraphsOf(
    `<w:p>${complexField('REF _Ref1')}${split}</w:p>` +
      `<w:p>${complexField('tıtle')}</w:p>` +
      `<w:p>${complexField('DOCPROPERTY "Subject"')}</w:p>` +
      // A simple field with a saved result paints that result, so this one has none.
      `<w:p>${simpleField('REF _Ref1')}<w:fldSimple w:instr=" COMMENTS "/></w:p>` +
      `<w:p>${deleted}</w:p>`
  );
  let properties: DocumentProperties = {
    title: 'One',
    creator: 'Ann',
    subject: 'S',
    description: 'D',
  };
  const { token, bump } = dependencies(() => properties);
  const recorder = projectionDescriptorTestRecorder();
  recorder.reset();
  const before = paragraphs.map((paragraph) => token(PART, paragraph));
  expect(recorder.fieldProjections).toBe(paragraphs.length);
  for (const value of before) expect(value).not.toBe('');
  properties = { title: 'Two', creator: 'Bob', subject: 'T', description: 'E' };
  bump();
  paragraphs.forEach((paragraph, index) => {
    expect(token(PART, paragraph)).not.toBe(before[index]);
  });
});

test('a nested field projects its paragraph even without a property keyword', () => {
  // A field nested in an instruction composes that instruction from its own result, so the
  // keyword test alone cannot prove that the outer field reads no property.
  const nested =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve"> REF </w:instrText></w:r>' +
    complexField('QUOTE "x"') +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const [complexInComplex, complexInSimple] = paragraphsOf(
    `<w:p>${nested}</w:p>` +
      `<w:p><w:fldSimple w:instr=" REF _Ref1 ">${complexField('QUOTE "x"')}</w:fldSimple></w:p>`
  );
  const { token } = dependencies(() => ({ title: 'A title' }));
  const recorder = projectionDescriptorTestRecorder();
  recorder.reset();
  token(PART, complexInComplex!);
  token(PART, complexInSimple!);
  expect(recorder.fieldProjections).toBe(2);
});

test('the property check falls back to projection at the paragraph scan limit', () => {
  // w:instrText (CT_Text, §17.16.23) can span many fields. Each instruction here is short.
  const length = 2048;
  const field = complexField('REF ' + 'x'.repeat(length - 6));
  const exact = field.repeat(32);
  const [within, over, later] = paragraphsOf(
    '<w:p>' +
      exact +
      '</w:p>' +
      '<w:p>' +
      exact +
      complexField('REF x') +
      '</w:p>' +
      '<w:p>' +
      exact +
      complexField('TITLE') +
      '</w:p>'
  );
  let properties: DocumentProperties = { title: 'One' };
  const { token, bump } = dependencies(() => properties);
  const recorder = projectionDescriptorTestRecorder();
  recorder.reset();
  expect(token(PART, within!)).toBe('');
  expect(recorder.fieldProjections).toBe(0);
  expect(token(PART, over!)).toBe('');
  expect(recorder.fieldProjections).toBe(1);
  const before = token(PART, later!);
  expect(before).not.toBe('');
  expect(recorder.fieldProjections).toBe(2);
  properties = { title: 'Two' };
  bump();
  expect(token(PART, later!)).not.toBe(before);
  expect(recorder.fieldProjections).toBe(2);
});

test('sibling simple and complex fields never count as nested fields', () => {
  const [paragraph] = paragraphsOf(
    '<w:p><w:fldSimple w:instr="REF A"/>' +
      simpleField('REF B') +
      complexField('REF C') +
      simpleField('REF D') +
      '</w:p>'
  );
  const { token } = dependencies(() => ({ title: 'T' }));
  const recorder = projectionDescriptorTestRecorder();
  recorder.reset();
  expect(token(PART, paragraph!)).toBe('');
  expect(recorder.fieldProjections).toBe(0);
});
