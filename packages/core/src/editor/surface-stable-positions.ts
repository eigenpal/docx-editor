// Whether text positions on the screen still hold after the commits since the last full layout.
//
// The deferred pass (`surface-deferred-layout.ts`) lays out the pages the reader sees, then
// shows the previous layout's pages after them until the pass finishes. The pages that hold the
// selection's ends count as seen, because the browser selection maps through the painted
// `data-paragraph-id`/`data-start` attributes: a page painted from the previous layout with
// moved offsets would map a selection read back from the DOM to the wrong model position.
//
// After Select All the selection ends on the last page, so a whole-document format change laid
// out every page inside the commit. A format change moves no offset, though: run properties
// (`w:rPr`, CT_RPr, §17.3.2.28), paragraph properties (`w:pPr`, CT_PPr, §17.3.1.26), and the
// paragraph mark's run properties (§17.3.1.29) change how text looks, not where it is. When
// every commit since the last full layout was of that kind, a previous page still maps each
// offset to the same text, and the selection's ends need not hold the pass in the foreground.
//
// Undo and redo restore an earlier package as the same part objects. So positions are tracked
// per package content, not per revision: packages that format-only commits connect form one
// class, and an undo or redo back into the class of the last full layout keeps positions too.

import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';

/** Ops that never change a paragraph id or a text offset. */
const POSITION_STABLE_OPS: ReadonlySet<TreeDocOp['op']> = new Set([
  'setRunProperties',
  'setParagraphProperties',
  'setParagraphMarkProperties',
  'setListNumbering',
  'setListLevel',
]);

/** The packages remembered for undo and redo. Older ones fall out; they then read as unstable. */
const REMEMBERED_PACKAGES = 16;

export interface StablePositions {
  /** Record one committed transaction, from the package before it to the package after it. */
  noteCommit(ops: readonly TreeDocOp[], before: OoxmlPackage, after: OoxmlPackage): void;
  /**
   * Record a published layout; `complete` when it holds every page of its revision. Only a
   * layout of the current revision describes the current package. A partial layout of a
   * package with other positions keeps its pages on the screen, so positions read as moved
   * until the next full layout.
   */
  noteLayout(layout: { readonly revision: number }, complete: boolean): void;
  /**
   * True when the current package has the text positions of the package of the last full
   * layout: the same package, or one that format-only commits noted here connect to it, also
   * through undo and redo, and no partial layout since then showed other positions. Any other
   * change (a peer, a structural edit, an undo of one) gives false until the next full layout.
   */
  stableAt(): boolean;
}

/** The document the tracker reads: its package and revision now. */
export interface StablePositionSource {
  currentPackage(): OoxmlPackage;
  packageRevision(): number;
}

/**
 * Whether two packages hold the same part objects. Parts are immutable, so equal parts mean
 * equal content. A composed package is a new object on each read, so identity alone is not
 * enough. The main document part is compared first: an edit almost always replaces it.
 */
export function sameParts(a: OoxmlPackage, b: OoxmlPackage): boolean {
  if (a === b) return true;
  if (a.parts.size !== b.parts.size) return false;
  if (a.parts.get(a.mainDocumentPart) !== b.parts.get(b.mainDocumentPart)) return false;
  for (const [name, part] of a.parts) if (b.parts.get(name) !== part) return false;
  return true;
}

/**
 * The rules, in one place:
 *
 * - A format-only commit puts the package after it in the class of the package before it.
 *   Any other commit gives the package after it no class.
 * - A full layout sets the reference: its package and that package's class.
 * - A partial layout of a package outside the reference class marks the screen mixed until
 *   the next full layout, because its pages stay after the screen.
 * - Positions are stable when the screen is not mixed and the current package is the
 *   reference package or in its class.
 */
export function createStablePositions(source: StablePositionSource): StablePositions {
  /** Packages with their position class, newest last. */
  const classes: { readonly pkg: OoxmlPackage; readonly id: number }[] = [];
  let nextClass = 0;
  /** The package of the last full layout. */
  let complete: OoxmlPackage | null = null;
  /** The class of `complete`, kept here so that the window of packages never drops it. */
  let completeClass: number | undefined;
  /**
   * True when a layout published after the last full one came from a package outside its
   * class. Its pages can still show after the screen, with offsets of that package.
   */
  let mixed = false;

  const classOf = (pkg: OoxmlPackage): number | undefined => {
    for (let at = classes.length - 1; at >= 0; at -= 1) {
      if (sameParts(classes[at]!.pkg, pkg)) return classes[at]!.id;
    }
    return undefined;
  };
  /** Whether `pkg` has the text positions of the package of the last full layout. */
  const samePositions = (pkg: OoxmlPackage): boolean => {
    if (!complete) return false;
    if (sameParts(complete, pkg)) return true;
    const id = classOf(pkg);
    return id !== undefined && id === completeClass;
  };
  const remember = (pkg: OoxmlPackage, id: number): void => {
    classes.push({ pkg, id });
    if (classes.length > REMEMBERED_PACKAGES) classes.shift();
  };

  return {
    noteCommit(ops, before, after) {
      if (sameParts(before, after)) return;
      // Only a format-only commit joins a class. Any other leaves `after` without one.
      if (ops.length === 0 || !ops.every((op) => POSITION_STABLE_OPS.has(op.op))) return;
      let id = classOf(before);
      if (id === undefined) {
        id = nextClass++;
        remember(before, id);
        if (complete && sameParts(before, complete)) completeClass = id;
      }
      remember(after, id);
    },
    noteLayout({ revision }, full) {
      if (revision !== source.packageRevision()) return;
      const pkg = source.currentPackage();
      if (full) {
        complete = pkg;
        completeClass = classOf(pkg);
        mixed = false;
      } else if (!mixed) mixed = !samePositions(pkg);
    },
    stableAt() {
      return !mixed && samePositions(source.currentPackage());
    },
  };
}
