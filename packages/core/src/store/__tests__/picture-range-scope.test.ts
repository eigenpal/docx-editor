import { expect, spyOn, test } from 'bun:test';
import * as bookmarks from '../package/bookmark-list.ts';
import { listBookmarkPairs } from '../package/bookmark-list.ts';
import { withFieldResultsMode } from '../package/field-result-mode.ts';
import { carryIndexToHistoryRoot, findNode } from '../package/ooxml-edit.ts';
import {
  readOoxmlPart,
  WML_NAMESPACE_URI,
  type OoxmlPart,
  type OoxmlParagraphNode,
} from '../package/ooxml-tree.ts';
import { carriedFieldDepth } from '../store/cross-paragraph-field.ts';
import { pictureRangeRefusal } from '../store/picture-range-scope.ts';
import * as preview from '../store/range-deletion-preview.ts';
import { previewRangeDeletion } from '../store/range-deletion-preview.ts';
import { enclosedBookmarkDeletionsByIndex } from '../store/tree-op-bookmarks.ts';
import { paragraphOffsetIndex } from '../store/tree-op-segments.ts';
import type { TreeDocOp } from '../store/tree-op-types.ts';
import { insertImageRefusal } from '../store/tree-package-images.ts';
import { withBody } from '../store/whole-body-removal.ts';

const run = (text: string) => '<w:r><w:t>' + text + '</w:t></w:r>';
const p = (inner: string) => '<w:p>' + inner + '</w:p>';
const text = p(run('text'));
const seq = '<w:fldSimple w:instr=" SEQ Figure ">' + run('12') + '</w:fldSimple>';
const caption = p(run('F') + seq + run(' end'));

function source(xml: string) {
  const read = readOoxmlPart(
    '<w:document xmlns:w="' +
      WML_NAMESPACE_URI +
      '"><w:body>' +
      xml +
      '<w:sectPr/></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw Error(read.reason);
  const part = read.part;
  const body = part.root.children[0]!;
  if (body.kind !== 'body') throw Error('missing body');
  const paragraphs = body.children.filter((child) => child.kind === 'paragraph');
  return { part, body, paragraphs };
}

function point(p: OoxmlParagraphNode, offset: number) {
  return { paragraphId: p.id, offset };
}

// Use the original untracked replacement on every selected w:p (CT_P, §17.3.1.22).
// The drawing (CT_Drawing, §17.3.3.9) lands after the deletions and joins.
function complete(part: OoxmlPart, ps: readonly OoxmlParagraphNode[], x: number, y: number) {
  const ops: TreeDocOp[] = [
    ...enclosedBookmarkDeletionsByIndex(
      part,
      point(ps[0]!, x),
      point(ps.at(-1)!, y),
      new Map(ps.map((paragraph, i) => [paragraph.id, i]))
    ),
  ];
  for (const [i, p] of ps.entries()) {
    const start = i === 0 ? x : 0;
    const end = i === ps.length - 1 ? y : paragraphOffsetIndex(p).length;
    if (start < end) ops.push({ op: 'deleteText', paragraphId: p.id, start, end });
  }
  for (const p of ps.slice(1))
    ops.push({ op: 'joinParagraphs', firstId: ps[0]!.id, secondId: p.id });
  const result = previewRangeDeletion(part, ops);
  try {
    return result.refusal ?? insertImageRefusal(result.part, point(ps[0]!, x));
  } finally {
    if (result.part.root !== part.root) carryIndexToHistoryRoot(result.part.root, part.root);
  }
}

test('the two endpoint preview agrees with the entire plan on both sides of a SEQ field', () => {
  let refusals = 0,
    allowed = 0;
  for (const last of [text, caption, p(seq + run(' tail')), '<w:p/>']) {
    const { part, paragraphs: ps } = source(
      p(run('a😀') + run('b')) + '<w:p/>' + caption + text + last
    );
    for (const x of [0, 1, 2, 3, 4]) {
      for (let y = 0; y <= paragraphOffsetIndex(ps.at(-1)!).length; y++) {
        const expected = complete(part, ps, x, y);
        const actual = pictureRangeRefusal(
          part,
          point(ps[0]!, x),
          point(ps.at(-1)!, y),
          0,
          ps.length - 1,
          null
        );
        expect({ x, y, actual }).toEqual({ x, y, actual: expected });
        if (expected) refusals++;
        else allowed++;
      }
    }
  }
  expect(allowed).toBeGreaterThan(0);
  expect(refusals).toBeGreaterThan(0);
});

test('unsupported structures keep the full selection plan', () => {
  const unsupported = [
    p(seq),
    p(seq.replace('SEQ Figure', 'TOC') + run(' x')),
    p('<w:bookmarkStart w:id="1" w:name="Mark"/>' + run('x') + '<w:bookmarkEnd w:id="2"/>'),
    p('<w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r>'),
    p('<w:r><w:fldChar w:fldCharType="begin"/></w:r>'),
    '<w:sdt><w:sdtContent>' + text + '</w:sdtContent></w:sdt>',
    '<w:tbl><w:tr><w:tc>' + text + '</w:tc></w:tr></w:tbl>',
  ];
  for (const middle of unsupported) {
    const { part, paragraphs: ps } = source(text + middle + text);
    expect(
      pictureRangeRefusal(part, point(ps[0]!, 1), point(ps.at(-1)!, 1), 0, 2, null)
    ).toBeUndefined();
  }
  const { part, paragraphs: ps } = source(
    p('<w:r><w:fldChar w:fldCharType="begin"/></w:r>') + text + text
  );
  expect(pictureRangeRefusal(part, point(ps[1]!, 0), point(ps[2]!, 1), 1, 2, null)).toBeUndefined();
});

test('a repeated range reads only its endpoints and cannot cross an unchecked interval', () => {
  const {
    body,
    part,
    paragraphs: ps,
  } = source(text.repeat(60) + p('<w:r><w:br/></w:r>') + text.repeat(100));
  let visits = 0;
  const observed = withBody(part, body, {
    ...body,
    children: new Proxy(body.children, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
        return Reflect.get(target, key, receiver);
      },
    }),
  });
  const probe = (a: number, b: number, x = 1) => {
    visits = 0;
    return pictureRangeRefusal(observed, point(ps[a]!, x), point(ps[b]!, 2), a, b, null);
  };
  findNode(observed, ps[0]!.id);
  carriedFieldDepth(observed, ps[0]!.id);
  expect(probe(61, 159)).toBeNull();
  expect(visits).toBe(101);
  expect(probe(61, 159)).toBeNull();
  expect(visits).toBe(2);
  expect(probe(63, 154, 2)).toBeNull();
  expect(visits).toBe(2);
  expect(probe(61, 160)).toBeNull();
  expect(visits).toBe(3);
  expect(probe(0, 59)).toBeNull();
  expect(probe(0, 59)).toBeNull();
  expect(visits).toBe(2);
  expect(withFieldResultsMode('editable', () => probe(0, 59))).toBeUndefined();
  expect(probe(0, 160)).toBeUndefined();
  expect(probe(0, 159)).toBeUndefined();
  expect(visits).toBe(0);
});

// A range bookmark with one marker at each edge of a body paragraph.
// w:bookmarkStart (CT_Bookmark, §17.13.6.2), w:bookmarkEnd (CT_MarkupRange, §17.13.6.1).
const start = (i: number, name = 'Mark' + i) =>
  '<w:bookmarkStart w:id="' + i + '" w:name="' + name + '"/>';
const end = (i: number) => '<w:bookmarkEnd w:id="' + i + '"/>';
const marked = (i: number, content = run('word'), name?: string) =>
  p(start(i, name) + content + end(i));

test('picture replacement agrees with the full bookmark plan at each boundary', () => {
  const { part, paragraphs: ps } = source(
    text + marked(1, run('a😀') + run('b')) + marked(2) + marked(3) + text + caption
  );
  expect(listBookmarkPairs(part)).toHaveLength(3);
  // First prime a large interval, then move either endpoint into a previous interior paragraph.
  for (const [a, b] of [
    [0, 5],
    [1, 3],
    [0, 2],
    [2, 5],
    [1, 4],
    [1, 2],
  ] as const) {
    const selected = ps.slice(a, b + 1);
    for (const x of [0, 1, 2, 4]) {
      for (let y = 0; y <= paragraphOffsetIndex(ps[b]!).length; y++) {
        const expected = complete(part, selected, x, y);
        const actual = pictureRangeRefusal(part, point(ps[a]!, x), point(ps[b]!, y), a, b, null);
        expect({ a, b, x, y, actual }).toEqual({ a, b, x, y, actual: expected });
      }
    }
  }
});

test('ambiguous bookmark pairs and nonliteral ranges keep the complete preview', () => {
  for (const [before, middle, after] of [
    ['', p(start(1) + run('word')), ''],
    ['', p(start(1) + run('word') + end(2)), ''],
    ['', p(start(1) + run('x') + start(2) + end(1) + run('y') + end(2)), ''],
    ['', marked(1, ''), ''],
    ['', marked(1, run('')), ''],
    ['', marked(1, run('x'), ''), ''],
    ['', marked(1, run('x'), 'x'.repeat(257)), ''],
    ['', marked(1, seq + run('x')), ''],
    ['', marked(1), marked(2, run('y'), 'MARK1')],
    [p(start(1, 'other') + run('a')), marked(1), ''],
    ['', p(start(1) + run('a')) + p(run('b') + end(1)), ''],
  ] as const) {
    const { part, paragraphs: ps } = source(before + text + middle + text + after);
    const a = before ? 1 : 0,
      b = ps.length - 1 - (after ? 1 : 0);
    expect(
      pictureRangeRefusal(part, point(ps[a]!, 1), point(ps[b]!, 1), a, b, null)
    ).toBeUndefined();
  }
});

test('moving an endpoint through bookmarked text visits only the two selected boundaries', () => {
  for (const count of [40, 512, 4096]) {
    const {
      part,
      body,
      paragraphs: ps,
    } = source(Array.from({ length: count }, (_, i) => marked(i)).join(''));
    let visits = 0;
    const observed = withBody(part, body, {
      ...body,
      children: new Proxy(body.children, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
          return Reflect.get(target, key, receiver);
        },
      }),
    });
    findNode(observed, ps[0]!.id);
    carriedFieldDepth(observed, ps[0]!.id);
    const pairs = listBookmarkPairs(observed);
    expect(pairs).toHaveLength(count);
    visits = 0;
    const probe = (a: number, b: number, x: number, y: number) =>
      pictureRangeRefusal(observed, point(ps[a]!, x), point(ps[b]!, y), a, b, null);
    expect(probe(0, count - 1, 1, 1)).toBeNull();
    expect(visits).toBeLessThanOrEqual(count + 2);
    for (let i = 1; i < 10; i++) {
      visits = 0;
      expect(probe(i, count - 1 - i, i % 5, (i + 2) % 5)).toBeNull();
      expect(visits).toBe(2);
    }
    expect(listBookmarkPairs(observed)).toBe(pairs);
    expect(withFieldResultsMode('editable', () => probe(0, count - 1, 1, 1))).toBeUndefined();
  }
});

test('moving across whole bookmarks keeps the shared pair list', () => {
  const { part, paragraphs: ps } = source(Array.from({ length: 48 }, (_, i) => marked(i)).join(''));
  const pairs = listBookmarkPairs(part);
  for (let i = 0; i < 12; i++) {
    expect(
      pictureRangeRefusal(part, point(ps[i]!, 0), point(ps[47 - i]!, 4), i, 47 - i, null)
    ).toBeNull();
  }
  expect(listBookmarkPairs(part) === pairs).toBe(true);
});

test('older undo roots release their picture bookmark index', () => {
  const xml = Array.from({ length: 10 }, (_, i) => marked(i)).join('');
  const history = Array.from({ length: 9 }, () => source(xml));
  const probe = (version: number, last: number) => {
    const { part, paragraphs: ps } = history[version]!;
    expect(
      pictureRangeRefusal(part, point(ps[0]!, 1), point(ps[last]!, 1), 0, last, null)
    ).toBeNull();
  };
  const lists = spyOn(bookmarks, 'listBookmarkPairs');
  try {
    for (let i = 0; i < history.length; i++) probe(i, 6);
    lists.mockClear();
    // Extend the interval to a bookmark outside the previous selection.
    probe(8, 7);
    expect(lists.mock.calls).toHaveLength(0);
    probe(0, 7);
    expect(lists.mock.calls).toHaveLength(1);
    expect(lists.mock.calls[0]![0]).toBe(history[0]!.part);
    probe(0, 8);
    expect(lists.mock.calls).toHaveLength(1);
  } finally {
    lists.mockRestore();
  }
});

test('the endpoint plan keeps only partially selected bookmark pairs', () => {
  const { part, paragraphs: ps } = source(marked(0) + text + marked(2) + text);
  const probe = spyOn(preview, 'previewRangeDeletion');
  try {
    for (const [x, y, b] of [
      [0, 2, 2],
      [2, 4, 2],
      [2, 2, 2],
      [2, 1, 3],
    ] as const) {
      probe.mockClear();
      expect(pictureRangeRefusal(part, point(ps[0]!, x), point(ps[b]!, y), 0, b, null)).toBeNull();
      expect(probe.mock.calls).toHaveLength(1);
      const [scope, ops] = probe.mock.calls[0]!;
      const body = scope.root.children.find((child) => child.kind === 'body');
      if (body?.kind !== 'body') throw Error('missing preview body');
      const markerIds = body.children.flatMap((p) =>
        p.children
          .filter((c) => c.kind === 'bookmarkStart' || c.kind === 'bookmarkEnd')
          .map((c) => c.id)
      );
      const selected = [...(x === 0 ? [] : [0]), ...(b === 2 && y !== 4 ? [2] : [])];
      expect(markerIds).toEqual(
        selected.flatMap((i) => [ps[i]!.children[0]!.id, ps[i]!.children.at(-1)!.id])
      );
      expect(ops.map((op) => op.op)).toEqual(['deleteText', 'deleteText', 'joinParagraphs']);
    }
  } finally {
    probe.mockRestore();
  }
});

// Direct formatting in w:pPr (CT_PPr, §17.3.1.26) and w:rPr (CT_RPr, §17.3.2.28).
const bold = (text: string) =>
  '<w:r><w:rPr><w:b/><w:sz w:val="28"/></w:rPr><w:t>' + text + '</w:t></w:r>';
const props = (inner: string, pPr: string) => '<w:p><w:pPr>' + pPr + '</w:pPr>' + inner + '</w:p>';
const styles = [
  '<w:pStyle w:val="Heading1"/>',
  '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr><w:ind w:left="720"/>',
  '<w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:pBdr><w:top w:val="single"/></w:pBdr>',
  '<w:jc w:val="center"/><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr>',
];

test('formatted paragraphs and runs agree with the entire plan at every boundary', () => {
  const formattedSeq = '<w:fldSimple w:instr=" SEQ Figure ">' + bold('12') + '</w:fldSimple>';
  const middles = [
    ...styles.map((style) => props(run('a') + bold('b'), style)),
    props('', styles[0]!),
    p(bold('x') + formattedSeq + bold(' end')),
    props(start(7) + bold('word') + end(7), styles[1]!),
  ];
  const edges = [
    text,
    props(bold('Ab') + run('c'), styles[3]!),
    caption,
    props(start(8) + bold('end') + end(8), styles[0]!),
  ];
  let refusals = 0,
    allowed = 0;
  for (const first of edges.slice(0, 2)) {
    for (const last of edges) {
      const { part, paragraphs: ps } = source(first + middles.join('') + last);
      const b = ps.length - 1;
      for (const x of [0, 1, 2, 3]) {
        for (let y = 0; y <= paragraphOffsetIndex(ps[b]!).length; y++) {
          const expected = complete(part, ps, x, y);
          const actual = pictureRangeRefusal(part, point(ps[0]!, x), point(ps[b]!, y), 0, b, null);
          expect({ first, last, x, y, actual }).toEqual({ first, last, x, y, actual: expected });
          if (expected) refusals++;
          else allowed++;
        }
      }
    }
  }
  expect(allowed).toBeGreaterThan(0);
  expect(refusals).toBeGreaterThan(0);
});

test('hidden, revised, sectioned and unknown properties keep the full selection plan', () => {
  const date = ' w:id="9" w:author="A" w:date="2026-01-01T00:00:00Z"';
  const blocked = [
    // w:vanish (§17.3.2.41), w:specVanish (§17.3.2.36), w:webHidden (§17.3.2.44).
    ...['<w:vanish/>', '<w:specVanish/>', '<w:webHidden/>'].map(
      (rPr) => '<w:p><w:r><w:rPr>' + rPr + '</w:rPr><w:t>x</w:t></w:r></w:p>'
    ),
    // w:rPrChange (§17.13.5.31), w:pPrChange (§17.13.5.29), w:sectPr (§17.6.18).
    '<w:p><w:r><w:rPr><w:b/><w:rPrChange' +
      date +
      '><w:rPr/></w:rPrChange></w:rPr><w:t>x</w:t></w:r></w:p>',
    props(run('x'), '<w:pPrChange' + date + '><w:pPr/></w:pPrChange>'),
    props(run('x'), '<w:sectPr/>'),
    // w:framePr (§17.3.1.11), numbering and paragraph mark revisions (§17.13.5.19, §17.13.5.20).
    props(run('x'), '<w:framePr w:w="100"/>'),
    props(run('x'), '<w:numPr><w:numId w:val="1"/><w:ins' + date + '/></w:numPr>'),
    props(run('x'), '<w:rPr><w:ins' + date + '/></w:rPr>'),
    props(run('x'), '<w:rPr><w:del' + date + '/></w:rPr>'),
    // A property with an unexpected child, a foreign element, and nontext run content.
    props(run('x'), '<w:jc w:val="left"><w:b/></w:jc>'),
    props(run('x'), '<w:constructor/>'),
    props(run('x'), '<w:toString><w:b/></w:toString>'),
    props(run('x'), '<w:futureProp/>'),
    '<w:p><w:r><w:rPr><w14:glow xmlns:w14="urn:x"/></w:rPr><w:t>x</w:t></w:r></w:p>',
    '<w:p><w:r><w:rPr><w:b/></w:rPr><w:tab/><w:t>x</w:t></w:r></w:p>',
    '<w:p><w:r><w:rPr><w:b/></w:rPr></w:r></w:p>',
    props(start(1) + run('x') + end(1), '<w:vanish/>'),
  ];
  for (const middle of blocked) {
    const { part, paragraphs: ps } = source(text + middle + text);
    expect({
      middle,
      refusal: pictureRangeRefusal(part, point(ps[0]!, 1), point(ps[2]!, 1), 0, 2, null),
    }).toEqual({
      middle,
      refusal: undefined,
    });
  }
  // A hidden or revised first paragraph also keeps the full plan.
  for (const first of blocked.slice(0, 5)) {
    const { part, paragraphs: ps } = source(first + text + text);
    expect(
      pictureRangeRefusal(part, point(ps[0]!, 0), point(ps[2]!, 1), 0, 2, null)
    ).toBeUndefined();
  }
});

test('whole and partial heading bookmarks keep their paragraph properties in the preview', () => {
  const title = (i: number) => props(start(i, '_Toc' + i) + bold('word') + end(i), styles[0]!);
  const { part, paragraphs: ps } = source(title(0) + text + title(2) + caption);
  const probe = spyOn(preview, 'previewRangeDeletion');
  try {
    for (const [x, y, b] of [
      [0, 4, 2],
      [0, 2, 2],
      [2, 4, 2],
      [2, 2, 2],
      [2, 4, 3],
    ] as const) {
      const expected = complete(part, ps.slice(0, b + 1), x, y);
      probe.mockClear();
      expect(pictureRangeRefusal(part, point(ps[0]!, x), point(ps[b]!, y), 0, b, null)).toBe(
        expected
      );
      expect(probe.mock.calls).toHaveLength(1);
      const [scope] = probe.mock.calls[0]!;
      const body = scope.root.children.find((child) => child.kind === 'body');
      if (body?.kind !== 'body') throw Error('missing body');
      expect(body.children).toHaveLength(2);
      const check = (at: number, i: number, whole: boolean) => {
        const nodes = body.children[at]!.children;
        const original = ps[i]!.children;
        expect(nodes[0]).toBe(original[0]!);
        expect(nodes.map((c) => c.id)).toEqual(
          (whole ? [original[0]!, original[2]!] : original).map((c) => c.id)
        );
      };
      check(0, 0, x === 0);
      if (b === 2) check(1, b, y === 4);
    }
  } finally {
    probe.mockRestore();
  }
});
