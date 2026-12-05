// A list button over a paragraph with its own `w:ind` (§17.3.1.12).
//
// The paragraph's own indent outranks the list level's `w:pPr` (§17.9.22), so a toggle that
// kept it drew that item away from the other items. The toggle now moves the marker to where
// the paragraph's first line started and puts the text one level offset after it. A first
// line at the margin, or one where the level puts its marker, takes the level indent as is.
// The trailing side stays. A paragraph that is already a list item keeps its indent.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const DOC_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const STYLES =
  `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
  '<w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/>' +
  '<w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>' +
  '</w:styles>';

/** numId 1: a plain bullet list at 720 + 360 per level, with a 360 hanging indent. */
const NUMBERING =
  `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0">` +
  '<w:multiLevelType w:val="hybridMultilevel"/>' +
  [0, 1, 2]
    .map(
      (level) =>
        `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="bullet"/>` +
        `<w:lvlText w:val="-"/><w:lvlJc w:val="left"/>` +
        `<w:pPr><w:ind w:left="${720 + 360 * level}" w:hanging="360"/></w:pPr></w:lvl>`
    )
    .join('') +
  '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

const paragraph = (text: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const own = (ind: string, text = 'Target') =>
  paragraph(text, `<w:spacing w:after="0"/><w:ind ${ind}/><w:jc w:val="center"/>`);
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="9360" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const table = (...rows: string[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid>' +
  rows.map((row) => `<w:tr>${cell(row)}</w:tr>`).join('') +
  '</w:tbl>';

function docx(body: string, numbering = true): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${MAIN}.styles+xml"/>` +
        (numbering
          ? `<Override PartName="/word/numbering.xml" ContentType="${MAIN}.numbering+xml"/>`
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId1" Type="${DOC_REL}/styles" Target="styles.xml"/>` +
        (numbering
          ? `<Relationship Id="rId2" Type="${DOC_REL}/numbering" Target="numbering.xml"/>`
          : '') +
        '</Relationships>'
    ),
    'word/styles.xml': strToU8(STYLES),
    ...(numbering ? { 'word/numbering.xml': strToU8(NUMBERING) } : {}),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}${paragraph('Closing')}</w:body></w:document>`
    ),
  });
}

interface Press {
  readonly from: number;
  readonly to?: number;
  readonly kind?: 'ordered' | 'bullet';
}

/** Open `bytes`, run `act`, and return the saved `w:p` elements of the body. */
function run(
  bytes: Uint8Array,
  act: (surface: PaginatedSurface, ids: readonly string[]) => void
): string[] {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, bytes);
  if (!opened.ok) throw new Error(opened.reason);
  let saved: Uint8Array;
  try {
    const surface = opened.surface;
    act(surface, surface.session.paragraphIds());
    saved = surface.save();
  } finally {
    opened.surface.destroy();
    container.remove();
  }
  const xml = strFromU8(unzipSync(saved)['word/document.xml']!);
  return xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
}

function press(surface: PaginatedSurface, ids: readonly string[], step: Press): void {
  surface.setSelection({
    anchor: { paragraphId: ids[step.from]!, offset: 0 },
    head: { paragraphId: ids[step.to ?? step.from]!, offset: 1 },
  });
  expect(surface.toggleList(step.kind ?? 'bullet')).toBe(true);
}

/** Press each step in order, and return the saved paragraphs. */
function pressed(bytes: Uint8Array, ...steps: Press[]): string[] {
  return run(bytes, (surface, ids) => {
    for (const step of steps) press(surface, ids, step);
  });
}

/** The saved `w:ind` of a paragraph, or '' when it has none. */
const indentOf = (xml: string): string => xml.match(/<w:ind\b[^>]*\/>/)?.[0] ?? '';
const numIdOf = (xml: string): string | undefined => xml.match(/<w:numId w:val="(\d+)"/)?.[1];

describe('a paragraph that goes on a new list', () => {
  test.each([
    // A first line at the margin takes the level indent.
    ['w:left="0" w:firstLine="0"', ''],
    ['w:start="0" w:firstLine="0"', ''],
    ['w:left="0" w:right="720" w:firstLine="0"', '<w:ind w:right="720"/>'],
    // A first line where the level puts its marker (720 - 360) takes it too.
    ['w:left="360"', ''],
    ['w:left="720" w:hanging="360"', ''],
    ['w:left="0" w:firstLine="360"', ''],
    // Any other first line keeps its place: the marker there, the text 360 after it.
    ['w:left="1440" w:right="720" w:firstLine="720"', '<w:ind w:left="2520" w:right="720"/>'],
    ['w:left="1440" w:hanging="720"', '<w:ind w:left="1080"/>'],
    ['w:left="0" w:hanging="360"', '<w:ind w:left="0"/>'],
    ['w:start="1440"', '<w:ind w:start="1800"/>'],
    // An indent that states no leading side or offset stays as it is.
    ['w:right="1440"', '<w:ind w:right="1440"/>'],
  ])('own indent %s saves as %p', (ind, expected) => {
    const saved = pressed(docx(own(ind)), { from: 0 })[0]!;
    expect(saved).toContain('<w:numPr>');
    expect(indentOf(saved)).toBe(expected);
  });

  test('the numbered list follows the same rule', () => {
    const saved = pressed(docx(own('w:left="0" w:firstLine="0"') + own('w:left="1440"', 'Next')), {
      from: 0,
      to: 1,
      kind: 'ordered',
    });
    expect(indentOf(saved[0]!)).toBe('');
    expect(indentOf(saved[1]!)).toBe('<w:ind w:left="1800"/>');
  });

  test('a document with no numbering part follows the same rule on the list it creates', () => {
    const saved = pressed(docx(own('w:left="0" w:firstLine="0"'), false), { from: 0 })[0]!;
    expect(saved).toContain('<w:numPr>');
    expect(indentOf(saved)).toBe('');
  });

  test('the other paragraph properties stay', () => {
    const saved = pressed(docx(own('w:left="0" w:firstLine="0"')), { from: 0 })[0]!;
    expect(saved).toContain('<w:pStyle w:val="ListParagraph"/>');
    expect(saved).toContain('<w:spacing w:after="0"/>');
    expect(saved).toContain('<w:jc w:val="center"/>');
  });
});

describe('right-to-left paragraphs and character units', () => {
  test('a right-to-left paragraph keeps its first line on its leading side', () => {
    const rtl = paragraph(
      'Target',
      '<w:bidi/><w:ind w:start="1440" w:end="720" w:firstLine="720"/>'
    );
    const saved = pressed(docx(rtl), { from: 0 })[0]!;
    expect(indentOf(saved)).toBe('<w:ind w:end="720" w:start="2520"/>');
  });

  test('a right-to-left paragraph at the margin takes the level indent', () => {
    const rtl = paragraph('Target', '<w:bidi/><w:ind w:start="0" w:end="1440" w:firstLine="0"/>');
    expect(indentOf(pressed(docx(rtl), { from: 0 })[0]!)).toBe('<w:ind w:end="1440"/>');
  });

  test('a character-unit indent states the paragraph leading side', () => {
    const above = paragraph('Above', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
    const target = paragraph('Target', '<w:ind w:leftChars="0" w:firstLineChars="0"/>');
    const saved = pressed(docx(above + target), { from: 1 })[1]!;
    expect(numIdOf(saved)).toBe('1');
    expect(indentOf(saved)).toBe('');
  });
});

describe('table cells', () => {
  test('items with and without their own indent line up, on one list', () => {
    const body = table(
      own('w:left="0" w:firstLine="0"', 'One'),
      paragraph('Two', '<w:jc w:val="center"/>'),
      own('w:left="0" w:firstLine="0"', 'Three')
    );
    // One press per cell, top to bottom, as a user bullets the items one by one.
    const saved = pressed(docx(body), { from: 0 }, { from: 1 }, { from: 2 });
    expect(saved.slice(0, 3).map(indentOf)).toEqual(['', '', '']);
    expect(new Set(saved.slice(0, 3).map(numIdOf)).size).toBe(1);
  });
});

describe('a paragraph joining the list above', () => {
  const above = paragraph('Above', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');

  test('a first line at the margin takes the level indent', () => {
    const saved = pressed(docx(above + own('w:left="0" w:firstLine="0"')), { from: 1 });
    expect(numIdOf(saved[1]!)).toBe('1');
    expect(indentOf(saved[1]!)).toBe('');
  });

  test('an indented first line keeps its place', () => {
    const saved = pressed(docx(above + own('w:left="1440" w:firstLine="0"')), { from: 1 });
    expect(numIdOf(saved[1]!)).toBe('1');
    expect(indentOf(saved[1]!)).toBe('<w:ind w:left="1800"/>');
  });
});

describe('a paragraph that is already a list item', () => {
  test('switching its kind keeps its own indent', () => {
    const item = paragraph(
      'Item',
      '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind w:left="0" w:firstLine="0"/>'
    );
    const saved = pressed(docx(item), { from: 0, kind: 'ordered' })[0]!;
    expect(indentOf(saved)).toBe('<w:ind w:firstLine="0" w:left="0"/>');
  });

  test('turning the list off keeps the indent the toggle wrote', () => {
    const saved = pressed(docx(own('w:left="1440"')), { from: 0 }, { from: 0 })[0]!;
    expect(saved).not.toContain('<w:numId w:val="1"');
    expect(indentOf(saved)).toBe('<w:ind w:left="1800"/>');
  });
});

describe('undo and suggesting', () => {
  test('one undo step brings the own indent back', () => {
    const saved = run(docx(own('w:left="0" w:firstLine="0"')), (surface, ids) => {
      press(surface, ids, { from: 0 });
      surface.undo();
    })[0]!;
    expect(saved).not.toContain('<w:numPr>');
    expect(indentOf(saved)).toBe('<w:ind w:firstLine="0" w:left="0"/>');
  });

  test('a suggested toggle records the old indent, and reject brings it back', () => {
    const suggest = (reject: boolean) =>
      run(docx(own('w:left="0" w:firstLine="0"')), (surface, ids) => {
        surface.setAuthor('Reviewer');
        surface.setEditingMode('suggest');
        press(surface, ids, { from: 0 });
        if (reject) {
          expect(surface.applyAutomationOps(() => [{ op: 'rejectAllRevisions' }]).rejected).toBe(
            false
          );
        }
      })[0]!;
    const suggested = suggest(false);
    expect(suggested).toContain('<w:pPrChange');
    expect(suggested.replace(/<w:pPrChange[\s\S]*<\/w:pPrChange>/, '')).not.toContain('<w:ind ');
    const rejected = suggest(true);
    expect(rejected).not.toContain('<w:numPr>');
    expect(indentOf(rejected)).toBe('<w:ind w:firstLine="0" w:left="0"/>');
  });
});
