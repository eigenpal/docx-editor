// The `noMarkup` projection where a pending deletion touches a match, and in every operation
// that takes a projection. `w:del` and `w:moveFrom` are CT_RunTrackChange (ECMA-376 Part 1,
// 17.13.5.14 and 17.13.5.22).

import { describe, expect, test } from 'bun:test';
import type { AutomationOperation, AutomationTextProjection } from '../operations.ts';
import type { AutomationHandle, AutomationHost } from '../protocol.ts';
import {
  docx,
  handleAt,
  handlesAt,
  open,
  paragraphsOf,
  refusal,
  reopen,
  roots,
  spanAt,
  spansAt,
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

const ADA = 'w:author="Ada" w:date="2026-01-01T00:00:00Z"';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const struck = (text: string) => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const del = (id: number, text: string) => `<w:del w:id="${id}" ${ADA}>${struck(text)}</w:del>`;
const ins = (id: number, text: string) => `<w:ins w:id="${id}" ${ADA}>${run(text)}</w:ins>`;
const para = (...inline: string[]) => `<w:p>${inline.join('')}</w:p>`;

// Model: `ab XX will provide give itYY end`. Shown: `ab will give it end`.
const MIXED = para(
  run('ab '),
  del(1, 'XX '),
  run('will '),
  del(2, 'provide '),
  ins(3, 'give '),
  run('it'),
  del(4, 'YY'),
  run(' end')
);

const NO_MARKUP = { projection: 'noMarkup' } as const;

function query(host: AutomationHost, operation: AutomationOperation) {
  return host.execute({ operations: [operation] });
}

function find(host: AutomationHost, text: string) {
  return spansAt(
    query(host, { op: 'search', scope: { body: roots(host).body }, text, options: NO_MARKUP }),
    0
  );
}

function bodyText(host: AutomationHost, projection: AutomationTextProjection): string {
  return textAt(query(host, { op: 'getText', target: roots(host).body, projection }), 0);
}

function documentOf(host: AutomationHost): AutomationHandle {
  return handleAt(query(host, { op: 'getDocument' }), 0);
}

describe('a noMarkup match beside hidden deletions', () => {
  test.each([
    ['a deletion inside', 'will give it', 6, 26],
    ['a deletion before the match', 'will', 6, 10],
    ['a deletion after the match', 'it', 24, 26],
    ['a deletion before, and one after', 'ab ', 0, 3],
    ['a match that starts after a deletion', ' end', 28, 32],
    ['a deletion between two words', 'it end', 24, 32],
  ])('covers only a deletion between its shown characters: %s', (_name, text, start, end) => {
    const host = open(docx(MIXED));
    expect(find(host, text).map((span) => [span.start.offset, span.end.offset])).toEqual([
      [start, end],
    ]);
  });

  test('answers the same span for the shown range', () => {
    const host = open(docx(MIXED));
    const paragraph = paragraphsOf(host, roots(host).body)[0]!;
    const span = spanAt(
      query(host, { op: 'getParagraphTextSpan', paragraph, start: 3, length: 12, ...NO_MARKUP }),
      0
    );
    expect([span.start.offset, span.end.offset]).toEqual([6, 26]);
  });

  test('does not end a text range on a hidden mark', () => {
    const host = open(
      docx(para(run('One'), del(1, '. Gone'), run(' and two. Three'), del(2, '!')))
    );
    const paragraph = paragraphsOf(host, roots(host).body)[0]!;
    const ranges = spansAt(
      query(host, {
        op: 'getTextRanges',
        scope: { paragraph },
        endingMarks: ['.', '!'],
        trimSpacing: true,
        ...NO_MARKUP,
      }),
      0
    );
    expect(ranges.map((span) => textAt(query(host, { op: 'getSpanText', span, ...NO_MARKUP }), 0)))
      // The deleted `.` splits nothing, and no range holds only the deleted `!`.
      .toEqual(['One and two.', 'Three']);
  });

  test('an untracked replacement removes the hidden deletion that the match covers', () => {
    const host = open(docx(MIXED));
    const [span] = find(host, 'will give it');
    expect(query(host, { op: 'replaceSpan', span: span!, text: 'must' }).ok).toBe(true);
    const saved = reopen(host).host;
    expect(bodyText(saved, 'noMarkup')).toBe('ab must end');
    expect(bodyText(saved, 'model')).toBe('ab XX mustYY end');
  });

  test('a tracked replacement by another author keeps the hidden deletion pending', () => {
    const host = open(docx(MIXED));
    const [span] = find(host, 'will give it');
    const response = host.execute({
      operations: [
        { op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author: 'Bob' },
        { op: 'replaceSpan', span: span!, text: 'must' },
      ],
    });
    expect(response.ok).toBe(true);
    const saved = reopen(host).host;
    expect(bodyText(saved, 'noMarkup')).toBe('ab must end');
    expect(bodyText(saved, 'original')).toBe('ab XX will provide itYY end');
  });
});

describe('what noMarkup hides', () => {
  const field = (result: string) =>
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF x </w:instrText></w:r>' +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${result}` +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  test.each([
    [
      'a deletion inside an insertion',
      para(run('a'), `<w:ins w:id="1" ${ADA}>${run('b')}${del(2, 'c')}${run('d')}</w:ins>`),
      'abd',
    ],
    [
      'an insertion inside a deletion',
      para(
        run('a'),
        `<w:del w:id="1" ${ADA}><w:ins w:id="2" ${ADA}>${struck('b')}</w:ins></w:del>`
      ),
      'a',
    ],
    [
      'the source of a move, not its destination',
      para(
        `<w:moveFrom w:id="1" ${ADA}>${run('from')}</w:moveFrom>`,
        run('-'),
        `<w:moveTo w:id="2" ${ADA}>${run('to')}</w:moveTo>`
      ),
      '-to',
    ],
    [
      'deleted text in a link',
      para(`<w:hyperlink w:anchor="x">${del(1, 'old')}${run('new')}</w:hyperlink>`),
      'new',
    ],
    ['deleted text in a field result', para(field(del(1, 'old') + ins(2, 'new'))), 'new'],
    [
      'a deleted field',
      para(run('a'), `<w:del w:id="1" ${ADA}>${field(struck('7'))}</w:del>`),
      'a',
    ],
  ])('%s', (_name, body, expected) => {
    expect(bodyText(open(docx(body)), 'noMarkup')).toBe(expected);
  });

  test('deleted text in a header and a footnote', () => {
    const changed = para(run('keep '), del(1, 'old'), ins(2, 'new'));
    const host = open(
      richDocx({
        body:
          para(run('body'), noteReference('footnote', 2)) +
          sectionProperties([furnitureRef('header', 'rId10', 'default')]),
        rels: [
          { id: 'rId10', type: REL_TYPES.header, target: 'header1.xml' },
          { id: 'rId20', type: REL_TYPES.footnotes, target: 'footnotes.xml' },
        ],
        parts: [
          headerPart('word/header1.xml', changed),
          notesPart('footnote', [{ id: 2, xml: changed }]),
        ],
      })
    );
    const document = documentOf(host);
    const note = handlesAt(query(host, { op: 'getNotes', document, noteKind: 'footnote' }), 0)[0]!;
    expect(textAt(query(host, { op: 'getNoteText', note, ...NO_MARKUP }), 0)).toBe('keep new');
    const section = handlesAt(query(host, { op: 'getSections', document }), 0)[0]!;
    const header = handleAt(
      query(host, { op: 'getFurniture', section, kind: 'header', variant: 'default' }),
      0
    );
    const read = host.execute({
      operations: [
        { op: 'getText', target: header, ...NO_MARKUP },
        { op: 'search', scope: { body: header }, text: 'keep new', options: NO_MARKUP },
      ],
    });
    expect(textAt(read, 0)).toBe('keep new');
    expect(spansAt(read, 1)).toHaveLength(1);
  });
});

describe('reads of one object', () => {
  const changed = del(1, 'old') + ins(2, 'new');
  const body = para(
    `<w:sdt><w:sdtPr/><w:sdtContent>${changed}</w:sdtContent></w:sdt>`,
    `<w:fldSimple w:instr=" REF x ">${changed}</w:fldSimple>`,
    noteReference('footnote', 2)
  );
  const opened = () => {
    const host = open(
      richDocx({
        body: body + sectionProperties([]),
        rels: [{ id: 'rId20', type: REL_TYPES.footnotes, target: 'footnotes.xml' }],
        parts: [notesPart('footnote', [{ id: 2, xml: para(changed) }])],
      })
    );
    const scope = { body: roots(host).body };
    const contentControl = handlesAt(query(host, { op: 'getContentControls', scope }), 0)[0]!;
    const field = handlesAt(query(host, { op: 'getFields', span: scope }), 0)[0]!;
    const note = handlesAt(
      query(host, { op: 'getNotes', document: documentOf(host), noteKind: 'footnote' }),
      0
    )[0]!;
    const reads = {
      getContentControlText: { op: 'getContentControlText', contentControl },
      getFieldResult: { op: 'getFieldResult', field },
      getNoteText: { op: 'getNoteText', note },
    } as const;
    return { host, reads };
  };

  test.each(['getContentControlText', 'getFieldResult', 'getNoteText'] as const)(
    '%s reads noMarkup and refuses an unknown projection',
    (name) => {
      const { host, reads } = opened();
      expect(textAt(query(host, { ...reads[name], projection: 'noMarkup' }), 0)).toBe('new');
      expect(textAt(query(host, { ...reads[name], projection: 'original' }), 0)).toBe('old');
      expect(
        refusal(query(host, { ...reads[name], projection: 'resolved' as AutomationTextProjection }))
      ).toBe('unsupported-content');
    }
  );
});
