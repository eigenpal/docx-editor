// A merged paragraph keeps its node while every member stays the same immutable node.
// The members join at tracked paragraph marks (w:del, w:ins, w:moveFrom and w:moveTo in
// w:pPr/w:rPr, CT_TrackChange, ECMA-376 Part 1 §§17.13.5.15, 17.13.5.20, 17.13.5.21 and
// 17.13.5.26).

import { describe, expect, test } from 'bun:test';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { createScreenMarkup } from '../screen-markup.ts';
import { paragraphCues } from '../story-markup.ts';
import {
  applyTreeOp,
  readOoxmlPart,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  mergedFlowBlocks,
  noteStoryBlocks,
  paragraphMergeGroupOf,
  storyBlocks,
  textboxStoryBlocks,
} from '../story-roots.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const p = (content: string, mark = '') =>
  `<w:p>${mark && `<w:pPr><w:rPr>${mark}</w:rPr></w:pPr>`}${content}</w:p>`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const DEL = '<w:del w:id="1" w:author="A"/>';
const INS = '<w:ins w:id="2" w:author="A"/>';

function load(body: string): OoxmlPart {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const bodyOf = (part: OoxmlPart) => {
  const body = part.root.children[0]!;
  if (body.kind === 'textValue') throw new Error('no body');
  return body.children;
};

function loadRoot(root: string, content: string): OoxmlPart {
  const read = readOoxmlPart(`<w:${root} xmlns:w="${W}">${content}</w:${root}>`, {
    name: `/word/${root}.xml`,
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

function elementNamed(node: OoxmlNode, name: string): OoxmlElement {
  const find = (current: OoxmlNode): OoxmlElement | undefined => {
    if (current.kind === 'textValue') return undefined;
    if (current.localName === name) return current;
    for (const child of current.children) {
      const found = find(child);
      if (found) return found;
    }
    return undefined;
  };
  const found = find(node);
  if (!found) throw new Error(`no ${name}`);
  return found;
}

/** The container after an edit to one child: a new child node, and the same other children. */
const withEditedChild = <T extends OoxmlElement>(container: T, index: number): T => ({
  ...container,
  children: container.children.map((child, at) => (at === index ? { ...child } : child)),
});

function insertText(part: OoxmlPart, paragraph: number, text: string): OoxmlPart {
  const paragraphId = bodyOf(part)[paragraph]!.id;
  const result = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 0, text });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

describe('the node of a merged paragraph', () => {
  const TWO = p(run('a '), DEL) + p(run('b')) + p(run('c '), DEL) + p(run('d')) + p(run('e'));

  test('stays for the groups that an edit does not change', () => {
    let part = load(TWO);
    for (const [edited, kept, changed] of [
      [0, 1, 0],
      [1, 1, 0],
      [2, 0, 1],
      [3, 0, 1],
    ] as const) {
      const old = storyBlocks(part, 'proposed');
      part = insertText(part, edited, 'x');
      const next = storyBlocks(part, 'proposed');
      expect(next[kept] === old[kept]).toBe(true);
      expect(next[changed] === old[changed]).toBe(false);
      const { members } = paragraphMergeGroupOf(next[changed]!)!;
      expect(members[edited % 2] === bodyOf(part)[edited]).toBe(true);
    }
  });

  test('changes when a member joins, leaves, or moves', () => {
    const nodes = bodyOf(load(p(run('a '), DEL) + p(run('b '), DEL) + p(run('c'))));
    const [a, b, c] = nodes as [(typeof nodes)[0], (typeof nodes)[0], (typeof nodes)[0]];
    const merge = (...members: (typeof nodes)[number][]) =>
      mergedFlowBlocks(members, 'proposed')[0]!;
    const whole = merge(a, b, c);
    expect(merge(a, b, c)).toBe(whole);
    for (const members of [
      [a, c],
      [b, c],
      [b, a, c],
    ]) {
      const other = merge(...members);
      expect(other).not.toBe(whole);
      expect(paragraphMergeGroupOf(other)!.members).toEqual(members as never);
    }
  });

  test('is separate for views that join different members', () => {
    const children = bodyOf(load(p(run('a '), DEL) + p(run('b '), INS) + p(run('c'))));
    const texts = (mode: 'original' | 'proposed') =>
      mergedFlowBlocks(children, mode).map(
        (block) => paragraphMergeGroupOf(block)?.members.length ?? 1
      );
    for (let round = 0; round < 2; round += 1) {
      expect(texts('proposed')).toEqual([2, 1]);
      expect(texts('original')).toEqual([1, 2]);
    }
  });

  // An absorbed field is collected per member outside the body, and the merged paragraph's
  // key does not name it. See `mergedParagraph`.
  test('is new outside the body when an absorbed member holds a field', () => {
    const field = `<w:fldSimple w:instr=" REF Mark ">${run('text')}</w:fldSimple>`;
    const cell = (first: string, last: string) => bodyOf(load(p(first, DEL) + p(last)));
    const absorbed = cell(field, run('b'));
    expect(mergedFlowBlocks(absorbed, 'proposed')[0]).not.toBe(
      mergedFlowBlocks(absorbed, 'proposed')[0]!
    );
    const surviving = cell(run('a '), field);
    expect(mergedFlowBlocks(surviving, 'proposed')[0]).toBe(
      mergedFlowBlocks(surviving, 'proposed')[0]!
    );
  });

  test('stays in the body after another reader asks for the same paragraphs', () => {
    const field = `<w:fldSimple w:instr=" REF Mark ">${run('text')}</w:fldSimple>`;
    let part = load(p(field, DEL) + p(run('b')) + p(run('c '), DEL) + p(run('d')));
    const old = storyBlocks(part, 'proposed')[0];
    // This reader does not name the body, so it gets a separate node.
    expect(mergedFlowBlocks(bodyOf(part), 'proposed')[0] === old).toBe(false);
    part = insertText(part, 2, 'x');
    expect(storyBlocks(part, 'proposed')[0] === old).toBe(true);
  });

  test.each([
    ['moveFrom', 'proposed', 'original'],
    ['moveTo', 'original', 'proposed'],
  ] as const)('stays for a %s mark in the %s view', (mark, view, other) => {
    const move = `<w:${mark} w:id="3" w:author="A"/>`;
    const body = elementNamed(
      load(p(run('a '), move) + p(run('b')) + p(run('c '), move) + p(run('d'))).root,
      'body'
    );
    const old = mergedFlowBlocks(body.children, view);
    expect(old.map((block) => paragraphMergeGroupOf(block)?.members.length)).toEqual([2, 2]);
    const next = mergedFlowBlocks(withEditedChild(body, 0).children, view);
    expect(next[0] === old[0]).toBe(false);
    expect(next[1] === old[1]).toBe(true);
    expect(mergedFlowBlocks(body.children, other)).toHaveLength(4);
  });

  const FIELD = `<w:fldSimple w:instr=" REF Mark ">${run('text')}</w:fldSimple>`;
  const STORIES: readonly [
    string,
    (paragraphs: string) => OoxmlElement,
    (story: OoxmlElement) => readonly OoxmlElement[],
  ][] = [
    [
      'header',
      (paragraphs) => loadRoot('hdr', paragraphs).root,
      (root) => storyBlocks({ ...loadRoot('hdr', '<w:p/>'), root } as OoxmlPart, 'proposed'),
    ],
    [
      'footnote',
      (paragraphs) =>
        elementNamed(
          loadRoot('footnotes', `<w:footnote w:id="2">${paragraphs}</w:footnote>`).root,
          'footnote'
        ),
      (note) => noteStoryBlocks(note, 'proposed'),
    ],
    [
      'text box',
      (paragraphs) =>
        elementNamed(
          load(
            '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>' +
              `<w:txbxContent>${paragraphs}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`
          ).root,
          'txbxContent'
        ),
      (content) => textboxStoryBlocks(content, 'proposed'),
    ],
  ];
  test.each(STORIES)('follows the same rules in a %s', (_name, story, blocksOf) => {
    const plain = story(p(run('a '), DEL) + p(run('b')) + p(run('c '), DEL) + p(run('d')));
    const old = blocksOf(plain);
    expect(old.map((block) => paragraphMergeGroupOf(block)?.members.length)).toEqual([2, 2]);
    const next = blocksOf(withEditedChild(plain, 1));
    expect(next[0] === old[0]).toBe(false);
    expect(next[1] === old[1]).toBe(true);

    const fields = story(p(FIELD, DEL) + p(run('b')) + p(run('c '), DEL) + p(run('d')));
    const before = blocksOf(fields);
    const after = blocksOf(withEditedChild(fields, 3));
    expect(before).toHaveLength(2);
    expect(after[0] === before[0]).toBe(false);
  });

  test('does not outlive its layout when only the survivor stays in the document', async () => {
    const edits = Array.from({ length: 20 }, () => {
      const [member, survivor] = bodyOf(load(p(run('a '), DEL) + p(run('b'))));
      const merged = mergedFlowBlocks([member!, survivor!], 'proposed')[0]!;
      return { merged: new WeakRef(merged), member: new WeakRef(member!), survivor: survivor! };
    });
    for (let round = 0; round < 5; round += 1) {
      // WeakRef targets stay alive for the current job. Cross that boundary.
      await new Promise((resolve) => setTimeout(resolve, 0));
      Bun.gc(true);
    }
    const alive = (key: 'merged' | 'member') => edits.filter((entry) => entry[key].deref()).length;
    // A conservative collector can keep a few recent objects.
    expect(alive('merged')).toBeLessThanOrEqual(3);
    expect(alive('member')).toBeLessThanOrEqual(3);
    expect(edits.every((entry) => entry.survivor.kind === 'paragraph')).toBe(true);
  });
});

test('a change in a plain story can add proofing boundaries around an unchanged paragraph', () => {
  const styles = createScreenMarkup(null, () => buildStyleCascadeTable(null)).styles();
  const screen = (part: OoxmlPart) => storyBlocks(part, 'all-markup', undefined, styles);
  const original = load(p(run('A')) + p(run('B')) + p(run('C')));
  const before = screen(original);
  const edited = insertText(original, 0, 'X');
  expect(screen(edited)[1]).toBe(before[1]);

  // w:proofErr (CT_ProofErr, ECMA-376 Part 1 §17.13.8.1) can cross paragraphs.
  const source = load(
    p('<w:proofErr w:type="gramStart"/>' + run('XA')) +
      p(run('B')) +
      p(run('C') + '<w:proofErr w:type="gramEnd"/>')
  );
  const body = elementNamed(source.root, 'body');
  const children = [body.children[0]!, bodyOf(edited)[1]!, body.children[2]!];
  const marked = {
    ...source,
    root: { ...source.root, children: [{ ...body, children }] },
  } as OoxmlPart;
  const middle = screen(marked)[1]!;
  expect(paragraphCues(middle)?.grammar).toEqual({ incoming: 1, outgoing: 1 });
  expect(paragraphCues(storyBlocks(marked)[1]!)).toBeUndefined();
  expect(paragraphCues(screen(insertText(marked, 0, 'Y'))[1]!)?.grammar).toEqual({
    incoming: 1,
    outgoing: 1,
  });
});
