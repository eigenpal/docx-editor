// Up and Down through table cells in headers, footers, footnotes, and endnotes (ECMA-376
// Part 1 §17.4.78 `w:tr`, §17.4.65 `w:tc`; header and footer parts §17.10, notes §17.11).
//
// Each of these stories is navigated over its own caret stops, which list a row's cells one
// after another. Down goes to the cell below in the same grid column and out of the table past
// its last row; Up into a table enters the cell under the caret, as in the body.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { StoryScope } from '@docx-editor.dev/core/store';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const p = (text: string, lead = '') =>
  `<w:p><w:r>${lead}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const tc = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
/** A two-by-two grid whose cells read `<prefix>A1`, `<prefix>B1`, `<prefix>A2`, `<prefix>B2`. */
const grid = (prefix: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>' +
  '<w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${tc(p(`${prefix}A1`))}${tc(p(`${prefix}B1`))}</w:tr>` +
  `<w:tr>${tc(p(`${prefix}A2`))}${tc(p(`${prefix}B2`))}</w:tr></w:tbl>`;
/** Runs the paragraph before the table past its first column. */
const TAIL = 'and a tail of words that runs on past the first column';
/** A story's content: a paragraph, the grid, and a paragraph after it. */
const story = (prefix: string, lead = '') =>
  p(`${prefix}Before ${TAIL}`, lead) + grid(prefix) + p(`${prefix}After`);

function storiesDoc(): Uint8Array {
  const ref = (kind: 'footnote' | 'endnote') =>
    `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${kind}Reference w:id="1"/></w:r>`;
  const special = (kind: 'footnote' | 'endnote') =>
    `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>` +
    `<w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>`;
  const note = (kind: 'footnote' | 'endnote', prefix: string) =>
    `<w:${kind}s xmlns:w="${W}">${special(kind)}<w:${kind} w:id="1">` +
    story(prefix, `<w:${kind}Ref/>`) +
    `</w:${kind}></w:${kind}s>`;
  const body =
    `<w:p><w:r><w:t>Body text</w:t></w:r>${ref('footnote')}${ref('endnote')}</w:p>` +
    '<w:sectPr><w:headerReference w:type="default" r:id="rHdr"/>' +
    '<w:footerReference w:type="default" r:id="rFtr"/></w:sectPr>';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${TYPE}.header+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${TYPE}.footer+xml"/>` +
        `<Override PartName="/word/footnotes.xml" ContentType="${TYPE}.footnotes+xml"/>` +
        `<Override PartName="/word/endnotes.xml" ContentType="${TYPE}.endnotes+xml"/>` +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rHdr" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rFtr" Type="${R}/footer" Target="footer1.xml"/>` +
        `<Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/>` +
        `<Relationship Id="rIdEn" Type="${R}/endnotes" Target="endnotes.xml"/>` +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${story('H')}</w:hdr>`),
    'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}">${story('F')}</w:ftr>`),
    'word/footnotes.xml': strToU8(note('footnote', 'N')),
    'word/endnotes.xml': strToU8(note('endnote', 'E')),
  });
}

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

interface StoryCase {
  readonly name: string;
  readonly prefix: string;
  readonly scope: StoryScope;
  readonly enter: (surface: PaginatedSurface) => boolean;
}

const STORIES: readonly StoryCase[] = [
  {
    name: 'header',
    prefix: 'H',
    scope: { kind: 'headerFooter', rId: 'rHdr' } as StoryScope,
    enter: (surface) => surface.enterHeaderFooter({ rId: 'rHdr' }),
  },
  {
    name: 'footer',
    prefix: 'F',
    scope: { kind: 'headerFooter', rId: 'rFtr' } as StoryScope,
    enter: (surface) => surface.enterHeaderFooter({ rId: 'rFtr' }),
  },
  {
    name: 'footnote',
    prefix: 'N',
    scope: { kind: 'notesPart', noteKind: 'footnote' } as StoryScope,
    enter: (surface) => surface.enterNote('footnote:1'),
  },
  {
    name: 'endnote',
    prefix: 'E',
    scope: { kind: 'notesPart', noteKind: 'endnote' } as StoryScope,
    enter: (surface) => surface.enterNote('endnote:1'),
  },
];

function mount(story: StoryCase) {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, storiesDoc(), { scale: 1 });
  if (!opened.ok) throw new Error(opened.reason);
  mounted.push({ surface: opened.surface, container });
  const surface = opened.surface;
  expect(story.enter(surface)).toBe(true);
  const text = (paragraphId: string) =>
    (paragraphTextFromLayout(surface.layout(), paragraphId) ?? '').replace(/^[^A-Z]*/, '');
  const id = (name: string): string => {
    const found = surface.session
      .paragraphIdsIn(story.scope)
      .find((paragraphId) => text(paragraphId).split(' ')[0] === `${story.prefix}${name}`);
    if (!found) throw new Error(`no paragraph ${story.prefix}${name}`);
    return found;
  };
  const at = (name: string, offset = 0) => {
    const paragraphId = id(name);
    surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
  };
  const press = (direction: 'up' | 'down'): string => {
    surface.navigate(direction);
    const head = text(surface.state().selection.head.paragraphId);
    return head.split(' ')[0]!.slice(story.prefix.length);
  };
  return { at, press };
}

describe.each(STORIES)('Up and Down in a $name table', (story) => {
  test('Down from a cell goes to the cell below, not the next cell in the row', () => {
    const { at, press } = mount(story);
    at('A1');
    expect(press('down')).toBe('A2');
    at('B1', 1);
    expect(press('down')).toBe('B2');
  });

  test('Up from a cell goes to the cell above', () => {
    const { at, press } = mount(story);
    at('B2', 1);
    expect(press('up')).toBe('B1');
    at('A2');
    expect(press('up')).toBe('A1');
  });

  test('Down from the last row leaves the table, and Up from the first row too', () => {
    const { at, press } = mount(story);
    at('A2');
    expect(press('down')).toBe('After');
    at('B1');
    expect(press('up')).toBe('Before');
  });

  test('Up into the table enters the cell under the caret', () => {
    const { at, press } = mount(story);
    // Stop order would enter the last cell of the last row; the caret is over the first column.
    at('After');
    expect(press('up')).toBe('A2');
    at('Before');
    expect(press('down')).toBe('A1');
    // Past the first column, the caret is over the second one.
    at('Before', `Before ${TAIL}`.length + 1);
    expect(press('down')).toBe('B1');
  });
});
