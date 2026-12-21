// A layout session skips the content-control boundary walk only when it can prove that no
// part it draws holds a control. A content control is a w:sdt (CT_SdtBlock, ECMA-376 Part 1
// §17.5.2.29) with its w:sdtPr (CT_SdtPr, §17.5.2.38). It can live in the body or in a header
// or footer part (w:hdr and w:ftr, CT_HdrFtr, §17.10.4 and §17.10.3).
//
// Each step lays out one edit in a long-lived session, then lays out the same input in a
// pass without a session. A pass without a session always takes the full walk, so it is the
// independent result. The steps add and remove controls in the body and in the furniture,
// and check that each boundary appears and goes away on the pass that adds or removes it.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { provesNoContentControls } from '../content-control-quiet-pass.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutHeaderFooterStory,
  layoutSemanticDocument,
} from '../index.ts';
import { replaceLayoutSession, type LayoutSession } from '../layout-session.ts';
import type { PageFurniture } from '../semantic-layout.ts';
import type { SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);
const PAGES = 4;

const sectPr = () =>
  `<w:sectPr><w:pgSz w:w="6000" w:h="3000"/><w:pgMar w:top="400" w:right="200" ` +
  'w:bottom="400" w:left="200" w:header="100" w:footer="100"/></w:sectPr>';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = (text: string) => `<w:p>${run(text)}</w:p>`;
const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const control = (id: number, tag: string, content: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="${id}"/><w:tag w:val="${tag}"/></w:sdtPr>` +
  `<w:sdtContent>${content}</w:sdtContent></w:sdt>`;

function read(xml: string, name: string, contentType: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** `PAGES` pages. `pageText(i)` is the content of page `i`. */
function body(pageText: (index: number) => string, tail = sectPr()): OoxmlPart {
  const pages = Array.from({ length: PAGES }, (_, index) => pageText(index)).join(pageBreak);
  return read(
    `<w:document xmlns:w="${W}"><w:body>${pages}${tail}</w:body></w:document>`,
    '/word/document.xml',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
  );
}

/** Typing edits the last page only, so the pass carries the pages before it. */
const plain = (edit = '') =>
  body((index) => paragraph(index === PAGES - 1 ? `page ${index}${edit}` : `page ${index}`));

function story(kind: 'hdr' | 'ftr', name: string, content: string) {
  const part = read(
    `<w:${kind} xmlns:w="${W}">${content}</w:${kind}>`,
    `/word/${name}.xml`,
    `application/vnd.openxmlformats-officedocument.wordprocessingml.${
      kind === 'hdr' ? 'header' : 'footer'
    }+xml`
  );
  return layoutHeaderFooterStory(part, 400, measurer, 'test');
}

function furniture(header: string, footer = paragraph('footer')): PageFurniture {
  return {
    titlePage: false,
    evenAndOddHeaders: false,
    headers: new Map([['default', story('hdr', 'header1', header)]]),
    footers: new Map([['default', story('ftr', 'footer1', footer)]]),
  };
}

const quietHeader = () => furniture(paragraph('header'));
const controlHeader = () =>
  furniture(control(70, 'in-header', paragraph('header control')) + paragraph('header'));

/** What chrome reads: every boundary with its geometry, and the list each page carries. */
function published(layout: SemanticLayout) {
  return {
    controls: (layout.contentControls ?? []).map((record) => ({
      id: record.id,
      tag: record.tag,
      fragments: record.fragments.map((fragment) => ({
        page: fragment.pageIndex,
        box: fragment.box,
      })),
    })),
    pages: layout.pages.map((page) => (page.contentControls ?? []).map((record) => record.tag)),
    token: layout.controlContextToken,
  };
}

/**
 * Lays out `part` in `session` and counts the boundary walk's reads of the carried pages.
 *
 * The walk reads `header`, `footer`, and `contentControls` of every page. Each retained page
 * that the pass carries is the same object, so an accessor on it sees those reads. The stack
 * names the reader, as in the action checks of `scripts/bench/action-gesture-pages.ts`.
 */
function walkReads(session: LayoutSession, run: () => SemanticLayout) {
  let reads = 0;
  const restore: (() => void)[] = [];
  for (const page of session.previous?.pages ?? []) {
    for (const key of ['header', 'footer', 'contentControls'] as const) {
      const value = page[key];
      Object.defineProperty(page, key, {
        configurable: true,
        enumerable: true,
        get() {
          if (/content-control-boundary-(layout|parts)\.ts/.test(new Error().stack ?? '')) reads++;
          return value;
        },
      });
      restore.push(() =>
        Object.defineProperty(page, key, { configurable: true, enumerable: true, value })
      );
    }
  }
  try {
    return { layout: run(), reads };
  } finally {
    for (const undo of restore) undo();
  }
}

/** Lays out one edit in `session`, checks it against a pass without one, and counts reads. */
function step(
  session: LayoutSession,
  part: OoxmlPart,
  options: { furniture?: PageFurniture; sectionFurniture?: readonly PageFurniture[] }
) {
  const carried = session.previous?.pages.length ?? 0;
  const { layout, reads } = walkReads(session, () =>
    layoutSemanticDocument(part, 1, { measurer, session, ...options })
  );
  const fresh = layoutSemanticDocument(part, 1, { measurer, ...options });
  expect(published(layout)).toEqual(published(fresh));
  expect(layout.pages.length).toBe(PAGES);
  return { layout, reads, carried };
}

/** A walk reads every carried page. A skipped walk reads none. */
function walked(result: { reads: number; carried: number }): boolean {
  expect(result.carried).toBeGreaterThan(0);
  if (result.reads === 0) return false;
  expect(result.reads).toBeGreaterThanOrEqual(result.carried);
  return true;
}

describe('the boundary walk is skipped only when no drawn part holds a control', () => {
  test('typing without controls skips the walk after the first pass', () => {
    const session = createLayoutSession();
    const header = quietHeader();
    step(session, plain(), { furniture: header });
    for (const edit of ['a', 'ab', 'abc']) {
      const typed = step(session, plain(edit), { furniture: header });
      expect(walked(typed)).toBe(false);
      const { layout } = typed;
      expect(layout.contentControls).toEqual([]);
      expect(layout.controlContextToken).toBe('');
    }
  });

  test('a control added to the header appears on the pass that adds it', () => {
    const session = createLayoutSession();
    // An unchanged header keeps its part object, as in the editor.
    const quiet = quietHeader();
    const withControl = controlHeader();
    step(session, plain(), { furniture: quiet });
    expect(walked(step(session, plain('a'), { furniture: quiet }))).toBe(false);
    // New furniture lays out every page again, so no page is carried. The result shows the walk.
    const added = step(session, plain('a'), { furniture: withControl });
    const record = added.layout.contentControls!.find((each) => each.tag === 'in-header')!;
    expect(record.fragments.map((fragment) => fragment.pageIndex)).toEqual([0, 1, 2, 3]);
    // Typing in the body keeps the header control: every pass walks.
    expect(walked(step(session, plain('ab'), { furniture: withControl }))).toBe(true);
    // Removing it clears every page on the pass that removes it, then typing is quiet again.
    // The furniture changes, so this pass lays out every page again and carries none.
    const removed = step(session, plain('ab'), { furniture: quiet });
    expect(published(removed.layout).pages).toEqual([[], [], [], []]);
    expect(walked(step(session, plain('abc'), { furniture: quiet }))).toBe(false);
  });

  test('a control in a footer part keeps the walk', () => {
    const session = createLayoutSession();
    const options = {
      furniture: furniture(paragraph('header'), control(71, 'in-footer', paragraph('footer'))),
    };
    step(session, plain(), options);
    const typed = step(session, plain('a'), options);
    expect(walked(typed)).toBe(true);
    expect(typed.layout.contentControls!.map((each) => each.tag)).toEqual(['in-footer']);
  });

  test('nested body controls appear and go away on the pass that edits them', () => {
    const session = createLayoutSession();
    const header = quietHeader();
    step(session, plain(), { furniture: header });
    const nested = body((index) =>
      index === 2
        ? control(80, 'outer', control(81, 'inner', paragraph('nested')) + paragraph('tail'))
        : paragraph(`page ${index}`)
    );
    const added = step(session, nested, { furniture: header });
    expect(walked(added)).toBe(true);
    expect(added.layout.contentControls!.map((each) => each.tag)).toEqual(['outer', 'inner']);
    expect(published(added.layout).pages[2]).toEqual(['outer', 'inner']);
    const removed = step(session, plain('b'), { furniture: header });
    expect(walked(removed)).toBe(true);
    expect(published(removed.layout).pages).toEqual([[], [], [], []]);
    expect(walked(step(session, plain('bc'), { furniture: header }))).toBe(false);
  });

  test('every section furniture counts, not only the last one', () => {
    const session = createLayoutSession();
    // Two sections: pages 0 and 1, then pages 2 and 3.
    const sections = (edit: string) =>
      read(
        `<w:document xmlns:w="${W}"><w:body>${paragraph('page 0')}${pageBreak}` +
          `<w:p><w:pPr>${sectPr()}</w:pPr>${run('page 1')}</w:p>` +
          `${paragraph('page 2')}${pageBreak}${paragraph(`page 3${edit}`)}${sectPr()}` +
          '</w:body></w:document>',
        '/word/document.xml',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
      );
    const quiet = [quietHeader(), quietHeader()];
    step(session, sections(''), { sectionFurniture: quiet });
    expect(walked(step(session, sections('a'), { sectionFurniture: quiet }))).toBe(false);
    const first = [controlHeader(), quietHeader()];
    const added = step(session, sections('a'), { sectionFurniture: first });
    expect(walked(added)).toBe(true);
    expect(added.layout.contentControls!.map((each) => each.tag)).toEqual(['in-header']);
  });

  test('a sliced pass does not hide a control past its prefix', () => {
    const session = createLayoutSession();
    const header = quietHeader();
    step(session, plain(), { furniture: header });
    const late = body((index) =>
      index === PAGES - 1 ? control(90, 'late', paragraph('late')) : paragraph(`page ${index}`)
    );
    // The first pass lays out one block only. The control is in a later block.
    const sliced = layoutSemanticDocument(late, 1, {
      measurer,
      session,
      furniture: header,
      bodyBlockLimit: 1,
    });
    const freshSlice = layoutSemanticDocument(late, 1, {
      measurer,
      furniture: header,
      bodyBlockLimit: 1,
    });
    expect(published(sliced)).toEqual(published(freshSlice));
    // The body part holds a control, so the sliced pass cannot prove the skip either.
    expect(sliced.controlContextToken).not.toBe('');
    const full = step(session, late, { furniture: header });
    expect(full.layout.contentControls!.map((each) => each.tag)).toEqual(['late']);
  });

  test('replacing a session takes the proof from the layout that supplies the pages', () => {
    const target = createLayoutSession();
    const source = createLayoutSession();
    const quiet = { furniture: quietHeader() };
    step(target, plain(), quiet);
    step(source, plain(), { furniture: controlHeader() });
    replaceLayoutSession(target, source);
    expect(provesNoContentControls({ session: target, ...quiet }, '')).toBe(false);
    const removed = step(target, plain('a'), quiet);
    expect(removed.layout.contentControls).toEqual([]);
    expect(provesNoContentControls({ session: target, ...quiet }, '')).toBe(true);
    replaceLayoutSession(source, target);
    expect(walked(step(source, plain('ab'), quiet))).toBe(false);
  });

  test('sections that share headers and footers check each set once per pass', () => {
    const session = createLayoutSession();
    const header = quietHeader();
    step(session, plain(), { furniture: header });
    let reads = 0;
    const counted = (): PageFurniture => ({
      ...header,
      get headers() {
        reads++;
        return header.headers;
      },
    });
    const first = counted();
    const second = counted();
    const sectionFurniture = Array.from({ length: 128 }, (_, i) => (i % 2 ? first : second));
    const inputs = { session, furniture: first, sectionFurniture };
    expect(provesNoContentControls(inputs, '')).toBe(true);
    expect(reads).toBe(2);
    // A changed final section still takes the full path.
    sectionFurniture[127] = controlHeader();
    expect(provesNoContentControls(inputs, '')).toBe(false);
  });

  test('a pass without a session or with a body control never proves the skip', () => {
    const session = createLayoutSession();
    const furnitureOnly = { furniture: quietHeader() };
    expect(provesNoContentControls(furnitureOnly, '')).toBe(false);
    step(session, plain(), furnitureOnly);
    expect(provesNoContentControls({ session, ...furnitureOnly }, '')).toBe(true);
    expect(provesNoContentControls({ session, ...furnitureOnly }, 'control')).toBe(false);
    expect(provesNoContentControls({ session, furniture: controlHeader() }, '')).toBe(false);
  });
});
