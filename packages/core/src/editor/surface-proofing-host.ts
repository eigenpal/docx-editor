// The host that a browser proofing module (`EditorModule.proofing`) drives. Every edit it
// makes goes through the surface's typing path, so undo, tracked changes, protection, and
// collaboration apply. Repaint and the painted-text read back stay in the engine.

import type { SemanticSelection } from '../layout/index.ts';
import type { ProofingBinding, ProofingModuleContribution } from '../contracts/modules.ts';
import { discardRetainedPaint } from '../output/semantic-paint.ts';
import { paintedTextOf } from './surface-input.ts';
import type { SurfaceSelectionSync } from './surface-selection-sync.ts';

export interface ProofingHostDeps {
  readonly pages: HTMLElement;
  readonly sync: Pick<
    SurfaceSelectionSync,
    'mirrorToDom' | 'adoptBeforeInput' | 'holdDomSelection' | 'isComposing'
  >;
  readonly surface: { type(text: string): void; deleteSelection(): void };
  textOf(paragraphId: string): string;
  selection(): SemanticSelection;
  /** Set the model selection without a scroll. */
  setSelection(next: SemanticSelection): void;
  /** The surface's render. Called with `false`: the document and selection did not move. */
  render(notifyChange: boolean): void;
  around(event: Event, run: () => void): void;
  /** Whether typed text is still buffered. */
  typingPending(): boolean;
}

/** Bind a registered proofing module to the surface, or return null. @internal */
export function bindProofingModule(
  proofing: ProofingModuleContribution | undefined,
  deps: ProofingHostDeps
): ProofingBinding | null {
  if (!proofing) return null;
  const { pages, sync, surface } = deps;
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
    typingPending: deps.typingPending,
    paintedText: (paragraphId, anchor, changes) =>
      paintedTextOf(pages, paragraphId, deps.textOf(paragraphId), anchor, changes),
  });
}
