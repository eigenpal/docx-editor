// A page-anchored text frame (`w:framePr`, CT_FramePr, ECMA-376 Part 1, 17.3.1.11) whose band
// would push its own anchor off the page moves to the next page with that anchor. The text before
// the anchor keeps its place on the page the frame left: no gap stays where the frame was.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const paragraph = (text: string, frame = '') =>
  `<w:p><w:pPr>${frame}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
// A full-width band from 60 pt to 140 pt on a 240 pt page.
const FRAME =
  '<w:framePr w:w="2400" w:h="1600" w:hRule="exact" w:wrap="around" w:vAnchor="page" ' +
  'w:hAnchor="page" w:x="0" w:y="1200"/>';

function lines(fillers: number): Map<string, { page: number; y: number }> {
  const body =
    Array.from({ length: fillers }, (_, index) => paragraph(`Fill${index + 1}`)).join('') +
    paragraph('Frame', FRAME) +
    paragraph('After');
  const layout = layoutSemanticDocument(load(body), 1, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode: 15,
    geometry: { width: 120, height: 240, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const boxes = new Map<string, { page: number; y: number }>();
  layout.pages.forEach((page, index) => {
    for (const line of linesOf({ pages: [page] } as typeof layout)) {
      const text = line.spans.map((span) => span.text).join('');
      if (!boxes.has(text)) boxes.set(text, { page: index, y: line.box.y });
    }
  });
  return boxes;
}

test('a frame that would push its anchor off the page moves on without leaving a gap', () => {
  const boxes = lines(15);
  // The text before the frame stays in order on the first page.
  expect(boxes.get('Fill6')).toEqual({ page: 0, y: 60 });
  expect(boxes.get('Fill15')).toEqual({ page: 0, y: 168 });
  // The frame and its anchor start the next page.
  expect(boxes.get('Frame')!.page).toBe(1);
  expect(boxes.get('Frame')!.y).toBeCloseTo(60, 3);
  expect(boxes.get('After')).toEqual({ page: 1, y: 0 });
});

test('a frame whose anchor still fits stays and the text before it wraps', () => {
  const boxes = lines(5);
  expect(boxes.get('Frame')).toEqual({ page: 0, y: 60 });
  expect(boxes.get('After')!.page).toBe(0);
  expect(boxes.get('After')!.y).toBeGreaterThanOrEqual(140);
});
