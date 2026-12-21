// A caret in a body paragraph after the laid-out prefix of a progressive opening.
//
// ECMA-376 Part 1: w:body (CT_Body, §17.2.2) holds w:p (CT_P, §17.3.1.22) and w:tbl
// (CT_Tbl, §17.4.37) blocks. A text box paragraph in w:txbxContent (CT_TxbxContent,
// §20.4.2.38) is another story. The opening lays out a prefix of the body first, so the
// selection repair reads the paragraphs after it from the store.
import { describe, expect, test } from 'bun:test';
import type { SemanticLayout, SemanticSelection } from '@docx-editor.dev/core/layout';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import type { OoxmlNode, OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { historySelectionIn } from '../surface-history-reveal.ts';
import { createRemoteCaret, joinedOnto, type UnplacedBefore } from '../surface-remote-caret.ts';
import { clampedToDocument } from '../surface-selection-ops.ts';
import { bodyParagraphText, bodyParagraphWalk } from '../surface-unplaced-paragraph.ts';

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml"';
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

function partOf(body: string): OoxmlPart {
  const xml = `<w:document ${NS}><w:body>${body}</w:body></w:document>`;
  const loaded = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.part;
}

/** Paragraph ids in document order with their first text, in every story of the part. */
function paragraphs(part: OoxmlPart): Map<string, string> {
  const found = new Map<string, string>();
  const textIn = (node: OoxmlNode): string =>
    node.kind === 'textValue'
      ? node.value
      : 'children' in node
        ? node.children.map((child) => textIn(child)).join('')
        : '';
  const visit = (node: OoxmlNode) => {
    if (node.kind === 'paragraph') found.set(textIn(node), node.id);
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(part.root);
  return found;
}

const caret = (paragraphId: string, offset: number): SemanticSelection => ({
  anchor: { paragraphId, offset },
  head: { paragraphId, offset },
});
const noLayout = { pages: [] } as unknown as SemanticLayout;

test('a paragraph in nested tables and content controls stays in the body story', () => {
  // w:sdt (CT_SdtBlock, §17.5.2.29) can contain a table in a cell.
  let xml = p('Deep');
  for (let i = 0; i < 16; i++)
    xml =
      '<w:sdt><w:sdtContent><w:tbl><w:tr><w:tc>' +
      xml +
      '</w:tc></w:tr></w:tbl></w:sdtContent></w:sdt>';
  const part = partOf(xml);
  const id = paragraphs(part).get('Deep')!;
  expect(bodyParagraphText(part, id)).toBe('Deep');
});

describe('body paragraph reads from the store', () => {
  const part = partOf(
    p('Zero') +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      p('Two') +
      '<w:sdt><w:sdtContent>' +
      p('Three') +
      '</w:sdtContent></w:sdt>' +
      '<w:p><w:r><w:t>Host</w:t></w:r><w:r><w:pict><v:rect><v:textbox><w:txbxContent>' +
      p('Box') +
      '</w:txbxContent></v:textbox></v:rect></w:pict></w:r></w:p>' +
      p('Five') +
      p('Six')
  );
  const ids = paragraphs(part);

  test('reads body, cell, and content control paragraphs, and refuses a text box story', () => {
    expect(bodyParagraphText(part, ids.get('Two')!)).toBe('Two');
    expect(bodyParagraphText(part, ids.get('Cell')!)).toBe('Cell');
    expect(bodyParagraphText(part, ids.get('Three')!)).toBe('Three');
    expect(bodyParagraphText(part, ids.get('Box')!)).toBeNull();
    expect(bodyParagraphText(part, 'missing')).toBeNull();
  });

  test('walks body and cell paragraphs outward, past the ones a caller skips', () => {
    const any = () => true;
    const walk = bodyParagraphWalk(part, ids.get('Two')!)!;
    // The cell paragraph is in the order the layout reads, as in an opened document.
    expect(walk.previous(any)).toBe(ids.get('Cell')!);
    expect(walk.next(any)).toBe(ids.get('Three')!);
    // A removed neighbour is passed; the text box story inside 'Host' is not a neighbour.
    expect(walk.next((id) => id !== ids.get('Three'))).toBe(ids.get('HostBox')!);
    expect(walk.previous((id) => id !== ids.get('Cell'))).toBe(ids.get('Zero')!);
    const cell = bodyParagraphWalk(part, ids.get('Cell')!)!;
    expect(cell.previous(any)).toBe(ids.get('Zero')!);
    expect(cell.next(any)).toBe(ids.get('Two')!);
    const last = bodyParagraphWalk(part, ids.get('Six')!)!;
    expect(last.next(any)).toBeNull();
    expect(last.previous(() => false)).toBeNull();
    expect(bodyParagraphWalk(part, ids.get('Box')!)).toBeNull();
    expect(bodyParagraphWalk(part, 'missing')).toBeNull();
  });
});

describe('history restore with paragraphs after the laid-out prefix', () => {
  const order = ['a', 'b'];
  const unplaced = (id: string) => (id === 'far' ? 6 : null);

  test('a shared step keeps a caret in an unplaced paragraph, clamped to its text', () => {
    expect(
      historySelectionIn(noLayout, order, caret('far', 1), caret('a', 0), true, unplaced)
    ).toEqual({ selection: caret('far', 1), inStory: true });
    expect(
      historySelectionIn(noLayout, order, caret('far', 40), caret('a', 0), true, unplaced).selection
    ).toEqual(caret('far', 6));
  });

  test('without the store read, the step falls back to the story start', () => {
    // Control: this is the caret reset that the read prevents during an opening.
    expect(historySelectionIn(noLayout, order, caret('far', 1), caret('a', 0), true)).toEqual({
      selection: caret('a', 0),
      inStory: false,
    });
  });

  test('a paragraph the store does not have still goes to the story clamp', () => {
    expect(clampedToDocument(noLayout, order, caret('gone', 3), unplaced)).toEqual(caret('a', 0));
  });
});

describe('remote carry of a caret after the laid-out prefix', () => {
  /** A screen with paragraphs a, b and a store with more paragraphs after them. */
  function opening(store: Record<string, string>, far: UnplacedBefore | null) {
    let now = { ...store };
    const unplaced = {
      textOf: (id: string) => now[id] ?? null,
      before: (id: string) => (id === 'far' ? far : null),
    };
    const carry = createRemoteCaret({
      textOf: (id) => ({ a: 'Alpha', b: 'Beta' })[id] ?? '',
      order: () => ['a', 'b'],
      unplaced: () => unplaced,
    });
    return {
      carry,
      change(next: Record<string, string>) {
        now = { ...next };
      },
    };
  }
  /** Stored neighbours, nearest first, that a walk passes until one is left. */
  const around = (
    text: string,
    previous: readonly string[] = ['p2', 'p1'],
    next: readonly string[] = ['n1', 'n2'],
    stored: Record<string, string> = {}
  ): UnplacedBefore => ({
    text,
    textBefore: (id) => stored[id] ?? null,
    previous: (keep) => previous.find(keep) ?? null,
    next: (keep) => next.find(keep) ?? null,
  });

  test('a collapsed caret reads the current offscreen paragraph once', () => {
    const reads: string[] = [];
    const carry = createRemoteCaret({
      textOf: () => null,
      order: () => ['a', 'b'],
      unplaced: () => ({
        before: () => around('Target'),
        textOf(id) {
          reads.push(id);
          return 'New Target';
        },
      }),
    });
    carry.note(caret('far', 2), ['far'], true);
    expect(carry.map(caret('far', 2))).toEqual(caret('far', 6));
    expect(reads).toEqual(['far']);
  });

  test('text a peer inserted before the caret moves it', () => {
    const { carry, change } = opening({ far: '\nTarget' }, around('\nTarget'));
    carry.note(caret('far', 1), ['far'], true);
    change({ far: 'Peer\nTarget' });
    expect(carry.map(caret('far', 1))).toEqual(caret('far', 5));
  });

  test('a removed paragraph sends the caret to the next paragraph left', () => {
    const { carry, change } = opening({}, around('\n\nZIntro'));
    carry.note(caret('far', 3), ['far'], true);
    change({ p2: '', p1: 'One', n2: 'Next' });
    expect(carry.map(caret('far', 3))).toEqual(caret('n2', 0));
  });

  test('a join keeps the caret beside its text in the paragraph before', () => {
    const { carry, change } = opening({}, around('Tail', undefined, undefined, { p2: 'Head' }));
    carry.note(caret('far', 2), ['far'], true);
    change({ p2: 'HeadTail', n1: 'Next' });
    expect(carry.map(caret('far', 2))).toEqual(caret('p2', 6));
  });

  test('a join onto a paragraph that already ended with the same text is still a join', () => {
    const { carry, change } = opening({}, around('Tail', undefined, undefined, { p2: 'Tail' }));
    carry.note(caret('far', 1), ['far'], true);
    change({ p2: 'TailTail', n1: 'Next' });
    expect(carry.map(caret('far', 1))).toEqual(caret('p2', 5));
  });

  test('a join that arrives with an edit to the paragraph before still carries the caret', () => {
    // A reconnect brings a peer's typing at the start of the paragraph before and the join.
    const { carry, change } = opening({}, around('Tail', undefined, undefined, { p2: 'Head' }));
    carry.note(caret('far', 2), ['far'], true);
    change({ p2: 'New HeadTail', n1: 'Next' });
    expect(carry.map(caret('far', 2))).toEqual(caret('p2', 10));
  });

  test('a removed empty paragraph sends the caret to the next paragraph, not a join', () => {
    // Every text ends with the empty text, so the end of the text alone claimed a join.
    const { carry, change } = opening({}, around('', undefined, undefined, { p2: 'Before' }));
    carry.note(caret('far', 0), ['far'], true);
    change({ p2: 'Before', n1: 'Next' });
    expect(carry.map(caret('far', 0))).toEqual(caret('n1', 0));
  });

  test('a removed short paragraph whose text ends the one before is a removal', () => {
    const { carry, change } = opening({}, around('e', undefined, undefined, { p2: 'One' }));
    carry.note(caret('far', 1), ['far'], true);
    change({ p2: 'One', n1: 'Next' });
    expect(carry.map(caret('far', 1))).toEqual(caret('n1', 0));
  });

  test('a removal beside an edit that keeps the same end in the paragraph before', () => {
    const { carry, change } = opening({}, around('ne', undefined, undefined, { p2: 'One' }));
    carry.note(caret('far', 1), ['far'], true);
    change({ p2: 'Only one', n1: 'Next' });
    expect(carry.map(caret('far', 1))).toEqual(caret('n1', 0));
  });

  test('the last paragraph removed sends the caret to the end of the one before', () => {
    const { carry, change } = opening({}, around('End', ['p2'], ['n1']));
    carry.note(caret('far', 1), ['far'], true);
    change({ p2: 'Before' });
    expect(carry.map(caret('far', 1))).toEqual(caret('p2', 6));
  });

  test('with no paragraph left in the body the caret stays for the story clamp', () => {
    const { carry, change } = opening({}, around('Gone'));
    carry.note(caret('far', 1), ['far'], true);
    change({});
    expect(carry.map(caret('far', 1))).toEqual(caret('far', 1));
  });
});

describe('join or removal of the caret paragraph', () => {
  test('a join leaves the earlier text followed by the removed text', () => {
    expect(joinedOnto('Head', 'HeadTail', 'Tail')).toBe(true);
    expect(joinedOnto('Tail', 'TailTail', 'Tail')).toBe(true);
    expect(joinedOnto('Alpha\t', 'Alpha\tX\t', '\t')).toBe(true);
    expect(joinedOnto('Alpha\t', 'AlphaX\t', '\t')).toBe(false);
    expect(joinedOnto('aaa', 'aaaa', 'aa')).toBe(false);
    expect(joinedOnto('Head', 'New HeadTail', 'Tail')).toBe(true);
  });

  test('a removal is not taken for a join by the end of the text alone', () => {
    expect(joinedOnto('Before', 'Before', '')).toBe(false);
    expect(joinedOnto('One', 'One', 'e')).toBe(false);
    expect(joinedOnto('One', 'Only one', 'ne')).toBe(false);
    expect(joinedOnto('Head', 'Head', 'Tail')).toBe(false);
  });

  test('without the earlier text only a non-empty match counts', () => {
    expect(joinedOnto(null, 'HeadTail', 'Tail')).toBe(true);
    expect(joinedOnto(null, 'Head', '')).toBe(false);
  });
});
