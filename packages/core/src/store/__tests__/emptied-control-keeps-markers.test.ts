// An edit or a revision decision that empties a content control, or removes one, keeps each
// range marker whose partner stays outside the removed content. Bookmarks, comment ranges and
// permission ranges pair a start and an end by `w:id` (ECMA-376 Part 1, 17.13.2, 17.13.6.1,
// 17.13.6.2, 17.13.4.3, 17.13.4.4, 17.13.7.1, and 17.13.7.2), so dropping one half leaves the
// other without a partner. The emptied control still shows its placeholder.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import { applyTreeOp } from '../store/tree-op-apply.ts';
import { ADA, apply, part, xml } from './tracked-edit-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const sdt = (inner: string, properties = '') =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const link = (inner: string) => `<w:hyperlink w:anchor="target">${inner}</w:hyperlink>`;
const BM_START = '<w:bookmarkStart w:id="1" w:name="mark"/>';
const BM_END = '<w:bookmarkEnd w:id="1"/>';
const REV = 'w:author="Bo" w:date="2026-01-01T00:00:00Z"';
/** The emptied control shows the five-space placeholder after the kept bookmark start. */
const PROMPT_AFTER_START =
  /<w:showingPlcHdr\/><\/w:sdtPr><w:sdtContent><w:bookmarkStart w:id="1" w:name="mark"\/><w:r><w:t xml:space="preserve"> {5}<\/w:t><\/w:r><\/w:sdtContent>/;

/** "ab" + control("Outer " + `wrapped`) + "cd" + bookmark end: the control covers [2,13). */
const nested = (wrapped: string, after = BM_END) =>
  `<w:p>${run('ab')}${sdt(run('Outer ') + wrapped)}${run('cd')}${after}</w:p>`;

/** The first paragraph in the part that holds a control directly, at any depth. */
function firstParagraph(source: OoxmlPart): string {
  const walk = (node: OoxmlNode): string | undefined => {
    if (node.kind === 'textValue') return undefined;
    if (node.kind === 'paragraph' && node.children.some((c) => c.kind === 'contentControl'))
      return node.id;
    for (const child of node.children) {
      const found = walk(child);
      if (found) return found;
    }
    return undefined;
  };
  const found = walk(source.root);
  if (!found) throw new Error('no paragraph');
  return found;
}

function decideAll(source: OoxmlPart, op: 'acceptRevision' | 'rejectRevision'): OoxmlPart {
  const ids = new Set(
    [...xml(source).matchAll(/<w:(?:del|ins) [^<>]*w:id="(\d+)"/g)].map((m) => m[1]!)
  );
  let decided = source;
  for (const id of ids) decided = apply(decided, { op, revision: { id, ...ADA } });
  return decided;
}

function strike(source: OoxmlPart, start: number, end: number, paragraph = firstParagraph(source)) {
  return apply(source, { op: 'deleteText', paragraphId: paragraph, start, end, revision: ADA });
}

function deleteUntracked(source: OoxmlPart, start: number, end: number) {
  return apply(source, { op: 'deleteText', paragraphId: firstParagraph(source), start, end });
}

function expectOneBookmarkPair(saved: string) {
  expect(saved.match(/<w:bookmarkStart /g)).toHaveLength(1);
  expect(saved.match(/<w:bookmarkEnd /g)).toHaveLength(1);
}

describe('a prompt restore keeps markers wrapped in the content it replaces', () => {
  for (const [name, wrapped, end] of [
    ['a nested control', sdt(BM_START + run('Inner')), 13],
    ['a hyperlink', link(BM_START + run('Inner')), 13],
    [
      'a smart tag',
      `<w:smartTag w:uri="u" w:element="e">${BM_START}${run('Inner')}</w:smartTag>`,
      13,
    ],
    ['a control in a hyperlink', link(sdt(BM_START + run('Inner'))), 13],
  ] as const) {
    test(`accepting a strike keeps a bookmark start in ${name}`, () => {
      const accepted = xml(decideAll(strike(part(nested(wrapped)), 2, end), 'acceptRevision'));
      expectOneBookmarkPair(accepted);
      expect(accepted).toMatch(PROMPT_AFTER_START);
      expect(accepted).not.toContain('<w:del ');
    });

    test(`an untracked deletion keeps a bookmark start in ${name}`, () => {
      const deleted = xml(deleteUntracked(part(nested(wrapped)), 2, end));
      expectOneBookmarkPair(deleted);
      expect(deleted).toMatch(PROMPT_AFTER_START);
    });
  }

  test('a comment range and its anchor stay whole', () => {
    const body = nested(
      sdt('<w:commentRangeStart w:id="3"/>' + run('Inner')),
      '<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r>'
    );
    const accepted = xml(decideAll(strike(part(body), 2, 13), 'acceptRevision'));
    expect(accepted).toContain('<w:commentRangeStart w:id="3"/>');
    expect(accepted).toContain('<w:commentRangeEnd w:id="3"/>');
    expect(accepted).toContain('<w:commentReference w:id="3"/>');
    expect(accepted).toContain('<w:showingPlcHdr/>');
  });

  test('a comment anchor inside the nested control stays with the range it closes', () => {
    const body =
      `<w:p><w:commentRangeStart w:id="4"/>${run('ab')}` +
      sdt(
        run('Outer ') +
          sdt(
            run('Inner') + '<w:commentRangeEnd w:id="4"/><w:r><w:commentReference w:id="4"/></w:r>'
          )
      ) +
      `${run('cd')}</w:p>`;
    const accepted = xml(decideAll(strike(part(body), 2, 13), 'acceptRevision'));
    expect(accepted).toContain(
      '<w:commentRangeEnd w:id="4"/><w:r><w:commentReference w:id="4"/></w:r>'
    );
    expect(accepted).not.toContain('<w:del ');
  });

  test('a permission range keeps its start', () => {
    const body = nested(
      sdt('<w:permStart w:id="5" w:edGrp="everyone"/>' + run('Inner')),
      '<w:permEnd w:id="5"/>'
    );
    const accepted = xml(decideAll(strike(part(body), 2, 13), 'acceptRevision'));
    expect(accepted).toMatch(/<w:permStart [^>]*w:id="5"/);
    expect(accepted).toContain('<w:permEnd w:id="5"/>');
  });

  test('a bookmark that starts and ends inside the nested control goes with it', () => {
    const accepted = xml(
      decideAll(
        strike(part(nested(sdt(BM_START + run('Inner') + BM_END), '')), 2, 13),
        'acceptRevision'
      )
    );
    expect(accepted).not.toContain('bookmark');
    expect(accepted).toContain('<w:showingPlcHdr/>');
  });

  test('rejecting an insertion keeps the bookmark start it wrapped', () => {
    const inserted =
      `<w:ins w:id="7" w:author="Bo" w:date="2026-01-01T00:00:00Z">` +
      `${run('Outer ')}${sdt(BM_START + run('Inner'))}</w:ins>`;
    const rejected = xml(
      apply(part(`<w:p>${run('ab')}${sdt(inserted)}${run('cd')}${BM_END}</w:p>`), {
        op: 'rejectRevision',
        revision: { id: '7', author: 'Bo', date: '2026-01-01T00:00:00Z' },
      })
    );
    expectOneBookmarkPair(rejected);
    expect(rejected).toContain('<w:showingPlcHdr/>');
    expect(rejected).not.toContain('<w:ins');
  });

  test('a value written over the content keeps the bookmark start', () => {
    const before = part(nested(sdt(BM_START + run('Inner'))));
    const written = xml(
      apply(before, {
        op: 'setContentControlValue',
        controlId: findOuterControl(before)!,
        value: 'New',
      })
    );
    expectOneBookmarkPair(written);
    expect(written).toMatch(
      /<w:bookmarkStart w:id="1" w:name="mark"\/><w:r><w:t>New<\/w:t><\/w:r>/
    );
  });

  test('a block control keeps the markers of the paragraphs its value removes', () => {
    const body =
      `<w:p>${run('Before')}</w:p>` +
      sdt(`<w:p/><w:p>${link(BM_START)}</w:p>`, '<w:text/>') +
      `<w:p>${run('After')}${BM_END}</w:p>`;
    const before = part(body);
    const written = xml(
      apply(before, {
        op: 'setContentControlValue',
        controlId: findOuterControl(before)!,
        value: 'New',
      })
    );
    expectOneBookmarkPair(written);
    // The bookmark starts before the value, so it still covers what the control shows.
    expect(written).toContain(`<w:sdtContent><w:p>${BM_START}<w:r><w:t>New</w:t></w:r></w:p>`);
  });
});

describe('removing a control keeps the markers whose partners stay', () => {
  const body = `<w:p>${run('He')}${sdt(BM_START + run('Control'))}${run(' Ta')}${BM_END}${run('il')}</w:p>`;

  // A strike past both ends of this control strikes its content from inside, so accept keeps
  // the control and its prompt (`tracked-control-strike-keeps-parts.test.ts`).
  test('accepting a strike past both ends keeps the control and its bookmark start', () => {
    const accepted = xml(decideAll(strike(part(body), 1, 11), 'acceptRevision'));
    expect(accepted).toContain(
      `<w:r><w:t>H</w:t></w:r><w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${BM_START}`
    );
    expectOneBookmarkPair(accepted);
  });

  // A document can already hold a control that a deletion strikes whole (`w:del` around
  // `w:sdt`, 17.13.5.14). Accepting it removes the control and keeps the bookmark start.
  const struckWhole =
    `<w:p>${run('He')}<w:del w:id="9" w:author="Ada Lovelace" w:date="2026-01-02T03:04:05Z">` +
    `<w:sdt><w:sdtPr/><w:sdtContent>${BM_START}<w:r><w:delText>Control</w:delText></w:r>` +
    `</w:sdtContent></w:sdt></w:del>${run(' Ta')}${BM_END}${run('il')}</w:p>`;

  test('accepting a strike of the whole control keeps its bookmark start', () => {
    const accepted = xml(decideAll(part(struckWhole), 'acceptRevision'));
    expect(accepted).not.toContain('<w:sdt>');
    expect(accepted).toContain(
      `<w:r><w:t>He</w:t></w:r>${BM_START}<w:r><w:t xml:space="preserve"> Ta</w:t></w:r>${BM_END}`
    );
  });

  test('rejecting a strike of the whole control restores it with its bookmark start', () => {
    const rejected = xml(decideAll(part(struckWhole), 'rejectRevision'));
    expect(rejected).toContain(
      `<w:sdtContent>${BM_START}<w:r><w:t>Control</w:t></w:r></w:sdtContent>`
    );
    expectOneBookmarkPair(rejected);
  });

  test('rejecting a strike past both ends restores the control with its bookmark start', () => {
    const rejected = xml(decideAll(strike(part(body), 1, 11), 'rejectRevision'));
    expect(rejected).toContain(
      `<w:sdtContent>${BM_START}<w:r><w:t>Control</w:t></w:r></w:sdtContent>`
    );
    expectOneBookmarkPair(rejected);
  });

  test('removing the control without its content keeps its bookmark start', () => {
    const before = part(body);
    const removed = xml(
      apply(before, {
        op: 'removeContentControl',
        controlId: findOuterControl(before)!,
        keepContent: false,
      })
    );
    expect(removed).toContain(
      `<w:r><w:t>He</w:t></w:r>${BM_START}<w:r><w:t xml:space="preserve"> Ta</w:t></w:r>`
    );
  });

  test('a bookmark wholly inside the removed control goes with it', () => {
    const before = part(
      `<w:p>${run('He')}${sdt(BM_START + run('Control') + BM_END)}${run('il')}</w:p>`
    );
    const removed = xml(
      apply(before, {
        op: 'removeContentControl',
        controlId: findOuterControl(before)!,
        keepContent: false,
      })
    );
    expect(removed).not.toContain('bookmark');
  });

  test('a control removed from a tracked insertion leaves its marker in place of the insertion', () => {
    const inserted = `<w:ins w:id="8" w:author="Bo" w:date="2026-01-01T00:00:00Z">${sdt(BM_START + run('X'))}</w:ins>`;
    const before = part(`<w:p>${run('ab')}${inserted}${run('cd')}${BM_END}</w:p>`);
    const removed = xml(
      apply(before, {
        op: 'removeContentControl',
        controlId: findOuterControl(before)!,
        keepContent: false,
      })
    );
    expect(removed).not.toContain('<w:ins');
    expect(removed).toContain(`<w:r><w:t>ab</w:t></w:r>${BM_START}<w:r><w:t>cd</w:t></w:r>`);
  });

  test('a control removed from a tracked deletion leaves its marker in place of the deletion', () => {
    const struck =
      `<w:del w:id="8" w:author="Bo" w:date="2026-01-01T00:00:00Z">` +
      `${sdt(BM_START + '<w:r><w:delText>X</w:delText></w:r>')}</w:del>`;
    const before = part(`<w:p>${run('ab')}${struck}${run('cd')}${BM_END}</w:p>`);
    const removed = xml(
      apply(before, {
        op: 'removeContentControl',
        controlId: findOuterControl(before)!,
        keepContent: false,
      })
    );
    expect(removed).not.toContain('<w:del');
    expect(removed).toContain(`<w:r><w:t>ab</w:t></w:r>${BM_START}<w:r><w:t>cd</w:t></w:r>`);
  });

  test('a deletion that holds more than the removed control keeps the rest', () => {
    const struck =
      `<w:del w:id="8" w:author="Bo" w:date="2026-01-01T00:00:00Z">` +
      `<w:r><w:delText>Y</w:delText></w:r>${sdt('<w:r><w:delText>X</w:delText></w:r>')}</w:del>`;
    const before = part(`<w:p>${run('ab')}${struck}${run('cd')}</w:p>`);
    const removed = xml(
      apply(before, {
        op: 'removeContentControl',
        controlId: findOuterControl(before)!,
        keepContent: false,
      })
    );
    expect(removed).toMatch(/<w:del [^>]*><w:r><w:delText>Y<\/w:delText><\/w:r><\/w:del>/);
    expect(removed).not.toContain('>X<');
  });

  // `w:moveFrom` and `w:moveTo` are CT_RunTrackChange too (ECMA-376 Part 1, 17.13.5.22 and
  // 17.13.5.25). An emptied one marks nothing and goes; the move range markers beside it stay.
  for (const [name, wrap] of [
    ['a move source', (inner: string) => `<w:moveFrom w:id="8" ${REV}>${inner}</w:moveFrom>`],
    ['a move destination', (inner: string) => `<w:moveTo w:id="8" ${REV}>${inner}</w:moveTo>`],
    // A struck insertion: the `w:del` and the `w:ins` around it both mark only the control.
    [
      'a deletion inside an insertion',
      (inner: string) => `<w:ins w:id="9" ${REV}><w:del w:id="8" ${REV}>${inner}</w:del></w:ins>`,
    ],
    [
      'an insertion inside a deletion',
      (inner: string) => `<w:del w:id="9" ${REV}><w:ins w:id="8" ${REV}>${inner}</w:ins></w:del>`,
    ],
  ] as const) {
    test(`a control removed from ${name} leaves no empty tracked change`, () => {
      const range = '<w:moveFromRangeStart w:id="3" w:name="m"/>';
      const before = part(
        `<w:p>${run('ab')}${range}${wrap(sdt(BM_START + '<w:r><w:delText>X</w:delText></w:r>'))}` +
          `<w:moveFromRangeEnd w:id="3"/>${run('cd')}${BM_END}</w:p>`
      );
      const removed = xml(
        apply(before, {
          op: 'removeContentControl',
          controlId: findOuterControl(before)!,
          keepContent: false,
        })
      );
      expect(removed).not.toMatch(/<w:(?:ins|del|moveFrom|moveTo)[ >]/);
      expect(removed).toContain(`${range}${BM_START}<w:moveFromRangeEnd w:id="3"/>`);
    });
  }

  test('an insertion that holds a struck control and other content keeps the other content', () => {
    const before = part(
      `<w:p>${run('ab')}<w:ins w:id="9" ${REV}>${run('Y')}<w:del w:id="8" ${REV}>` +
        `${sdt('<w:r><w:delText>X</w:delText></w:r>')}</w:del></w:ins>${run('cd')}</w:p>`
    );
    const removed = xml(
      apply(before, {
        op: 'removeContentControl',
        controlId: findOuterControl(before)!,
        keepContent: false,
      })
    );
    expect(removed).toMatch(/<w:ins [^>]*><w:r><w:t>Y<\/w:t><\/w:r><\/w:ins>/);
    expect(removed).not.toContain('<w:del');
  });

  test('a block control removed from a table cell leaves its marker in the cell paragraph', () => {
    const before = part(
      `<w:tbl><w:tr><w:tc>${sdt(`<w:p>${BM_START}${run('X')}</w:p>`)}</w:tc></w:tr></w:tbl><w:p>${run('y')}${BM_END}</w:p>`
    );
    const removed = applyTreeOp(before, {
      op: 'removeContentControl',
      controlId: findOuterControl(before)!,
      keepContent: false,
    });
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(xml(removed.part)).toMatch(/<w:tc><w:p[^>]*>(<w:pPr\/>)?<w:bookmarkStart w:id="1"/);
  });
});

describe('a block control removal moves its markers into the paragraphs beside it', () => {
  const remove = (body: string) => {
    const before = part(body);
    return xml(
      apply(before, {
        op: 'removeContentControl',
        controlId: findOuterControl(before)!,
        keepContent: false,
      })
    );
  };

  test('a range end and the comment anchor go to the end of the previous paragraph', () => {
    const removed = remove(
      `<w:p><w:commentRangeStart w:id="3"/>${run('a')}</w:p>` +
        sdt(
          `<w:p>${run('X')}<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r></w:p>`
        ) +
        `<w:p>${run('b')}</w:p>`
    );
    expect(removed).toContain(
      `${run('a').replace(' xml:space="preserve"', '')}<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r></w:p>`
    );
    expect(removed).not.toContain('<w:sdt>');
  });

  test('a range start goes to the start of the next paragraph', () => {
    const removed = remove(
      `<w:p>${run('a')}</w:p>${sdt(`<w:p>${BM_START}${run('X')}</w:p>`)}` +
        `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run('b')}${BM_END}</w:p>`
    );
    expect(removed).toContain(
      `<w:pPr><w:jc w:val="center"/></w:pPr>${BM_START}<w:r><w:t>b</w:t></w:r>${BM_END}`
    );
    expectOneBookmarkPair(removed);
  });

  test('with a table on each side, a range marker stays at block level', () => {
    const table = `<w:tbl><w:tr><w:tc><w:p>${run('t')}</w:p></w:tc></w:tr></w:tbl>`;
    const removed = remove(
      `${table}${sdt(`<w:p>${BM_START}${run('X')}</w:p>`)}${table}<w:p>${run('b')}${BM_END}</w:p>`
    );
    expect(removed).toContain(`</w:tbl>${BM_START}<w:tbl>`);
    expectOneBookmarkPair(removed);
  });
});

describe('a decision keeps the markers a tracked change holds directly', () => {
  test('accepting a deletion that holds a bookmark start keeps it', () => {
    const deleted =
      `<w:del w:id="9" w:author="Bo" w:date="2026-01-01T00:00:00Z">${BM_START}` +
      `<w:r><w:delText>gone</w:delText></w:r></w:del>`;
    const accepted = xml(
      apply(part(`<w:p>${run('ab')}${deleted}${run('cd')}${BM_END}</w:p>`), {
        op: 'acceptRevision',
        revision: { id: '9', author: 'Bo', date: '2026-01-01T00:00:00Z' },
      })
    );
    expect(accepted).toContain(`<w:r><w:t>ab</w:t></w:r>${BM_START}<w:r><w:t>cd</w:t></w:r>`);
  });

  test('rejecting an insertion that holds a comment anchor keeps the anchor', () => {
    const inserted =
      `<w:ins w:id="9" w:author="Bo" w:date="2026-01-01T00:00:00Z">${run('new')}` +
      `<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r></w:ins>`;
    const rejected = xml(
      apply(part(`<w:p><w:commentRangeStart w:id="3"/>${run('ab')}${inserted}</w:p>`), {
        op: 'rejectRevision',
        revision: { id: '9', author: 'Bo', date: '2026-01-01T00:00:00Z' },
      })
    );
    expect(rejected).toContain(
      '<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r>'
    );
    expect(rejected).not.toContain('new');
  });

  test('accepting a deletion inside a hyperlink removes the emptied link and keeps its marker', () => {
    const linked =
      `<w:hyperlink w:anchor="target">${BM_START}<w:del w:id="9" w:author="Bo" ` +
      `w:date="2026-01-01T00:00:00Z"><w:r><w:delText>link</w:delText></w:r></w:del></w:hyperlink>`;
    const accepted = xml(
      apply(part(`<w:p>${run('ab')}${linked}${run('cd')}${BM_END}</w:p>`), {
        op: 'acceptRevision',
        revision: { id: '9', author: 'Bo', date: '2026-01-01T00:00:00Z' },
      })
    );
    expect(accepted).not.toContain('<w:hyperlink');
    expect(accepted).toContain(`<w:r><w:t>ab</w:t></w:r>${BM_START}<w:r><w:t>cd</w:t></w:r>`);
  });
});

test('accepting a deletion inside a simple field removes the emptied field and keeps its marker', () => {
  const field =
    `<w:fldSimple w:instr=" PAGE ">${BM_START}<w:del w:id="9" w:author="Bo" ` +
    `w:date="2026-01-01T00:00:00Z"><w:r><w:delText>1</w:delText></w:r></w:del></w:fldSimple>`;
  const accepted = xml(
    apply(part(`<w:p>${run('ab')}${field}${run('cd')}${BM_END}</w:p>`), {
      op: 'acceptRevision',
      revision: { id: '9', author: 'Bo', date: '2026-01-01T00:00:00Z' },
    })
  );
  expect(accepted).not.toContain('<w:fldSimple');
  expect(accepted).toContain(`<w:r><w:t>ab</w:t></w:r>${BM_START}<w:r><w:t>cd</w:t></w:r>`);
});

test('accepting a deletion that empties one equation of several keeps the equation and its marker', () => {
  const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
  const math =
    `<m:oMathPara xmlns:m="${M}"><m:oMath>${BM_START}<w:del w:id="9" w:author="Bo" ` +
    `w:date="2026-01-01T00:00:00Z"><m:r><m:t>x</m:t></m:r></w:del></m:oMath>` +
    `<m:oMath><m:r><m:t>y</m:t></m:r></m:oMath></m:oMathPara>`;
  const accepted = xml(
    apply(part(`<w:p>${run('ab')}${math}${run('cd')}${BM_END}</w:p>`), {
      op: 'acceptRevision',
      revision: { id: '9', author: 'Bo', date: '2026-01-01T00:00:00Z' },
    })
  );
  // `m:oMathPara` admits only `m:oMathParaPr` and `m:oMath` (ECMA-376 Part 1, 22.1.2.78).
  expect(accepted).not.toMatch(/<m:oMathPara[^>]*><w:bookmarkStart/);
  expectOneBookmarkPair(accepted);
});

describe('the same rule in every story', () => {
  const stories: [string, (body: string) => OoxmlPart][] = [
    ['a table cell', (body) => part(`<w:tbl><w:tr><w:tc>${body}</w:tc></w:tr></w:tbl><w:p/>`)],
    [
      'a header',
      (body) => {
        const read = readOoxmlPart(`<w:hdr xmlns:w="${W}">${body}</w:hdr>`, {
          name: '/word/header1.xml',
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
        });
        if (!read.ok) throw new Error(read.reason);
        return read.part;
      },
    ],
    [
      'a text box',
      (body) =>
        part(
          `<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>` +
            `<w:txbxContent>${body}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`
        ),
    ],
  ];
  for (const [name, make] of stories) {
    test(`accepting a strike in ${name} keeps the bookmark start`, () => {
      const before = make(nested(sdt(BM_START + run('Inner'))));
      const accepted = xml(decideAll(strike(before, 2, 13), 'acceptRevision'));
      expectOneBookmarkPair(accepted);
      expect(accepted).toMatch(PROMPT_AFTER_START);
    });
  }
});

/** The outermost control in the part. */
function findOuterControl(source: OoxmlPart): string | undefined {
  const walk = (node: OoxmlNode): string | undefined => {
    if (node.kind === 'textValue') return undefined;
    if (node.kind === 'contentControl') return node.id;
    for (const child of node.children) {
      const found = walk(child);
      if (found) return found;
    }
    return undefined;
  };
  return walk(source.root);
}
