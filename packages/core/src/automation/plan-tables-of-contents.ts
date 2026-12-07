// Planning the table of contents operations: `Document.tablesOfContents`, and the
// `TableOfContents` reads, `range`, `delete()`, and `updatePageNumbers()`.
//
// A table of contents is a TOC field (ECMA-376 Part 1, §17.16.5.68) in the main body: a
// complex field (`w:fldChar`, `CT_FldChar`, §17.16.18) or a simple field (`w:fldSimple`,
// `CT_SimpleField`, §17.16.19), often in a block-level content control (`w:sdt`, `CT_SdtBlock`,
// §17.5.2.29). The field instruction is data: its switches are read, never executed. A TOC
// field with `\a` or `\c` lists captions. That is a table of figures, so it is not listed here.
//
// Page numbers come from the pagination the host prepared for this batch. A page-number
// update rewrites the number of each row whose heading the engine can find, and keeps the
// rows. This lane does not build rows.

import { collectDocumentOutline } from '../store/package/document-outline.ts';
import { stylesPartOf } from '../store/package/ooxml-indexes.ts';
import { detectBodyTocs, findDetectedToc, type DetectedToc } from '../store/package/toc-detect.ts';
import { resolveTocRowHeadings } from '../store/package/toc-rows.ts';
import { resolveTocSources } from '../store/package/toc-sources.ts';
import { tocRestriction } from '../store/store/tree-op-toc.ts';
import type { AutomationHandleTable } from './handles.ts';
import type { AutomationOperation } from './operations.ts';
import type { PlannedOperation } from './plan-types.ts';
import type { AutomationValue } from './protocol.ts';
import type { AutomationPackageReads, AutomationStoryReads } from './reads.ts';
import { spanValue } from './spans.ts';
import { BODY_STORY } from './stories.ts';
import { listsCaptions, omitsSomePageNumbers, tableOfContentsRead } from './tables-of-contents.ts';
import { TARGET_REMOVED } from './target-removed.ts';

type TableOfContentsOperation = Extract<
  AutomationOperation,
  {
    op:
      | 'getTablesOfContents'
      | 'getTableOfContents'
      | 'getTableOfContentsRange'
      | 'deleteTableOfContents'
      | 'updateTableOfContentsPageNumbers';
  }
>;

/** Whether an operation is one this planner owns. */
export function isTableOfContentsOperation(
  operation: AutomationOperation
): operation is TableOfContentsOperation {
  return (
    operation.op === 'getTablesOfContents' ||
    operation.op === 'getTableOfContents' ||
    operation.op === 'getTableOfContentsRange' ||
    operation.op === 'deleteTableOfContents' ||
    operation.op === 'updateTableOfContentsPageNumbers'
  );
}

/** What this planner needs from the batch planner. */
export interface TableOfContentsPlanHost {
  /** Pin the batch's write story and claim the paragraphs, or say why not. */
  readonly admit: (
    story: AutomationStoryReads,
    paragraphIds: readonly string[]
  ) => PlannedOperation | null;
  /** See `AutomationDocumentPort.paragraphPageNumbers`. */
  readonly paragraphPageNumbers?: (
    paragraphIds: readonly string[]
  ) => ReadonlyMap<string, string> | null;
}

const APPLIED: AutomationValue = Object.freeze({ kind: 'applied' as const });

const refuse = (
  code: 'unsupported-content' | 'invalid-handle' | 'unsupported-capability',
  message: string,
  detail?: string
): PlannedOperation => ({
  ok: false,
  error: detail === undefined ? { code, message } : { code, message, detail },
});

const query = (value: AutomationValue): PlannedOperation => ({ ok: true, kind: 'query', value });

/** The tables of contents of the main body, in document order. */
function tablesOfContentsOf(story: AutomationStoryReads): readonly DetectedToc[] {
  return detectBodyTocs(story.part).filter((toc) => !listsCaptions(toc));
}

/** The table of contents a handle names, with the body it is in, or why there is none. */
function resolveToc(
  handle: unknown,
  handles: AutomationHandleTable,
  reads: AutomationPackageReads
): { readonly story: AutomationStoryReads; readonly toc: DetectedToc } | PlannedOperation {
  const target = handles.resolve(handle, 'tableOfContents');
  if (!target || target.kind !== 'tableOfContents')
    return refuse('invalid-handle', 'that handle does not name a table of contents', 'toc');
  const story = reads.story(BODY_STORY);
  const toc = story ? findDetectedToc(tablesOfContentsOf(story), target.tocId) : null;
  // Removed by an edit, a peer, or an undo: reading the collection again finds the rest.
  if (!story || !toc)
    return refuse(
      'invalid-handle',
      'this document no longer holds that table of contents',
      TARGET_REMOVED
    );
  return { story, toc };
}

/** Every paragraph one table of contents owns, in document order. */
function tocParagraphIds(toc: DetectedToc): readonly string[] {
  return [...new Set([toc.beginParagraphId, ...toc.resultParagraphIds, toc.endParagraphId])];
}

function restrictionRefusal(
  story: AutomationStoryReads,
  toc: DetectedToc
): PlannedOperation | null {
  const restriction = tocRestriction(story.part, toc);
  if (restriction === 'locked' || restriction === 'bound')
    return refuse('unsupported-content', 'the table of contents is protected', restriction);
  return null;
}

/** Plan a table of contents operation. */
export function planTablesOfContents(
  operation: TableOfContentsOperation,
  handles: AutomationHandleTable,
  reads: AutomationPackageReads,
  host: TableOfContentsPlanHost
): PlannedOperation {
  if (operation.op === 'getTablesOfContents') {
    if (!handles.resolve(operation.document, 'document'))
      return refuse('invalid-handle', 'that handle does not name a document', 'document');
    const story = reads.story(BODY_STORY);
    if (!story) return query({ kind: 'handles', handles: [] });
    return query({
      kind: 'handles',
      handles: tablesOfContentsOf(story).map((toc) => handles.tableOfContents(toc.id)),
    });
  }

  const found = resolveToc(operation.tableOfContents, handles, reads);
  if ('ok' in found) return found;
  const { story, toc } = found;

  if (operation.op === 'getTableOfContents')
    return query({ kind: 'tableOfContents', tableOfContents: tableOfContentsRead(toc) });

  if (operation.op === 'getTableOfContentsRange') {
    // Whole paragraphs, from the paragraph of the field begin to the paragraph of the field end.
    const point = (paragraphId: string, offset: number) => ({
      story: story.story,
      paragraphId,
      index: story.indexOf(paragraphId),
      offset,
    });
    const end = story.rawText(toc.endParagraphId);
    if (end === null || story.indexOf(toc.beginParagraphId) < 0)
      return refuse('invalid-handle', 'that table of contents is not in the body', TARGET_REMOVED);
    return query({
      kind: 'span',
      span: spanValue(
        { start: point(toc.beginParagraphId, 0), end: point(toc.endParagraphId, end.length) },
        handles
      ),
    });
  }

  const protectedToc = restrictionRefusal(story, toc);
  if (protectedToc) return protectedToc;

  if (operation.op === 'deleteTableOfContents') {
    const refusal = host.admit(story, tocParagraphIds(toc));
    if (refusal) return refusal;
    return {
      ok: true,
      kind: 'command',
      story: story.story,
      ops: [{ op: 'removeToc', tocId: toc.id }],
      answer: () => APPLIED,
    };
  }

  // updateTableOfContentsPageNumbers
  // `\n "n-m"` omits page numbers at some levels only; the engine does not split rows by level.
  if (omitsSomePageNumbers(toc))
    return refuse(
      'unsupported-capability',
      'the engine cannot update a table of contents that omits page numbers at some levels',
      'unsupported'
    );
  if (toc.instruction.omitPageNumbers) return query(APPLIED);
  const pkg = reads.package;
  const outline = collectDocumentOutline(
    story.part,
    pkg ? (stylesPartOf(pkg)?.root ?? null) : null
  );
  const region = new Set(tocParagraphIds(toc));
  const sources = resolveTocSources(story.part, outline, toc.instruction);
  if (!sources)
    return refuse(
      'unsupported-capability',
      'the engine cannot read the entries of this table of contents',
      'unsupported'
    );
  const headings = resolveTocRowHeadings(story.part, toc, outline, region);
  const numbers = host.paragraphPageNumbers?.(headings.filter((id): id is string => id !== null));
  if (!numbers)
    return refuse(
      'unsupported-capability',
      'updating page numbers requires pagination from the host',
      'unsupported'
    );
  const updates = toc.resultParagraphIds.flatMap((paragraphId, index) => {
    const headingId = headings[index];
    const pageNumberText = headingId ? numbers.get(headingId) : undefined;
    return pageNumberText === undefined ? [] : [{ paragraphId, pageNumberText }];
  });
  // No row names a heading the engine can find: the numbers are already all it can write.
  if (updates.length === 0) return query(APPLIED);
  const refusal = host.admit(story, tocParagraphIds(toc));
  if (refusal) return refusal;
  return {
    ok: true,
    kind: 'command',
    story: story.story,
    ops: [{ op: 'rewriteTocPageNumbers', tocId: toc.id, updates }],
    answer: () => APPLIED,
  };
}
