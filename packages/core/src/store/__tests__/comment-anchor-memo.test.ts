// Comment anchors memoize the marker-carrying paragraphs per immutable node, so an anchor pass
// after an edit re-walks only the changed path. The oracle is the export path, which keeps a
// memo-free walk: after every edit the two must agree exactly.

import { describe, expect, test } from 'bun:test';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { collectReviewItems } from '../store/review-reads.ts';
import { withFieldResultsMode } from '../package/field-result-mode.ts';
import { readOoxmlPart } from '../package/ooxml-tree.ts';
import { createCommentScanBudget } from '../package/comment-lifecycle-scan.ts';
import {
  collectOwnerCommentSpans,
  commentAnchorsOfStory,
  commentAnchorsOfStoryTransient,
} from '../store/comment-reads.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function partOf(body: string): OoxmlPart {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const plain = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const marked = (id: string, text: string) =>
  `<w:p><w:commentRangeStart w:id="${id}"/><w:r><w:t>${text}</w:t></w:r>` +
  `<w:commentRangeEnd w:id="${id}"/></w:p>`;
const openOnly = (id: string, text: string) =>
  `<w:p><w:commentRangeStart w:id="${id}"/><w:r><w:t>${text}</w:t></w:r></w:p>`;

const bodyOf = (part: OoxmlPart) => part.root.children[0] as OoxmlElement;

/** A copy-on-write edit: new root and body, every other node shared by reference. */
function withBodyChildren(part: OoxmlPart, children: readonly OoxmlNode[]): OoxmlPart {
  const body = { ...bodyOf(part), children };
  return { ...part, root: { ...part.root, children: [body] } as OoxmlElement };
}

function expectOracle(part: OoxmlPart): void {
  const anchors = commentAnchorsOfStory(part);
  expect(anchors).toEqual(commentAnchorsOfStoryTransient(part));
  const { spans, truncated } = collectOwnerCommentSpans(part.root, createCommentScanBudget());
  expect(truncated).toBe(false);
  const pairs = anchors.filter((a) => !a.orphaned);
  expect(spans.size).toBe(pairs.length);
  for (const { commentId, start, end } of pairs) {
    expect(spans.get(commentId)).toEqual({
      startParagraphId: start.paragraphId,
      startOffset: start.offset,
      endParagraphId: end.paragraphId,
      endOffset: end.offset,
    });
  }
}

describe('memoized comment anchors', () => {
  const start = (id: string, extra = '') => `<w:commentRangeStart w:id="${id}"${extra}/>`;
  const end = (id: string, extra = '') => `<w:commentRangeEnd w:id="${id}"${extra}/>`;
  const wrap = (body: string) => `<w:customXml w:element="hours">${body}</w:customXml>`;

  const reference = (id: string) => `<w:r><w:commentReference w:id="${id}"/></w:r>`;

  test('a lone reference uses its exact position inside a run', () => {
    const run =
      '<w:r><w:t>A\u{1f600}</w:t><w:tab/><w:commentReference w:id="14"/><w:t>B</w:t></w:r>';
    const part = partOf(plain('First') + `<w:p>${wrap(run)}</w:p>`);
    const paragraphId = bodyOf(part).children[1]!.id;
    const point = { paragraphId, offset: 4 };
    expectOracle(part);
    expect(commentAnchorsOfStory(part)).toEqual([
      {
        commentId: '14',
        partName: part.name,
        start: point,
        end: point,
        orphaned: false,
        referenceOnly: true,
      },
    ]);
  });

  test('a range takes priority over a reference before or after it', () => {
    const part = partOf(
      `<w:p>${reference('1')}${reference('2')}</w:p>` +
        start('1') +
        plain('north') +
        end('1') +
        marked('3', 'east') +
        `<w:p>${reference('3')}${reference('4')}</w:p>`
    );
    expectOracle(part);
    expect(commentAnchorsOfStory(part)).toMatchObject([
      { commentId: '2', start: { offset: 0 }, end: { offset: 0 }, orphaned: false },
      { commentId: '1', start: { offset: 0 }, end: { offset: 5 }, orphaned: false },
      { commentId: '3', start: { offset: 0 }, end: { offset: 4 }, orphaned: false },
      { commentId: '4', start: { offset: 0 }, end: { offset: 0 }, orphaned: false },
    ]);
  });

  test('a reference does not replace a missing range end or select unrelated text', () => {
    const part = partOf(openOnly('1', 'north') + `<w:p>${reference('1')}</w:p>`);
    expectOracle(part);
    expect(commentAnchorsOfStory(part)).toMatchObject([
      { commentId: '1', start: { paragraphId: bodyOf(part).children[0]!.id }, orphaned: true },
    ]);
  });

  test('references at the same offset keep distinct ids in an empty paragraph', () => {
    const part = partOf(`<w:p>${reference('2')}${reference('1')}</w:p>`);
    expectOracle(part);
    const point = { paragraphId: bodyOf(part).children[0]!.id, offset: 0 };
    expect(commentAnchorsOfStory(part)).toEqual(
      ['2', '1'].map((commentId) => ({
        commentId,
        partName: part.name,
        start: point,
        end: point,
        orphaned: false,
        referenceOnly: true,
      }))
    );
  });

  test('repeated references without a range have no unique position', () => {
    const part = partOf(`<w:p>${reference('1')}<w:r><w:t>north</w:t></w:r>${reference('1')}</w:p>`);
    expectOracle(part);
    expect(commentAnchorsOfStory(part)).toEqual([]);
  });

  test('a reference after a field follows the length of its displayed result', () => {
    const field =
      '<w:fldSimple w:instr=" MERGEFIELD Name "><w:r><w:t>Name</w:t></w:r></w:fldSimple>';
    const part = partOf(`<w:p>${field}${reference('9')}</w:p>`);
    for (const mode of ['atomic', 'editable', 'atomic'] as const) {
      withFieldResultsMode(mode, () => {
        expectOracle(part);
        const offset = mode === 'atomic' ? 1 : 4;
        expect(commentAnchorsOfStory(part)).toMatchObject([
          { commentId: '9', start: { offset }, end: { offset }, orphaned: false },
        ]);
      });
    }
  });

  test('switching field views cannot turn an inaccessible range into a point', () => {
    const field = (result: string) =>
      `<w:fldSimple w:instr=" MERGEFIELD Name ">${result}</w:fldSimple>`;
    const run = '<w:r><w:t>Name</w:t></w:r>';
    const part = partOf(
      `<w:p>${field(run + reference('2'))}</w:p>` +
        `<w:p>${field(start('1') + run + end('1'))}${reference('1')}</w:p>`
    );
    for (const mode of ['atomic', 'editable', 'atomic'] as const) {
      withFieldResultsMode(mode, () => {
        expectOracle(part);
        const anchors = commentAnchorsOfStory(part);
        if (mode === 'atomic') expect(anchors).toEqual([]);
        else {
          expect(anchors).toMatchObject([
            { commentId: '2', start: { offset: 4 }, end: { offset: 4 }, orphaned: false },
            { commentId: '1', start: { offset: 0 }, end: { offset: 4 }, orphaned: false },
          ]);
        }
      });
    }
  });

  function auxiliary(root: string, name: string, body: string): OoxmlPart {
    const read = readOoxmlPart(`<w:${root} xmlns:w="${W}">${body}</w:${root}>`, {
      name,
      contentType: 'application/xml',
    });
    if (!read.ok) throw new Error(read.reason);
    return read.part;
  }

  test('a reference in the comment body cannot replace the range in the document', () => {
    const storyPart = partOf(marked('7', 'north'));
    const commentsPart = auxiliary(
      'comments',
      '/word/comments.xml',
      `<w:comment w:id="7" w:author="Sam"><w:p>${reference('7')}` +
        '<w:ins w:id="8" w:author="Sam"><w:r><w:t>When?</w:t></w:r></w:ins></w:p></w:comment>'
    );
    const items = collectReviewItems({ storyPart, commentsPart });
    expect(items.find((i) => i.kind === 'comment')?.range).toMatchObject({
      partName: storyPart.name,
      start: { offset: 0 },
      end: { offset: 5 },
    });
    expect(items.some((i) => i.kind === 'revision')).toBe(true);
    expectOracle(commentsPart);
    expect(commentAnchorsOfStory(commentsPart)).toEqual([]);
  });

  test('a later point in the header leaves a complete body range in the combined queue', () => {
    const storyPart = partOf(marked('7', 'north'));
    const header = auxiliary('hdr', '/word/header1.xml', `<w:p>${reference('7')}</w:p>`);
    const commentsPart = auxiliary(
      'comments',
      '/word/comments.xml',
      `<w:comment w:id="7" w:author="Sam">${plain('When?')}</w:comment>`
    );
    const items = collectReviewItems({ storyPart, furnitureParts: [header], commentsPart });
    expect(items).toMatchObject([{ kind: 'comment', range: { partName: storyPart.name } }]);
    expect(commentAnchorsOfStory(header)).toMatchObject([
      { commentId: '7', partName: header.name, orphaned: false },
    ]);
  });

  test('complete pairs outrank lone references, which outrank incomplete ranges', () => {
    const commentsPart = auxiliary(
      'comments',
      '/word/comments.xml',
      `<w:comment w:id="7" w:author="Sam">${plain('When?')}</w:comment>`
    );
    const point = `<w:p>${reference('7')}</w:p>`;
    const pair = `<w:p>${start('7')}${end('7')}${reference('7')}</w:p>`;
    const incomplete = openOnly('7', 'south');
    for (const [body, extra, preferBody] of [
      [pair, point, true],
      [point, pair, false],
      [point, incomplete, true],
      [incomplete, point, false],
    ] as const) {
      const storyPart = partOf(body);
      const header = auxiliary('hdr', '/word/header1.xml', extra);
      const items = collectReviewItems({ storyPart, furnitureParts: [header], commentsPart });
      expect(items).toMatchObject([
        {
          kind: 'comment',
          orphaned: false,
          range: { partName: preferBody ? storyPart.name : header.name },
        },
      ]);
    }
  });

  test('a range in another note cannot move a reference in this note', () => {
    const part = auxiliary(
      'footnotes',
      '/word/footnotes.xml',
      `<w:footnote w:id="1"><w:p>${reference('1')}</w:p></w:footnote>` +
        `<w:footnote w:id="2">${marked('1', 'east')}</w:footnote>`
    );
    const anchors = commentAnchorsOfStory(part);
    expect(anchors).toEqual(commentAnchorsOfStoryTransient(part));
    expect(anchors.map((a) => a.end.offset)).toEqual([0, 4]);
    expect(anchors[0]!.start.paragraphId).not.toEqual(anchors[1]!.start.paragraphId);
  });

  test('the owner and the review list choose the first of two points in separate notes', () => {
    const notes = auxiliary(
      'footnotes',
      '/word/footnotes.xml',
      `<w:footnote w:id="1"><w:p>${reference('1')}</w:p></w:footnote>` +
        `<w:footnote w:id="2"><w:p><w:r><w:t>B</w:t></w:r>${reference('1')}</w:p></w:footnote>`
    );
    const commentsPart = auxiliary(
      'comments',
      '/word/comments.xml',
      `<w:comment w:id="1" w:author="Sam">${plain('When?')}</w:comment>`
    );
    const { spans } = collectOwnerCommentSpans(notes.root, createCommentScanBudget());
    expect(spans.get('1')?.startOffset).toBe(0);
    expect(collectReviewItems({ storyPart: notes, commentsPart })).toMatchObject([
      { kind: 'comment', range: { start: { offset: 0 }, end: { offset: 0 } } },
    ]);
  });

  test('a point in a later note cannot displace an earlier pair during thread lookup', () => {
    const part = auxiliary(
      'footnotes',
      '/word/footnotes.xml',
      `<w:footnote w:id="1">${marked('1', 'east')}</w:footnote>` +
        `<w:footnote w:id="2"><w:p>${reference('1')}</w:p></w:footnote>`
    );
    const { spans, truncated } = collectOwnerCommentSpans(part.root, createCommentScanBudget());
    expect(truncated).toBe(false);
    expect(spans.get('1')).toMatchObject({ startOffset: 0, endOffset: 4 });
  });

  test('displaced and ordinary markers cover the enclosed paragraphs in source order', () => {
    const part = partOf(
      plain('before') +
        start('1') +
        start('2', ' w:displacedByCustomXml="next"') +
        wrap(plain('First') + marked('3', 'Inside') + plain('Last')) +
        end('2', ' w:displacedByCustomXml="prev"') +
        end('1') +
        plain('after')
    );
    expectOracle(part);
    const wrapper = bodyOf(part).children[3] as OoxmlElement;
    const [first, middle, last] = wrapper.children;
    const anchors = commentAnchorsOfStory(part);
    expect(anchors.map((a) => a.commentId)).toEqual(['3', '2', '1']);
    expect(anchors[0]?.start).toEqual({ paragraphId: middle!.id, offset: 0 });
    for (const anchor of anchors.slice(1)) {
      expect(anchor.orphaned).toBe(false);
      expect(anchor.start).toEqual({ paragraphId: first!.id, offset: 0 });
      expect(anchor.end).toEqual({ paragraphId: last!.id, offset: 4 });
    }
  });

  test('one marker can sit in a paragraph and the other outside a table or control', () => {
    const text = '<w:r><w:t>abc</w:t><w:tab/></w:r>';
    const cell = `<w:p>${text}${end('1')}${start('2')}${text}</w:p>`;
    const table = `<w:tbl><w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>`;
    const part = partOf(
      start('1') + wrap(`<w:sdt><w:sdtContent>${table}</w:sdtContent></w:sdt>`) + end('2')
    );
    expectOracle(part);
    expect(commentAnchorsOfStory(part)).toMatchObject([
      { commentId: '1', start: { offset: 0 }, end: { offset: 4 }, orphaned: false },
      { commentId: '2', start: { offset: 4 }, end: { offset: 8 }, orphaned: false },
    ]);
  });

  test('reusing the same block markers after an edit looks up the replacement paragraph', () => {
    const part = partOf(start('1') + plain('short') + end('1'));
    const [left, , right] = bodyOf(part).children;
    const donor = bodyOf(partOf(plain('replacement'))).children[0]!;
    const next = withBodyChildren(part, [left!, donor, right!]);
    for (const p of [part, next, part]) {
      expectOracle(p);
      const length = p === part ? 5 : 11;
      expect(commentAnchorsOfStory(p)[0]?.end.offset).toBe(length);
    }
  });

  test('the bounded reader charges the markers and returns no partial ranges', () => {
    const part = partOf(start('1') + plain('hours') + end('1') + plain('after'));
    expectOracle(part);
    // Document, body, start marker, paragraph, run, text, value, end marker.
    const short = createCommentScanBudget(8);
    const result = collectOwnerCommentSpans(part.root, short);
    expect(short.visited).toBe(8);
    expect(result.truncated).toBe(true);
    expect(result.spans.size).toBe(0);
    const exact = createCommentScanBudget(12);
    expect(collectOwnerCommentSpans(part.root, exact).spans.size).toBe(1);
    expect(exact.visited).toBe(12);
  });

  test('a range without enclosed content does not span adjacent paragraphs', () => {
    const part = partOf(plain('before') + start('1') + wrap('') + end('1') + plain('after'));
    expectOracle(part);
    expect(commentAnchorsOfStory(part)).toEqual([]);
  });

  test('tracked wrappers keep block markers on the paragraph they surround', () => {
    const track = (tag: string, body: string, id: number) =>
      `<w:${tag} w:id="${id}" w:author="Sam">${body}</w:${tag}>`;
    for (const tag of ['ins', 'del', 'moveFrom', 'moveTo']) {
      const part = partOf(
        wrap(track(tag, start('7'), 1) + plain('north') + track(tag, end('7'), 2))
      );
      expectOracle(part);
      expect(commentAnchorsOfStory(part)).toMatchObject([
        { commentId: '7', orphaned: false, start: { offset: 0 }, end: { offset: 5 } },
      ]);
    }
  });

  test('a range can start at the end of one wrapper and end inside another', () => {
    const first = wrap(plain('before') + start('9'));
    const last = wrap(end('9') + plain('after'));
    const part = partOf(first + plain('middle') + last);
    expectOracle(part);
    const id = bodyOf(part).children[1]!.id;
    expect(commentAnchorsOfStory(part)).toMatchObject([
      { start: { paragraphId: id, offset: 0 }, end: { paragraphId: id, offset: 6 } },
    ]);
  });

  test('an unmatched marker cannot reach an unrelated comment or a different story', () => {
    const part = auxiliary(
      'footnotes',
      '/word/footnotes.xml',
      `<w:footnote w:id="1">${start('7')}${plain('First')}${marked('9', 'Other')}</w:footnote>` +
        `<w:footnote w:id="2">${plain('Next')}${end('7')}</w:footnote>`
    );
    expectOracle(part);
    const points = commentAnchorsOfStory(part).filter((a) => a.commentId === '7');
    expect(points.map((a) => a.start.offset)).toEqual([0, 4]);
    expect(points[0]!.start.paragraphId).not.toEqual(points[1]!.start.paragraphId);
    for (const point of points) {
      expect(point.orphaned).toBe(true);
      expect(point.end).toEqual(point.start);
    }
  });

  test('text box boundaries stay inside the drawing and never extend the host range', () => {
    const box = `<w:txbxContent>${start('2')}${plain('In box')}${end('2')}</w:txbxContent>`;
    const picture =
      '<w:pict><v:rect xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>' +
      box +
      '</v:textbox></v:rect></w:pict>';
    const part = partOf(start('1') + `<w:p><w:r><w:t>Host</w:t>${picture}</w:r></w:p>` + end('1'));
    expectOracle(part);
    const [inside, outside] = commentAnchorsOfStory(part);
    const host = bodyOf(part).children[1]!.id;
    expect(inside).toMatchObject({ commentId: '2', start: { offset: 0 }, end: { offset: 6 } });
    expect(inside!.start.paragraphId).not.toBe(host);
    expect(outside).toMatchObject({
      commentId: '1',
      start: { paragraphId: host },
      end: { paragraphId: host },
    });
  });

  test('overlapping ends use the field result length for each reading mode', () => {
    // w:fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19).
    const field =
      '<w:fldSimple w:instr=" MERGEFIELD Name "><w:r><w:t>Name</w:t></w:r></w:fldSimple>';
    const ids = Array.from({ length: 512 }, (_, index) => String(index));
    const part = partOf(
      ids.map((id) => start(id)).join('') +
        wrap(`<w:p>${field}</w:p>`) +
        ids.map((id) => end(id)).join('')
    );
    for (const mode of ['atomic', 'editable', 'atomic'] as const) {
      withFieldResultsMode(mode, () => {
        expectOracle(part);
        const anchors = commentAnchorsOfStory(part);
        expect(anchors.map((a) => a.commentId)).toEqual(ids);
        expect(new Set(anchors.map((a) => a.end.offset))).toEqual(
          new Set([mode === 'atomic' ? 1 : 4])
        );
      });
    }
  });

  test('agree with the memo-free walk across edits that share untouched paragraphs', () => {
    const original = partOf(
      plain('one') +
        marked('1', 'two') +
        `<w:tbl><w:tr><w:tc>${openOnly('2', 'cell')}</w:tc></w:tr></w:tbl>` +
        plain('three')
    );
    expectOracle(original);
    const [first, second, table, last] = bodyOf(original).children;
    const donor = bodyOf(partOf(marked('3', 'new') + plain('bare'))).children;

    // A marker appears in a paragraph that had none.
    const added = withBodyChildren(original, [donor[0]!, second!, table!, last!]);
    expectOracle(added);
    expect(commentAnchorsOfStory(added).map((anchor) => anchor.commentId)).toContain('3');

    // A paragraph loses its markers. The unmatched marker in the table stays a point.
    const removed = withBodyChildren(added, [donor[0]!, donor[1]!, table!, last!]);
    expectOracle(removed);
    expect(commentAnchorsOfStory(removed).map((anchor) => anchor.commentId)).not.toContain('1');

    // Paragraphs reorder around an unchanged, memoized table.
    const reordered = withBodyChildren(original, [table!, last!, first!, second!]);
    expectOracle(reordered);
  });
});
