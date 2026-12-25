import { createRangeCopyBuilder, DEFERRED_COPY_PARAGRAPHS } from '../clipboard-copy-payload.ts';
import { canonicalSerializeNodeVisits } from '../../store/package/ooxml-serialize.ts';
import { withFieldResultsMode } from '../../store/package/field-result-mode.ts';
import { expect, test } from 'bun:test';
import { bodyCopyText, REMOVED_COPY_UNIT } from '../../layout/field-copy-text.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import {
  buildPackage,
  fullBodyCoverage,
  W,
} from '../../store/__tests__/clipboard-fragment-fixtures.ts';
import { interopHtmlFromFragmentPackage } from '../clipboard-html-write.ts';
import { withPart } from '../../store/package/ooxml-package.ts';
import { wmlChild } from '../clipboard-html-write-tree.ts';
import { copyTextReader } from '../surface-copy-text.ts';

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;

test('copy reads inherited run properties once per style and fragment', () => {
  function render(count: number, property: string) {
    const body = '<w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr>' + run('A').repeat(count) + '</w:p>';
    const pkg = buildPackage(body, {
      'word/styles.xml':
        `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Body">` +
        `<w:rPr><w:${property}/></w:rPr></w:style></w:styles>`,
    });
    const part = pkg.parts.get('/word/styles.xml')!;
    const style = wmlChild(part.root, 'style')!;
    if (part.root.kind !== 'generic' || style.kind !== 'generic') throw new Error('Missing style');
    const properties = wmlChild(style, 'rPr')!;
    let reads = 0;
    const counted = new Proxy(properties, {
      get(target, key, receiver) {
        if (key === 'children') reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const root = { ...part.root, children: [{ ...style, children: [counted] }] };
    const html = interopHtmlFromFragmentPackage(withPart(pkg, { ...part, root }));
    expect(html.split(property === 'b' ? 'font-weight:bold' : 'font-style:italic')).toHaveLength(
      count + 1
    );
    return reads;
  }
  const single = render(1, 'b');
  expect(single).toBeGreaterThan(0);
  expect(render(500, 'b')).toBe(single);
  render(2, 'i');
});

test('a large copy keeps deleted offsets without reading the paragraph again', () => {
  const deleted = (id: number) =>
    `<w:del w:id="${id}" w:author="Reviewer"><w:r><w:delText>gone</w:delText></w:r></w:del>`;
  const middle = 'a long line '.repeat(100);
  const pkg = buildPackage(
    '<w:p>' + deleted(1) + run('𝄞') + deleted(2) + run(middle + 'end') + deleted(3) + '</w:p>'
  );
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  const layout = layoutSemanticDocument(part, 0, { measurer: createFixedMeasurer() });
  const paragraphId = wmlChild(wmlChild(part.root, 'body'), 'p')!.id;
  const gap = REMOVED_COPY_UNIT.repeat(4);
  const expected = gap + '𝄞' + gap + middle + 'end' + gap;
  const read = bodyCopyText(
    layout,
    () => {
      throw new Error('Unexpected fallback');
    },
    true
  );
  expect(read(layout, paragraphId)).toBe(expected);
  expect(bodyCopyText(layout, () => 'unmarked')(layout, paragraphId)).toBe('unmarked');
  const from = { paragraphId, offset: 2 };
  const to = { paragraphId, offset: expected.length - 6 };
  for (const proposed of [true, false]) {
    const copy = copyTextReader(layout, proposed);
    const full = copy.range(part, from, to, [paragraphId], false);
    expect(copy.range(part, from, to, [paragraphId], true)).toBe(full);
    if (proposed) expect(full).toBe('𝄞' + middle + 'e');
  }
});

test('only a completed copy with identical coverage and package can skip serialization', async () => {
  const make = (t: string) => buildPackage(`<w:p>${run(t)}</w:p>`.repeat(DEFERRED_COPY_PARAGRAPHS));
  const pkg = make('original');
  const coverage = fullBodyCoverage(pkg);
  const copy = createRangeCopyBuilder();
  let waits = 0;
  const input = {
    pkg,
    coverage,
    cellRectangle: false,
    text: 'plain',
    deferHtml: async () => {
      waits++;
    },
  };
  const first = copy(input);
  const html = await first.pendingHtml;
  expect(html).toContain('original');
  const visits = canonicalSerializeNodeVisits();
  waits = 0;
  const repeat = copy({ ...input, text: 'current', coverage: fullBodyCoverage(pkg) });
  expect(repeat.pendingHtml).not.toBe(first.pendingHtml);
  expect(repeat.text).toBe('current');
  expect(await repeat.pendingHtml).toBe(html);
  expect(waits).toBe(1);
  expect(canonicalSerializeNodeVisits()).toBe(visits);
  const cancelled = copy({
    ...input,
    deferHtml: async () => {
      throw Object.assign(new Error(), { name: 'CancelledCopyError' });
    },
  });
  expect(await cancelled.pendingHtml).toBeNull();
  await withFieldResultsMode('editable', () => copy(input)).pendingHtml;
  expect(canonicalSerializeNodeVisits()).toBeGreaterThan(visits);
  expect(await copy(input).pendingHtml).toBe(html);
  const changed = copy({ ...input, coverage: { ...coverage, lastMarkCovered: false } });
  expect(await changed.pendingHtml).not.toBe(html);
  expect(await copy({ ...input, coverage: { ...coverage, startOffset: 2 } }).pendingHtml).not.toBe(
    html
  );
  const other = make('modified');
  expect(
    await copy({ ...input, pkg: other, coverage: fullBodyCoverage(other) }).pendingHtml
  ).toContain('modified');
  expect(await copy({ ...input, interopHtml: () => 'custom' }).pendingHtml).toContain('custom');
});

test('adjacent cells reuse equal properties and keep different direct formatting', () => {
  const cell = (text: string, align: string, format: string) =>
    `<w:tc><w:p><w:pPr><w:jc w:val="${align}"/></w:pPr><w:r><w:rPr><w:${format}/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const pkg = buildPackage(
    '<w:tbl><w:tr>' +
      cell('First', 'center', 'b') +
      cell('Next', 'center', 'b') +
      cell('Last', 'right', 'i') +
      '</w:tr></w:tbl><w:p/>'
  );
  const html = interopHtmlFromFragmentPackage(pkg);
  expect(html.match(/font-weight:bold/g)).toHaveLength(2);
  expect(html.match(/text-align:center/g)).toHaveLength(2);
  expect(html).toMatch(/text-align:right[^>]*>.*font-style:italic[^>]*>Last/);
  expect(html).toMatch(/First.*Next.*Last/);
});

test('repeated cell styles keep border edges, direct shading, and cell content', () => {
  const edges = ['top', 'insideH', 'bottom']
    .map((edge, i) => `<w:${edge} w:val="single" w:sz="8" w:color="AA000${i}"/>`)
    .join('');
  const properties = `<w:tblPr><w:tblBorders>${edges}</w:tblBorders></w:tblPr>`;
  const rows = ['111111', '111111', '111111', '222222', '222222'].map(
    (fill, i) =>
      `<w:tr><w:tc><w:tcPr><w:shd w:fill="${fill}"/></w:tcPr><w:p>${run(String(i))}</w:p></w:tc></w:tr>`
  );
  const html = interopHtmlFromFragmentPackage(
    buildPackage(`<w:tbl>${properties}${rows.join('')}</w:tbl>`)
  );
  const cells = [...html.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) => match[0]!.toLowerCase());
  expect(cells).toHaveLength(5);
  for (const [index, cell] of cells.entries()) {
    expect(cell).toContain(`>${index}<`);
    expect(cell).toContain(index < 3 ? '#111111' : '#222222');
    expect(cell).toContain(index === 0 ? '#aa0000' : '#aa0001');
    expect(cell).toContain(index === 4 ? '#aa0002' : '#aa0001');
  }
});
