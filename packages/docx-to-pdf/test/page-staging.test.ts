/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Paint finishes one page before the next: only one page keeps its span visits and separate
// commands. A page with drawings, and each page of a document with comment balloons, keeps its
// joined text until those parts are painted. Of the other pages, only those in the compression
// pool keep their contents.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import type { ExportSemanticLayout } from '@docx-editor.dev/core/export';
import {
  forEachSemanticSpan,
  type BlockFragmentRecord,
  type PageRecord,
  type SemanticSpanVisit,
} from '@docx-editor.dev/core/layout';
import { Commands, pageCompressionConcurrency, Work } from '../src/context.ts';
import { openExportSession } from '../src/open-session.ts';
import { PageCompressor } from '../src/page-compressor.ts';
import { LayoutSpans } from '../src/page-lines.ts';
import { paint } from '../src/paint.ts';
import { exportPdf } from '../src/index.ts';
import { formatDefaultsDocx as docx } from './fixture.ts';

const PAGES = 40;
const RUNS = 30;
const VML = 'xmlns:v="urn:schemas-microsoft-com:vml"';
const BOX =
  `<w:r><w:pict ${VML}><v:rect style="position:absolute;margin-left:0;margin-top:40pt;` +
  'width:60pt;height:30pt" fillcolor="#33cc33" stroked="f"/></w:pict></w:r>';
const breakBefore = (page: number): string => (page ? '<w:pageBreakBefore/>' : '');
/** The text of one page. Alternate runs are bold, so each run stays its own span. */
const pageRuns = (page: number): string =>
  Array.from(
    { length: RUNS },
    (_, run) =>
      `<w:r>${run % 2 ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">p${page}r${run} </w:t></w:r>`
  ).join('');
/** `PAGES` pages of one paragraph. */
const pagedBody = (around: (page: number, runs: string) => string): string =>
  Array.from(
    { length: PAGES },
    (_, page) => `<w:p><w:pPr>${breakBefore(page)}</w:pPr>${around(page, pageRuns(page))}</w:p>`
  ).join('');
const pagedText = docx(pagedBody((_, runs) => runs));
/** Every page has a drawing, which paints after the text of all pages. */
const pagedDrawings = docx(pagedBody((_, runs) => runs + BOX));
/**
 * Every page has its text in a turned cell (w:textDirection, CT_TextDirection, ECMA-376 Part 1
 * §17.4.72), beside a drawing. The cell keeps its own commands until the page is complete.
 */
const pagedTurnedCells = docx(
  Array.from(
    { length: PAGES },
    (_, page) =>
      `<w:p><w:pPr>${breakBefore(page)}</w:pPr>${BOX}</w:p><w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>` +
      '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="6000" w:hRule="exact"/></w:trPr>' +
      '<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/><w:textDirection w:val="btLr"/></w:tcPr>' +
      `<w:p>${pageRuns(page)}</w:p></w:tc></w:tr></w:tbl>`
  ).join('')
);
/** Every page has a comment, so every page waits for the fonts of the comment pane. */
const pagedComments = docx(
  pagedBody(
    (page, runs) =>
      `<w:commentRangeStart w:id="${page}"/>${runs}<w:commentRangeEnd w:id="${page}"/>` +
      `<w:r><w:commentReference w:id="${page}"/></w:r>`
  ),
  {
    'word/_rels/document.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rComments" Target="comments.xml" ' +
      'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments"/></Relationships>',
    'word/comments.xml':
      '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      Array.from(
        { length: PAGES },
        (_, id) =>
          `<w:comment w:id="${id}" w:author="A"><w:p><w:r><w:t>Note ${id}</w:t></w:r></w:p></w:comment>`
      ).join('') +
      '</w:comments>',
  }
);

class CountingWork extends Work {
  checks = 0;
  override check(): void {
    this.checks += 1;
    super.check();
  }
}

/** Paint `source` and call `onShape` for each span paint shapes, `onStream` for each stream. */
async function painted(
  source: Uint8Array,
  hooks: {
    onLayout?: (layout: ExportSemanticLayout, abort: AbortController) => void;
    onShape?: (text: string, work: CountingWork) => void;
    onStream?: () => void;
  }
): Promise<void> {
  const opened = await openExportSession(source, { useSystemFonts: false }, undefined, 'export');
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const layout = await opened.session.layout();
    const abort = new AbortController();
    hooks.onLayout?.(layout, abort);
    const work = new CountingWork(abort.signal);
    const { shapeLaidOutText } = opened.session;
    const session = Object.create(opened.session, {
      shapeLaidOutText: {
        value: (span: SemanticSpanVisit['span']) => {
          hooks.onShape?.(span.text, work);
          return shapeLaidOutText(span);
        },
      },
    }) as typeof opened.session;
    const doc = await PDFDocument.create({ updateMetadata: false });
    const stream = doc.context.stream.bind(doc.context);
    doc.context.stream = (...values) => {
      hooks.onStream?.();
      return stream(...values);
    };
    await paint(doc, session, layout, work, true);
  } finally {
    opened.session.dispose();
  }
}

let threads: string | undefined;
beforeEach(() => {
  threads = process.env.UV_THREADPOOL_SIZE;
  process.env.UV_THREADPOOL_SIZE = '2';
});
afterEach(() => {
  if (threads === undefined) delete process.env.UV_THREADPOOL_SIZE;
  else process.env.UV_THREADPOOL_SIZE = threads;
});

describe('retained page data', () => {
  test('a painted page is compressed before paint runs ahead of the pool', async () => {
    const pages = new Set<string>();
    let compressed = 0;
    let waiting = 0;
    await painted(pagedText, {
      onShape: (text) => {
        const page = /^p(\d+)r/.exec(text)?.[1];
        if (page === undefined) return;
        pages.add(page);
        waiting = Math.max(waiting, pages.size - compressed);
      },
      onStream: () => (compressed += 1),
    });
    expect(pages.size).toBe(PAGES);
    expect(compressed).toBeGreaterThanOrEqual(PAGES);
    // The pages in the pool, and the page that paints now.
    expect(waiting).toBeLessThanOrEqual(pageCompressionConcurrency(PAGES) + 1);
  });

  test.each([
    ['text', pagedText],
    ['a drawing on every page', pagedDrawings],
    ['a turned cell on every page', pagedTurnedCells],
    ['a comment on every page', pagedComments],
  ])('%s: only one page keeps separate commands', async (_name, source) => {
    const buffers = new Set<Commands>();
    const push = Commands.prototype.push;
    Commands.prototype.push = function (this: Commands, ...values: string[]): number {
      buffers.add(this);
      return push.apply(this, values);
    };
    let most = 0;
    let shaped = 0;
    try {
      await painted(source, {
        onShape: () => {
          shaped += 1;
          let entries = 0;
          for (const buffer of buffers) entries += buffer.length;
          most = Math.max(most, entries);
        },
      });
    } finally {
      Commands.prototype.push = push;
    }
    expect(shaped).toBeGreaterThanOrEqual(PAGES * RUNS);
    // A page adds at least one command for each run. A finished page keeps one for each layer.
    expect(most).toBeGreaterThanOrEqual(RUNS - 1);
    expect(most).toBeLessThan(RUNS * 4 + PAGES * 2);
  });

  test.each([
    ['text', pagedText],
    ['a drawing on every page', pagedDrawings],
    ['a comment on every page', pagedComments],
  ])('%s: the first page paints before paint visits other pages', async (_name, source) => {
    let checks = 0;
    let shaped = 0;
    await painted(source, {
      onShape: (_text, work) => {
        if (shaped++ === 0) checks = work.checks;
      },
    });
    expect(shaped).toBeGreaterThanOrEqual(PAGES * RUNS);
    // Each visit checks the deadline. The walk for revision authors checks it far less often.
    expect(checks).toBeGreaterThan(0);
    expect(checks).toBeLessThan((PAGES * RUNS) / 2);
  });

  test('the walk for revision authors stops soon after an abort, also inside one line', async () => {
    let read = 0;
    await expect(
      painted(pagedText, {
        onLayout: (layout, abort) => {
          const fragment = layout.pages[0]!.fragments[0]!;
          if (fragment.kind !== 'paragraph') throw new Error('expected a paragraph');
          const line = fragment.lines[0]!;
          const spans = Array.from({ length: 5_000 }, () =>
            Object.defineProperty({ ...line.spans[0]! }, 'revisions', {
              get: () => {
                read += 1;
                if (read === 300) abort.abort('stop');
                return undefined;
              },
            })
          );
          Object.defineProperty(line, 'spans', { value: spans });
        },
      })
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(read).toBeGreaterThanOrEqual(300);
    expect(read).toBeLessThan(1_000);
  });
});

describe('page compression', () => {
  const contents = 'q 1 0 0 1 72 720 cm Q\n'.repeat(4_000);

  test('keeps page order and bounds the pages in the pool', async () => {
    const doc = await PDFDocument.create();
    const compressor = new PageCompressor(doc.context, 20, new Work(new AbortController().signal));
    let done = 0;
    const stream = doc.context.stream.bind(doc.context);
    doc.context.stream = (...values) => {
      done += 1;
      return stream(...values);
    };
    for (let page = 0; page < 20; page += 1) {
      await compressor.add(page, `% page ${page}\n${contents.slice(page * 4_000)}`);
      expect(page + 1 - done).toBeLessThanOrEqual(pageCompressionConcurrency(20));
    }
    const streams = await compressor.finish();
    expect(streams.map((entry) => decodedText(entry).split('\n')[0])).toEqual(
      Array.from({ length: 20 }, (_, page) => `% page ${page}`)
    );
  });

  test('reports a failed page to the painter and to finish', async () => {
    const doc = await PDFDocument.create();
    const compressor = new PageCompressor(doc.context, 20, new Work(new AbortController().signal));
    doc.context.stream = () => {
      throw new Error('stream refused');
    };
    await compressor.add(0, contents);
    await compressor.idle();
    await expect(compressor.add(1, contents)).rejects.toThrow('stream refused');
    await expect(compressor.finish()).rejects.toThrow('stream refused');
  });

  test('an aborted export starts no more pages', async () => {
    const doc = await PDFDocument.create();
    const abort = new AbortController();
    const compressor = new PageCompressor(doc.context, 20, new Work(abort.signal));
    await compressor.add(0, contents);
    abort.abort('stop');
    await expect(compressor.add(1, contents)).rejects.toMatchObject({ code: 'aborted' });
    await compressor.idle();
  });

  test('a paint failure waits for the pages in the pool', async () => {
    let compressed = 0;
    let failed = false;
    await expect(
      painted(pagedText, {
        onShape: (text) => {
          if (!text.startsWith('p30r')) return;
          failed = true;
          throw new Error('shaping failed');
        },
        onStream: () => (compressed += 1),
      })
    ).rejects.toThrow('shaping failed');
    expect(failed).toBe(true);
    // Every page before the failed one was handed over, and none is still in the pool.
    expect(compressed).toBe(30);
  });
});

const decodedText = (stream: PDFRawStream): string =>
  new TextDecoder().decode(decodePDFRawStream(stream).decode());

/** Content reference numbers and texts by page. */
async function pageContents(bytes: Uint8Array): Promise<{ ref: number; text: string }[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const entry = page.node.get(PDFName.of('Contents'));
    const ref = entry instanceof PDFArray ? entry.get(0) : entry;
    const stream = doc.context.lookup(ref);
    if (!(ref instanceof PDFRef) || !(stream instanceof PDFRawStream))
      throw new Error('page without a content stream');
    return { ref: ref.objectNumber, text: decodedText(stream) };
  });
}

test('pages that finish out of order keep their reference and paint order', async () => {
  // Every second page has a shape, so it finishes after the text of all pages.
  const body = Array.from({ length: 8 }, (_, page) => {
    const text = `<w:r><w:rPr><w:color w:val="FF0000"/></w:rPr><w:t>Page ${page}</w:t></w:r>`;
    return `<w:p><w:pPr>${breakBefore(page)}</w:pPr>${text}${page % 2 ? '' : BOX}</w:p>`;
  });
  const result = await exportPdf(docx(body.join('')), { useSystemFonts: false });
  const contents = await pageContents(result.bytes);
  expect(contents).toHaveLength(8);
  const refs = contents.map(({ ref }) => ref);
  expect(refs).toEqual(refs.map((_, page) => refs[0]! + page));
  for (const [page, { text }] of contents.entries()) {
    const ink = text.indexOf('1 0 0 rg');
    const shape = text.indexOf('0.2 0.8 0.2 rg');
    expect(ink).toBeGreaterThan(-1);
    if (page % 2) expect(shape).toBe(-1);
    else expect(shape).toBeGreaterThan(ink);
  }
});

test('diagnostics list one paint stage on every page before the next stage', async () => {
  const unsupported = 'w:val="wave" w:sz="4" w:space="1" w:color="auto"';
  const body = Array.from(
    { length: 5 },
    (_, page) =>
      `<w:p><w:pPr>${breakBefore(page)}<w:pBdr><w:top ` +
      // Equal borders of adjacent paragraphs join, so give each paragraph its own color.
      `${unsupported.replace('auto', `00000${page}`)}/></w:pBdr></w:pPr>` +
      `<w:r><w:rPr><w:bdr ${unsupported}/><w:u w:val="unsupported"/></w:rPr><w:t>Text</w:t></w:r></w:p>`
  );
  const section =
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgBorders>' +
    `<w:top ${unsupported}/></w:pgBorders></w:sectPr>`;
  const result = await exportPdf(docx(body.join('') + section), { useSystemFonts: false });
  const stages = [
    'page-border-style',
    'paragraph-border-style',
    'underline-style',
    'run-border-style',
  ];
  expect(
    result.diagnostics
      .filter(({ code }) => stages.includes(code))
      .map(({ code, pageIndex }) => [code, pageIndex])
  ).toEqual(stages.flatMap((code) => [0, 1, 2, 3, 4].map((page) => [code, page])));
});

test('a line of two paragraphs keeps the paragraph order of the whole document', async () => {
  // The deleted paragraph mark (w:del, CT_TrackChange, ECMA-376 Part 1 §17.13.5.15) joins two
  // paragraphs on one line of the proposed view.
  const opened = await openExportSession(
    docx(
      '<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="A"/></w:rPr></w:pPr><w:r><w:t>First</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>Second</w:t></w:r></w:p>'
    ),
    { useSystemFonts: false, displayMode: 'proposed' }
  );
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const layout = await opened.session.layout();
    const page = layout.pages[0]!;
    const fragment = page.fragments[0]!;
    if (fragment.kind !== 'paragraph') throw new Error('expected a paragraph');
    const line = fragment.lines[0]!;
    const second = line.spans.filter((span) => span.text === 'Second');
    expect(new Set(line.spans.map((span) => span.range.paragraphId)).size).toBe(2);
    // An earlier page shows only the second paragraph, so it comes first in the document.
    const paragraphId = second[0]!.range.paragraphId;
    const range = { ...line.range, paragraphId };
    const early: BlockFragmentRecord = {
      ...fragment,
      paragraphId,
      lines: [{ ...line, range, spans: second }],
    };
    const pages: PageRecord[] = [
      { ...page, fragments: [early] },
      { ...page, index: 1 },
    ];
    const whole = { ...layout, pages };
    const expected: string[] = [];
    forEachSemanticSpan(whole, (visit) => {
      if (visit.page.index === 1) expected.push(visit.span.text);
    });
    expect(expected).toEqual(['Second', 'First']);
    let visits = 0;
    const lines = new LayoutSpans(whole).onPage(pages[1]!, () => (visits += 1));
    expect([...lines.values()].flat().map((visit) => visit.span.text)).toEqual(expected);
    expect(visits).toBe(2);
    // The order of the whole document is built once, however many pages have such a line.
    let walks = 0;
    const counted = Object.defineProperty([...pages], Symbol.iterator, {
      value: () => {
        walks += 1;
        return pages.values();
      },
    });
    const reader = new LayoutSpans({ ...layout, pages: counted });
    for (let repeat = 0; repeat < 10; repeat += 1) reader.onPage(pages[1]!, () => {});
    expect(walks).toBe(1);
    const read: string[] = [];
    new LayoutSpans(whole).forEachLine((_paragraph, spans) =>
      read.push(...spans.map((span) => span.text))
    );
    expect(read).toEqual(['Second', ...expected]);
  } finally {
    opened.session.dispose();
  }
});
