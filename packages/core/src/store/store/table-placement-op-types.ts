// Ops that place a whole table among its story's blocks.

import type { RevisionAttributionInput } from './tree-op-revision-attribution.ts';

export interface InsertTableOp {
  /**
   * Insert a fresh empty table immediately before a block-level paragraph.
   *
   * Before, never after, so the anchor paragraph stays as the block that follows the
   * table: a `w:tbl` is not a valid final child of a story container, and two tables
   * that end up adjacent merge into one when the file is reopened. When the anchor's
   * previous sibling is already a table, a separating empty paragraph is authored with
   * it for the same reason.
   */
  readonly op: 'insertTable';
  readonly beforeParagraphId: string;
  readonly rows: number;
  readonly cols: number;
  /** Width of every grid column, in twips. The caller divides the content width. */
  readonly columnWidthTwips: number;
  /** Document defaults resolved at the insertion point. Existing tables do not inherit them. */
  readonly defaults?: {
    /** A table style ID from the document's styles part. */
    readonly styleId?: string;
    /** One automatic caption. Only its text and cached numbers travel with the operation. */
    readonly caption?: {
      readonly name: string;
      readonly above: boolean;
      readonly noLabel: boolean;
      readonly useCaptionStyle: boolean;
      readonly format: 'Arabic' | 'ROMAN' | 'roman' | 'ALPHABETIC' | 'alphabetic' | 'ArabicDash';
      /** An unresolved field keeps an empty result until you update fields. */
      readonly result: string | null;
      readonly chapter?: {
        /** A built-in heading level from 1 through 9. */
        readonly heading: number;
        /** Use a known alias, or plain text, when another style has the level as its name. */
        readonly reference?: 'name' | 'id' | 'text';
        readonly separator: string;
        readonly number: string;
      };
    };
  };
  /** Propose the complete table through native row and cell insertion revisions. */
  readonly revision?: RevisionAttributionInput;
  /**
   * Split the anchor paragraph at this UTF-16 offset first, and insert the table between
   * the two halves, in the same op.
   *
   * The anchor keeps the text before the offset. A new paragraph (`w:p`, `CT_P`, ECMA-376
   * Part 1, 17.3.1.22) takes the rest and follows the table, so the table never ends its
   * story. An offset at the end of the anchor mints an empty paragraph after the table.
   * With `revision`, the new paragraph mark is a tracked insertion (17.13.5.20).
   */
  readonly splitAt?: number;
}

export interface MoveTableOp {
  /**
   * Move a table to just before another block of the same story container (the body, a header
   * or footer, a note, or a table cell), keeping every node id. The block can be a paragraph,
   * a table, a block-level content control (`w:sdt`, ECMA-376 Part 1 §17.5.2.29), or block-level
   * custom XML (`w:customXml`, §17.5.1.6), and it can be inside such a wrapper: the table then
   * enters it. A lock (`w:lock`, §17.5.2.23) or binding around the landing place refuses the
   * move with `locked` or `bound`; a wrapper the table leaves empty keeps an empty paragraph.
   *
   * Ids are kept so a peer's concurrent edit inside the table survives the move; a
   * delete and re-insert would mint a new table and drop it. An empty paragraph is minted
   * on either side that would otherwise touch another table, for the reason in
   * {@link InsertTableOp}. No tracked form exists, so suggesting mode refuses it.
   */
  readonly op: 'moveTable';
  readonly tableId: string;
  readonly beforeBlockId: string;
}

export interface MoveTableRowsOp {
  /**
   * Move a contiguous run of rows (`w:tr`, ECMA-376 Part 1, 17.4.78) to just before another
   * row of the same table, or to its end when `beforeRowId` is `null`, keeping every node id.
   *
   * Each row keeps its own `w:trPr`, so a header row (`w:tblHeader`, 17.4.49) moved below a
   * body row stops repeating, as 17.4.49 asks. A move that would cut a vertical merge
   * (`w:vMerge`, 17.4.84) is refused with `table-has-merge`.
   *
   * With `revision`, the rows move and become a tracked row insertion (`w:ins`, 17.13.5.17),
   * and a copy stays at the source as a tracked row deletion (`w:del`, 17.13.5.12): accepting
   * removes the copy, rejecting removes the moved rows. Rows that already are the author's
   * own pending insertion just move. Rows with other revisions, or with content a copy would
   * duplicate (bookmarks, comments, notes, fields, drawings, content controls, nested
   * tables), are refused with `unsupported-revision`.
   */
  readonly op: 'moveTableRows';
  readonly tableId: string;
  /** The rows to move, contiguous and in table order. */
  readonly rowIds: readonly string[];
  readonly beforeRowId: string | null;
  readonly revision?: RevisionAttributionInput;
}

export interface MoveTableRowsOutOp {
  /**
   * Move the first rows of a table up, or its last rows down, out of the table and past the
   * next block on that side, keeping every node id.
   *
   * The rows (`w:tr`, ECMA-376 Part 1, 17.4.78) pass one block: a paragraph (`w:p`,
   * 17.3.1.22) or a block content control (`w:sdt`, 17.5.2.29). On the far side of it they
   * form a new table (`w:tbl`, 17.4.37) with a copy of the source table's `w:tblPr` and
   * `w:tblGrid`. When the block beyond that is a table with as many grid columns, the rows
   * join it at its near edge, as two tables that touch become one table. Rows that move down
   * past the last block of their story get an empty paragraph after them, because a table
   * never ends a story. When the rows are the whole table, the table itself moves.
   *
   * Refused with `no-block-beside-table` when nothing passable is on that side, and with
   * `table-has-merge` when the rows end inside a vertical merge (`w:vMerge`, 17.4.84).
   *
   * With `revision`, the moved rows become a tracked row insertion (17.13.5.17) and a copy
   * stays in the source table as a tracked row deletion (17.13.5.12), as in
   * {@link MoveTableRowsOp}. A paragraph the move adds is a tracked paragraph insertion (17.13.5.20).
   */
  readonly op: 'moveTableRowsOut';
  /** The table the rows leave. */
  readonly tableId: string;
  /** The first rows of the table for `up`, its last rows for `down`, in table order. */
  readonly rowIds: readonly string[];
  /** `up` passes the block before the table; `down` passes the block after it. */
  readonly direction: 'up' | 'down';
  /** Propose the move as a tracked row insertion and a deleted copy. */
  readonly revision?: RevisionAttributionInput;
}

export interface MoveTableColumnsOp {
  /**
   * Move a contiguous run of grid columns (`w:gridCol`, 17.4.16) and the cells (`w:tc`,
   * 17.4.65) over them to just before another grid column, or to the far edge when
   * `beforeGridColumnId` is `null`, keeping every node id. Grid columns are in document
   * order, which is visual right to left in a `w:bidiVisual` table.
   *
   * Refused with `table-has-merge` when a cell spans (`w:gridSpan`, 17.4.17) across a
   * boundary the move uses, and with `row-hides-cell` when a row does not cover the grid
   * with its own cells (`w:gridBefore`, `w:gridAfter`, or a wrapped cell). No tracked form.
   */
  readonly op: 'moveTableColumns';
  readonly tableId: string;
  readonly gridColumnIds: readonly string[];
  readonly beforeGridColumnId: string | null;
}

export interface InsertParagraphBesideTableOp {
  /**
   * Insert a paragraph holding `text` just before or just after a block-level table.
   *
   * For a table that opens or closes its story, where no paragraph of the same parent sits
   * on that side to split.
   */
  readonly op: 'insertParagraphBesideTable';
  readonly tableId: string;
  readonly where: 'before' | 'after';
  readonly text: string;
  /** Propose the paragraph and its text as a tracked insertion. */
  readonly revision?: RevisionAttributionInput;
}
