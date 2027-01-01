// The spacing atoms of base-size equation arguments, without geometry.

import type { EquationExpression } from '@docx-editor.dev/core/store';
import type { ResolvedRunStyle } from './run-style.ts';
import {
  equationTextAtoms,
  type EquationAtomClass,
  type EquationSpacingAtom,
  type EquationTextAtom,
} from './equation-spacing.ts';

type TextExpression = Extract<EquationExpression, { readonly kind: 'text' }>;

/** The pieces of laid-out leaves, with the space before each piece. */
export interface ArgumentPieces<Geometry> {
  readonly geometries: readonly Geometry[];
  /** The space, in points, before each geometry. */
  readonly spaces: readonly number[];
  /** The number of geometries each leaf gives. */
  readonly counts: readonly number[];
}

// An explicit w:sz or w:szCs (CT_HpsMeasure, §17.3.2.38 and §17.3.2.39) on
// m:r (CT_R, §22.1.2.87) or m:ctrlPr (CT_CtrlPr, §22.1.2.23) uses source points.
// The surrounding style already includes the reading scale (§17.15.1.66).
export function equationSizePt(
  size: number | undefined,
  style: ResolvedRunStyle,
  fallback = style.fontSizePt
): number {
  return size === undefined ? fallback : size * (style.readingScale ?? 1);
}

/** The font size, in points, of a text expression. */
export function textSizePt(expression: TextExpression, style: ResolvedRunStyle): number {
  return equationSizePt(expression.format?.fontSizePt ?? expression.fontSizePt, style);
}

/** Add the leaves of nested rows to `leaves`, in order. */
export function collectLeaves(
  items: readonly EquationExpression[],
  leaves: EquationExpression[]
): void {
  for (const item of items) {
    if (item.kind === 'row') collectLeaves(item.items, leaves);
    else leaves.push(item);
  }
}

/** The leaves of `items` and their nested rows, in order. */
export function leavesOf(items: readonly EquationExpression[]): EquationExpression[] {
  const leaves: EquationExpression[] = [];
  collectLeaves(items, leaves);
  return leaves;
}

function structureClass(expression: EquationExpression): EquationAtomClass {
  // A function name and a lower limit such as "lim" space like large operators.
  if (expression.kind === 'nary' || expression.kind === 'function') return 'op';
  if (expression.kind === 'limit' && expression.position === 'lower') return 'op';
  return expression.kind === 'fraction' && expression.type !== 'lin' ? 'inner' : 'ord';
}

/**
 * The spacing atoms of base-size leaves. `parts` holds the text atoms of each leaf, or null
 * for a leaf that is one atom.
 */
export function argumentAtoms(
  leaves: readonly EquationExpression[],
  structureSizePt: number,
  sizeOf: (leaf: TextExpression) => number
): { atoms: EquationSpacingAtom[]; parts: (readonly EquationTextAtom[] | null)[] } {
  const atoms: EquationSpacingAtom[] = [];
  const parts: (readonly EquationTextAtom[] | null)[] = [];
  for (const leaf of leaves) {
    if (leaf.kind === 'text') {
      // Normal text is one ordinary atom. Its operators take no space.
      const textAtoms = leaf.format?.normalText ? null : equationTextAtoms(leaf.value);
      const sizePt = sizeOf(leaf);
      parts.push(textAtoms);
      if (!textAtoms) {
        atoms.push({ atomClass: 'ord', sizePt, text: leaf.value });
        continue;
      }
      for (const atom of textAtoms)
        atoms.push({ atomClass: atom.atomClass, sizePt, text: atom.text });
      continue;
    }
    parts.push(null);
    // A delimiter opens and closes like its characters do in text.
    if (leaf.kind === 'delimiter')
      atoms.push({ atomClass: 'open', endClass: 'close', sizePt: structureSizePt });
    else atoms.push({ atomClass: structureClass(leaf), sizePt: structureSizePt });
  }
  return { atoms, parts };
}

/**
 * Split the pieces of a whole row into its parts. `partLeaves` holds the leaves of each part,
 * in the order the pieces were laid out.
 */
export function splitPieces<Geometry>(
  pieces: ArgumentPieces<Geometry>,
  partLeaves: readonly (readonly unknown[])[]
): { geometries: readonly Geometry[]; spaces: readonly number[] }[] {
  let leaf = 0;
  let piece = 0;
  return partLeaves.map((leaves) => {
    const from = piece;
    for (let index = 0; index < leaves.length; index += 1) piece += pieces.counts[leaf++]!;
    return {
      geometries: pieces.geometries.slice(from, piece),
      spaces: pieces.spaces.slice(from, piece),
    };
  });
}
