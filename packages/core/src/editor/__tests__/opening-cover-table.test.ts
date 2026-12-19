import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { openTreeSessionView } from '../../binding/tree-session.ts';
import { rowFactsTestRecorder } from '../../layout/table-row-facts.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { declaredFontFamilies, firstOpeningLimit } from '../resolver-glyph-font-families.ts';
import {
  completeProgressiveOpen,
  continueProgressiveOpen,
  progressiveOpenPending,
  PROGRESSIVE_OPEN_FIRST_BLOCKS,
} from '../surface-progressive-open.ts';
import { docx, formatDefaultsDocx, paragraph, putCaret } from './paginated-surface-fixtures.ts';

const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const cover = paragraph('Contract') + pageBreak;
const table = (count: number) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
  Array.from(
    { length: count },
    (_, i) =>
      '<w:tr><w:tc><w:p><w:r><w:rPr><w:rFonts w:ascii="Schedule"/></w:rPr>' +
      `<w:t>Item ${i}</w:t></w:r></w:p></w:tc></w:tr>`
  ).join('') +
  '</w:tbl>';
const schedule = table(150) + paragraph('End');

function read(prefix: string, suffix = schedule) {
  const opened = openTreeSessionView(docx(prefix + suffix));
  if (!opened.ok) throw new Error(opened.reason);
  return opened.session;
}

test('the first font request stops before a long table after a cover', () => {
  const session = read(cover);
  const first = firstOpeningLimit(session);
  expect(first).toBe(2);
  expect(declaredFontFamilies(session, first)).not.toContain('Schedule');
  expect(declaredFontFamilies(session, first + 1)).toContain('Schedule');
  expect(
    firstOpeningLimit(read('<w:p><w:r><w:t>Cover</w:t><w:br w:type="page"/></w:r></w:p>'))
  ).toBe(1);
  expect(firstOpeningLimit(read(cover + paragraph('Intro')))).toBe(3);
});

// A w:proofErr (CT_ProofErr, §17.13.8.1) or w:lang (CT_Language, §17.3.2.20)
// on a w:p (CT_P, §17.3.1.22) does not hide a break.
test('a formatted cover break can still end the first slice', () => {
  const language = '<w:rPr><w:lang w:val="en-US"/></w:rPr>';
  const formatted =
    '<w:p><w:pPr>' +
    language +
    '</w:pPr><w:proofErr w:type="spellStart"/>' +
    '<w:r>' +
    language +
    '<w:br w:type="page"/></w:r><w:proofErr w:type="spellEnd"/></w:p>';
  expect(firstOpeningLimit(read(paragraph('Cover') + formatted))).toBe(2);
});

// A default paragraph style or w:rPrDefault (CT_RPrDefault, ECMA-376 Part 1
// §17.7.5.5) applies even when the run itself has no properties.
for (const [source, styles] of [
  [
    'paragraph style',
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:vanish/></w:rPr></w:style>',
  ],
  [
    'document defaults',
    '<w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>',
  ],
] as const) {
  test('a break hidden by ' + source + ' keeps the table on the first page', () => {
    const title = '<w:p><w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>Cover</w:t></w:r></w:p>';
    const parts = unzipSync(formatDefaultsDocx(title + pageBreak + schedule));
    parts['word/styles.xml'] = strToU8(
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        styles +
        '</w:styles>'
    );
    const opening = mountPaginatedSurface(document.createElement('div'), zipSync(parts), {
      progressiveOpen: true,
    } as Parameters<typeof mountPaginatedSurface>[2]);
    if (!opening.ok) throw new Error(opening.reason);
    try {
      const first = opening.surface.layout().pages[0]!;
      expect(first.fragments.some((block) => block.kind === 'table')).toBe(true);
      completeProgressiveOpen(opening.surface);
      expect(first).toEqual(opening.surface.layout().pages[0]!);
    } finally {
      opening.surface.destroy();
    }
  });
}

test('keep a first-page table and the scroll margin after a short cover', () => {
  for (const prefix of ['', paragraph('Intro'), '<w:p/>'.repeat(40), paragraph(' ').repeat(40)]) {
    expect(firstOpeningLimit(read(prefix))).toBe(PROGRESSIVE_OPEN_FIRST_BLOCKS);
  }
  expect(firstOpeningLimit(read(cover, table(2)))).toBe(16);
  expect(firstOpeningLimit(read(paragraph('Terms '.repeat(750))))).toBe(16);
  expect(firstOpeningLimit(read(pageBreak + pageBreak))).toBe(16);
  expect(
    firstOpeningLimit(read('<w:p><w:r><w:br w:type="page"/><w:t>Title</w:t></w:r></w:p>'))
  ).toBe(16);
});

// Small w:sz (CT_HpsMeasure, ECMA-376 Part 1 §17.3.2.38) and compact
// w:spacing (CT_Spacing, §17.3.1.33) can leave room on the first page.
const compact =
  '<w:p><w:pPr><w:spacing w:after="0" w:line="240"/></w:pPr>' +
  '<w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>a</w:t></w:r></w:p>';
const hidden = '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:br w:type="page"/></w:r></w:p>';
for (const [label, prefix] of [
  ['compact paragraphs', compact.repeat(32)],
  ['hidden break', paragraph('Intro') + hidden],
] as const) {
  test('the first paint keeps a table below ' + label, () => {
    const sliced = mount(true, prefix);
    try {
      const first = sliced.layout().pages[0]!;
      expect(first.fragments.some((block) => block.kind === 'table')).toBe(true);
      completeProgressiveOpen(sliced);
      expect(first).toEqual(sliced.layout().pages[0]!);
    } finally {
      sliced.destroy();
    }
  });
}

function mount(progressiveOpen: boolean, prefix = cover) {
  const mounted = mountPaginatedSurface(document.createElement('div'), docx(prefix + schedule), {
    progressiveOpen,
  } as Parameters<typeof mountPaginatedSurface>[2]);
  if (!mounted.ok) throw new Error(mounted.reason);
  return mounted.surface;
}

test('the cover takes input before any row probe and yields the same complete pages', () => {
  const reads = rowFactsTestRecorder();
  try {
    const sliced = mount(true);
    try {
      expect(progressiveOpenPending(sliced)).toBe(true);
      expect(reads.ordinary).toBe(0);
      expect(
        sliced
          .layout()
          .pages.flatMap((page) => page.fragments)
          .some((block) => block.kind === 'table')
      ).toBe(false);
      putCaret(sliced, 8);
      sliced.type('!');
      expect(sliced.session.bodyText()).toContain('Contract!');
      expect(reads.ordinary).toBe(0);
      expect(continueProgressiveOpen(sliced, 0)).toBe(false);
      sliced.undo();
      expect(sliced.session.bodyText()).not.toContain('Contract!');
      sliced.redo();
      expect(completeProgressiveOpen(sliced)).toBe(true);
      expect(reads.ordinary).toBeGreaterThan(0);
      const full = mount(false);
      try {
        putCaret(full, 8);
        full.type('!');
        full.flushPendingInput();
        expect(sliced.session.bodyText()).toEqual(full.session.bodyText());
        expect(sliced.layout().pages).toEqual(full.layout().pages);
      } finally {
        full.destroy();
      }
    } finally {
      sliced.destroy();
    }
  } finally {
    reads.dispose();
  }
}, 30_000);
