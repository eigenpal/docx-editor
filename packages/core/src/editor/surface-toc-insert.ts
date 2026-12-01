// Insert › Table of Contents: where the table of contents goes, and its first entries.
//
// The table of contents goes where the caret is, by the rules `insertBlockAnchor` gives a
// table: before the paragraph at its start, after it at its end, and between its halves
// inside its text.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import { parseTocInstruction, planTocEntries, type TreeDocOp } from '@docx-editor.dev/core/store';
import { insertBlockAnchor } from './insert-block-anchor.ts';

type InsertTocOp = Extract<TreeDocOp, { op: 'insertToc' }>;

/** The field the command inserts: heading levels 1 to 3, as links (17.16.5.68). */
export const INSERT_TOC_INSTRUCTION = 'TOC \\o "1-3" \\h';

export interface TocInsertDeps {
  readonly session: Parameters<typeof insertBlockAnchor>[0] &
    Pick<TreeDocxSessionView, 'part' | 'documentOutline'>;
  readonly head: SemanticPosition;
  /** The first paragraph of the caret's line (`hiddenMarks.lineFirst`). */
  readonly lineFirst: (position: SemanticPosition) => string;
  /** Whether edits are proposed as tracked changes now. */
  readonly suggesting: boolean;
  /** The page number of each paragraph, as the page shows it. */
  readonly pageNumbers: (paragraphIds: readonly string[]) => ReadonlyMap<string, string>;
  /** Paragraphs of the tables of contents already in the document. */
  readonly tocParagraphIds: ReadonlySet<string>;
  readonly actorId: string | undefined;
  readonly alias: string;
}

/**
 * The op that inserts a table of contents at the caret, or null when no place is valid.
 *
 * The table of contents is a block content control (`w:sdt`, `CT_SdtBlock`, ECMA-376 Part 1,
 * 17.5.2.29) for a built-in document part (`w:docPartObj`, 17.5.2.13). Such parts go in
 * their own paragraphs (`w:behavior` `p`, `CT_DocPartBehavior`, `ST_DocPartBehavior`,
 * 17.12.1). Inside the text, the caret's paragraph splits, and the table of contents goes
 * between the halves.
 *
 * In suggesting mode the table of contents is not a tracked insertion, so it does not split
 * the paragraph either. Where the rules call for a split, inside the text or at the end of
 * the last paragraph of a section, it goes before the caret's paragraph. Planning runs
 * before the transaction, so the collaboration actor is passed explicitly: the `_Toc` names
 * that two participants mint at the same time then land in separate stripes.
 */
export function insertTocOp(deps: TocInsertDeps): InsertTocOp | null {
  const instruction = parseTocInstruction(INSERT_TOC_INSTRUCTION);
  const anchor = insertBlockAnchor(deps.session, deps.head, deps.lineFirst);
  if (!instruction || anchor === null) return null;
  const placed =
    deps.suggesting && anchor.splitAt !== undefined
      ? { beforeParagraphId: anchor.beforeParagraphId }
      : anchor;
  const outline = deps.session.documentOutline();
  const plan = planTocEntries(
    deps.session.part(),
    outline,
    instruction,
    deps.pageNumbers(outline.map((entry) => entry.blockId)),
    deps.tocParagraphIds,
    deps.actorId
  );
  return {
    op: 'insertToc',
    ...placed,
    instruction: INSERT_TOC_INSTRUCTION,
    alias: deps.alias,
    entries: plan.entries,
    bookmarksToCreate: plan.bookmarksToCreate,
  };
}

/**
 * Whether the op splits a paragraph that is itself a source of the table of contents, such
 * as a heading. Its entry then names the whole heading, but the split leaves two headings,
 * so the entries are planned again once the split has run.
 */
export function splitsTocSource(op: InsertTocOp): boolean {
  return (
    op.splitAt !== undefined &&
    op.entries.some((entry) => entry.headingParagraphId === op.beforeParagraphId)
  );
}
