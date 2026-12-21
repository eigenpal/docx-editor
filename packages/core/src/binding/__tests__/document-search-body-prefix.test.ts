// Find keeps the exact w:body positions before a late container, and keeps a
// capped answer when an edit follows all of its evidence.
//
// Each step compares the session's Find with a complete recomputation. ECMA-376
// Part 1: w:body (CT_Body, §17.2.2) children w:p (CT_P, §17.3.1.22), w:tbl
// (CT_Tbl, §17.4.37), w:sdt (CT_SdtBlock, §17.5.2.29) and w:bookmarkStart
// (CT_Bookmark, §17.13.6.2); text in w:t (CT_Text, §17.3.3.31); text box
// content txbxContent (CT_TxbxContent, §20.4.2.38).

import { describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openTreeSession, type TreeDocxSession } from '../index.ts';
import { collectTextMatches } from '../document-search.ts';
import type { DocumentSearchOptions, DocumentSearchResult } from '../document-search.ts';
import * as order from '../body-search-order.ts';
import * as incremental from '../incremental-search.ts';
import { bodyStoryRoot, storyParagraphs } from '../../store/package/story-blocks.ts';
import { withFieldResultsMode } from '../../store/package/field-result-mode.ts';
import { paragraphModelTextOf } from '../../store/store/paragraph-model-text.ts';
import type { OoxmlNode, OoxmlParagraphNode } from '../../store/package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const V = 'urn:schemas-microsoft-com:vml';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:v="${V}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

function open(body: string): TreeDocxSession {
  const result = openTreeSession(docx(body));
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.session;
}

const plain = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const para = (value: string) => `<w:p>${plain(value)}</w:p>`;
const table = (...cells: string[]) =>
  `<w:tbl><w:tr>${cells.map((cell) => `<w:tc>${para(cell)}</w:tc>`).join('')}</w:tr></w:tbl>`;
const control = (...values: string[]) =>
  `<w:sdt><w:sdtPr/><w:sdtContent>${values.map(para).join('')}</w:sdtContent></w:sdt>`;
const marker = '<w:bookmarkStart w:id="90" w:name="mark"/>';

function bodyChildren(session: TreeDocxSession): readonly OoxmlNode[] {
  const root = bodyStoryRoot(session.part());
  if (!root || root.kind === 'textValue') throw new Error('body missing');
  return root.children;
}

function paragraphs(session: TreeDocxSession): OoxmlParagraphNode[] {
  const root = bodyStoryRoot(session.part());
  if (!root) throw new Error('body missing');
  return storyParagraphs(root).filter(
    (node): node is OoxmlParagraphNode => node.kind === 'paragraph'
  );
}

function direct(session: TreeDocxSession, index: number): OoxmlParagraphNode {
  const node = bodyChildren(session)[index];
  if (node?.kind !== 'paragraph') throw new Error(`child ${index} is not a paragraph`);
  return node;
}

function insert(session: TreeDocxSession, paragraph: OoxmlParagraphNode, text: string) {
  const result = session.applyTreeOps([
    { op: 'insertText', paragraphId: paragraph.id, offset: 0, text },
  ]);
  expect(result.committed).toBe(true);
}

function remove(session: TreeDocxSession, paragraph: OoxmlParagraphNode) {
  const end = paragraphModelTextOf(paragraph).length;
  const result = session.applyTreeOps([
    { op: 'deleteText', paragraphId: paragraph.id, start: 0, end },
  ]);
  expect(result.committed).toBe(true);
}

function check(
  session: TreeDocxSession,
  query: string,
  options: DocumentSearchOptions = {}
): DocumentSearchResult {
  const answer = session.findText(query, options);
  const label = `query ${JSON.stringify(query)}, options ${JSON.stringify(options)}`;
  expect(answer, label).toEqual(collectTextMatches(session.part(), query, options));
  return answer;
}

/** Counts adjacent-edit answers and new position walks during `run`. */
function observe(run: () => void) {
  const update = spyOn(incremental, 'updateBodySearch');
  const capture = spyOn(order, 'captureBodyOrder');
  try {
    run();
    const reused = update.mock.results.filter((r) => r.type === 'return' && r.value).length;
    return { reused, captures: capture.mock.calls.length };
  } finally {
    update.mockRestore();
    capture.mockRestore();
  }
}

describe('body positions before a late container', () => {
  const leading = Array.from({ length: 40 }, (_, index) => para(`row ${index} key`)).join('');
  for (const [name, late] of [
    ['table', table('key cell', 'cell')],
    ['block control', control('key one', 'key two')],
    ['bookmark', marker],
  ] as const) {
    test(`updates an edit before a late ${name}`, () => {
      const session = open(`${leading}${late}${para('tail key')}<w:sectPr/>`);
      check(session, 'key');
      const seen = observe(() => {
        for (let step = 0; step < 6; step++) {
          insert(session, direct(session, 5 + step), step % 2 ? 'key ' : 'x');
          check(session, 'key');
        }
        session.undo();
        check(session, 'key');
        session.redo();
        check(session, 'key');
      });
      expect(seen.reused).toBeGreaterThanOrEqual(6);
      expect(seen.captures).toBe(0);
    });
  }

  test('a longer query extends the positions of an earlier capped query', () => {
    const session = open(leading + table('key') + '<w:sectPr/>');
    expect(check(session, 'k', { limit: 1 }).truncated).toBe(true);
    check(session, 'ke', { limit: 1 });
    check(session, 'key');
    const seen = observe(() => {
      for (let step = 0; step < 6; step++) {
        const paragraph = direct(session, 30 + step);
        insert(session, paragraph, 'x');
        insert(session, direct(session, 30 + step), 'key ');
        check(session, 'key');
      }
    });
    expect(seen.reused).toBe(6);
    expect(seen.captures).toBe(0);
  });

  test('a later short query leaves the longer prefix available', () => {
    const session = open(leading + '<w:sectPr/>');
    check(session, 'row');
    check(session, 'k', { limit: 1 });
    const seen = observe(() => {
      check(session, 'key');
      insert(session, direct(session, 35), 'key ');
      check(session, 'key');
    });
    expect(seen.reused).toBe(1);
    expect(seen.captures).toBe(0);
  });

  test('both query forms return immutable answers with or without a direct prefix', () => {
    for (const body of [para('key'), table('key')]) {
      const session = open(body);
      const batch = session.findText(['key', 'none']);
      expect(Object.isFrozen(batch)).toBe(true);
      for (const result of [session.findText('key'), ...batch]) {
        expect(Object.isFrozen(result)).toBe(true);
        expect(Object.isFrozen(result.matches)).toBe(true);
        for (const match of result.matches) expect(Object.isFrozen(match)).toBe(true);
      }
    }
  });

  test('keeps positions without a new walk after an edit past the prefix', () => {
    const session = open(`${leading}${table('key')}${para('tail')}${para('end')}<w:sectPr/>`);
    check(session, 'key');
    const children = bodyChildren(session);
    const seen = observe(() => {
      for (let step = 0; step < 4; step++) {
        insert(session, direct(session, children.length - 2), 'key ');
        check(session, 'key');
        // The kept positions still serve a later edit before the table.
        insert(session, direct(session, step), 'key ');
        check(session, 'key');
      }
    });
    expect(seen.captures).toBe(0);
    expect(seen.reused).toBeGreaterThanOrEqual(4);
  });

  test('walks again after a structural edit', () => {
    const session = open(`${leading}${table('key')}${para('tail')}<w:sectPr/>`);
    check(session, 'key');
    const seen = observe(() => {
      const result = session.applyTreeOps([
        { op: 'splitParagraph', paragraphId: direct(session, 3).id, offset: 2 },
      ]);
      expect(result.committed).toBe(true);
      check(session, 'key');
    });
    expect(seen.captures).toBe(1);
  });
});

describe('capped answers and edits after their evidence', () => {
  test('keeps the answer when the last paragraph holds the evidence', () => {
    const session = open(
      `${para('key key key')}${para('x')}${table('key')}${para('y')}<w:sectPr/>`
    );
    const first = check(session, 'key', { limit: 2 });
    expect(first.truncated).toBe(true);
    insert(session, direct(session, 1), 'key ');
    const second = check(session, 'key', { limit: 2 });
    expect(second.matches).toBe(first.matches);
    // An edit past the table cannot reach the evidence either.
    insert(session, direct(session, 3), 'key ');
    expect(check(session, 'key', { limit: 2 }).matches).toBe(first.matches);
  });

  test('keeps the answer when a later unchanged paragraph holds the evidence', () => {
    const session = open(
      `${para('key')}${para('key')}${para('none')}${para('key')}${para('z')}${table('c')}${para('w')}<w:sectPr/>`
    );
    const first = check(session, 'key', { limit: 2 });
    insert(session, direct(session, 4), 'key ');
    expect(check(session, 'key', { limit: 2 }).matches).toBe(first.matches);
    insert(session, direct(session, 6), 'key ');
    expect(check(session, 'key', { limit: 2 }).matches).toBe(first.matches);
  });

  test('recomputes when the edit removes the only evidence', () => {
    // Before the table, in a cell, and after the table.
    for (const at of ['before', 'cell', 'after'] as const) {
      const session = open(
        `${para('key')}${para('key')}${para('none')}` +
          `${at === 'before' ? para('key') : para('x')}` +
          `${table(at === 'cell' ? 'key' : 'c')}` +
          `${at === 'after' ? para('key') : para('y')}<w:sectPr/>`
      );
      expect(check(session, 'key', { limit: 2 }).truncated).toBe(true);
      const target =
        at === 'before'
          ? direct(session, 3)
          : at === 'cell'
            ? paragraphs(session)[4]!
            : direct(session, 5);
      remove(session, target);
      expect(check(session, 'key', { limit: 2 }).truncated, at).toBe(false);
      session.undo();
      expect(check(session, 'key', { limit: 2 }).truncated, at).toBe(true);
    }
  });

  test('reads later evidence after an edit removes the first one', () => {
    const session = open(
      `${para('key')}${para('key')}${para('key')}${table('none', 'key')}${para('y')}<w:sectPr/>`
    );
    const first = check(session, 'key', { limit: 2 });
    remove(session, direct(session, 2));
    const second = check(session, 'key', { limit: 2 });
    expect(second.truncated).toBe(true);
    expect(second.matches).toBe(first.matches);
  });

  test('a capped search refills in story order when its last match is in or after a container', () => {
    for (const container of [table, control]) {
      for (const limit of [2, 4]) {
        const session = open(
          para('key') +
            container('key', 'key') +
            marker +
            para('key') +
            para('key key') +
            '<w:sectPr/>'
        );
        const options = { limit };
        const before = check(session, 'key', options);
        expect(before.truncated).toBe(true);
        // The two paragraphs and one marker give the next paragraph the same
        // ordinal as its child index. This cannot make earlier positions direct.
        remove(session, paragraphs(session)[1]!);
        const after = check(session, 'key', options);
        expect(after.matches.at(-1)?.paragraphIndex).toBe(limit);
        session.undo();
        expect(check(session, 'key', options)).toEqual(before);
        session.redo();
        expect(check(session, 'key', options)).toEqual(after);
      }
    }
  });

  test('limits stored positions even when a table starts the story', () => {
    const session = open(table('key') + para('plain') + '<w:sectPr/>');
    const body = bodyStoryRoot(session.part());
    if (!body || body.kind === 'textValue') throw new Error('body missing');
    const capture = order.captureBodyOrder(body);
    const cell = paragraphs(session)[0]!;
    for (let index = 0; index <= 16_384; index++) {
      capture.visit({ ...cell, id: String(index) }, index);
    }
    const result = capture.finish(0, true)!;
    expect(result.direct).toBe(0);
    expect(result.slots.size).toBe(16_384);
    expect(result.slots.get('16383')).toBe(16_383);
    expect(result.slots.has('16384')).toBe(false);
    expect(result.partial).toBe(false);
  });

  test('stops the direct prefix at a coincidental match after a container', () => {
    // Two cell paragraphs and one bookmark make the fourth ordinal equal its
    // child index. The edit in a cell precedes that paragraph.
    const session = open(
      `${para('key')}${table('a', 'b')}${marker}${para('key')}${para('key key')}` +
        `${para('z')}${para('z')}${para('z')}<w:sectPr/>`
    );
    // A complete walk by another query records the positions for this root.
    expect(session.findText('absent').matches).toHaveLength(0);
    expect(check(session, 'key', { limit: 2 }).truncated).toBe(true);
    insert(session, paragraphs(session)[1]!, 'key ');
    expect(check(session, 'key', { limit: 2 }).matches[1]!.paragraphIndex).toBe(1);
  });

  test('never proves that an edit inside a text box follows the last match', () => {
    // The VML text box paragraph has its own ID inside the first w:p.
    const box =
      '<w:r><w:pict><v:shape style="width:100pt;height:40pt"><v:textbox><w:txbxContent>' +
      `${para('inner')}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
    const session = open(
      `<w:p>${plain('key ')}${box}</w:p>${para('key key')}${para('z')}<w:sectPr/>`
    );
    expect(check(session, 'key', { limit: 2 }).truncated).toBe(true);
    insert(session, direct(session, 2), 'x');
    check(session, 'key', { limit: 2 });
    const inner = storyParagraphsDeep(direct(session, 0)).find(
      (node) => paragraphModelTextOf(node) === 'inner'
    );
    if (!inner) throw new Error('text box paragraph missing');
    const result = session.applyTreeOps([
      { op: 'insertText', paragraphId: inner.id, offset: 0, text: 'key ' },
    ]);
    expect(result.committed).toBe(true);
    check(session, 'key', { limit: 2 });
    // The edited ID is unknown and the first w:p nests a paragraph, so no
    // child can prove that the edit follows the last match.
    const children = bodyChildren(session);
    const capture = order.captureBodyOrder(bodyStoryRoot(session.part()) as never);
    for (let index = 0; index < 3; index++)
      capture.visit(children[index] as OoxmlParagraphNode, index);
    const captured = capture.finish(0)!;
    expect(captured.slots.size).toBe(3);
    expect(order.unchangedPrefix(captured, inner.id)).toBe(0);
    expect(order.unchangedPrefix(captured, children[2]!.id)).toBe(2);
  });

  test('agrees with a complete recomputation across queries, case and undo', () => {
    const words = ['Key', 'key', 'KEY', 'kéy', 'other', 'key key'];
    for (let seed = 1; seed <= 40; seed++) {
      let state = seed;
      const next = (max: number) => {
        state = (state * 1103515245 + 12345) & 0x7fffffff;
        return state % max;
      };
      const blocks: string[] = [];
      for (let index = 0; index < 12; index++) blocks.push(para(words[next(words.length)]!));
      blocks.splice(
        next(blocks.length),
        0,
        [table('key', 'Key'), control('key'), marker][next(3)]!
      );
      const session = open(`${blocks.join('')}<w:sectPr/>`);
      const queries = ['key', 'KEY', 'k'];
      const choices: DocumentSearchOptions[] = [
        { limit: 2 },
        { limit: 3, matchCase: true },
        { limit: 1, wholeWord: true },
        {},
        { limit: 2, stories: 'body' },
      ];
      let query = queries[next(3)]!;
      let options = choices[next(choices.length)]!;
      check(session, query, options);
      for (let step = 0; step < 25; step++) {
        if (next(8) === 0) {
          query = queries[next(3)]!;
          options = choices[next(choices.length)]!;
        }
        const all = paragraphs(session);
        const target = all[next(all.length)]!;
        const choice = next(10);
        if (choice === 0) session.undo();
        else if (choice === 1) session.redo();
        else if (choice === 2 && paragraphModelTextOf(target).length) remove(session, target);
        else insert(session, target, words[next(words.length)]! + ' ');
        // Another query can leave a shorter position map for this root.
        if (next(4) === 0) session.findText(queries[next(3)]!, choices[next(choices.length)]!);
        withFieldResultsMode(next(5) ? 'atomic' : 'editable', () => check(session, query, options));
      }
    }
  });
});

function storyParagraphsDeep(node: OoxmlNode): OoxmlParagraphNode[] {
  const found: OoxmlParagraphNode[] = [];
  const visit = (current: OoxmlNode) => {
    if (current.kind === 'textValue') return;
    if (current.kind === 'paragraph' && current !== node) found.push(current);
    for (const child of current.children) visit(child);
  };
  visit(node);
  return found;
}
