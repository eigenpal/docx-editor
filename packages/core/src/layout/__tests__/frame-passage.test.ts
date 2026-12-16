import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const paragraph = (label: string, pr = '') =>
  `<w:p><w:pPr>${pr}<w:spacing w:line="200" w:lineRule="exact"/></w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;

function frame(label: string, width: number, x: string, wrap = 'around', anchor = 'page') {
  const height = label === 'Left' ? 820 : 620;
  return paragraph(
    label,
    `<w:framePr w:w="${width}" w:h="${height}" w:hRule="exact" w:hSpace="140" w:wrap="${wrap}" w:hAnchor="page" w:vAnchor="${anchor}" w:y="0" ${x}/>`
  );
}

function place(frames: string, compatibilityMode?: number) {
  const part = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      frames +
      paragraph('Next') +
      '<w:sectPr><w:pgSz w:w="6000" w:h="4000"/><w:pgMar w:left="0" w:top="0" w:right="0" w:bottom="0"/></w:sectPr></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!part.ok) throw new Error(part.reason);
  const layout = layoutSemanticDocument(part.part, 0, {
    measurer: createFixedMeasurer(3, 10),
    compatibilityMode,
  });
  expect(layout.pages).toHaveLength(1);
  const next = linesOf(layout).find((line) => line.spans.some((span) => span.text === 'Next'))!;
  return [next.contentX, next.box.y];
}

// The two frames leave a passage of exactly gap twips after both 7 pt insets.
function beside(gap: number, wrap: string, anchor = 'page') {
  return (
    frame('Left', 2000, 'w:xAlign="left"', wrap, anchor) +
    frame('Right', 6000 - 2000 - 280 - gap, 'w:xAlign="right"', wrap, anchor)
  );
}

test('intersects both frames before it checks the passage width', () => {
  for (const wrap of ['auto', 'around', 'tight', 'through']) {
    for (const mode of [undefined, 11, 12, 14]) {
      expect(place(beside(1440, wrap), mode)).toEqual([107, 0]);
      // Once the shorter frame ends, the text can use the space on the right.
      expect(place(beside(1439, wrap), mode)).toEqual([107, 31]);
    }
    expect(place(beside(360, wrap), 15)).toEqual([107, 0]);
    expect(place(beside(359, wrap), 15)).toEqual([107, 31]);
  }
});

test('a moving anchor uses the same passage width as a page anchor', () => {
  const frames = beside(800, 'around', 'text');
  expect(place(frames, 14)).toEqual([107, 31]);
  expect(place(frames, 15)).toEqual([107, 0]);
});

test('a nonzero numeric offset moves the wrapping edge one twip, but alignment overrides it', () => {
  const right = (x: string) => frame('Right', 4420, x);
  expect(place(right('w:x="1580"'))).toEqual([0, 31]);
  expect(place(right('w:x="1581"'))).toEqual([0, 0]);
  expect(place(right('w:x="1580" w:xAlign="right"'))).toEqual([0, 0]);
  expect(place(frame('Left', 4421, 'w:x="0"'))).toEqual([0, 41]);
  expect(place(frame('Left', 4401, 'w:x="20"'))).toEqual([228, 0]);
});

test('the first line below a page offset uses the wrap edge', () => {
  const left = frame('Left', 5000, 'w:xAlign="left"').replace('w:y="0"', 'w:y="100"');
  expect(place(left)[1]).toBeCloseTo(46 - 1 / 20, 4);
  expect(place(left.replace('w:vAnchor="page"', 'w:vAnchor="text"'))[1]).toBeCloseTo(46, 4);
});

test('a page-height frame with unusable side space falls back to paragraph flow', () => {
  const left = frame('Left', 5000, 'w:xAlign="left"').replace('w:h="820"', 'w:h="4000"');
  expect(place(left, 14)).toEqual([0, 10]);
  expect(place(left, 15)).toEqual([257, 0]);
});
