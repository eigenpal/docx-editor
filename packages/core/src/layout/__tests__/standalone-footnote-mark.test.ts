import { expect, test } from 'bun:test';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { loadBody } from './float-over-table-harness.ts';

test('a standalone footnote mark holds one text position and has no link', () => {
  const part = loadBody(
    '<w:p><w:r><w:footnoteRef/><w:t>Label</w:t><w:footnoteReference w:id="7"/></w:r></w:p>'
  );
  const xml = serializeOoxmlPart(part);
  const options = { measurer: createFixedMeasurer(5, 12), session: createLayoutSession() };
  const spans = linesOf(layoutSemanticDocument(part, 0, options))[0]!.spans;
  expect(spans.map((span) => span.text)).toEqual(['1', 'Label']);
  expect(spans[0]!.projected).toBe(true);
  expect(spans[0]!.noteNav).toBeUndefined();
  expect(spans[0]!.range).toMatchObject({ start: 0, end: 1 });
  expect(spans[0]!.box.width).toBeGreaterThan(0);
  expect(spans[1]!.box.x).toBeCloseTo(spans[0]!.box.x + spans[0]!.box.width, 5);

  const marks = new Map([['footnote:7', '12']]);
  const body = layoutSemanticDocument(part, 1, { ...options, noteMarks: { marks } });
  const marked = linesOf(body)[0]!.spans;
  expect(marked.map((span) => span.text)).toEqual(['1', 'Label', '12']);
  expect(marked[0]!.noteNav).toBeUndefined();
  expect(marked[2]!.noteNav?.direction).toBe('to-note');
  expect(serializeOoxmlPart(part)).toBe(xml);
});

test('the enclosing footnote still controls suppression and numbering', () => {
  const part = loadBody('<w:p><w:r><w:footnoteRef/><w:t>Label</w:t></w:r></w:p>');
  const activeNoteKey = 'footnote:3';
  for (const mark of [null, 'iv']) {
    const layout = layoutSemanticDocument(part, 0, {
      measurer: createFixedMeasurer(5, 12),
      noteMarks: { marks: new Map([[activeNoteKey, mark]]), activeNoteKey },
    });
    const spans = linesOf(layout)[0]!.spans;
    expect(spans.map((span) => span.text)).toEqual(mark ? [mark, 'Label'] : ['Label']);
    expect(spans[0]!.noteNav?.direction).toBe(mark ? 'to-body' : undefined);
  }
});
