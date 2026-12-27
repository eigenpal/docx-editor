// A tracked deletion inside one paragraph over a whole inline content control.
//
// A whole strike puts the control (`w:sdt`, CT_SdtRun, ECMA-376 Part 1, 17.5.2.31) inside one
// `w:del` (CT_RunTrackChange, 17.13.5.14), and Accept removes everything in it. Two kinds of
// content cannot go that way:
//
// - a control inside it that declares `sdtLocked` or `sdtContentLocked` (`w:lock`, CT_Lock,
//   17.5.2.23; ST_Lock, 17.18.49). The strike is refused, as an untracked deletion is;
// - one end of a range whose other end is outside it (`w:bookmarkStart`, 17.13.6.2, and the
//   other range markers). The control is struck from inside, so both ends stay.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '../package/ooxml-tree.ts';
import { applyTreeOp } from '../store/tree-op-apply.ts';
import { ADA, apply, xml } from './tracked-edit-fixture.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (inner: string, lock = '') =>
  `<w:sdt><w:sdtPr>${lock ? `<w:lock w:val="${lock}"/>` : ''}</w:sdtPr>` +
  `<w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
/** A `w:sdt` inside a `w:del`, with no `w:del` closed between them. */
const STRUCK_WHOLE = /<w:del [^>]*>(?:(?!<\/w:del>).)*<w:sdt>/;

type Story = 'body' | 'header' | 'table cell' | 'text box';
const STORIES: readonly Story[] = ['body', 'header', 'table cell', 'text box'];

function storyPart(paragraph: string, story: Story): OoxmlPart {
  const wrapped =
    story === 'table cell'
      ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl><w:p/>`
      : story === 'text box'
        ? `<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>` +
          `<w:txbxContent>${paragraph}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`
        : paragraph;
  const source =
    story === 'header'
      ? `<w:hdr xmlns:w="${W}">${wrapped}</w:hdr>`
      : `<w:document xmlns:w="${W}"><w:body>${wrapped}</w:body></w:document>`;
  const read = readOoxmlPart(source, {
    name: story === 'header' ? '/word/header1.xml' : '/word/document.xml',
    contentType:
      story === 'header'
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml'
        : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

/** The paragraph that holds the control. */
function controlParagraphId(source: OoxmlPart): string {
  let found: string | null = null;
  const visit = (node: OoxmlNode, paragraph: string | null): void => {
    if (node.kind === 'textValue' || found) return;
    const here = node.kind === 'paragraph' ? node.id : paragraph;
    if (node.kind === 'contentControl' && here) found = here;
    for (const child of node.children) visit(child, here);
  };
  visit(source.root, null);
  if (!found) throw new Error('no control paragraph');
  return found;
}

function strike(source: OoxmlPart, start: number, end: number) {
  return applyTreeOp(source, {
    op: 'deleteText',
    paragraphId: controlParagraphId(source),
    start,
    end,
    revision: ADA,
  });
}

function decide(source: OoxmlPart, action: 'acceptRevision' | 'rejectRevision'): string {
  const saved = xml(source);
  const id = /<w:del [^<>]*w:id="(\d+)"/.exec(saved)![1]!;
  return xml(apply(source, { op: action, revision: { id, author: ADA.author, date: ADA.date } }));
}

const texts = (saved: string) =>
  [...saved.matchAll(/<w:t(?: [^<>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1]).join('');

// "He" [2,9) "Control" " Ta" [bookmarkEnd] "il"
const bookmarked = (lock = '') =>
  `<w:p>${run('He')}` +
  control(`<w:bookmarkStart w:id="1" w:name="mark"/>${run('Control')}`, lock) +
  `${run(' Ta')}<w:bookmarkEnd w:id="1"/>${run('il')}</w:p>`;

describe('a control that holds one end of a range', () => {
  for (const story of STORIES) {
    test(`in a ${story}, it is struck from inside and keeps both ends`, () => {
      const before = storyPart(bookmarked(), story);
      const result = strike(before, 1, 11);
      if (!result.ok) throw new Error(result.reason);
      const struck = xml(result.part);
      expect(struck).not.toMatch(STRUCK_WHOLE);
      expect(struck).toContain('<w:delText>Control</w:delText>');

      const accepted = decide(result.part, 'acceptRevision');
      expect(accepted).toContain('<w:bookmarkStart w:id="1" w:name="mark"/>');
      expect(accepted).toContain('<w:bookmarkEnd w:id="1"/>');
      expect(accepted).toContain('<w:sdt>');

      const rejected = decide(result.part, 'rejectRevision');
      expect(texts(rejected)).toBe('HeControl Tail');
      expect(rejected).toContain('<w:bookmarkStart w:id="1" w:name="mark"/>');
      expect(rejected).not.toContain('<w:del ');
    });
  }

  const OPEN_RANGES = {
    'comment range': ['<w:commentRangeStart w:id="4"/>', '<w:commentRangeEnd w:id="4"/>'],
    'range permission': ['<w:permStart w:everyone="everyone" w:id="5"/>', '<w:permEnd w:id="5"/>'],
    'move range': [
      '<w:moveFromRangeStart w:id="6" w:name="move1"/>',
      '<w:moveFromRangeEnd w:id="6"/>',
    ],
  } as const;
  for (const [name, [start, end]] of Object.entries(OPEN_RANGES)) {
    test(`a ${name} end outside the control keeps it from a whole strike`, () => {
      // The start is outside the control here and the end inside, the mirror of the bookmark.
      const before = storyPart(
        `<w:p>${run('He')}${start}${control(`${run('Control')}${end}`)}${run(' Tail')}</w:p>`,
        'body'
      );
      const result = strike(before, 1, 11);
      if (!result.ok) throw new Error(result.reason);
      expect(xml(result.part)).not.toMatch(STRUCK_WHOLE);
      const accepted = decide(result.part, 'acceptRevision');
      expect(accepted).toContain(start);
      expect(accepted).toContain(end);
    });
  }

  test('a control that holds the whole range is still struck whole', () => {
    const before = storyPart(
      `<w:p>${run('He')}` +
        control(
          `<w:bookmarkStart w:id="1" w:name="mark"/>${run('Control')}<w:bookmarkEnd w:id="1"/>`
        ) +
        `${run(' Tail')}</w:p>`,
      'body'
    );
    const result = strike(before, 1, 11);
    if (!result.ok) throw new Error(result.reason);
    expect(xml(result.part)).toMatch(STRUCK_WHOLE);
    const accepted = decide(result.part, 'acceptRevision');
    expect(accepted).not.toContain('<w:sdt>');
    expect(accepted).not.toContain('bookmark');
  });

  // These controls have no strike from inside that a reviewer could accept: the lock protects
  // the content, the prompt is not content, or the content mirrors a custom XML part.
  const WHOLE_ONLY = {
    contentLocked: ['<w:lock w:val="contentLocked"/>', ''],
    'showing its prompt': ['<w:showingPlcHdr/>', ''],
    'data-bound': ['<w:dataBinding w:xpath="/root/value" w:storeItemID="{0}"/>', ''],
  } as const;
  for (const [name, [properties]] of Object.entries(WHOLE_ONLY)) {
    for (const [start, end] of [
      [1, 11],
      [2, 9],
    ] as const) {
      // Exactly the span of an unlocked data-bound control is a value edit, refused with `bound`.
      if (name === 'data-bound' && start === 2) continue;
      test(`a ${name} control refuses [${start}, ${end}) with tracked-control-open-range`, () => {
        const before = storyPart(
          `<w:p>${run('He')}<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>` +
            `<w:bookmarkStart w:id="1" w:name="mark"/>${run('Control')}</w:sdtContent></w:sdt>` +
            `${run(' Ta')}<w:bookmarkEnd w:id="1"/>${run('il')}</w:p>`,
          'body'
        );
        expect(strike(before, start, end)).toMatchObject({
          ok: false,
          reason: 'unsupported',
          detail: 'tracked-control-open-range',
        });
      });
    }
  }
});

describe('a control that holds an open range and another control', () => {
  // Accept empties the outer control and restores its prompt, which drops a nested control
  // with what it holds. So these stay whole strikes, and the store refuses them.
  test('an open range end inside a nested control refuses with tracked-control-open-range', () => {
    const before = storyPart(
      `<w:p>${run('He')}` +
        control(`${run('O')}${control(`<w:bookmarkStart w:id="1" w:name="mark"/>${run('In')}`)}`) +
        `${run(' Ta')}<w:bookmarkEnd w:id="1"/>${run('il')}</w:p>`,
      'body'
    );
    expect(strike(before, 1, 7)).toMatchObject({
      ok: false,
      reason: 'unsupported',
      detail: 'tracked-control-open-range',
    });
  });

  for (const wrapper of ['w:hyperlink', 'w:smartTag']) {
    test(`an open range end inside a ${wrapper} in the control refuses`, () => {
      const before = storyPart(
        `<w:p>${run('He')}` +
          control(
            `<${wrapper}><w:bookmarkStart w:id="1" w:name="mark"/>${run('Control')}</${wrapper}>`
          ) +
          `${run(' Ta')}<w:bookmarkEnd w:id="1"/>${run('il')}</w:p>`,
        'body'
      );
      expect(strike(before, 1, 11)).toMatchObject({
        ok: false,
        reason: 'unsupported',
        detail: 'tracked-control-open-range',
      });
    });
  }

  test('an open range end beside a nested sdtLocked control refuses with locked', () => {
    const before = storyPart(
      `<w:p>${run('He')}` +
        control(
          `<w:bookmarkStart w:id="1" w:name="mark"/>${run('O')}${control(run('In'), 'sdtLocked')}`
        ) +
        `${run(' Ta')}<w:bookmarkEnd w:id="1"/>${run('il')}</w:p>`,
      'body'
    );
    expect(strike(before, 1, 7)).toMatchObject({ ok: false, reason: 'locked' });
  });
});

describe('a control that holds a control locked against removal', () => {
  // "ab" [2,13) "Outer " "Inner" "cd"
  const nested = (outerLock: string, innerLock: string) =>
    `<w:p>${run('ab')}` +
    control(`${run('Outer ')}${control(run('Inner'), innerLock)}`, outerLock) +
    `${run('cd')}</w:p>`;

  for (const story of STORIES) {
    for (const innerLock of ['sdtLocked', 'sdtContentLocked']) {
      test(`in a ${story}, an ${innerLock} control inside refuses the strike`, () => {
        expect(strike(storyPart(nested('', innerLock), story), 1, 14)).toMatchObject({
          ok: false,
          reason: 'locked',
        });
      });
    }
  }

  test('a contentLocked control around an sdtLocked control refuses the strike', () => {
    expect(strike(storyPart(nested('contentLocked', 'sdtLocked'), 'body'), 1, 14)).toMatchObject({
      ok: false,
      reason: 'locked',
    });
  });

  for (const innerLock of ['', 'contentLocked']) {
    test(`a control inside that allows removal (${innerLock || 'unlocked'}) goes with the strike`, () => {
      const result = strike(storyPart(nested('', innerLock), 'body'), 1, 14);
      if (!result.ok) throw new Error(result.reason);
      expect(xml(result.part)).toMatch(STRUCK_WHOLE);
      const accepted = decide(result.part, 'acceptRevision');
      expect(accepted).not.toContain('<w:sdt>');
      expect(texts(accepted)).toBe('ad');
    });
  }
});
