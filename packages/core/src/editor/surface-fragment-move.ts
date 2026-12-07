// One write for a text drag: the removal of the dragged text and the landing of its copy.
//
// The removal ops come from the cut lane's plan (`moveCut`), the copy is the fragment package
// in memory, and the store applies both in ONE transaction (`applyFragmentPaste` with its
// `landing` read). So a drop commits one change, with one layout pass and one undo step. The
// drop point after the removal is read from the edited story inside the transaction, because
// the removal can shift it or join its paragraph. In a collaboration session, a move keeps the
// cut and paste lanes (`takesDrop`), and a copy is one update.
//
// This lane does not refuse for the reader. When it cannot take a drop, it says `fallback` and
// writes nothing, and the caller makes the move with the cut and paste lanes, which publish
// their own refusals. That covers a cut that another lane owns (a locked control, a prompt),
// a write the mode rules refuse, a landing inside field codes (`w:instrText`, CT_Text,
// ECMA-376 Part 1 §17.16.23), and any store refusal. In suggesting mode the removal ops are
// attributed as the cut lane attributes them (`w:del`, CT_RunTrackChange, §17.13.5.14), and
// the store wraps the fragment in one tracked insertion (`w:ins`, §17.13.5.18).

import type { TreeApplyResult } from '@docx-editor.dev/core/binding';
import type { FragmentLanding, OoxmlPart, TreeDocOp } from '@docx-editor.dev/core/store';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import type { CopiedFragment, CopyFlavours } from './clipboard-copy-payload.ts';
import { fieldCodePasteRefusal } from './hidden-mark-joins.ts';
import type { SurfaceClipboardDeps, SurfaceClipboardOps } from './surface-clipboard-ops.ts';

/** A drop for {@link createFragmentMove}. */
export interface FragmentMoveInput {
  /** The copy of the selection, with the last mark open when its content joins the drop. */
  readonly fragment: CopiedFragment;
  /** Remove the selection as a cut does: true for a move, false for a copy. */
  readonly remove: boolean;
  /**
   * The ops after the removal and the landing point, read from the story as the removal left
   * it. The ops are written as in editing mode; this lane attributes them in suggesting mode.
   * Null when the drop no longer applies.
   */
  landing(story: OoxmlPart): FragmentLanding | null;
  /** The selection after the drop, from the end of the landed content. */
  selectionAfter(end: SemanticPosition): SemanticSelection;
}

/** What a drop through {@link createFragmentMove} did. */
export type FragmentMoveResult = 'moved' | 'fallback';

/** The clipboard lane's reads and writes, and the cut plan of the selection. */
export type FragmentMoveDeps = Pick<
  SurfaceClipboardDeps,
  | 'session'
  | 'editingMode'
  | 'storyScope'
  | 'suggestion'
  | 'trackedOps'
  | 'trackedChangeLanded'
  | 'collaborationGate'
  | 'actorId'
  | 'historyGroup'
  | 'commit'
> & {
  /**
   * The ops of a cut of the selection, or null when another lane owns the cut or the mode
   * rules refuse it.
   */
  moveCut(): readonly TreeDocOp[] | null;
  copyFlavoursNow: SurfaceClipboardOps['copyFlavoursNow'];
};

/** The single-write drop lane, which the surface carries for `surface-text-move.ts`. */
export interface FragmentMoveLane {
  /** The selection's copy as a fragment in memory, with the whole fragment or none. */
  copyFragment(): CopyFlavours;
  /** Remove the selection, for a move, and land a fragment as one write. */
  moveFragment(input: FragmentMoveInput): FragmentMoveResult;
  /** Whether a drop can be one write now; `remove` for a move. */
  takesDrop(remove: boolean): boolean;
}

/** The single-write drop lane, and the in-memory copy it lands; see the file comment. */
export function createFragmentMove(deps: FragmentMoveDeps): FragmentMoveLane {
  /** The selection's copy as a fragment, with the whole fragment or none, and no HTML. */
  const copyFragment = (): CopyFlavours =>
    deps.copyFlavoursNow(undefined, { requireFullFragment: true, fragmentOnly: true });
  const suggestionNow = () => (deps.editingMode() === 'suggest' ? deps.suggestion?.() : undefined);
  /**
   * Whether this lane can take a drop now, read before the copy. In a collaboration session, a
   * removal and a fragment paste in one journal replicate worse than the two writes: text that
   * a peer types meanwhile beside the moved text can land elsewhere, and a removal in another
   * paragraph than the paste does not replicate. A move there keeps the cut and paste lanes; a
   * copy is one paste either way.
   */
  function takesDrop(remove: boolean): boolean {
    if (deps.editingMode() !== 'edit' && suggestionNow() === undefined) return false;
    if (deps.storyScope().kind !== 'body') return false;
    return !remove || deps.actorId() === undefined;
  }
  function moveFragment(input: FragmentMoveInput): FragmentMoveResult {
    if (!takesDrop(input.remove)) return 'fallback';
    const suggestion = suggestionNow();
    const cut = input.remove ? deps.moveCut() : [];
    if (cut === null || (input.remove && cut.length === 0)) return 'fallback';
    const track = (ops: readonly TreeDocOp[]): readonly TreeDocOp[] =>
      suggestion ? (deps.trackedOps?.(ops, suggestion.date) ?? ops) : ops;
    const priorOps = track(cut);
    let landed = false;
    let end: SemanticPosition | undefined;
    deps.commit(
      () => {
        // A refusal here is not published: the cut and paste lanes retry the drop and say why.
        const fallback = { committed: false, rejected: false, opCount: 0 } as TreeApplyResult;
        if (deps.collaborationGate(priorOps, { kind: 'body' })) return fallback;
        const actorId = deps.actorId();
        const historyGroup = deps.historyGroup();
        const result = deps.session.applyFragmentPaste(
          { kind: 'body' },
          {
            // Replaced by the landing that the transaction reads.
            paragraphId: '',
            offset: 0,
            fragmentBytes: input.fragment.bytes,
            lastMarkCovered: input.fragment.lastMarkCovered,
            priorOps: [...priorOps],
            landing: (story) => {
              const landing = input.landing(story);
              if (!landing || fieldCodePasteRefusal(() => story, landing)) return null;
              return { ...landing, ops: track(landing.ops) };
            },
            ...(actorId !== undefined ? { actorId } : {}),
            ...(suggestion ? { revision: suggestion } : {}),
            ...(historyGroup !== undefined ? { historyGroup } : {}),
          }
        );
        if (!result.ok) return fallback;
        landed = true;
        end = result.end;
        if (suggestion) deps.trackedChangeLanded?.();
        return { committed: true, rejected: false, opCount: 1 } as unknown as TreeApplyResult;
      },
      () => (end ? input.selectionAfter(end) : null)
    );
    return landed ? 'moved' : 'fallback';
  }
  return { copyFragment, moveFragment, takesDrop };
}
