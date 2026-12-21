import { isDeepStrictEqual } from 'node:util';
import { createBreakRead, createCoverageRead, fullCoverageIds } from './read-spike.ts';
import { readOoxmlPart, TreeDocumentStore } from '../../packages/core/src/store/index.ts';
import { nodeIndexTestRecorder } from '../../packages/core/src/store/package/ooxml-edit.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  paragraphFragmentsOf,
} from '../../packages/core/src/layout/index.ts';
import { pageNamedParagraphs } from '../../packages/core/src/layout/story-fragments.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { pastLeadingBreaks } from '../../packages/core/src/layout/paragraph-start-page.ts';

// Generated input only. ECMA-376 Part 1: w:body (CT_Body, §17.2.2), w:p (CT_P, §17.3.1.22),
// w:sdt (CT_SdtBlock, §17.5.2.29), w:fldChar (CT_FldChar, §17.16.18), TOC (§17.16.5.68)
// and w:br (CT_Br, §17.3.3.1).
const paragraph = '<w:p><w:r><w:t>Body</w:t></w:r></w:p>';
const control = `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr>
  <w:sdtContent>${paragraph}<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>
  <w:r><w:instrText> TOC </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>
  <w:r><w:t>Row</w:t></w:r></w:p>${paragraph}<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
  </w:sdtContent></w:sdt>`;
const breaks =
  '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
  '<w:p><w:r><w:br w:type="page"/><w:t>Heading</w:t></w:r></w:p>';

export function fixture(controls: number, paragraphs: number) {
  const part = readOoxmlPart(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>${paragraph}${breaks}${control.repeat(controls)}${paragraph.repeat(paragraphs)}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!part.ok) throw new Error(part.reason);
  return part.part;
}

// This fixture has no mixed fragments or furniture. Check a fresh page with the
// actual placed fragments. Preserve the fragment identities that placement proved.
// Count outside the timed reads and restore the descriptors even if a check fails.
function measureOwnership(page: ReturnType<typeof layoutSemanticDocument>['pages'][number]) {
  const fragments = paragraphFragmentsOf(page);
  const expected = new Set(fragments.map((fragment) => fragment.paragraphId));
  const restore: (() => void)[] = [];
  let lineReads = 0;
  try {
    for (const fragment of fragments) {
      const field = Object.getOwnPropertyDescriptor(fragment, 'lines');
      if (!field || !('value' in field)) throw new Error('Cannot observe paragraph lines');
      Object.defineProperty(fragment, 'lines', {
        configurable: true,
        enumerable: field.enumerable,
        get() {
          lineReads++;
          return field.value;
        },
      });
      restore.push(() => Object.defineProperty(fragment, 'lines', field));
    }
    const ids = pageNamedParagraphs({ ...page });
    if (!isDeepStrictEqual(ids, expected))
      throw new Error('Wrong paragraph owners on the last page');
    return { fragments: fragments.length, lineReads };
  } finally {
    for (const undo of restore) undo();
  }
}

const steps = ['cold', 'edit', 'undo', 'redo'] as const;
type Clock = () => number;
function measure<T>(now: Clock | undefined, read: () => T) {
  const start = now?.();
  const answer = read();
  return { answer, timing: now && start !== undefined ? { ms: now() - start } : {} };
}

function trial(variant: 'current' | 'spike', large: boolean, now?: Clock) {
  const controls = large ? 16 : 6;
  const store = new TreeDocumentStore(fixture(controls, large ? 8192 : 256));
  // Both variants must match the generated structure, even when they share a bug.
  // The text edit leaves the first three paragraphs and every control ID in place.
  const body = store.part.root.children.find((child) => child.kind === 'body');
  if (!body || body.kind !== 'body') throw new Error('Missing fixture body');
  const [first, blank, heading] = body.children;
  const expectedIds = body.children.slice(3, 3 + controls).map((child) => child.id);
  const tail = body.children.at(-1)!;
  const options = { measurer: createFixedMeasurer(6, 14), session: createLayoutSession() };
  const counter = nodeIndexTestRecorder();
  let plans = 0;
  const plan: typeof fullCoverageIds = (part, order) => {
    plans++;
    return fullCoverageIds(part, order);
  };
  const readIds = variant === 'current' ? plan : createCoverageRead(plan);
  let retentionFallbacks = 0;
  const navigate =
    variant === 'current'
      ? pastLeadingBreaks
      : createBreakRead({ onOverflow: () => retentionFallbacks++ });
  return steps.map((step, index) => {
    if (step === 'edit') {
      const edit = store.transact((ctx) =>
        ctx.apply({ op: 'insertText', paragraphId: first!.id, offset: 0, text: 'X' })
      );
      if (!edit.ok || !edit.change) throw new Error('Edit failed');
    }
    if (step === 'undo' && !store.undo()) throw new Error('Undo failed');
    if (step === 'redo' && !store.redo()) throw new Error('Redo failed');
    const layout = layoutSemanticDocument(store.part, index + 1, options);
    const order = documentOrder(layout);
    const builds = counter.completeBuilds;
    const visits = counter.completeVisits;
    plans = 0;
    const ids = measure(now, () => readIds(store.part, order));
    const toc = {
      plans,
      indexBuilds: counter.completeBuilds - builds,
      indexVisits: counter.completeVisits - visits,
      removed: ids.answer.length,
      ...ids.timing,
    };
    if (!isDeepStrictEqual(ids.answer, expectedIds))
      throw new Error(`${variant} ${step}: incorrect removal IDs or order`);

    // Isolate both reads from earlier layout consumers. Count page accesses at the
    // flattening boundary. The flattened arrays themselves stay warm on both paths.
    let pageReads = 0;
    let maxReadsPerPage = 0;
    let fragments = 0;
    retentionFallbacks = 0;
    const pages = layout.pages.map((page) => {
      const count = paragraphFragmentsOf(page).length;
      let passes = 0;
      return {
        ...page,
        get fragments() {
          pageReads++;
          maxReadsPerPage = Math.max(maxReadsPerPage, ++passes);
          fragments += count;
          return page.fragments;
        },
      };
    });
    function jump(id: string, expectedId = id, offset = 0) {
      pageReads = fragments = 0;
      const at = { paragraphId: id, offset: 0 };
      const { answer, timing } = measure(now, () => navigate(pages, at));
      if (answer.paragraphId !== expectedId || answer.offset !== offset)
        throw new Error(`${variant} ${step}: wrong navigation destination`);
      return { pageReads, fragments, ...timing };
    }
    const front = jump(first!.id);
    const chain = jump(blank!.id, heading!.id, 1);
    const repeat = jump(blank!.id, heading!.id, 1);
    const last = jump(tail.id);
    return {
      variant,
      step,
      pages: pages.length,
      retentionFallbacks,
      maxReadsPerPage,
      totalPageReads: front.pageReads + chain.pageReads + repeat.pageReads + last.pageReads,
      toc,
      ownership: measureOwnership(layout.pages.at(-1)!),
      front,
      chain,
      repeat,
      tail: last,
    };
  });
}

// Independent roots prevent the current read from warming the spike or vice versa.
export function runPair(large: boolean, now?: Clock, spikeFirst = false) {
  const variants = spikeFirst ? (['spike', 'current'] as const) : (['current', 'spike'] as const);
  return variants.flatMap((variant) => trial(variant, large, now));
}
