import { expect, test } from 'bun:test';
import { bodyCopyText, REMOVED_COPY_UNIT } from '../../layout/field-copy-text.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import { buildPackage, W } from '../../store/__tests__/clipboard-fragment-fixtures.ts';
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
