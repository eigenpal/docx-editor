import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { layoutSemanticDocument, createFixedMeasurer } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { guideParagraph, phoneticGuide } from './ruby-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function layout(body: string, fieldResults: 'atomic' | 'editable' = 'atomic') {
  const file = readOoxmlPart(
    '<w:document xmlns:w="' +
      W +
      '" xmlns:x="urn:other"><w:body>' +
      body +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!file.ok) throw Error(file.reason);
  return linesOf(
    layoutSemanticDocument(file.part, 0, { measurer: createFixedMeasurer(5.5, 11), fieldResults })
  );
}
function span(xml = phoneticGuide()) {
  const lines = layout(guideParagraph(xml));
  const group = lines.flatMap((line) => line.spans).find((s) => s.ruby);
  if (!group?.ruby) throw Error('Missing guide');
  const base = group.ruby.runs.filter((r) => r.level === 'base');
  const guide = group.ruby.runs.filter((r) => r.level === 'guide');
  return { lines, group, ruby: group.ruby, base, guide };
}

test('size the two levels independently and reserve one position on the baseline', () => {
  const { group, ruby, guide, base, lines } = span(
    phoneticGuide({
      size: '7pt',
      raise: '17pt',
      baseSize: '32',
      guide: '<w:r><w:rPr><w:sz w:val="40"/></w:rPr><w:t>up</w:t></w:r>',
      base: '<w:r><w:t>wil</w:t></w:r><w:r><w:rPr><w:b/><w:sz w:val="22"/></w:rPr><w:t>low</w:t></w:r>',
    })
  );
  expect(group.text).toBe('willow');
  expect([group.range.start, group.range.end]).toEqual([2, 3]);
  expect(group.projected).toBe(true);
  expect(guide[0]!.style.fontSizePt).toBe(7);
  expect(base.map((run) => run.style.fontSizePt)).toEqual([16, 11]);
  expect(base[1]!.style.bold).toBe(true);
  for (const run of base) expect(run.box.y + run.baseline).toBeCloseTo(ruby.geometry.baseline);
  expect(ruby.geometry.baseline - guide[0]!.box.y - guide[0]!.baseline).toBeCloseTo(17);
  expect(group.box.width).toBeCloseTo(base[0]!.box.width + base[1]!.box.width);
  expect(lines[0]!.baseline).toBeGreaterThanOrEqual(ruby.geometry.baseline);
  expect(
    lines
      .flatMap((l) => l.spans)
      .map((s) => s.text)
      .join('')
  ).toBe('abwillowcd');
});

test.each(['left', 'center', 'right'])('align a short guide to the %s of its base', (alignment) => {
  const { guide, base } = span(phoneticGuide({ alignment }));
  const extra = base[0]!.box.width - guide[0]!.box.width;
  expect(extra).toBeGreaterThan(0);
  expect(guide[0]!.box.x).toBeCloseTo(
    alignment === 'left' ? 0 : alignment === 'right' ? extra : extra / 2
  );
});

test.each(['distributeLetter', 'distributeSpace'])('distribute graphemes with %s', (alignment) => {
  const { guide, base } = span(
    phoneticGuide({ alignment, guide: '<w:r><w:t>A\u030aBC</w:t></w:r>' })
  );
  expect(guide.map((r) => r.text)).toEqual(['A\u030a', 'B', 'C']);
  const [first, second, third] = guide.map((r) => r.box);
  const gap = second!.x - first!.x - first!.width;
  expect(gap).toBeCloseTo(third!.x - second!.x - second!.width);
  expect(first!.x).toBeCloseTo(alignment === 'distributeSpace' ? gap / 2 : 0);
  expect(first!.x).toBeCloseTo(base[0]!.box.width - third!.x - third!.width);
});

test('place vertical guide text to the right of the base', () => {
  const { guide, base, group, ruby } = span(phoneticGuide({ alignment: 'rightVertical' }));
  expect(guide).toHaveLength(1);
  expect(guide[0]!.rotated).toBe(true);
  expect(base[0]!.rotated).toBeUndefined();
  expect(guide[0]!.box.x).toBeGreaterThanOrEqual(base[0]!.box.width);
  expect(group.box.width).toBeCloseTo(base[0]!.box.width + guide[0]!.box.width);
  expect(guide[0]!.box.height).toBeLessThanOrEqual(ruby.geometry.box.height);
});

test('keep vertical kana upright between rotated words', () => {
  const { guide, base } = span(
    phoneticGuide({ alignment: 'rightVertical', guide: '<w:r><w:t>abcかわend</w:t></w:r>' })
  );
  expect(guide.map((r) => [r.text, !!r.rotated])).toEqual([
    ['abc', true],
    ['か', false],
    ['わ', false],
    ['end', true],
  ]);
  for (let i = 1; i < guide.length; i++) {
    const prev = guide[i - 1]!.box;
    expect(guide[i]!.box.y).toBeCloseTo(prev.y + prev.height);
    expect(guide[i]!.box.x).toBeGreaterThanOrEqual(base[0]!.box.width);
  }
});

test('center the base under a wider guide and keep the following text outside the box', () => {
  const { base, group, guide, lines } = span(
    phoneticGuide({ base: '<w:r><w:t>木</w:t></w:r>', guide: '<w:r><w:t>tree</w:t></w:r>' })
  );
  expect(group.box.width).toBeCloseTo(guide[0]!.box.width);
  expect(base[0]!.box.x).toBeCloseTo((group.box.width - base[0]!.box.width) / 2);
  const after = lines[0]!.spans.find((s) => s.range.start === 3)!;
  expect(after.box.x).toBeCloseTo(group.box.x + group.box.width);
});

test('keep font slots, ignore hidden, deleted, foreign, and instruction content', () => {
  const { base, ruby } = span(
    phoneticGuide({
      base:
        '<w:r><w:rPr><w:rFonts w:ascii="Latin" w:eastAsia="Eastern"/></w:rPr><w:t>光</w:t></w:r>' +
        '<w:r><w:rPr><w:vanish/></w:rPr><w:t>private</w:t></w:r>' +
        '<w:del w:author="A" w:id="1"><w:r><w:delText>lost</w:delText></w:r></w:del>' +
        '<x:r><w:t>wrong</w:t></x:r>',
      guide: '<w:r><w:instrText>INCLUDETEXT</w:instrText><w:t>ignore</w:t></w:r>',
    })
  );
  expect(base.map((x) => x.text)).toEqual(['光']);
  expect(base[0]!.style.fontFamily).toBe('Eastern');
  expect(ruby.guideText).toBe('');
});

test('a hidden outer run keeps the offset without showing either level', () => {
  const body =
    '<w:p><w:r><w:rPr><w:vanish/></w:rPr>' +
    phoneticGuide() +
    '</w:r><w:r><w:t>next</w:t></w:r></w:p>';
  const result = layout(body).flatMap((line) => line.spans);
  expect(result.map((s) => s.text)).toEqual(['next']);
  expect(result[0]!.range.start).toBe(1);
});

test('a foreign lookalike contributes no guide and no model position', () => {
  const result = layout(guideParagraph(phoneticGuide().replaceAll('w:ruby>', 'x:ruby>'))).flatMap(
    (line) => line.spans
  );
  expect(result.map((s) => s.text).join('')).toBe('abcd');
  expect(result.at(-1)!.range.end).toBe(4);
});

test('oversized data and invalid measurements do not affect adjacent content', () => {
  const xml = phoneticGuide({
    size: '1e500',
    baseSize: '-4',
    raise: '99999999999999999999999',
    guide: '<w:r><w:t>' + 'a'.repeat(4097) + '</w:t></w:r>',
  });
  const { group, ruby, lines } = span(xml);
  expect(ruby.guideText).toBe('');
  expect(group.box.width).toBeGreaterThan(0);
  expect(lines[0]!.box.height).toBeLessThan(80);
  expect(lines[0]!.spans.at(-1)!.range.end).toBe(5);
});

test('a simple field retains only the base in its atomic result', () => {
  const body =
    '<w:p><w:r><w:t>x</w:t></w:r><w:fldSimple w:instr=" REF Tree "><w:r>' +
    phoneticGuide() +
    '</w:r></w:fldSimple><w:r><w:t>z</w:t></w:r></w:p>';
  const result = layout(body).flatMap((line) => line.spans);
  expect(result.map((s) => s.text).join('')).toBe('xwillowz');
  expect(result.at(-1)!.range.end).toBe(3);
  const editable = layout(body.replace(' REF Tree ', ' MERGEFIELD Name '), 'editable').flatMap(
    (line) => line.spans
  );
  expect(editable.find((s) => s.ruby)?.ruby?.guideText).toBe('WIL-oh');
  expect(editable.at(-1)!.range.end).toBe(3);
});

test('a hyperlink field keeps its editable result and the guide alignment', () => {
  const body =
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText> HYPERLINK "https://example.com/" </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r>' +
    phoneticGuide() +
    '</w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>end</w:t></w:r></w:p>';
  const atomic = layout(body).flatMap((line) => line.spans);
  expect(atomic.map((s) => s.text).join('')).toBe('willowend');
  expect(atomic[0]!.ruby).toBeUndefined();
  const result = layout(body, 'editable').flatMap((line) => line.spans);
  expect(result.map((s) => s.text).join('')).toBe('willowend');
  expect(result[0]!.ruby?.guideText).toBe('WIL-oh');
  expect(result.at(-1)!.range.end).toBe(4);
});

test.each(['ASK', 'SET'])('%s keeps a cached pronunciation out of the page', (instruction) => {
  const cached = '<w:r>' + phoneticGuide() + '</w:r>';
  const simple = '<w:fldSimple w:instr=" ' + instruction + ' Name ">' + cached + '</w:fldSimple>';
  const complex =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText> ' +
    instruction +
    ' Name </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    cached +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  for (const field of [simple, complex]) {
    const body = '<w:p><w:r><w:t>a</w:t></w:r>' + field + '<w:r><w:t>b</w:t></w:r></w:p>';
    const result = layout(body).flatMap((line) => line.spans);
    expect(result.map((s) => s.text).join('')).toBe('ab');
    expect(result.at(-1)!.range.end).toBe(3);
  }
});

test('web view and paragraph mark options do not hide page content', () => {
  const { group, ruby } = span(
    phoneticGuide({
      base: '<w:r><w:rPr><w:webHidden/></w:rPr><w:t>base</w:t></w:r>',
      guide: '<w:r><w:rPr><w:specVanish/></w:rPr><w:t>guide</w:t></w:r>',
    })
  );
  expect(group.text).toBe('base');
  expect(ruby.guideText).toBe('guide');
});
