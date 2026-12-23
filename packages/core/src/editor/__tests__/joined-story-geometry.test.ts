// Jumps, reveals and bookmark marks at paragraphs that layout joins in one fragment.
//
// A deleted paragraph mark (w:del, CT_TrackChange, ECMA-376 Part 1 §17.13.5.15) joins two
// paragraphs under the name of the last one. A field whose code holds a paragraph mark
// (w:fldChar, CT_FldChar, §17.16.18) joins them under the name of the first one. In a header,
// footer, footnote or endnote (§17.10.4, §17.10.3, §17.11.10, §17.11.2) a lookup by the
// fragment's name missed the other paragraph and measured it from the body.
//
// The wanted position comes from the painted line that shows the text, never from a lookup.

import { afterEach, describe, expect, test } from 'bun:test';
import type { NoteStoryRecord, PageRecord } from '../../layout/semantic-records.ts';
import { paragraphFragmentsOfBlocks } from '../../layout/semantic-records.ts';
import type { DocxEditorConfig } from '../docx-editor.ts';
import { mountAnchorEditor, replacePart, W14 } from './scroll-to-anchor-fixture.ts';
import { FOOTER_R_ID, HEADER_R_ID, storyParityDocx } from './story-parity-fixture.ts';

type Join = 'mark' | 'field';
const STORIES = ['HEADER', 'FOOTER', 'FOOTNOTE', 'ENDNOTE'] as const;
type Story = (typeof STORIES)[number];
const MEMBERS = ['FIRST', 'SECOND'] as const;
const MARGIN = 24;
const VIEW = 300;
/** Below the last page, so a jump that does not move the view cannot pass. */
const FAR = 50_000;

const text = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const code = (value: string) =>
  `<w:r><w:instrText xml:space="preserve">${value}</w:instrText></w:r>`;
const paragraph = (runs: string, properties = '', paraId = '') =>
  `<w:p${paraId && ` xmlns:w14="${W14}" w14:paraId="${paraId}"`}><w:pPr>` +
  '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/>' +
  `${properties}</w:pPr>${runs}</w:p>`;
const paraIdOf = (story: Story, member: (typeof MEMBERS)[number]) =>
  `1B4C7${member === 'FIRST' ? 'A' : 'B'}0${STORIES.indexOf(story) + 1}`;

/** A lead line, then two joined paragraphs. The second one starts in the middle of a line. */
function joined(story: Story, join: Join): string {
  const id = STORIES.indexOf(story) * 2 + 1;
  const marked = (member: string, at: number) =>
    `<w:bookmarkStart w:id="${at}" w:name="${member}_${story}"/>${text(`${member}${story} `)}` +
    `<w:bookmarkEnd w:id="${at}"/>`;
  const first = marked('FIRST', id) + text('words '.repeat(40));
  const second = marked('SECOND', id + 1) + text('more '.repeat(20));
  const [before, after] = MEMBERS.map((member) => paraIdOf(story, member)) as [string, string];
  const pair =
    join === 'mark'
      ? paragraph(first, '<w:rPr><w:del w:id="901" w:author="Reviewer"/></w:rPr>', before) +
        paragraph(second, '', after)
      : paragraph(first + char('begin') + code('IF 1 = 1 "'), '', before) +
        paragraph(
          code('Yes" ""') + char('separate') + text('Yes') + char('end') + second,
          '',
          after
        );
  return paragraph(text('lead')) + pair;
}

const reference = (kind: 'footnote' | 'endnote', id: number) =>
  `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`;

/** Puts `content`, as it is, between the tags of the one `w:${tag}` element in a fixture part. */
function fill(xml: string, tag: 'hdr' | 'ftr' | 'body', content: string): string {
  const open = xml.indexOf(`<w:${tag}`);
  const start = xml.indexOf('>', open) + 1;
  const end = xml.lastIndexOf(`</w:${tag}>`);
  expect(open).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return xml.slice(0, start) + content + xml.slice(end);
}

function documentOf(parts: {
  readonly body: string;
  readonly header?: string;
  readonly footer?: string;
  readonly footnotes: readonly string[];
  readonly endnotes: readonly string[];
}): Uint8Array {
  let bytes = storyParityDocx();
  for (const kind of ['footnote', 'endnote'] as const) {
    const notes = parts[`${kind}s`]
      .map((note, index) => `<w:${kind} w:id="${index + 1}">${note}</w:${kind}>`)
      .join('');
    bytes = replacePart(bytes, `word/${kind}s.xml`, (xml) => {
      const at = xml.indexOf(`<w:${kind} w:id="1">`);
      expect(at).toBeGreaterThan(0);
      return `${xml.slice(0, at)}${notes}</w:${kind}s>`;
    });
  }
  for (const [name, tag, story] of [
    ['header1', 'hdr', parts.header],
    ['footer1', 'ftr', parts.footer],
  ] as const)
    if (story) bytes = replacePart(bytes, `word/${name}.xml`, (xml) => fill(xml, tag, story));
  return replacePart(bytes, 'word/document.xml', (xml) =>
    fill(
      xml,
      'body',
      `${parts.body}<w:sectPr>` +
        `<w:headerReference w:type="default" r:id="${HEADER_R_ID}"/>` +
        `<w:footerReference w:type="default" r:id="${FOOTER_R_ID}"/>` +
        '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="720" w:right="1440" ' +
        'w:bottom="720" w:left="1440" w:header="360" w:footer="360" w:gutter="0"/>' +
        '</w:sectPr>'
    )
  );
}

/** Every story holds a joined pair. The notes are on the second page. */
const everyStory = (join: Join) =>
  documentOf({
    header: joined('HEADER', join),
    footer: joined('FOOTER', join),
    footnotes: [joined('FOOTNOTE', join)],
    endnotes: [joined('ENDNOTE', join)],
    body:
      Array.from({ length: 50 }, (_, index) => paragraph(text(`Body ${index}`))).join('') +
      paragraph(text('References') + reference('footnote', 1) + reference('endnote', 1)),
  });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
function mount(bytes: Uint8Array, config: Partial<DocxEditorConfig> = {}) {
  const mounted = mountAnchorEditor(bytes, config, VIEW);
  cleanups.push(mounted.destroy);
  return mounted;
}

/** Tops of the painted lines that show `token`, one for each page, from inline positions only. */
function paintedTops(host: HTMLElement, token: string): number[] {
  const lines = [...host.querySelectorAll<HTMLElement>('.docx-page .docx-line')].filter((line) =>
    line.textContent?.includes(token)
  );
  return lines.map((line) => {
    let top = 0;
    let element: HTMLElement | null = line;
    for (; element; element = element.parentElement) {
      // A line inside a snapped paragraph is laid out larger, then scaled back.
      const snap = Number(
        element.parentElement?.closest<HTMLElement>('[data-docx-scaled]')?.dataset.docxScaled ?? 1
      );
      top += (Number.parseFloat(element.style.top) || 0) / snap;
      if (element.classList.contains('docx-page')) break;
    }
    expect(element).not.toBeNull();
    return top;
  });
}

describe.each(['mark', 'field'] as const)('paragraphs joined by a %s', (join) => {
  for (const story of STORIES) {
    test(`${story}: a reveal and a jump show each paragraph`, () => {
      const { editor, host, scroller } = mount(everyStory(join));
      for (const member of MEMBERS) {
        const token = `${member}${story}`;
        scroller.scrollTop = FAR;
        const anchor = { paraId: paraIdOf(story, member), search: token };
        expect(editor.scrollToAnchor(anchor, { block: 'start' })).toBe(true);
        expect(paintedTops(host, token)[0]! - scroller.scrollTop).toBeCloseTo(MARGIN, 3);

        scroller.scrollTop = FAR;
        expect(editor.selectMatch(editor.findMatches(token)[0]!).ok).toBe(true);
        const shown = paintedTops(host, token).map((top) => top - scroller.scrollTop);
        expect(shown.some((top) => Math.abs(top - MARGIN) < 0.001)).toBe(true);
        editor.setActiveScope({ kind: 'body' });
      }
    });
  }

  test('a bookmark mark is on the painted line of each paragraph', () => {
    const { editor, host } = mount(everyStory(join));
    expect(editor.exec({ type: 'toggleBookmarks' }).ok).toBe(true);
    for (const story of STORIES) {
      expect(editor.scrollToAnchor({ paraId: paraIdOf(story, 'FIRST') })).toBe(true);
      for (const member of MEMBERS) {
        const lines = paintedTops(host, `${member}${story}`);
        const marks = [
          ...host.querySelectorAll<HTMLElement>(
            `.docx-bookmark-mark--start[data-bookmark-name="${member}_${story}"]`
          ),
        ].map((mark) => Number.parseFloat(mark.style.top));
        expect(marks.length).toBeGreaterThan(0);
        // One text line is 16 px high here, and the nearest wrong box is much farther away.
        for (const top of marks) expect(lines.some((line) => Math.abs(top - line) < 16)).toBe(true);
      }
    }
  });

  test('undo and redo show the change in a joined paragraph', () => {
    const { editor, host, scroller } = mount(everyStory(join));
    for (const story of STORIES) {
      for (const member of MEMBERS) {
        const token = `${member}${story}`;
        expect(editor.selectMatch(editor.findMatches(token)[0]!).ok).toBe(true);
        expect(editor.exec({ type: 'insertText', text: `NEW${token}` }).ok).toBe(true);
        for (const [step, shown] of [
          ['undo', token],
          ['redo', `NEW${token}`],
          ['undo', token],
        ] as const) {
          scroller.scrollTop = FAR;
          expect(editor.exec({ type: step }).ok).toBe(true);
          const tops = paintedTops(host, shown).map((top) => top - scroller.scrollTop);
          expect(tops.some((top) => top >= 0 && top < VIEW)).toBe(true);
        }
        editor.setActiveScope({ kind: 'body' });
      }
    }
  });
});

/** Counts reads of the notes on `page`: visits to a note, its box, and its fragment lines. */
function countNoteReads(page: PageRecord) {
  const reads = { notes: 0, boxes: 0, lines: 0 };
  const watch = (owner: object, key: PropertyKey, seen: () => void) => {
    const value: unknown = Reflect.get(owner, key);
    Object.defineProperty(owner, key, { get: () => (seen(), value), configurable: true });
  };
  for (const { notes } of [page.footnotes!, page.endnotes!]) {
    for (const [index, note] of (notes as readonly NoteStoryRecord[]).entries()) {
      watch(note, 'box', () => (reads.boxes += 1));
      for (const fragment of paragraphFragmentsOfBlocks(note.fragments))
        watch(fragment, 'lines', () => (reads.lines += 1));
      watch(notes, index, () => (reads.notes += 1));
    }
  }
  return reads;
}

describe('note read limits', () => {
  test.each([4, 32])('a repeated reveal beside %d notes of each kind reads no note', (count) => {
    const row = (value: string) =>
      `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr>${text(value)}</w:p>`;
    const notes = (kind: string) =>
      Array.from({ length: count }, (_, index) => row(`${kind}${index}e`));
    const { editor } = mount(
      documentOf({
        footnotes: notes('Footnote'),
        endnotes: notes('Endnote'),
        body:
          paragraph(text('Plain')) +
          paragraph(
            Array.from(
              { length: count },
              (_, index) => reference('footnote', index + 1) + reference('endnote', index + 1)
            ).join('')
          ),
      })
    );
    const surface = editor.surface!;
    const page = surface.layout().pages[0]!;
    expect(page.footnotes?.notes).toHaveLength(count);
    expect(page.endnotes?.notes).toHaveLength(count);
    const targets = ['Plain', `Footnote${count - 1}e`, `Endnote${count - 1}e`].map((token) => {
      const match = editor.findMatches(token)[0]!;
      return { paragraphId: match.blockId, offset: match.start };
    });
    for (const target of targets) expect(surface.revealPosition(target)).toBe(true);
    const reads = countNoteReads(page);
    for (const target of targets) expect(surface.revealPosition(target)).toBe(true);
    expect(surface.layout().pages[0]).toBe(page);
    expect(reads).toEqual({ notes: 0, boxes: 0, lines: 0 });
    // The counter sees one ordinary visit.
    expect(page.endnotes!.notes[count - 1]!.box.y).toBeGreaterThan(0);
    expect(reads).toEqual({ notes: 1, boxes: 1, lines: 0 });
  });
});
