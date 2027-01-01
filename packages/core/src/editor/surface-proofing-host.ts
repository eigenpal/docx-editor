// The host that a browser proofing module (`EditorModule.proofing`) drives. Every edit it
// makes goes through the surface's typing path, so undo, tracked changes, protection, and
// collaboration apply. Repaint and the painted-text read back stay in the engine.

import type { LayoutScope, SemanticSelection } from '../layout/index.ts';
import type {
  ProofingBinding,
  ProofingModuleContribution,
  ProofingSelection,
} from '../contracts/modules.ts';
import { discardRetainedPaint } from '../output/semantic-paint.ts';
import { paintedTextOf } from './surface-input.ts';
import type { SurfaceSelectionSync } from './surface-selection-sync.ts';
import { bindStrayInputRepaint } from './surface-stray-input-repaint.ts';

export interface ProofingHostDeps {
  readonly pages: HTMLElement;
  readonly visibility?: { spelling: boolean; grammar: boolean };
  readonly sync: Pick<
    SurfaceSelectionSync,
    | 'mirrorToDom'
    | 'refuseProofingRange'
    | 'adoptBeforeInput'
    | 'holdDomSelection'
    | 'isComposing'
    | 'composedPending'
  >;
  readonly surface: {
    type(text: string): void;
    deleteSelection(): void;
    flushPendingInput(): void;
  };
  textOf(paragraphId: string): string;
  selection(): SemanticSelection;
  /** Set the model selection without a scroll. */
  setSelection(next: SemanticSelection): void;
  /** The surface's render. Called with `false`: the document and selection did not move. */
  render(notifyChange: boolean): void;
  around(event: Event, run: () => void): void;
  /** Buffered typing and deferred paints can leave stale offsets anywhere on the page. */
  paintStale(): boolean;
  pendingLayout(): LayoutScope | null;
}

/**
 * An extension replaces selected w:t text (CT_Text, ECMA-376 Part 1 §17.3.3.31).
 * A text edit in another w:p (CT_P, §17.3.1.22) leaves those offsets intact.
 * A text-local scope lists affected paragraph ids, including those of changed runs.
 * The range comes from the browser before a write, or the model after a write.
 * @internal
 */
export function layoutBlocksRange(pending: LayoutScope | null, range?: ProofingSelection): boolean {
  if (!pending) return false;
  if (
    !range ||
    pending.impact !== 'text-local' ||
    pending.structural ||
    pending.created.size ||
    pending.deleted.size ||
    !pending.paragraphIds.size
  )
    return true;
  const { anchor, head } = range;
  return (
    anchor.paragraphId !== head.paragraphId ||
    anchor.offset === head.offset ||
    pending.paragraphIds.has(head.paragraphId)
  );
}

// After a browser write, the insertion point must also identify the unchanged paragraph.
function layoutBlocksProofing(deps: ProofingHostDeps, removedRun?: ProofingSelection): boolean {
  const pending = deps.pendingLayout();
  if (!pending) return false;
  const selection = deps.selection();
  if (layoutBlocksRange(pending, selection)) return true;
  const { anchor, head } = selection;
  const dom = deps.pages.ownerDocument.getSelection();
  const node = dom?.anchorNode;
  if (!dom?.isCollapsed || !node || !deps.pages.contains(node)) return true;
  // Firefox can put the replacement for a whole w:r (CT_R, §17.3.2.25)
  // directly under the pages. Require the exact range of the removed run.
  if (node.nodeType === 3 && node.parentNode === deps.pages) {
    return (
      !removedRun ||
      dom.anchorOffset !== node.nodeValue?.length ||
      removedRun.anchor.paragraphId !== head.paragraphId ||
      removedRun.head.paragraphId !== head.paragraphId ||
      removedRun.anchor.offset !== Math.min(anchor.offset, head.offset) ||
      removedRun.head.offset !== Math.max(anchor.offset, head.offset)
    );
  }
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return (
    element?.closest('[data-paragraph-id]')?.getAttribute('data-paragraph-id') !== head.paragraphId
  );
}

/**
 * Bind a registered proofing module to the surface. Without one, bind the lane that repaints
 * a write with no `beforeinput` (`surface-stray-input-repaint.ts`); it never takes focus.
 * @internal
 */
export function bindProofingModule(
  proofing: ProofingModuleContribution | undefined,
  deps: ProofingHostDeps
): ProofingBinding | null {
  const { pages, sync, surface } = deps;
  if (!proofing) {
    const stray = bindStrayInputRepaint({
      pages,
      isComposing: () => sync.isComposing(),
      repaint: () => {
        surface.flushPendingInput();
        discardRetainedPaint(pages);
        deps.render(false);
      },
    });
    return { takeNativeFocus: () => false, destroy: () => stray.destroy() };
  }
  // Older modules adopt a selection and then call type or deleteSelection in
  // the same turn. After a refusal, neither call may replace the old w:t range
  // (CT_Text, ECMA-376 Part 1 §17.3.3.31). A fresh adoption can retry immediately.
  let adoptionRefused = false;
  const binding = proofing.bind({
    pages,
    textOf: deps.textOf,
    selection: deps.selection,
    setSelection: deps.setSelection,
    type: (text) => {
      if (!adoptionRefused) surface.type(text);
    },
    deleteSelection: () => {
      if (!adoptionRefused) surface.deleteSelection();
    },
    repaint: (refusal) => {
      if (refusal === 'stale-selection') sync.refuseProofingRange();
      discardRetainedPaint(pages);
      deps.render(false);
    },
    around: deps.around,
    mirrorSelection: (claim) => sync.mirrorToDom(claim),
    adoptPendingSelection: (apply) => {
      const guarded = typeof apply === 'function';
      adoptionRefused = !sync.adoptBeforeInput('insertReplacementText', guarded);
      if (adoptionRefused) {
        queueMicrotask(() => {
          adoptionRefused = false;
        });
      } else if (guarded) apply();
    },
    holdSelection: (hold) => sync.holdDomSelection(hold),
    isComposing: () => sync.isComposing(),
    // Painted offsets from an older revision would make a readback edit the wrong text, for
    // example text that a collaborator added after the last paint.
    typingPending: (removedRun) =>
      deps.paintStale() || sync.composedPending() || layoutBlocksProofing(deps, removedRun),
    paintedText: (paragraphId, anchor, changes) =>
      paintedTextOf(pages, paragraphId, deps.textOf(paragraphId), anchor, changes),
  });
  // Browsers expose a single spelling switch. Suppress independent grammar ink
  // where the engine supports the grammar-error pseudo-element.
  if (deps.visibility?.spelling === false) pages.spellcheck = false;
  if (deps.visibility?.grammar === false) pages.dataset.docxHideGrammar = '';
  return binding;
}
