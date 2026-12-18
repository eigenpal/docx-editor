import { withDrawingContext } from './layout-cache.ts';
import type { BlockLayoutOptions } from './semantic-layout-options.ts';
import { drainLayoutSteps } from './layout-steps.ts';
import { drawingInputsUnchangedByTextEdit } from './drawing-text-only-change.ts';
import type { SectionPrepass } from './section-prepass-types.ts';

/** Reconcile section preparation while keeping dependency validation with its owner. */
export function prepareSectionBlocks<Node extends object, Prepared>(
  bodies: readonly Node[],
  previous: { readonly bodies: readonly Node[]; readonly prepared: readonly Prepared[] } | null,
  prepare: (body: Node) => Prepared,
  /** When given, an unchanged block keeps its entry only if this also holds for it. */
  stillValid?: (body: Node) => boolean
): Prepared[] {
  return drainLayoutSteps(prepareSectionBlockSteps(bodies, previous, prepare, stillValid));
}

export function* prepareSectionBlockSteps<Node extends object, Prepared>(
  bodies: readonly Node[],
  previous: { readonly bodies: readonly Node[]; readonly prepared: readonly Prepared[] } | null,
  prepare: (body: Node) => Prepared,
  /** When given, an unchanged block keeps its entry only if this also holds for it. */
  stillValid?: (body: Node) => boolean
): Generator<void, Prepared[]> {
  // Match shifted tails after insert/delete without allocating a document-sized map.
  // Equal-length edits can reuse aligned entries directly. Reorders conservatively
  // prepare moved blocks again; node IDs alone cannot prove an entry is reusable.
  let suffix = 0;
  if (previous && bodies.length !== previous.bodies.length) {
    while (
      suffix < Math.min(bodies.length, previous.bodies.length) &&
      bodies[bodies.length - 1 - suffix] === previous.bodies[previous.bodies.length - 1 - suffix]
    )
      suffix += 1;
  }
  const prepared: Prepared[] = [];
  for (let index = 0; index < bodies.length; index++) {
    if (index && index % 128 === 0) yield;
    const body = bodies[index]!;
    if (previous && (!stillValid || stillValid(body))) {
      if (body === previous.bodies[index]) {
        prepared.push(previous.prepared[index]!);
        continue;
      }
      if (index >= bodies.length - suffix) {
        prepared.push(previous.prepared[index + previous.bodies.length - bodies.length]!);
        continue;
      }
    }
    prepared.push(prepare(body));
  }
  return prepared;
}

/** A text edit changes a paragraph root without changing its place in drawing order. */
export function sameSectionParagraphOrder<
  Node extends { readonly kind: string; readonly id: string },
>(
  before: readonly Node[],
  after: readonly Node[],
  unchangedTableOrder?: (before: Node, after: Node) => boolean
): boolean {
  return (
    before.length === after.length &&
    before.every((node, index) => {
      const next = after[index]!;
      // A table needs an immutable subtree proof; its ID alone cannot prove order.
      return (
        node === next ||
        (node.kind === 'paragraph' && next.kind === 'paragraph' && node.id === next.id) ||
        (node.kind === 'table' &&
          next.kind === 'table' &&
          unchangedTableOrder?.(node, next) === true)
      );
    })
  );
}

/** A list edit can keep the lazy wrap ranks when paragraph order stays the same. */
export function paragraphOrderMemo(
  previous: SectionPrepass | null | undefined,
  bodies: SectionPrepass['bodies']
): SectionPrepass['paragraphDocumentOrder'] {
  return previous &&
    sameSectionParagraphOrder(previous.bodies, bodies, drawingInputsUnchangedByTextEdit)
    ? previous.paragraphDocumentOrder
    : {};
}

/** Column layout and wrap probes decide whether an authored paragraph frame participates. */
export function framePolicy(columns: number, disabled?: ReadonlySet<string>): string {
  const mode = columns === 1 ? 'body' : 'columns';
  return disabled?.size ? mode + JSON.stringify([...disabled].sort()) : mode;
}

export function prepassEpochs(
  options: BlockLayoutOptions,
  columns: number,
  hasInlineDrawingContext: boolean
) {
  // Reuse the prepass when all blocks and resource epochs match. Per-paragraph drawing
  // tokens without an epoch force a fresh pass. Inline drawings also depend on context.
  const drawingEpoch =
    (options.drawingTokenForParagraph !== undefined || options.drawingLayoutToken !== undefined) &&
    options.drawingLayoutEpoch === undefined
      ? null
      : withDrawingContext(options.drawingLayoutEpoch ?? '', hasInlineDrawingContext);
  const projectionEpoch =
    options.projectionTokenForParagraph !== undefined && options.projectionEpoch === undefined
      ? null
      : (options.projectionEpoch ?? '');
  // A bare section mark's shading depends on the next section's break (`marksPageBreak`).
  const policy =
    framePolicy(columns, options.disabledParagraphFrameIds) +
    `|${options.paragraphLineUnitPt ?? '-'}|${options.sectionMarkCollapses === true ? 'c' : 'p'}`;

  return { framePolicy: policy, drawingEpoch, projectionEpoch };
}
