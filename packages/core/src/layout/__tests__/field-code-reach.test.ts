// ECMA-376 Part 1: a complex field runs from w:fldChar (CT_FldChar, §17.16.18) begin to end.
// Its field codes are w:instrText (CT_Text, §17.16.23) up to separate. A paragraph whose start
// or end is inside field codes can leave the flow or join another paragraph. The reader must
// flag each such paragraph in every review view, and it must not flag a block after a
// complete field that a tracked change (CT_RunTrackChange, §17.13.5.18) wraps.

import { describe, expect, spyOn, test } from 'bun:test';
import {
  readOoxmlPart,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { withFieldResultsMode } from '../../store/package/field-result-mode.ts';
import { containerFlow } from '../container-flow.ts';
import * as flowReader from '../../store/package/content-control-walk.ts';
import { collectFlowBlocks } from '../../store/package/content-control-walk.ts';
import {
  fieldCodesCanReach,
  nestedFieldCodesCanReach,
  type FieldCodeView,
} from '../field-code-reach.ts';
import { markIsFieldCode } from '../field-code-marks.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from '../revision-projection.ts';
import { revisionRemovesParagraph } from '../revision-visibility.ts';
import { paragraphMergeGroupOf, storyBlocks } from '../story-roots.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const fldChar = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instr = '<w:r><w:instrText xml:space="preserve"> X </w:instrText></w:r>';
const text = '<w:r><w:t>t</w:t></w:r>';
const table =
  '<w:tbl><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>';
let revisionId = 100;
const tracked = (name: string, content: string | null) => {
  const author = ['A', 'B'][revisionId % 2];
  const open = `<w:${name} w:id="${revisionId++}" w:author="${author}" w:date="2026-01-01T00:00:00Z"`;
  return content === null ? open + '/>' : `${open}>${content}</w:${name}>`;
};
const markTracked = (name: string) => `<w:pPr><w:rPr>${tracked(name, null)}</w:rPr></w:pPr>`;

function partOf(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function bodyOf(part: OoxmlPart): OoxmlElement {
  return part.root.children.find((child) => child.kind !== 'textValue') as OoxmlElement;
}

function blocksOf(body: string): OoxmlElement[] {
  return collectFlowBlocks(bodyOf(partOf(body)).children);
}

function viewOf(
  part: OoxmlPart,
  displayMode: RevisionDisplayMode,
  authorFilter?: RevisionAuthorFilter
): FieldCodeView {
  return {
    part,
    view: { displayMode, authorFilter, styles: undefined, numberingIndex: undefined },
    inLayoutScope: (read) => read(),
  };
}

describe('tracked field characters', () => {
  const later = '<w:p>' + text + '</w:p>';
  for (const [label, field] of [
    [
      'complete field in w:ins',
      '<w:p>' +
        tracked('ins', fldChar('begin') + instr + fldChar('separate') + text + fldChar('end')) +
        '</w:p>',
    ],
    [
      'complete field in w:del',
      '<w:p>' +
        tracked('del', fldChar('begin') + instr + fldChar('separate') + fldChar('end')) +
        '</w:p>',
    ],
    [
      'tracked separate in a complete field',
      '<w:p>' +
        fldChar('begin') +
        instr +
        tracked('ins', fldChar('separate')) +
        text +
        fldChar('end') +
        '</w:p>',
    ],
    [
      'complete field in an inserted paragraph',
      '<w:p>' +
        markTracked('ins') +
        tracked('ins', fldChar('begin') + instr + fldChar('separate') + fldChar('end')) +
        '</w:p>',
    ],
  ] as const) {
    test(`${label} leaves a later block certain`, () => {
      const blocks = blocksOf(field + later.repeat(3));
      expect(fieldCodesCanReach(blocks, 3)).toBe(false);
    });
  }

  // A view leaves out a paragraph whose mark w:ins (CT_TrackChange, §17.13.5.20) inserted
  // when nothing visible is left in it. Its separate then does not count.
  test('an unbalanced field character in a paragraph with a tracked mark makes later blocks unknown', () => {
    const blocks = blocksOf(
      '<w:p>' +
        fldChar('begin') +
        instr +
        '</w:p><w:p>' +
        markTracked('ins') +
        tracked('ins', fldChar('separate')) +
        '</w:p>' +
        table +
        later +
        '<w:p>' +
        fldChar('end') +
        '</w:p>'
    );
    expect(fieldCodesCanReach(blocks, 1)).toBe(true);
    expect(fieldCodesCanReach(blocks, 3)).toBe(true);
  });
});

// A table of contents (TOC, §17.16.5.68) under review: the first paragraph holds begin and
// separate, and the last one holds end. Each paragraph alone is unbalanced. With the view,
// the reader reads layout's block list and keeps later blocks certain in each view.
describe('tracked table of contents with the view', () => {
  const tocInstr = '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" </w:instrText></w:r>';
  const entry = (content: string, markName: string | null, wrap: (xml: string) => string) =>
    '<w:p>' + (markName ? markTracked(markName) : '') + wrap(content) + '</w:p>';
  const toc = (markName: string | null, wrap: (xml: string) => string) =>
    entry(fldChar('begin') + tocInstr + fldChar('separate') + text, markName, wrap) +
    entry(text, markName, wrap) +
    entry(text + fldChar('end'), markName, wrap);
  const plain = (xml: string) => xml;
  const shapes = [
    ['inserted', toc('ins', (xml) => tracked('ins', xml))],
    [
      'deleted and inserted',
      toc('del', (xml) => tracked('del', xml)) + toc('ins', (xml) => tracked('ins', xml)),
    ],
    ['tracked marks only', toc('ins', plain)],
    ['deleted marks only', toc('del', plain)],
  ] as const;
  const later = '<w:p>' + text + '</w:p>';
  for (const [label, xml] of shapes) {
    for (const mode of ['all-markup', 'proposed', 'original'] as const) {
      test(`${label} TOC leaves a later block certain (${mode})`, () => {
        const part = partOf(xml + later.repeat(3));
        const blocks = collectFlowBlocks(bodyOf(part).children);
        const last = blocks.length - 1;
        expect(fieldCodesCanReach(blocks, last, viewOf(part, mode))).toBe(false);
      });
    }
  }

  test('each view keeps its own cursor', () => {
    const insertedMark = markTracked('ins');
    // Original leaves the inserted paragraph out, with its separate.
    const part = partOf(
      '<w:p>' +
        fldChar('begin') +
        instr +
        '</w:p><w:p>' +
        insertedMark +
        tracked('ins', fldChar('separate')) +
        '</w:p>' +
        table +
        later +
        '<w:p>' +
        fldChar('end') +
        '</w:p>'
    );
    const blocks = collectFlowBlocks(bodyOf(part).children);
    expect(fieldCodesCanReach(blocks, 3, viewOf(part, 'all-markup'))).toBe(false);
    expect(fieldCodesCanReach(blocks, 3, viewOf(part, 'original'))).toBe(true);
    expect(fieldCodesCanReach(blocks, 3, viewOf(part, 'all-markup'))).toBe(false);
    expect(fieldCodesCanReach(blocks, 3)).toBe(true);
  });
});

// A block-level w:customXml (CT_CustomXmlBlock, §17.5.1.6) in a w:tc (CT_Tc, §17.4.65) is
// transparent: its paragraphs share the flow of the cell.
for (const [label, wrap] of [
  ['custom XML', (xml: string) => `<w:customXml w:element="x">${xml}</w:customXml>`],
  [
    'content control in custom XML',
    (xml: string) =>
      `<w:customXml w:element="x"><w:sdt><w:sdtPr/><w:sdtContent>${xml}</w:sdtContent></w:sdt></w:customXml>`,
  ],
] as const) {
  test(`a paragraph in field codes inside ${label} in a table cell`, () => {
    const part = partOf(
      '<w:tbl><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr><w:tc>' +
        '<w:p>' +
        text +
        fldChar('begin') +
        '</w:p>' +
        wrap('<w:p>' + instr + '</w:p>') +
        '<w:p>' +
        fldChar('separate') +
        text +
        fldChar('end') +
        '</w:p></w:tc></w:tr></w:tbl><w:p/>'
    );
    const find = (node: OoxmlNode): OoxmlNode | undefined =>
      node.kind === 'textValue'
        ? undefined
        : node.kind === 'paragraph' &&
            node.children.some(
              (child) =>
                child.kind === 'run' && child.children.some((grand) => grand.kind === 'instrText')
            )
          ? node
          : node.children.map(find).find(Boolean);
    const target = find(part.root)!;
    expect(nestedFieldCodesCanReach(part, target.id)).toBe(true);
    expect(markIsFieldCode(part, target.id)).toBe(true);
  });
}

// Generated check: random synthetic blocks, compared with the flow that layout builds in each
// review view. Every paragraph that a view removes or joins for field codes must be flagged.
describe('generated blocks in every review view', () => {
  let seed = 20261220;
  const random = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const wraps = [
    (xml: string) => xml,
    (xml: string) => xml,
    (xml: string) => `<w:hyperlink w:anchor="a">${xml}</w:hyperlink>`,
    (xml: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${xml}</w:sdtContent></w:sdt>`,
    (xml: string) => tracked('ins', xml),
    (xml: string) => tracked('del', xml),
    (xml: string) => tracked('moveFrom', xml),
    (xml: string) => tracked('moveTo', xml),
  ];
  const token = () => {
    const wrap = wraps[random(wraps.length)]!;
    const kind = random(10);
    if (kind < 2) return wrap(fldChar('begin'));
    if (kind < 4) return wrap(fldChar('separate'));
    if (kind < 6) return wrap(fldChar('end'));
    return wrap(kind < 8 ? instr : text);
  };
  const mark = () => {
    const kind = random(6);
    return kind < 4 ? markTracked(['ins', 'del', 'moveFrom', 'moveTo'][kind]!) : '';
  };
  const hideB: RevisionAuthorFilter = { hiddenAuthors: new Set(['B']), cacheKey: 'hide-B' };
  const views: readonly (readonly [RevisionDisplayMode, RevisionAuthorFilter | undefined])[] = [
    ['all-markup', undefined],
    ['proposed', undefined],
    ['original', undefined],
    ['all-markup', hideB],
    ['proposed', hideB],
  ];

  test('no paragraph that layout removes or joins is missed', () => {
    const misses: string[] = [];
    let affected = 0;
    let flagged = 0;
    let viewFlagged = 0;
    for (let doc = 0; doc < 2000; doc += 1) {
      let xml = '';
      for (let index = 2 + random(9); index > 0; index -= 1) {
        if (random(8) === 0) {
          xml += table;
          continue;
        }
        let paragraph = '<w:p>' + mark();
        for (let count = random(5); count > 0; count -= 1) paragraph += token();
        paragraph += '</w:p>';
        xml +=
          random(10) === 0 ? `<w:customXml w:element="b">${paragraph}</w:customXml>` : paragraph;
      }
      const part = partOf(xml);
      const body = bodyOf(part);
      const blocks = collectFlowBlocks(body.children);
      const flags = blocks.map((_block, index) => fieldCodesCanReach(blocks, index));
      for (const [mode, filter] of views) {
        const kept = new Set<string>();
        const joined = new Set<string>();
        const view = viewOf(part, mode, filter);
        const viewFlags = blocks.map((_block, index) => fieldCodesCanReach(blocks, index, view));
        viewFlags.forEach((flag, index) => {
          if (flag) viewFlagged += 1;
          if (flags[index]) flagged += 1;
        });
        for (const block of storyBlocks(part, mode, filter)) {
          const group = paragraphMergeGroupOf(block);
          if (!group) kept.add(block.id);
          for (const member of group?.members ?? []) {
            for (const inner of paragraphMergeGroupOf(member)?.members ?? [member]) {
              kept.add(inner.id);
              if (group!.fieldCode) joined.add(inner.id);
            }
          }
        }
        blocks.forEach((block, index) => {
          // A view that removes the paragraph itself is not a field-code effect.
          if (block.kind !== 'paragraph' || revisionRemovesParagraph(block, mode, filter)) return;
          if (kept.has(block.id) && !joined.has(block.id)) return;
          affected += 1;
          if (!flags[index]) misses.push(`${mode} ${filter?.cacheKey ?? ''} ${index}: ${xml}`);
          if (!viewFlags[index])
            misses.push(`view ${mode} ${filter?.cacheKey ?? ''} ${index}: ${xml}`);
        });
      }
    }
    expect(affected).toBeGreaterThan(100);
    expect(misses).toEqual([]);
    // The view settles tracked marks, so it flags fewer blocks than the reader without it.
    expect(viewFlagged).toBeLessThan(flagged);
  });
});

// Without tracked marks, the reader is exact: a block is flagged only when field codes of a
// field that has an end (§17.16.18) reach its start or its end. An unclosed field generates
// no field, so layout removes and joins nothing for it, however long it runs.
describe('fields that end and fields that do not', () => {
  const later = '<w:p>' + text + '</w:p>';
  test('unclosed field codes reach no later block', () => {
    for (const field of [
      fldChar('begin') + instr,
      fldChar('begin') + instr + fldChar('separate'),
    ]) {
      const blocks = blocksOf('<w:p>' + field + '</w:p>' + later.repeat(5));
      expect(blocks.map((_block, index) => fieldCodesCanReach(blocks, index))).toEqual(
        blocks.map(() => false)
      );
    }
  });

  test('field codes that end after the target reach it', () => {
    const blocks = blocksOf(
      '<w:p>' +
        fldChar('begin') +
        instr +
        '</w:p>' +
        later.repeat(5) +
        '<w:p>' +
        fldChar('end') +
        '</w:p>'
    );
    expect(fieldCodesCanReach(blocks, 3)).toBe(true);
    // The reader that runs ahead stops at the end and answers the same for a later query.
    expect(fieldCodesCanReach(blocks, 6)).toBe(true);
  });

  test('an unclosed outer field keeps a closed nested field', () => {
    const blocks = blocksOf(
      '<w:p>' +
        fldChar('begin') +
        instr +
        fldChar('begin') +
        '</w:p>' +
        later +
        '<w:p>' +
        fldChar('end') +
        '</w:p>' +
        later.repeat(3)
    );
    expect(blocks.map((_block, index) => fieldCodesCanReach(blocks, index))).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  let seed = 7_2026;
  const random = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const tokens = ['begin', 'begin', 'separate', 'end', 'end', 'instr', 'text'] as const;

  test('generated blocks match a reference pairing of field characters', () => {
    let checked = 0;
    let flagged = 0;
    for (let doc = 0; doc < 3000; doc += 1) {
      let xml = '';
      const markers: string[][] = [];
      for (let index = 2 + random(12); index > 0; index -= 1) {
        if (random(8) === 0) {
          xml += table;
          markers.push([]);
          continue;
        }
        const own: string[] = [];
        let paragraph = '<w:p>';
        for (let count = random(4); count > 0; count -= 1) {
          const token = tokens[random(tokens.length)]!;
          if (token === 'instr') paragraph += instr;
          else if (token === 'text') paragraph += text;
          else {
            own.push(token);
            paragraph += fldChar(token);
          }
        }
        markers.push(own);
        xml += paragraph + '</w:p>';
      }
      // A body keeps a paragraph after a final table.
      xml += later;
      markers.push([]);
      // Reference: pair begin and end on a stack, and flag each block from the paragraph
      // that holds begin to the one where the field codes end, for a field that has an end.
      const expected = markers.map(() => false);
      const open: { begin: number; codesEnd: number | null }[] = [];
      let tooDeep = false;
      markers.forEach((own, index) => {
        for (const marker of own) {
          if (marker === 'begin') open.push({ begin: index, codesEnd: null });
          else if (marker === 'separate') {
            const field = open.at(-1);
            if (field && field.codesEnd === null) field.codesEnd = index;
          } else {
            const field = open.pop();
            if (!field) continue;
            const codesEnd = field.codesEnd ?? index;
            if (codesEnd > field.begin)
              for (let at = field.begin; at <= codesEnd; at += 1) expected[at] = true;
          }
          if (open.length > 4) tooDeep = true;
        }
      });
      // Past the nesting cap the reader answers true for every later block.
      if (tooDeep) continue;
      const blocks = blocksOf(xml);
      expect(blocks.map((_block, index) => fieldCodesCanReach(blocks, index))).toEqual(expected);
      checked += 1;
      flagged += expected.filter(Boolean).length;
    }
    expect(checked).toBeGreaterThan(1000);
    expect(flagged).toBeGreaterThan(500);
  });
});

function countBlocks(blocks: OoxmlElement[]) {
  let visits = 0;
  const watched = new Proxy(blocks, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) visits += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  return { watched, visits: () => visits };
}

for (const length of [16, 512]) {
  for (const closed of [true, false]) {
    test(`one walk for jumps in ${length} paragraphs of a ${closed ? 'closed' : 'partial'} field`, () => {
      const blocks = blocksOf(
        '<w:p>' +
          fldChar('begin') +
          instr +
          '</w:p>' +
          '<w:p/>'.repeat(length) +
          (closed ? '<w:p>' + fldChar('end') + '</w:p>' : '') +
          '<w:p/>'.repeat(12)
      );
      const { watched, visits } = countBlocks(blocks);
      expect(fieldCodesCanReach(watched, length / 2)).toBe(closed);
      // The first jump must stop at the end of the field, if it has one.
      const through = closed ? length + 2 : blocks.length;
      expect(visits()).toBe(through);
      for (let at = length; at >= 0; at -= 1) {
        expect(fieldCodesCanReach(watched, at)).toBe(closed);
      }
      expect(visits()).toBe(through);
    });
  }
}

test('repeated jumps reuse the cursor and retire old review views', () => {
  const part = partOf('<w:p/>'.repeat(96));
  const { watched, visits } = countBlocks(collectFlowBlocks(bodyOf(part).children));
  const jump = (author: string) => {
    const view = viewOf(part, 'proposed', {
      hiddenAuthors: new Set([author]),
      cacheKey: JSON.stringify([author]),
    });
    const before = visits();
    expect(fieldCodesCanReach(watched, 90, view)).toBe(false);
    return visits() - before;
  };
  expect(jump('first')).toBeLessThanOrEqual(92);
  expect(jump('first')).toBe(0);
  for (let i = 0; i < 8; i += 1) expect(jump(String(i))).toBeGreaterThan(0);
  expect(jump('7')).toBe(0);
  expect(jump('first')).toBeGreaterThan(0);
});

test('repeated jumps in a table cell do not scan its paragraphs again', () => {
  // w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65) owns a separate flow.
  const part = partOf(
    '<w:tbl><w:tr><w:tc>' + '<w:p/>'.repeat(512) + '</w:tc></w:tr></w:tbl><w:p/>'
  );
  const first = (node: OoxmlElement) => node.children[0] as OoxmlElement;
  const cell = first(first(first(bodyOf(part))));
  const ids = cell.children.map((p) => p.id);
  const original = flowReader.collectFlowBlocks;
  let visits = () => 0;
  const collect = spyOn(flowReader, 'collectFlowBlocks').mockImplementation((...args) => {
    const counted = countBlocks(original(...args));
    visits = counted.visits;
    return counted.watched;
  });
  try {
    expect(nestedFieldCodesCanReach(part, ids.at(-1)!)).toBe(false);
    const before = visits();
    expect(before).toBeGreaterThanOrEqual(ids.length);
    for (let i = 1; i <= 16; i += 1)
      expect(nestedFieldCodesCanReach(part, ids.at(-i)!)).toBe(false);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(visits() - before).toBe(0);
  } finally {
    collect.mockRestore();
  }
});

test('a container shares blocks only within the same field and revision view', () => {
  const children = bodyOf(partOf('<w:p>' + markTracked('ins') + text + '</w:p><w:p/>')).children;
  const read = (filter?: RevisionAuthorFilter) => containerFlow(children, 'original', filter);
  const known = read();
  expect(read()).toBe(known);
  expect(containerFlow([...children], 'original')).not.toBe(known);
  expect(containerFlow(children, 'proposed')).not.toBe(known);
  expect(withFieldResultsMode('editable', () => read())).not.toBe(known);
  expect(read()).toBe(known);
  const filter = { hiddenAuthors: new Set(['A|B']), cacheKey: JSON.stringify(['A|B']) };
  const filtered = read(filter);
  expect(filtered).not.toBe(known);
  expect(read({ ...filter })).toBe(filtered);
  const omitted = {
    sites: new Set<string>(),
    paragraphs: new Map<string, string>(),
    key: 'same styles',
  };
  const partial = read({ ...filter, unlisted: omitted });
  expect(partial).not.toBe(filtered);
  expect(read({ ...filter, unlisted: omitted })).toBe(partial);
  expect(read({ ...filter, unlisted: { ...omitted } })).not.toBe(partial);
  for (let i = 0; i < 8; i++) {
    const name = String(i);
    read({ hiddenAuthors: new Set([name]), cacheKey: JSON.stringify([name]) });
  }
  expect(read()).not.toBe(known);
});
