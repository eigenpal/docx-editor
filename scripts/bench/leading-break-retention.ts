// Generated inputs only. The history deliberately retains each immutable page list.
// ECMA-376 Part 1: w:p (CT_P, §17.3.1.22) and w:br (CT_Br, §17.3.3.1).
import { heapStats } from 'bun:jsc';
import { readOoxmlPart, TreeDocumentStore } from '../../packages/core/src/store/index.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  paragraphFragmentsOf,
  type PageRecord,
} from '../../packages/core/src/layout/index.ts';
import {
  createLeadingBreakReader,
  pastLeadingBreaks,
  leadingBreakTextStarts,
} from '../../packages/core/src/layout/paragraph-start-page.ts';

const paragraph = '<w:p><w:r><w:t>Body</w:t></w:r></w:p>';
const breaks =
  '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
  '<w:p><w:r><w:br w:type="page"/><w:t>Heading</w:t></w:r></w:p>';

function history() {
  const input = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      paragraph +
      breaks.repeat(64) +
      paragraph.repeat(256) +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!input.ok) throw new Error(input.reason);
  const store = new TreeDocumentStore(input.part);
  const options = { measurer: createFixedMeasurer(6, 14), session: createLayoutSession() };
  const snapshots: (readonly PageRecord[])[] = [];
  let pages = layoutSemanticDocument(store.part, 1, options).pages;
  const paragraphId = paragraphFragmentsOf(pages.at(-1)!).at(-1)!.paragraphId;
  for (let i = 0; i < 100; i++) {
    const result = store.transact((ctx) =>
      ctx.apply({ op: 'insertText', paragraphId, offset: 0, text: 'x' })
    );
    if (!result.ok || !result.change) throw new Error('Missing edit');
    pages = layoutSemanticDocument(store.part, i + 2, options).pages;
    for (const page of pages) paragraphFragmentsOf(page);
    // Isolate navigation from reads made during layout. Share the actual page records.
    snapshots.push(pages.slice());
  }
  if (new Set(snapshots).size !== snapshots.length) throw new Error('Repeated layout revision');
  return snapshots;
}

async function collect() {
  for (let i = 0; i < 3; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    Bun.gc(true);
  }
  return heapStats().heapSize;
}

const snapshots = history();
const reference = snapshots[0]!;
const first = paragraphFragmentsOf(reference[0]!)[0]!.paragraphId;
const chain = paragraphFragmentsOf(reference[0]!)[1]!.paragraphId;
const heading = paragraphFragmentsOf(reference[2]!)[0]!.paragraphId;
function sequence(pages: readonly PageRecord[], fullFirst: boolean) {
  const start = fullFirst ? leadingBreakTextStarts(pages) : undefined;
  const point = pastLeadingBreaks(pages, { paragraphId: first, offset: 0 });
  const jump = pastLeadingBreaks(pages, { paragraphId: chain, offset: 0 });
  const all = leadingBreakTextStarts(pages);
  if (
    point.paragraphId !== first ||
    point.offset !== 0 ||
    jump.paragraphId !== heading ||
    jump.offset !== 1 ||
    all.size !== 64 ||
    (start && start !== all) ||
    all !== leadingBreakTextStarts(pages)
  )
    throw new Error('Incorrect destination or incomplete map');
  return new WeakRef(all);
}

function counts(fullFirst: boolean) {
  let visits = 0;
  const pages = reference.map((page) => ({
    ...page,
    get fragments() {
      visits++;
      return page.fragments;
    },
  }));
  sequence(pages, fullFirst);
  return visits;
}
const pointFirst = counts(false),
  fullFirst = counts(true);
// Let layout caches stabilize before sampling the extra navigation maps.
await collect();
await collect();
const before = await collect();
const maps: ReturnType<typeof sequence>[] = [];
let peak = before;
for (const [i, pages] of snapshots.entries()) {
  maps.push(sequence(pages, i % 2 === 0));
  if ((i + 1) % 10 === 0) {
    Bun.gc(true);
    peak = Math.max(peak, heapStats().heapSize);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
const after = await collect();
// A forced overflow must discard both maps. Check the exact cost of the
// next two requests with the same long-lived page list.
function fallback() {
  const reader = createLeadingBreakReader(1);
  let visits = 0;
  const pages = reference.map((page) => ({
    ...page,
    get fragments() {
      visits++;
      return page.fragments;
    },
  }));
  reader.all(pages);
  const next = [0, 1].map(() => {
    visits = 0;
    const at = reader.point(pages, { paragraphId: chain, offset: 0 });
    if (at.paragraphId !== heading || at.offset !== 1)
      throw new Error('Wrong fallback destination');
    return visits;
  });
  return { retentionFallbacks: reader.retentionFallbacks, pageReads: next };
}
// Keep the snapshots reachable until after the final collection.
process.stdout.write(
  JSON.stringify({
    runtime: Bun.version,
    revisions: snapshots.length,
    pages: reference.length,
    pointFirst,
    fullFirst,
    baselineHeapBytes: before,
    sampledPeakHeapBytes: Math.max(peak, after),
    forcedOverflow: fallback(),
    retainedHeapBytes: after,
    retainedMaps: maps.filter((ref) => ref.deref() !== undefined).length,
    totalPages: snapshots.reduce((n, pages) => n + pages.length, 0),
  }) + '\n'
);
