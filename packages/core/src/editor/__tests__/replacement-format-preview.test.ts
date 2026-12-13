import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { findNode, nodeIndexTestRecorder, replaceNode } from '../../store/package/ooxml-edit.ts';
import { replacementFormatOps } from '../surface-replacement-format.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// An editor starts from a validated story. The prefix of a shared sibling is
// checked during validation, but is irrelevant to the formatting of this edit.
function story() {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p>` +
      '<w:r><w:rPr><w:b/></w:rPr><w:t>abc</w:t></w:r>' +
      '<w:r><w:rPr><w:i/></w:rPr><w:t>def</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>unrelated</w:t></w:r></w:p></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!parsed.ok) throw Error(parsed.reason);
  const body = parsed.part.root.children[0];
  if (body?.kind !== 'body') throw Error('Expected the story body');
  const [first, second] = body.children;
  if (first?.kind !== 'paragraph' || second?.kind !== 'paragraph')
    throw Error('Expected two paragraphs');
  let reads = 0;
  const watched = new Proxy(second, {
    get(target, key, receiver) {
      if (key === 'prefix') reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const prepared = replaceNode(parsed.part, second.id, watched);
  if (!prepared.ok) throw Error('Invalid test story');
  expect(reads).toBeGreaterThan(0);
  reads = 0;
  return { paragraphId: first.id, part: prepared.part, reads: () => reads };
}

// w:rPr (CT_RPr, ECMA-376 Part 1 §17.3.2.28) contains w:b and w:i (CT_OnOff,
// §17.3.2.1 and §17.3.2.16). A replacement at the run boundary needs italic
// formatting when the insertion lands in the preceding bold run.
for (const start of [1, 3]) {
  test(`replacement at offset ${start} checks formatting without revalidating the next paragraph`, () => {
    const { paragraphId, part, reads } = story();
    const from = { paragraphId, offset: start };
    const original = findNode(part, paragraphId);
    const counters = nodeIndexTestRecorder();
    const builds = counters.completeBuilds;
    const ops = replacementFormatOps({
      part,
      from,
      to: { paragraphId, offset: start + 1 },
      landing: from,
      length: 1,
      ops: [
        { op: 'deleteText', paragraphId, start, end: start + 1 },
        { op: 'insertText', paragraphId, offset: start, text: 'Z' },
      ],
    });
    if (start === 1) expect(ops).toEqual([]);
    else
      expect(ops).toMatchObject([
        {
          op: 'setRunProperties',
          paragraphId,
          start,
          end: start + 1,
          properties: [{ localName: 'i' }],
        },
      ]);
    expect(reads()).toBe(0);
    expect(findNode(part, paragraphId)).toBe(original);
    expect(counters.completeBuilds).toBe(builds);
  });
}

test('a refused insertion returns the last valid preview index to the story', () => {
  const { paragraphId, part } = story();
  const original = findNode(part, paragraphId);
  const recorder = nodeIndexTestRecorder();
  const before = recorder.completeBuilds;
  const from = { paragraphId, offset: 1 };
  replacementFormatOps({
    part,
    from,
    to: { paragraphId, offset: 2 },
    landing: from,
    length: 1,
    ops: [
      { op: 'deleteText', paragraphId, start: 1, end: 2 },
      { op: 'insertText', paragraphId, offset: 99, text: 'Z' },
    ],
  });
  expect(findNode(part, paragraphId)).toBe(original);
  expect(recorder.completeBuilds).toBe(before);
});
