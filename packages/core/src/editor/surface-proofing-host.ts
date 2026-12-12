// The host that a browser proofing module (`EditorModule.proofing`) drives. Every edit it
// makes goes through the surface's typing path, so undo, tracked changes, protection, and
// collaboration apply. Repaint and the painted-text read back stay in the engine.

import type { SemanticSelection } from '../layout/index.ts';
import type { ProofingBinding, ProofingModuleContribution } from '../contracts/modules.ts';
import { discardRetainedPaint } from '../output/semantic-paint.ts';
import { paintedTextOf } from './surface-input.ts';
import type { SurfaceSelectionSync } from './surface-selection-sync.ts';
import { bindStrayInputRepaint } from './surface-stray-input-repaint.ts';

export interface ProofingHostDeps {
  readonly pages: HTMLElement;
  readonly sync: Pick<
    SurfaceSelectionSync,
    'mirrorToDom' | 'adoptBeforeInput' | 'holdDomSelection' | 'isComposing'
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
  /** Whether typed text is still buffered. */
  typingPending(): boolean;
  /** Whether a layout pass or a paint is still owed, so the painted spans are a revision behind. */
  paintOwed(): boolean;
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
  return proofing.bind({
    pages,
    textOf: deps.textOf,
    selection: deps.selection,
    setSelection: deps.setSelection,
    type: (text) => surface.type(text),
    deleteSelection: () => surface.deleteSelection(),
    repaint: () => {
      discardRetainedPaint(pages);
      deps.render(false);
    },
    around: deps.around,
    mirrorSelection: (claim) => sync.mirrorToDom(claim),
    adoptPendingSelection: () => sync.adoptBeforeInput(),
    holdSelection: (hold) => sync.holdDomSelection(hold),
    isComposing: () => sync.isComposing(),
    // Painted offsets from an older revision would make a readback edit the wrong text, for
    // example text that a collaborator added after the last paint.
    typingPending: () => deps.typingPending() || deps.paintOwed(),
    paintedText: (paragraphId, anchor, changes) =>
      paintedTextOf(pages, paragraphId, deps.textOf(paragraphId), anchor, changes),
  });
}
