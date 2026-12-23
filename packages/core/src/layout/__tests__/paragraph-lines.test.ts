import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphLinesFor, paragraphLinesIndex } from '../paragraph-lines.ts';
import { createLayoutSession } from '../layout-session.ts';
import {
  paragraphFragmentsOf,
  type PageRecord,
  type ParagraphFragmentRecord,
} from '../semantic-records.ts';
import { fragmentParagraphs } from '../line-segments.ts';
import { hasSingleOwner, pageNamedParagraphs, rememberSingleOwner } from '../story-fragments.ts';
import { documentOrder } from '../document-order.ts';

function layout(text: string, session?: ReturnType<typeof createLayoutSession>) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p><w:tbl><w:tblGrid><w:gridCol w:w="1440"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw Error(read.reason);
  return layoutSemanticDocument(read.part, 1, {
    session,
    measurer: createFixedMeasurer(6, 14),
    geometry: { width: 100, height: 100, margin: { top: 10, bottom: 10, left: 10, right: 10 } },
  });
}

test('single-paragraph reads retain all page fragments and match the complete index', () => {
  const document = layout('Several words '.repeat(80));
  expect(document.pages.length).toBeGreaterThan(1);
  const ids = documentOrder(document);
  const requested = ids.map((id) => paragraphLinesFor(document, id));
  for (let i = 0; i < ids.length; i++) {
    expect(paragraphLinesFor(document, ids[i]!)).toBe(requested[i]!);
  }
  const complete = paragraphLinesIndex(document);
  for (let i = 0; i < ids.length; i++) expect(requested[i]).toEqual(complete.get(ids[i]!));
  expect(paragraphLinesFor(document, 'absent')).toEqual([]);
});

test('single-paragraph reads do not retain lines from another layout', () => {
  const before = layout('Short');
  const id = documentOrder(before)[0]!;
  const oldLines = paragraphLinesFor(before, id);
  const after = layout('Long text '.repeat(50));
  const newLines = paragraphLinesFor(after, id);
  expect(newLines.length).toBeGreaterThan(oldLines.length);
  expect(paragraphLinesFor(before, id)).toBe(oldLines);
  expect(newLines).toEqual(paragraphLinesIndex(after).get(id));
});

// A generated long paste changes page cuts. Placement can prove ownership
// for the body w:p (CT_P, ECMA-376 Part 1 §17.3.1.22), even across pages.
test('body placement names exactly the paragraphs of a fresh line and drawing walk', () => {
  const session = createLayoutSession();
  for (const text of ['Before', 'word '.repeat(4000), 'word '.repeat(4000) + 'Z', 'Before']) {
    const view = layout(text, session);
    let known = 0;
    for (const page of view.pages) {
      const ids = new Set<string>();
      for (const fragment of paragraphFragmentsOf(page)) {
        if (hasSingleOwner(fragment)) known++;
        ids.add(fragment.paragraphId);
        for (const line of fragment.lines) {
          ids.add(line.range.paragraphId);
          for (const span of line.spans) ids.add(span.range.paragraphId);
          for (const drawing of line.drawings ?? []) ids.add(drawing.paragraphId);
        }
      }
      expect([...pageNamedParagraphs(page)]).toEqual([...ids]);
    }
    expect(known).toBeGreaterThan(0);
    const id = paragraphFragmentsOf(view.pages[0]!)[0]!.paragraphId;
    const sparse = paragraphLinesFor(view, id);
    expect(sparse).toEqual(paragraphLinesIndex(layout(text)).get(id));
  }
});

test('a known owner skips line reads and the proof never follows a changed fragment', () => {
  const view = layout('text');
  const first = view.pages[0]!;
  const source = paragraphFragmentsOf(first)[0]!;
  let visits = 0;
  const fragment: ParagraphFragmentRecord = {
    ...source,
    get lines() {
      visits++;
      return source.lines;
    },
  };
  rememberSingleOwner(fragment);
  const own: PageRecord = { ...first, fragments: [fragment] };
  expect([...pageNamedParagraphs(own)]).toEqual([fragment.paragraphId]);
  expect(fragmentParagraphs(fragment)).toEqual([fragment.paragraphId]);
  expect(visits).toBe(0);
  const line = source.lines[0]!;
  const span = line.spans[0]!;
  const mixed = {
    ...fragment,
    lines: [
      { ...line, spans: [span, { ...span, range: { ...span.range, paragraphId: 'merged' } }] },
    ],
  };
  expect(hasSingleOwner(mixed)).toBe(false);
  expect([...pageNamedParagraphs({ ...own, fragments: [mixed] })]).toEqual([
    fragment.paragraphId,
    'merged',
  ]);
  expect(fragmentParagraphs(mixed)).toContain('merged');
});

// A caller can keep a layout after the document is released, as a one-shot export does. A document
// node in a cache keyed by a placed fragment would then keep the content of the w:p (CT_P, ECMA-376
// Part 1 §17.3.1.22). The check reads what placement stores, so it does not depend on collection.
test('the facts that placement stores for a fragment hold no document node', () => {
  const stored: [key: object, value: unknown][] = [];
  const set = WeakMap.prototype.set;
  let view: ReturnType<typeof layout>;
  WeakMap.prototype.set = function (key, value) {
    stored.push([key, value]);
    return set.call(this, key, value);
  };
  try {
    view = layout('word '.repeat(400), createLayoutSession());
  } finally {
    WeakMap.prototype.set = set;
  }
  const fragments = new Set<object>(view.pages.flatMap((page) => paragraphFragmentsOf(page)));
  const facts = stored.filter(([key]) => fragments.has(key));
  expect(view.pages.length).toBeGreaterThan(1);
  expect(facts.length).toBeGreaterThanOrEqual(view.pages.length);
  const holdsNode = (value: unknown, seen = new Set<unknown>()): boolean => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return false;
    seen.add(value);
    return 'namespaceUri' in value || Object.values(value).some((child) => holdsNode(child, seen));
  };
  expect(facts.filter(([, value]) => holdsNode(value))).toEqual([]);
});

// A hidden paragraph mark joins the text on screen, but each w:p keeps its
// positions. Its w:rPr (CT_ParaRPr, ECMA-376 Part 1 §17.3.1.29) uses w:vanish
// and w:specVanish (CT_OnOff, §17.3.2.41 and §17.3.2.36).
test('a session keeps both paragraph owners when the first mark is hidden', () => {
  const part = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:rPr><w:vanish/><w:specVanish/></w:rPr></w:pPr><w:r><w:t>One</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Two</w:t></w:r></w:p></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!part.ok) throw new Error(part.reason);
  const body = part.part.root.children.find((child) => child.kind === 'body')!;
  const ids = body.children.filter((child) => child.kind === 'paragraph').map((child) => child.id);
  expect(ids).toHaveLength(2);
  const session = createLayoutSession();
  const view = layoutSemanticDocument(part.part, 1, {
    session,
    measurer: createFixedMeasurer(6, 14),
  });
  const page = view.pages[0]!;
  const fragments = paragraphFragmentsOf(page);
  expect(fragments).toHaveLength(1);
  expect(hasSingleOwner(fragments[0]!)).toBe(false);
  expect([...pageNamedParagraphs(page)]).toEqual(ids);
  for (const id of ids) expect(paragraphLinesFor(view, id)).toHaveLength(1);
});
