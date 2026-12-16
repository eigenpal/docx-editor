import { expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { drawingAtomIdentities } from '../inline-drawing-source.ts';
import { createLayoutSession } from '../layout-session.ts';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
  observeExclusionLayoutPassesForTest,
} from '../semantic-layout.ts';
import {
  layoutContext,
  load,
  squareAnchorAtLeft,
  squareAnchorInCell,
} from './anchored-drawing-test-fixtures.ts';

const text = 'sample '.repeat(30);
const paragraph = `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const documentOf = (body: string) =>
  `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${body}</w:body></w:document>`;
const table = (position = '') =>
  '<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/>' +
  position +
  '</w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
  '<w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';

test('only sections with possible wrapping need a drawing pass after a change', () => {
  const session = createLayoutSession();
  const measurer = createFixedMeasurer(6, 14);
  const floating = '<w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="100"/>';
  const frame =
    '<w:p><w:pPr><w:framePr w:w="1200" w:x="0" w:y="0"/></w:pPr><w:r><w:t>Frame</w:t></w:r></w:p>';
  const cases = [
    [documentOf(paragraph), false],
    [squareAnchorAtLeft({ text }), true],
    [documentOf(paragraph), false],
    [documentOf(table() + paragraph), false],
    [squareAnchorInCell({ text, layoutInCell: '0' }), true],
    [documentOf(table(floating) + paragraph), true],
    [documentOf(frame + paragraph), true],
    [documentOf(paragraph), false],
  ] as const;
  for (const [revision, [xml, wraps]] of cases.entries()) {
    const part = load(xml);
    drawingAtomIdentities(part);
    const options = {
      measurer,
      inlineDrawingLayout: layoutContext(part),
      drawingLayoutEpoch: String(revision),
    };
    let passes = 0;
    const stop = observeExclusionLayoutPassesForTest(() => passes++);
    const actual = (() => {
      try {
        return layoutSemanticDocument(part, revision, { ...options, session });
      } finally {
        stop();
      }
    })();
    expect(passes > 0).toBe(wraps);
    const fresh = layoutSemanticDocument(part, revision, wraps ? options : { measurer });
    expect(actual.pages).toEqual(fresh.pages);
  }
});
