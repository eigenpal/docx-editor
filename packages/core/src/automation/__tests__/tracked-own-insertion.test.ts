// Tracked edits over the runtime author's own pending insertion.
//
// Page typing in suggesting mode edits your own insertion in place: the words you delete from
// it leave, and the words you type join it. A tracked edit through the editing API does the
// same, as it does in Word, so a caller can revise its own proposal without rejecting it
// first. Your struck text, and explicit proposals, still refuse.

import { describe, expect, test } from 'bun:test';
import type { AutomationOperation } from '../operations.ts';
import type { AutomationHandle, AutomationHost } from '../protocol.ts';
import {
  docx,
  handleAt,
  handlesAt,
  open,
  paragraphTexts,
  paragraphsOf,
  reopen,
  roots,
  savedMainXml,
  savedPartBytes,
  spanAt,
  textAt,
} from './support/protocol.ts';
import {
  furnitureRef,
  headerPart,
  noteReference,
  notesPart,
  REL_TYPES,
  richDocx,
  sectionProperties,
} from './support/furniture.ts';

const ME = 'Avery Chen';
const TRACK = { op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author: ME } as const;
const STAMP = `w:author="${ME}" w:date="2026-09-01T00:00:00Z"`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

const HEAD = 'Payment is due within ';
const MINE = 'thirty (30) days';
const TAIL = ' of receipt.';
const START = HEAD.length;
const END = START + MINE.length;
const mine = () =>
  docx(`<w:p>${run(HEAD)}<w:ins w:id="7" ${STAMP}>${run(MINE)}</w:ins>${run(TAIL)}</w:p>`);

function span(host: AutomationHost, start: number, end: number) {
  const paragraph = paragraphsOf(host, roots(host).body)[0]!;
  return { start: { paragraph, offset: start }, end: { paragraph, offset: end } };
}

function tracked(host: AutomationHost, operation: AutomationOperation) {
  return host.execute({ operations: [TRACK, operation] });
}

function modelText(host: AutomationHost): string {
  return paragraphTexts(host, roots(host).body)[0]!;
}

/** The paragraph markup, without dates and identities that change per run. */
function bodyMarkup(host: AutomationHost): string {
  return savedMainXml(host)
    .replace(/^[\s\S]*<w:body>/, '')
    .replace(/<w:sectPr[\s\S]*$/, '')
    .replace(/<\/w:body>[\s\S]*$/, '')
    .replace(/ w:(date|id)="[^"]*"/g, '')
    .replace(/ w14:(paraId|textId)="[^"]*"/g, '')
    .replace(/ xml:space="preserve"/g, '');
}

function revisions(host: AutomationHost): readonly AutomationHandle[] {
  return handlesAt(
    host.execute({ operations: [{ op: 'getRevisions', body: roots(host).body }] }),
    0
  );
}

function decideAll(host: AutomationHost, action: 'accept' | 'reject'): string {
  const response = host.execute({
    operations: [{ op: 'resolveRevisionBatch', body: roots(host).body, action }],
  });
  expect(response.ok).toBe(true);
  return modelText(host);
}

function answerText(host: AutomationHost, response: ReturnType<typeof tracked>): string {
  const answer = spanAt(response, 1);
  return textAt(
    host.execute({ operations: [{ op: 'getSpanText', span: answer, projection: 'model' }] }),
    0
  );
}

describe('your own pending insertion', () => {
  test('replacing words in it rewrites the insertion, with nothing struck', () => {
    const host = open(mine());
    const response = tracked(host, {
      op: 'replaceSpan',
      span: span(host, START, START + 'thirty'.length),
      text: 'sixty',
    });
    expect(response.ok).toBe(true);
    expect(answerText(host, response)).toBe('sixty');
    expect(modelText(host)).toBe(`${HEAD}sixty (30) days${TAIL}`);
    expect(bodyMarkup(host)).not.toContain('w:del');
    // The new words go beside what is left of the insertion, and review as one decision.
    expect(revisions(host)).toHaveLength(1);
    expect(decideAll(reopen(host).host, 'accept')).toBe(`${HEAD}sixty (30) days${TAIL}`);
    expect(decideAll(host, 'reject')).toBe(`${HEAD}${TAIL}`);
  });

  test('deleting words from it removes them', () => {
    const host = open(mine());
    const from = START + 'thirty'.length;
    const response = tracked(host, {
      op: 'replaceSpan',
      span: span(host, from, from + ' (30)'.length),
      text: '',
    });
    expect(response.ok).toBe(true);
    expect(modelText(host)).toBe(`${HEAD}thirty days${TAIL}`);
    expect(bodyMarkup(host)).not.toContain('w:del');
    expect(revisions(host)).toHaveLength(1);
  });

  test('deleting all of it leaves no revision', () => {
    const host = open(mine());
    expect(tracked(host, { op: 'replaceSpan', span: span(host, START, END), text: '' }).ok).toBe(
      true
    );
    expect(modelText(host)).toBe(`${HEAD}${TAIL}`);
    expect(revisions(host)).toEqual([]);
  });

  test('a range over agreed text and your insertion strikes only the agreed text', () => {
    const host = open(mine());
    const from = START - 'within '.length;
    const response = tracked(host, {
      op: 'replaceSpan',
      span: span(host, from, START + 'thirty'.length),
      text: 'in sixty',
    });
    expect(response.ok).toBe(true);
    expect(answerText(host, response)).toBe('in sixty');
    expect(decideAll(reopen(host).host, 'accept')).toBe(`Payment is due in sixty (30) days${TAIL}`);
    expect(decideAll(host, 'reject')).toBe(`${HEAD}${TAIL}`);
  });

  test('the range a tracked replacement returned can be replaced again', () => {
    const host = open(docx(`<w:p>${run(`${HEAD}${MINE}${TAIL}`)}</w:p>`));
    const first = tracked(host, {
      op: 'replaceSpan',
      span: span(host, START, END),
      text: 'sixty days',
    });
    expect(first.ok).toBe(true);
    const second = tracked(host, {
      op: 'replaceSpan',
      span: spanAt(first, 1),
      text: 'ninety days',
    });
    expect(second.ok).toBe(true);
    expect(answerText(host, second)).toBe('ninety days');
    expect(decideAll(reopen(host).host, 'accept')).toBe(`${HEAD}ninety days${TAIL}`);
    expect(decideAll(host, 'reject')).toBe(`${HEAD}${MINE}${TAIL}`);
  });
});

describe('content inside your own insertion', () => {
  const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
  const EQUATION = `<m:oMath xmlns:m="${M}"><m:r><m:t>x</m:t></m:r></m:oMath>`;
  // "Head " + your insertion + "abc". Each case gives the length of the insertion in the
  // paragraph's offsets, where an equation or a simple field counts as one character.
  const own = (inner: string) =>
    docx(`<w:p>${run('Head ')}<w:ins w:id="7" ${STAMP}>${inner}</w:ins>${run('abc')}</w:p>`);
  const cases: readonly (readonly [string, string, number])[] = [
    ['an equation (m:oMath)', `${run('sum ')}${EQUATION}${run(' is')}`, 8],
    [
      'a display equation (m:oMathPara)',
      `<m:oMathPara xmlns:m="${M}"><m:oMath><m:r><m:t>y</m:t></m:r></m:oMath></m:oMathPara>`,
      1,
    ],
    [
      'a simple field with two result runs',
      `<w:fldSimple w:instr=" PAGE ">${run('1')}${run('2')}</w:fldSimple>`,
      1,
    ],
    [
      'a complex field',
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>' +
        `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('1')}` +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
      1,
    ],
    ['an empty simple field', '<w:fldSimple w:instr=" PAGE "/>', 1],
    [
      'a run, an empty simple field, and a run',
      `${run('X')}<w:fldSimple w:instr=" PAGE "/>${run('Y')}`,
      3,
    ],
    ['a tab and a break', '<w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/></w:r>', 4],
    ['a link', `<w:hyperlink w:anchor="x">${run('link')}</w:hyperlink>`, 4],
  ];

  for (const [name, inner, length] of cases) {
    test(`replacing an insertion with ${name} puts the new words in its place`, () => {
      const host = open(own(inner));
      const response = tracked(host, {
        op: 'replaceSpan',
        span: span(host, 5, 5 + length),
        text: 'NEW',
      });
      expect(response.ok).toBe(true);
      expect(answerText(host, response)).toBe('NEW');
      expect(modelText(host)).toBe('Head NEWabc');
      expect(bodyMarkup(host)).not.toContain('w:del');
    });
  }

  test('a replacement over part of an equation insertion lands where the words were', () => {
    const host = open(own(`${run('sum ')}${EQUATION}${run(' is')}`));
    // "m", a space, and the equation.
    const response = tracked(host, { op: 'replaceSpan', span: span(host, 7, 10), text: 'NEW' });
    expect(response.ok).toBe(true);
    expect(answerText(host, response)).toBe('NEW');
    expect(modelText(host)).toBe('Head suNEW isabc');
  });

  test('deleting all of it returns a range that later edits can use', () => {
    const host = open(
      docx(`<w:p>${run('Head ')}<w:ins w:id="7" ${STAMP}>${run('ABC')}</w:ins></w:p>`)
    );
    const deleted = tracked(host, { op: 'replaceSpan', span: span(host, 5, 8), text: '' });
    expect(deleted.ok).toBe(true);
    const returned = spanAt(deleted, 1);
    expect(returned.start.offset).toBe(5);
    expect(returned.end.offset).toBe(5);
    const next = tracked(host, { op: 'replaceSpan', span: returned, text: 'XYZ' });
    expect(next.ok).toBe(true);
    expect(modelText(host)).toBe('Head XYZ');
  });

  test('deleting words in the middle returns the place they left', () => {
    const host = open(own(run('ABC')));
    const deleted = tracked(host, { op: 'replaceSpan', span: span(host, 5, 8), text: '' });
    expect(deleted.ok).toBe(true);
    expect(spanAt(deleted, 1).start.offset).toBe(5);
    expect(modelText(host)).toBe('Head abc');
  });

  test("a range over your insertion and another author's inserted link lands after the link", () => {
    const other = 'w:author="Blake Ortiz" w:date="2026-09-01T00:00:00Z"';
    const host = open(
      docx(
        `<w:p><w:ins w:id="7" ${STAMP}>${run('mine12')}</w:ins>` +
          `<w:ins w:id="8" ${other}><w:hyperlink w:anchor="x">${run('link12')}</w:hyperlink></w:ins>` +
          `${run('tail')}</w:p>`
      )
    );
    const response = tracked(host, { op: 'replaceSpan', span: span(host, 0, 16), text: 'NEW' });
    expect(response.ok).toBe(true);
    expect(answerText(host, response)).toBe('NEW');
    // Your words leave; the link text and "tail" are struck, and the new words follow them.
    expect(modelText(host)).toBe('link12tailNEW');
    expect(bodyMarkup(host)).not.toContain('mine12');
    expect(decideAll(host, 'accept')).toBe('NEW');
  });
});

describe('your own insertion inside a link or content control', () => {
  const OWN = `<w:ins w:id="7" ${STAMP}>${run('ABC')}</w:ins>`;
  const control = (inner: string) =>
    `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
  const link = (inner: string) => `<w:hyperlink w:anchor="x">${inner}</w:hyperlink>`;
  const cases: readonly (readonly [string, string, number, string])[] = [
    ['all of a control', control(OWN), 5, 'Head NEWabc'],
    ['the start of a control', control(OWN + run('XY')), 5, 'Head NEWXYabc'],
    ['the end of a control', control(run('XY') + OWN), 7, 'Head XYNEWabc'],
    ['all of a link', link(OWN), 5, 'Head NEWabc'],
    ['the start of a link', link(OWN + run('XY')), 5, 'Head NEWXYabc'],
  ];
  for (const [name, inner, from, expected] of cases) {
    test(`replacing your words at ${name} keeps the new words inside it`, () => {
      const host = open(docx(`<w:p>${run('Head ')}${inner}${run('abc')}</w:p>`));
      const response = tracked(host, {
        op: 'replaceSpan',
        span: span(host, from, from + 3),
        text: 'NEW',
      });
      expect(response.ok).toBe(true);
      expect(answerText(host, response)).toBe('NEW');
      expect(modelText(host)).toBe(expected);
      const container = name.endsWith('control')
        ? /<w:sdtContent>(.*)<\/w:sdtContent>/
        : /<w:hyperlink[^>]*>(.*)<\/w:hyperlink>/;
      expect(container.exec(bodyMarkup(host))?.[1]).toContain('NEW');
      expect(bodyMarkup(host)).not.toContain('ABC');
    });
  }

  for (const [name, wrap] of [
    ['control', control],
    ['link', link],
  ] as const) {
    test(`the range a tracked replacement in a ${name} returned can be replaced again inside it`, () => {
      const host = open(docx(`<w:p>${run('Head ')}${wrap(run('ABC'))}${run('abc')}</w:p>`));
      const first = tracked(host, { op: 'replaceSpan', span: span(host, 5, 8), text: 'NEW' });
      expect(first.ok).toBe(true);
      const second = tracked(host, { op: 'replaceSpan', span: spanAt(first, 1), text: 'TWO' });
      expect(second.ok).toBe(true);
      expect(answerText(host, second)).toBe('TWO');
      const markup = bodyMarkup(host);
      const inside =
        name === 'control'
          ? /<w:sdtContent>(.*)<\/w:sdtContent>/
          : /<w:hyperlink[^>]*>(.*)<\/w:hyperlink>/;
      expect(inside.exec(markup)?.[1]).toContain('TWO');
      expect(markup).not.toContain('NEW');
      expect(decideAll(host, 'accept')).toBe('Head TWOabc');
    });
  }
});

describe('replacing all of your own insertion', () => {
  const own = (inner: string) =>
    docx(`<w:p>${run('Head ')}<w:ins w:id="7" ${STAMP}>${inner}</w:ins>${run(' tail')}</w:p>`);
  for (const [text, replacement] of [
    ['😀', 'NEW'],
    ['😀ab', 'NEW'],
    ['😀😀', '🎉'],
    ['a😀', 'NEW'],
  ] as const) {
    test(`text ${text} that starts with or holds an emoji`, () => {
      const host = open(own(run(text)));
      const response = tracked(host, {
        op: 'replaceSpan',
        span: span(host, 5, 5 + text.length),
        text: replacement,
      });
      expect(response.ok).toBe(true);
      expect(answerText(host, response)).toBe(replacement);
      expect(modelText(host)).toBe(`Head ${replacement} tail`);
      expect(revisions(host)).toHaveLength(1);
    });
  }

  test('the new text takes the formatting of the first run, whatever its length', () => {
    const bold = (text: string) =>
      `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
    for (const first of ['B', 'Bold']) {
      const host = open(own(bold(first) + run('plain')));
      const length = first.length + 'plain'.length;
      expect(
        tracked(host, { op: 'replaceSpan', span: span(host, 5, 5 + length), text: 'NEW' }).ok
      ).toBe(true);
      expect(modelText(host)).toBe('Head NEW tail');
      expect(bodyMarkup(host)).toMatch(/<w:r><w:rPr><w:b\/><\/w:rPr><w:t>NEW<\/w:t><\/w:r>/);
    }
  });
});

describe('your own insertion in other stories', () => {
  test('a header and a footnote revise it in place', () => {
    const owned = `<w:p>${run('Head ')}<w:ins w:id="7" ${STAMP}>${run('ABC')}</w:ins>${run('abc')}</w:p>`;
    const host = open(
      richDocx({
        body:
          `<w:p>${run('Body')}${noteReference('footnote', 2)}</w:p>` +
          sectionProperties([furnitureRef('header', 'rId10', 'default')]),
        rels: [
          { id: 'rId10', type: REL_TYPES.header, target: 'header1.xml' },
          { id: 'rId20', type: REL_TYPES.footnotes, target: 'footnotes.xml' },
        ],
        parts: [
          headerPart('word/header1.xml', owned),
          notesPart('footnote', [{ id: 2, xml: owned }]),
        ],
      })
    );
    const { document } = roots(host);
    const section = handlesAt(
      host.execute({ operations: [{ op: 'getSections', document }] }),
      0
    )[0]!;
    const header = handleAt(
      host.execute({
        operations: [{ op: 'getFurniture', section, kind: 'header', variant: 'default' }],
      }),
      0
    );
    const note = handlesAt(
      host.execute({ operations: [{ op: 'getNotes', document, noteKind: 'footnote' }] }),
      0
    )[0]!;
    const noteBody = handleAt(host.execute({ operations: [{ op: 'getNoteBody', note }] }), 0);
    for (const story of [header, noteBody]) {
      const paragraph = paragraphsOf(host, story)[0]!;
      const response = tracked(host, {
        op: 'replaceSpan',
        span: { start: { paragraph, offset: 5 }, end: { paragraph, offset: 8 } },
        text: 'NEW',
      });
      expect(response.ok).toBe(true);
      expect(paragraphTexts(host, story)[0]).toBe('Head NEWabc');
    }
    expect(savedPartBytes(host, 'word/header1.xml')).not.toContain('ABC');
    expect(savedPartBytes(host, 'word/footnotes.xml')).not.toContain('ABC');
  });
});

describe('still refused', () => {
  test('a strike over only your struck text', () => {
    const host = open(
      docx(
        `<w:p>${run(HEAD)}<w:del w:id="8" ${STAMP}><w:r><w:delText>${MINE}</w:delText></w:r></w:del>${run(TAIL)}</w:p>`
      )
    );
    const response = tracked(host, {
      op: 'replaceSpan',
      span: span(host, START + 2, END - 2),
      text: 'x',
    });
    expect(response.results.at(-1)).toMatchObject({
      status: 'error',
      error: { code: 'unsupported-revision' },
    });
  });

  test('an explicit proposal inside your insertion', () => {
    const host = open(mine());
    const response = host.execute({
      operations: [
        { op: 'proposeReplacement', span: span(host, START, START + 6), text: 'sixty', author: ME },
      ],
    });
    expect(response.results[0]).toMatchObject({
      status: 'error',
      error: { code: 'unsupported-revision' },
    });
  });
});
