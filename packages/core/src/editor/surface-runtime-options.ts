// Mount options the engine passes to a paginated surface beside the public ones: a font
// remount carries the selection and drawing intent across, and the editor facade shares its
// review author state. Hosts never set these.

import type { OpenTreeSessionViewResult } from '../binding/tree-session.ts';
import type { SemanticSelection } from '@docx-editor.dev/core/layout';
import type { StableReviewAuthorSlots } from '../output/revision-presentation.ts';
import type {
  DrawingSelectionIntent,
  PaginatedSurfaceOptions,
} from './paginated-surface-contract.ts';
import type { RevisionAuthorVisibility } from './revision-author-visibility.ts';
import type { PendingTextFormInput } from './surface-text-form-fields.ts';
import type { ReviewDecisionHook } from './review-decision-history.ts';
import type { EditorPictureCache } from './editor-picture-cache.ts';
import type { EditorModuleRegistry, ProofingModuleContribution } from '../contracts/modules.ts';

/** The public mount options plus the engine-internal ones. @internal */
export type PaginatedSurfaceRuntimeOptions = PaginatedSurfaceOptions & {
  readonly onTrackedChange?: () => void;
  /** A direct choice can clear a saved category even if the mode name is unchanged. */
  readonly onReviewModeChoice?: (
    mode: NonNullable<PaginatedSurfaceOptions['revisionDisplayMode']>
  ) => void;
  /** Reports accepted and rejected changes, and their undo and redo. */
  readonly reviewDecisions?: ReviewDecisionHook;
  readonly reviewAuthorSlots?: StableReviewAuthorSlots;
  readonly revisionAuthorVisibility?: RevisionAuthorVisibility;
  /**
   * Carry drawing intent alongside the range on a font remount. A plain open starts
   * with no drawing selected, even when the default caret sits at its anchor.
   */
  readonly initialDrawingSelectionIntent?: DrawingSelectionIntent;
  /** Restore the model range on a font remount without claiming DOM selection/focus. */
  readonly initialSelection?: SemanticSelection;
  readonly initialTextFormInput?: PendingTextFormInput;
  /**
   * These bytes, already opened with the same review model in an earlier task, so a long
   * document does not parse and lay out in one blocking task. Used once.
   */
  readonly openedSession?: OpenTreeSessionViewResult;
  /** Lay the body out in slices after mount; see `surface-progressive-open.ts`. */
  readonly progressiveOpen?: boolean;
  /**
   * The editor's font-family scan of a sliced opening; see `opening-font-scan.ts`. Each slice
   * calls `ahead` with the first block it leaves out (null for none) before it lays out the
   * blocks before it, waits on `waiting` when `ahead` asks it to, and calls `done` once the
   * opening ends.
   */
  readonly openingFonts?: {
    restart?(): void;
    ahead(next: unknown, timeUp: () => boolean, force: boolean): boolean;
    waiting(): Promise<void> | null;
    done(): void;
  };
  /** The editor's pictures across loads; see `editor-picture-cache.ts`. */
  readonly pictureCache?: EditorPictureCache;
  /**
   * Runs a commit, undo, or redo, and delivers the editor's host listeners after it. A
   * listener that throws then fails the call only after the commit installed its caret and
   * published its collaboration journal: the error never leaves a half-applied edit.
   */
  readonly deferHostNotifications?: <T>(run: () => T) => T;
  /**
   * The registered browser proofing module (`EditorModule.proofing`). Without it, the pages
   * have `spellcheck="false"` and no proofing lane is bound.
   */
  readonly proofing?: ProofingModuleContribution;
  /** The language of text that names none, from the hyphenation module. */
  readonly defaultLanguage?: string;
};

/** The mount options that registered modules turn on: collaboration, proofing, and hyphenation. */
export function moduleOptions(modules: EditorModuleRegistry): PaginatedSurfaceRuntimeOptions {
  return {
    ...(modules.collaboration ? { collaborationModel: modules.collaboration } : {}),
    ...(modules.proofing ? { proofing: modules.proofing } : {}),
    ...(modules.hyphenation?.defaultLanguage
      ? { defaultLanguage: modules.hyphenation.defaultLanguage }
      : {}),
  };
}
