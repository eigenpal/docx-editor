// A repeated w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) reuses the line break of
// an earlier copy and shares its frozen spans. The shared spans keep the
// ranges of the source paragraph until placement. Every placement in the body
// and in a w:tc (CT_Tc, §17.4.65) of a w:tbl (CT_Tbl, §17.4.37) must give
// each span the range of its own paragraph. Each alignment (w:jc, CT_Jc,
// §17.3.1.13) and right-to-left layout (w:bidi, CT_OnOff, §17.3.1.6) must
// give the same pages as a fresh layout without a cache. Tracked copies hold
// w:ins (CT_RunTrackChange, §17.13.5.18) and w:del (§17.13.5.14) records.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument, type PageGeometry } from '../index.ts';
import { layoutHeaderFooterStory } from '../hf-layout.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import { measuredParagraphTestRecorder } from '../paragraph-break-request.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);
const GEOMETRY: PageGeometry = {
  width: 600,
  height: 800,
  margin: { top: 20, right: 20, bottom: 20, left: 20 },
};

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const WORDS = ['service', 'level', 'credit', 'notice', 'period', 'report', 'measure', 'window'];
function clause(length: number, seed = 0): string {
  let text = '';
  for (let i = seed; text.length < length; i++) text += WORDS[i % WORDS.length] + ' ';
  return text.slice(0, length);
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const deleted = (text: string) => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const record = (id: number) => `w:id="${id}" w:author="Reviewer" w:date="2020-01-01T00:00:00Z"`;
const paragraph = (content: string, pPr: string) => `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;
const plain = (pPr: string) => paragraph(run(clause(260)), pPr);
const tracked = (pPr: string, n: number) =>
  paragraph(
    run(clause(160)) +
      `<w:del ${record(n * 2)}>${deleted('three times')}</w:del>` +
      `<w:ins ${record(n * 2 + 1)}>${run('four times')}</w:ins>` +
      run(clause(120, 3)),
    pPr
  );
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const table = (rows: string[]) =>
  `<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/></w:tblPr>` +
  `<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>` +
  rows.map((content) => `<w:tr>${cell(content)}${cell(content)}</w:tr>`).join('') +
  `</w:tbl>`;

const PROPERTIES = [
  '<w:jc w:val="both"/>',
  '<w:jc w:val="left"/>',
  '<w:jc w:val="center"/>',
  '<w:jc w:val="right"/>',
  '<w:bidi/><w:jc w:val="both"/>',
];

function body(): string {
  let xml = '';
  let n = 1;
  for (const pPr of PROPERTIES) {
    for (let i = 0; i < 3; i++) xml += plain(pPr) + tracked(pPr, n++);
    xml += table([0, 1, 2].map(() => plain(pPr) + tracked(pPr, n++)));
  }
  return xml;
}

const lay = (part: OoxmlPart, cache?: ReturnType<typeof createSessionBreakCache<never>>) =>
  layoutSemanticDocument(part, 0, { measurer, geometry: GEOMETRY, ...(cache ? { cache } : {}) });

/** Every span of every line, with the paragraph that holds it, in the body and in cells. */
function spansOf(layout: SemanticLayout): { paragraphId: string; spanParagraphId: string }[] {
  const out: { paragraphId: string; spanParagraphId: string }[] = [];
  const walk = (fragments: readonly BlockFragmentRecord[]): void => {
    for (const fragment of fragments) {
      if (fragment.kind === 'paragraph') {
        for (const line of fragment.lines)
          for (const span of line.spans)
            out.push({
              paragraphId: fragment.paragraphId,
              spanParagraphId: span.range.paragraphId,
            });
        continue;
      }
      for (const row of fragment.rows) for (const c of row.cells) walk(c.blocks);
    }
  };
  for (const page of layout.pages) walk(page.fragments);
  return out;
}

describe('repeated paragraphs that share spans', () => {
  test('place each span under its own paragraph, as a fresh layout does', () => {
    const part = load(body());
    const expected = lay(part);
    const cache = createSessionBreakCache<never>();
    const log = measuredParagraphTestRecorder();
    let layout: SemanticLayout;
    try {
      layout = lay(part, cache);
    } finally {
      log.dispose();
    }
    // Full geometry, text, spans, ranges, records and change sites.
    expect(layout.pages).toEqual(expected.pages);
    const spans = spansOf(layout);
    expect(spans.length).toBeGreaterThan(1000);
    for (const span of spans) expect(span.spanParagraphId).toBe(span.paragraphId);
    // The copies reuse a break: far fewer paragraphs are measured than laid out.
    const paragraphs = new Set(spans.map((span) => span.paragraphId)).size;
    expect(log.paragraphIds.length).toBeLessThan(paragraphs / 2);
  });

  // w:hdr (CT_HdrFtr, §17.10.4) and w:ftr (CT_HdrFtr, §17.10.3) use the
  // same line placement as table cells. Each occurrence keeps its own range.
  for (const [kind, name] of [
    ['hdr', 'header'],
    ['ftr', 'footer'],
  ] as const) {
    test('places repeated paragraphs in the ' + name, () => {
      const blocks = Array.from({ length: 6 }, (_, i) => plain('') + tracked('', i + 1)).join('');
      const parsed = readOoxmlPart(`<w:${kind} xmlns:w="${W}">${blocks}</w:${kind}>`, {
        name: `/word/${name}1.xml`,
        contentType: 'application/xml',
      });
      if (!parsed.ok) throw new Error(parsed.reason);
      const cache = createSessionBreakCache<never>();
      const expected = layoutHeaderFooterStory(parsed.part, 400, measurer, name);
      const recorder = measuredParagraphTestRecorder();
      try {
        const actual = layoutHeaderFooterStory(parsed.part, 400, measurer, name, cache);
        expect(actual.fragments).toEqual(expected.fragments);
        expect(actual.fragments.length).toBe(12);
        expect(recorder.paragraphIds.length).toBeGreaterThan(0);
        expect(recorder.paragraphIds.length).toBeLessThan(12);
        for (const block of actual.fragments) {
          if (block.kind !== 'paragraph') throw new Error(block.kind);
          for (const line of block.lines)
            for (const span of line.spans) expect(span.range.paragraphId).toBe(block.paragraphId);
        }
      } finally {
        recorder.dispose();
      }
    });
  }

  test('a warm pass after a forced collection and an edited copy still equal a fresh layout', () => {
    const part = load(body());
    const cache = createSessionBreakCache<never>();
    lay(part, cache);
    Bun.gc(true);
    expect(lay(part, cache).pages).toEqual(lay(part).pages);
    // Another document over the same cache: one copy now has other text.
    const edited = load(body().replace(clause(260), clause(260, 1)));
    Bun.gc(true);
    const layout = lay(edited, cache);
    expect(layout.pages).toEqual(lay(edited).pages);
    for (const span of spansOf(layout)) expect(span.spanParagraphId).toBe(span.paragraphId);
  });
});
