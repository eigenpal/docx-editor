// Backspace, Delete, and Cut over a range across paragraphs keep the edge paragraphs (#2400).
//
// A paragraph (`p`, ECMA-376 Part 1 §17.3.1.22, `CT_P`) ends with its mark, which holds its
// properties (`pPr`, §17.3.1.26, `CT_PPr`). A deletion removes a mark only together with its
// whole paragraph:
//
// - from inside the first paragraph, the first and last paragraphs stay apart, each with its
//   own properties, and only the paragraphs between them go;
// - from the start of the first paragraph, the paragraphs before the last go, and the last
//   keeps its own properties;
// - from the end of the first paragraph into the next one, the range takes only that mark, so
//   the paragraphs join, as Delete at a paragraph end joins them.
//
// Typing over the range and a tracked deletion still join the first and last paragraphs.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import type { StoryScope } from '@docx-editor.dev/core/binding';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

function docx(body: string, header = '', footnote = ''): Uint8Array {
  const reference = footnote
    ? '<w:p><w:r><w:t>Note</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>'
    : '';
  const sectPr = header
    ? '<w:sectPr><w:headerReference w:type="default" r:id="rHdr"/></w:sectPr>'
    : '<w:sectPr/>';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${MAIN}.header+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${MAIN}.footnotes+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rHdr" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}${reference}${sectPr}</w:body></w:document>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header || '<w:p/>'}</w:hdr>`),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">` +
        '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
        '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
        `<w:footnote w:id="1">${footnote || '<w:p/>'}</w:footnote></w:footnotes>`
    ),
  });
}

const p = (text: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const CENTER = '<w:jc w:val="center"/>';
const RIGHT = '<w:jc w:val="right"/>';
const INDENT = '<w:ind w:left="1440"/>';
/** "Hello world" (centered) | "Foo bar" (right-aligned) | "End". */
const TWO = p('Hello world', CENTER) + p('Foo bar', RIGHT) + p('End');
/** "Hello world" (centered) | "Mid" (indented) | "Foo bar" (right-aligned) | "End". */
const THREE = p('Hello world', CENTER) + p('Mid', INDENT) + p('Foo bar', RIGHT) + p('End');

const surfaces: PaginatedSurface[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const surface of surfaces.splice(0)) surface.destroy();
  for (const container of containers.splice(0)) container.remove();
});

function mount(
  bytes: Uint8Array,
  extra: { readonly editingMode?: 'suggest'; readonly author?: string } = {}
): PaginatedSurface {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, bytes, { scale: 1, ...extra });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  surfaces.push(result.surface);
  return result.surface;
}

const BODY: StoryScope = { kind: 'body' };

/** Selects paragraph `a` at `ao` to paragraph `b` at `bo`, by index in the story order. */
function select(
  surface: PaginatedSurface,
  a: number,
  ao: number,
  b: number,
  bo: number,
  scope: StoryScope = BODY
) {
  const ids = surface.session.paragraphIdsIn(scope);
  surface.setSelection({
    anchor: { paragraphId: ids[a]!, offset: ao },
    head: { paragraphId: ids[b]!, offset: bo },
  });
}

/** Each paragraph of a story as `text[properties]`, for readable expectations. */
function shape(surface: PaginatedSurface, scope: StoryScope = BODY): string[] {
  const part = surface.session.partFor(scope) ?? surface.session.part();
  const xml = serializeOoxmlPart(part);
  return [...xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)]
    .map((match) => match[1] ?? '')
    .filter((inner) => !/<w:(separator|continuationSeparator|footnoteReference)\b/.test(inner))
    .map((inner) => {
      const text = [...inner.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
        .map((m) => m[1])
        .join('');
      const props = [...inner.matchAll(/<w:(jc|ind|pStyle|numId) w:(?:val|left)="([^"]*)"/g)]
        .map((m) => `${m[1]}=${m[2]}`)
        .join(',');
      return props ? `${text}[${props}]` : text;
    });
}

type Gesture = 'Delete' | 'Backspace' | 'Cut';
const GESTURES: readonly Gesture[] = ['Delete', 'Backspace', 'Cut'];

function press(surface: PaginatedSurface, gesture: Gesture): void {
  if (gesture === 'Delete') surface.deleteForward();
  else if (gesture === 'Backspace') surface.deleteBackward();
  // A cut writes the copy and then removes the selection through this lane.
  else surface.deleteSelection();
}

describe('a range from inside the first paragraph keeps both edge paragraphs', () => {
  for (const gesture of GESTURES) {
    test(`${gesture} over "world¶Foo " leaves "Hello " and "bar", each with its properties`, () => {
      const surface = mount(docx(TWO));
      select(surface, 0, 6, 1, 4);
      press(surface, gesture);
      expect(shape(surface)).toEqual(['Hello [jc=center]', 'bar[jc=right]', 'End']);
      expect(surface.state().selection.head).toEqual({
        paragraphId: surface.session.paragraphIds()[0]!,
        offset: 6,
      });
    });
  }

  test('a backward range behaves as a forward one', () => {
    const surface = mount(docx(TWO));
    select(surface, 1, 4, 0, 6);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['Hello [jc=center]', 'bar[jc=right]', 'End']);
  });

  test('the paragraphs between the edges go', () => {
    const surface = mount(docx(THREE));
    select(surface, 0, 6, 2, 5);
    surface.deleteBackward();
    expect(shape(surface)).toEqual(['Hello [jc=center]', 'ar[jc=right]', 'End']);
  });

  test('a range that ends at the start of a paragraph leaves that paragraph alone', () => {
    const surface = mount(docx(TWO));
    select(surface, 0, 6, 1, 0);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['Hello [jc=center]', 'Foo bar[jc=right]', 'End']);
  });

  test('a range that ends at the end of the last text keeps that paragraph, emptied', () => {
    const surface = mount(docx(TWO));
    select(surface, 0, 6, 1, 7);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['Hello [jc=center]', '[jc=right]', 'End']);
  });

  test('a range from the end of a paragraph across a whole paragraph keeps both edges', () => {
    const surface = mount(docx(THREE));
    select(surface, 0, 11, 2, 5);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['Hello world[jc=center]', 'ar[jc=right]', 'End']);
  });

  test('list items keep their own numbering', () => {
    const num = (id: number) => `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr>`;
    const surface = mount(docx(p('Hello world', num(1)) + p('Foo bar', num(2)) + p('End')));
    select(surface, 0, 6, 1, 4);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['Hello [numId=1]', 'bar[numId=2]', 'End']);
  });

  test('headings keep their own styles', () => {
    const style = (id: string) => `<w:pStyle w:val="${id}"/>`;
    const surface = mount(
      docx(p('Hello world', style('Heading1')) + p('Foo bar', style('Heading2')) + p('End'))
    );
    select(surface, 0, 6, 1, 4);
    surface.deleteBackward();
    expect(shape(surface)).toEqual(['Hello [pStyle=Heading1]', 'bar[pStyle=Heading2]', 'End']);
  });

  test('paragraphs in one table cell stay apart', () => {
    const cell =
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
      p('Hello world', CENTER) +
      p('Foo bar', RIGHT) +
      '</w:tc></w:tr></w:tbl>';
    const surface = mount(docx(p('Top') + cell + p('End')));
    select(surface, 1, 6, 2, 4);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['Top', 'Hello [jc=center]', 'bar[jc=right]', 'End']);
  });

  test('a header keeps both edge paragraphs', () => {
    const scope: StoryScope = { kind: 'headerFooter', rId: 'rHdr' };
    const surface = mount(docx(p('Body'), TWO));
    expect(surface.enterHeaderFooter({ rId: 'rHdr' })).toBe(true);
    select(surface, 0, 6, 1, 4, scope);
    surface.deleteForward();
    expect(shape(surface, scope)).toEqual(['Hello [jc=center]', 'bar[jc=right]', 'End']);
  });

  test('a footnote keeps both edge paragraphs', () => {
    const scope: StoryScope = { kind: 'notesPart', noteKind: 'footnote' };
    const surface = mount(docx(p('Body'), '', p('Hello world', CENTER) + p('Foo bar', RIGHT)));
    expect(surface.enterNote('footnote:1')).toBe(true);
    select(surface, 0, 6, 1, 4, scope);
    surface.deleteBackward();
    expect(shape(surface, scope)).toEqual(['Hello [jc=center]', 'bar[jc=right]']);
  });

  test('undo restores the paragraphs and redo removes the text again', () => {
    const surface = mount(docx(TWO));
    select(surface, 0, 6, 1, 4);
    surface.deleteForward();
    surface.undo();
    expect(shape(surface)).toEqual(['Hello world[jc=center]', 'Foo bar[jc=right]', 'End']);
    surface.redo();
    expect(shape(surface)).toEqual(['Hello [jc=center]', 'bar[jc=right]', 'End']);
  });
});

describe('a range from the start of the first paragraph removes whole paragraphs', () => {
  for (const gesture of GESTURES) {
    test(`${gesture}: the last paragraph keeps its own properties`, () => {
      const surface = mount(docx(TWO));
      select(surface, 0, 0, 1, 5);
      press(surface, gesture);
      expect(shape(surface)).toEqual(['ar[jc=right]', 'End']);
      expect(surface.state().selection.head).toEqual({
        paragraphId: surface.session.paragraphIds()[0]!,
        offset: 0,
      });
    });
  }

  test('an empty first paragraph goes and the next keeps its properties', () => {
    const surface = mount(docx(`<w:p><w:pPr>${CENTER}</w:pPr></w:p>` + p('Foo bar', RIGHT)));
    select(surface, 0, 0, 1, 4);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['bar[jc=right]']);
  });

  test('a hidden paragraph between the removed paragraph and the last one goes too', () => {
    const hidden = '<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr></w:p>';
    const surface = mount(docx(p('Alpha', CENTER) + hidden + p('Beta', RIGHT) + p('End')));
    // The hidden paragraph has an id but no line: Beta is the third paragraph of the story.
    select(surface, 0, 0, 2, 2);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['ta[jc=right]', 'End']);
  });

  test('a heading and part of the next paragraph leave body text, not a heading', () => {
    const surface = mount(
      docx(p('Title', '<w:pStyle w:val="Heading1"/>') + p('Body text') + p('End'))
    );
    select(surface, 0, 0, 1, 5);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['text', 'End']);
  });

  test('a bookmark inside the removed paragraphs goes with them', () => {
    const marked =
      '<w:p><w:bookmarkStart w:id="3" w:name="_Toc1"/><w:r><w:t>Title</w:t></w:r>' +
      '<w:bookmarkEnd w:id="3"/></w:p>';
    const surface = mount(docx(marked + p('Body text', RIGHT)));
    select(surface, 0, 0, 1, 5);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['text[jc=right]']);
  });

  test('a section mark in a removed paragraph keeps the join, and the break goes with its mark', () => {
    // Deleting the paragraph mark that holds a section break removes the break, as Delete in
    // front of it does (`sectPr`, ECMA-376 Part 1 §17.6.18): only the body-level one stays.
    const section = p('One', `${CENTER}<w:sectPr/>`);
    const surface = mount(docx(section + p('Two', RIGHT)));
    select(surface, 0, 0, 1, 1);
    surface.deleteForward();
    expect(surface.state().lastRejection ?? null).toBeNull();
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml.match(/<w:sectPr/g)?.length).toBe(1);
    expect(surface.session.bodyText()).toBe('wo');
  });

  test('a bookmark that ends outside the range keeps the join, which carries the start', () => {
    const marked =
      '<w:p><w:bookmarkStart w:id="4" w:name="span"/><w:r><w:t>One</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Two</w:t></w:r><w:bookmarkEnd w:id="4"/></w:p>';
    const surface = mount(docx(marked));
    select(surface, 0, 0, 1, 1);
    surface.deleteForward();
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toContain('w:bookmarkStart');
    expect(xml).toContain('w:bookmarkEnd');
    expect(surface.session.bodyText()).toBe('wo');
  });
});

describe('the gestures that still join', () => {
  test('a range of only the first paragraph mark joins', () => {
    const surface = mount(docx(TWO));
    select(surface, 0, 11, 1, 0);
    surface.deleteForward();
    expect(shape(surface)).toEqual(['Hello worldFoo bar[jc=center]', 'End']);
  });

  test('a range from the end of a paragraph into the next one joins', () => {
    const surface = mount(docx(TWO));
    select(surface, 0, 11, 1, 4);
    surface.deleteBackward();
    expect(shape(surface)).toEqual(['Hello worldbar[jc=center]', 'End']);
  });

  test('typing over the range joins the edge paragraphs', () => {
    const surface = mount(docx(TWO));
    select(surface, 0, 6, 1, 4);
    surface.type('X');
    expect(shape(surface)).toEqual(['Hello Xbar[jc=center]', 'End']);
  });

  test('a tracked deletion proposes joining the paragraphs, as before', () => {
    const surface = mount(docx(TWO), { editingMode: 'suggest', author: 'Reviewer' });
    select(surface, 0, 6, 1, 4);
    surface.deleteForward();
    const xml = serializeOoxmlPart(surface.session.part());
    // The first paragraph's mark becomes a deleted mark (`del`, §17.13.5.15).
    expect(xml).toMatch(/<w:pPr>[^]*?<w:rPr><w:del\b/);
    expect(surface.session.bodyText()).toContain('Hello world');
  });
});
