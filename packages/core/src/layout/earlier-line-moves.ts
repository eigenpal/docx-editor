// How far the objects of later paragraphs move the earlier lines of a page.
//
// A floating object can cover lines before its own anchor: a table with a negative `w:tblpY`
// (CT_TblPPr, ECMA-376 Part 1 §17.4.57), or a picture above its paragraph. The lines move, and
// the anchor moves with them. The object keeps the place its anchor had before, so the anchor's
// position leaves these moves out. A checkpoint holds the moves of the open page: a pass that
// resumes in the middle of a page then places the later objects as a pass from its top does.

/** The push of one anchor on one page: where its pushed line landed, and where it stood. */
export interface AnchorPush {
  readonly landed: number;
  /** Per raised table of the anchor, source order first: where the line stood before it. */
  readonly before: readonly { readonly order: number; readonly y: number }[];
}

/** The height that each earlier paragraph gains, by its id, for each anchor. */
type Shares = Map<string, Map<string, number>>;

interface PageMoves {
  /** By column and anchor (`earlier-line-push.ts`). */
  readonly pushes: Map<string, AnchorPush>;
  /** The lines that the pictures of a paragraph add to the paragraph before it. */
  readonly following: Map<string, number>;
  /** The lines that the lifted pictures of an anchor add. */
  readonly lifted: Shares;
  /** The lines that the rising table bands of an anchor add. */
  readonly tables: Shares;
}

/** The moves of the open page at a checkpoint. Nothing changes them. */
export type OpenPageLineMoves = Readonly<PageMoves>;

const copyShares = (shares: Shares): Shares => {
  const copy: Shares = new Map();
  for (const [anchorId, own] of shares) if (own.size > 0) copy.set(anchorId, new Map(own));
  return copy;
};

const copyMoves = (moves: PageMoves): PageMoves => ({
  pushes: new Map(moves.pushes),
  following: new Map([...moves.following].filter(([, height]) => height !== 0)),
  lifted: copyShares(moves.lifted),
  tables: copyShares(moves.tables),
});

/** The moves of one layout pass, by page. */
export class EarlierLineMoves {
  private readonly pages = new Map<number, PageMoves>();

  on(pageIndex: number): PageMoves | undefined {
    return this.pages.get(pageIndex);
  }

  /** The moves of a page, to add to them. */
  edit(pageIndex: number): PageMoves {
    let moves = this.pages.get(pageIndex);
    if (!moves) {
      moves = { pushes: new Map(), following: new Map(), lifted: new Map(), tables: new Map() };
      this.pages.set(pageIndex, moves);
    }
    return moves;
  }

  checkpoint(pageIndex: number): OpenPageLineMoves | undefined {
    const moves = this.pages.get(pageIndex);
    if (!moves) return undefined;
    const copy = copyMoves(moves);
    const { pushes, following, lifted, tables } = copy;
    return pushes.size + following.size + lifted.size + tables.size > 0 ? copy : undefined;
  }

  restore(pageIndex: number, moves: OpenPageLineMoves | undefined): void {
    this.pages.clear();
    if (moves) this.pages.set(pageIndex, copyMoves(moves));
  }
}

/** The whole height that the shares of `anchorId` add. */
export function sharedHeight(shares: Shares | undefined, anchorId: string): number {
  let height = 0;
  for (const share of shares?.get(anchorId)?.values() ?? []) height += share;
  return height;
}

function sameMaps<T>(
  left: ReadonlyMap<string, T>,
  right: ReadonlyMap<string, T>,
  same: (a: T, b: T) => boolean
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    const other = right.get(key);
    if (other === undefined || !same(value, other)) return false;
  }
  return true;
}

const sameHeights = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean =>
  sameMaps(a, b, (x, y) => x === y);

const samePush = (a: AnchorPush, b: AnchorPush): boolean =>
  a.landed === b.landed &&
  a.before.length === b.before.length &&
  a.before.every((at, index) => at.order === b.before[index]!.order && at.y === b.before[index]!.y);

export function sameLineMoves(
  a: OpenPageLineMoves | undefined,
  b: OpenPageLineMoves | undefined
): boolean {
  if (!a || !b) return a === b;
  return (
    sameMaps(a.pushes, b.pushes, samePush) &&
    sameHeights(a.following, b.following) &&
    sameMaps(a.lifted, b.lifted, sameHeights) &&
    sameMaps(a.tables, b.tables, sameHeights)
  );
}
