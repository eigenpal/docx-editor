// A comment (`w:comment`, CT_Comment, ECMA-376 Part 1 §17.13.4.2) travels with the text it is
// on, with its replies and its resolved state, and is a new comment where it lands.

import { describe, expect, test } from 'bun:test';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import { readOoxmlPackage, writeOoxmlPackage } from '../package/ooxml-package.ts';
import { extractFragmentPackage } from '../store/clipboard-fragment-extract.ts';
import type { FragmentTrust } from '../store/clipboard-travel-parts.ts';
import { fullBodyCoverage, R } from './clipboard-fragment-fixtures.ts';
import {
  NS,
  all,
  attr,
  blank,
  copyBody,
  doc,
  para,
  pasteInto,
  targetOf,
  text,
  type Doc,
} from './clipboard-round-trip-fixture.ts';

const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const EXTENDED = 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended';
const start = (id: number) => `<w:commentRangeStart w:id="${id}"/>`;
const end = (id: number) =>
  `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
const comment = (id: number, author: string, value: string) =>
  `<w:comment w:id="${id}" w:author="${author}" w:date="2024-01-02T03:04:05Z" w:initials="X">` +
  `<w:p w14:paraId="0000000${id}">${text(value)}</w:p></w:comment>`;

/** A resolved thread of comment 1 and its reply 2 on `Beta`, and comment 3 on `Gamma`. */
const commented: Doc = {
  body:
    para(`${text('Alpha ')}${start(1)}${start(2)}${text('Beta')}${end(1)}${end(2)}`) +
    para(`${start(3)}${text('Gamma')}${end(3)}`),
  rels: [
    ['rC', 'comments', 'comments.xml'],
    ['rE', EXTENDED, 'commentsExtended.xml'],
  ],
  files: {
    'word/comments.xml':
      `<w:comments ${NS}>${comment(1, 'Ada', 'Question')}${comment(2, 'Ben', 'Answer')}` +
      `${comment(3, 'Cam', 'Other')}</w:comments>`,
    'word/commentsExtended.xml':
      `<w15:commentsEx ${NS}><w15:commentEx w15:paraId="00000001" w15:done="1"/>` +
      '<w15:commentEx w15:paraId="00000002" w15:paraIdParent="00000001" w15:done="1"/>' +
      '<w15:commentEx w15:paraId="00000003" w15:done="0"/></w15:commentsEx>',
  },
  types: {
    '/word/comments.xml': `${WML}.comments+xml`,
    '/word/commentsExtended.xml': `${WML}.commentsExtended+xml`,
  },
};

/** The comments of `pkg`: id, author, text, whether resolved, and the text of the parent. */
function comments(pkg: OoxmlPackage) {
  const byType = (type: string) => {
    const id = (pkg.relationships.get(pkg.mainDocumentPart) ?? []).find(
      (record) => record.type === type
    )?.id;
    return id === undefined ? undefined : pkg.parts.get(targetOf(pkg, id)!)?.root;
  };
  const part = byType(`${R}/comments`);
  const extended = byType(EXTENDED);
  const list = part ? all([part], 'comment') : [];
  const key = (node: (typeof list)[number]) => attr(all([node], 'p').at(-1)!, 'paraId')!;
  const valueOf = (node: (typeof list)[number]) =>
    all([node], 't')
      .flatMap(({ children }) => children)
      .map((child) => (child.kind === 'textValue' ? child.value : ''))
      .join('');
  const records = extended ? all([extended], 'commentEx') : [];
  return list.map((node) => {
    const record = records.find((candidate) => attr(candidate, 'paraId') === key(node));
    const parent = record && attr(record, 'paraIdParent');
    return {
      id: attr(node, 'id')!,
      paraId: key(node),
      author: attr(node, 'author'),
      text: valueOf(node),
      done: record ? attr(record, 'done') === '1' : false,
      parent: list.filter((candidate) => key(candidate) === parent).map(valueOf)[0],
    };
  });
}
const THREAD = [
  { author: 'Ada', text: 'Question', done: true, parent: undefined },
  { author: 'Ben', text: 'Answer', done: true, parent: 'Question' },
  { author: 'Cam', text: 'Other', done: false, parent: undefined },
];
const withoutIds = (pkg: OoxmlPackage) =>
  comments(pkg).map(({ id: _id, paraId: _paraId, ...rest }) => rest);
const marks = (nodes: Parameters<typeof all>[0]) =>
  ['commentRangeStart', 'commentRangeEnd', 'commentReference'].map((name) =>
    all(nodes, name).map((node) => attr(node, 'id'))
  );

describe('comments on the clipboard', () => {
  for (const trust of ['own', 'foreign'] as const satisfies readonly FragmentTrust[])
    test(`${trust}: a thread keeps its authors, order, and resolved state`, () => {
      const { pkg, blocks } = pasteInto(blank(), copyBody(doc(commented)), trust);
      expect(withoutIds(pkg)).toEqual(THREAD);
      const ids = comments(pkg).map(({ id }) => id);
      expect(marks(blocks)).toEqual([ids, ids, ids]);
      const reread = readOoxmlPackage(writeOoxmlPackage(pkg));
      expect(reread.ok && withoutIds(reread.package)).toEqual(THREAD);
    });

  test('each paste makes new comments, also in the document they came from', () => {
    const source = doc(commented);
    const bytes = copyBody(source);
    const twice = pasteInto(pasteInto(source, bytes, 'own').pkg, bytes, 'own').pkg;
    expect(withoutIds(twice)).toEqual([...THREAD, ...THREAD, ...THREAD]);
    expect(new Set(comments(twice).map(({ id }) => id)).size).toBe(9);
    expect(new Set(comments(twice).map(({ paraId }) => paraId)).size).toBe(9);
  });

  test('a copy of part of the range leaves the comment behind, and its marks', () => {
    const source = doc(commented);
    const whole = fullBodyCoverage(source);
    const copied = extractFragmentPackage(source, { ...whole, startOffset: 8 });
    if (!copied.ok) throw new Error(copied.reason);
    const { pkg, blocks } = pasteInto(blank(), copied.bytes, 'own');
    expect(withoutIds(pkg)).toEqual([THREAD[2]!]);
    const ids = comments(pkg).map(({ id }) => id);
    expect(marks(blocks)).toEqual([ids, ids, ids]);
  });

  test('a copy beside the range takes no comment, and a copy of the exact range does', () => {
    const source = doc(commented);
    const [first] = fullBodyCoverage(source).paragraphIds;
    const copied = (startOffset: number, endOffset: number) => {
      const only = {
        ...fullBodyCoverage(source),
        paragraphIds: [first!],
        coveredParagraphIds: [first!],
        startOffset,
        endOffset,
        lastMarkCovered: false,
      };
      const fragment = extractFragmentPackage(source, only);
      if (!fragment.ok) throw new Error(fragment.reason);
      return withoutIds(pasteInto(blank(), fragment.bytes, 'own').pkg);
    };
    expect(copied(0, 3)).toEqual([]);
    expect(copied(0, 6)).toEqual([]);
    expect(copied(0, 8)).toEqual([]);
    expect(copied(6, 10)).toEqual(THREAD.slice(0, 2));
  });

  test('a comment on the copied text stays when a control beside the text holds its end mark', () => {
    const control = `<w:sdt><w:sdtPr/><w:sdtContent>${end(3)}${text('Ada')}</w:sdtContent></w:sdt>`;
    const link = `<w:hyperlink w:anchor="a">${control}</w:hyperlink>`;
    const source = doc({ ...commented, body: para(`${start(3)}${text('Bob')}${link}`) });
    const copied = extractFragmentPackage(source, { ...fullBodyCoverage(source), endOffset: 3 });
    if (!copied.ok) throw new Error(copied.reason);
    const { pkg, blocks } = pasteInto(blank(), copied.bytes, 'own');
    expect(withoutIds(pkg)).toEqual([THREAD[2]!]);
    const ids = comments(pkg).map(({ id }) => id);
    expect(marks(blocks)).toEqual([ids, ids, ids]);
    expect([...all(blocks, 'sdt'), ...all(blocks, 'hyperlink')]).toEqual([]);
  });

  test('a header takes the text without the comments', () => {
    const target = doc({
      body: para(''),
      rels: [['rH', 'header', 'header1.xml']],
      files: { 'word/header1.xml': `<w:hdr ${NS}>${para('')}</w:hdr>` },
      types: { '/word/header1.xml': `${WML}.header+xml` },
    });
    const { pkg, blocks } = pasteInto(target, copyBody(doc(commented)), 'own', '/word/header1.xml');
    expect(comments(pkg)).toEqual([]);
    expect(marks(blocks)).toEqual([[], [], []]);
    expect(all(blocks, 't')).toHaveLength(3);
  });

  test('a mark in a pasted fragment without its comment goes', () => {
    const orphan = doc({
      body: para(
        `${start(7)}<w:commentRangeEnd w:id="7"/><w:r><w:commentReference w:id="7"/><w:t>Text</w:t></w:r>`
      ),
    });
    const { pkg, blocks } = pasteInto(doc(commented), copyBody(orphan), 'foreign');
    expect(marks(blocks)).toEqual([[], [], []]);
    expect(comments(pkg)).toHaveLength(3);
    expect(all(blocks, 't')).toHaveLength(1);
  });
});
