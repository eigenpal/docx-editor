// Successive text edits of one body paragraph between two Find refreshes.
//
// The Find panel waits for typing to pause, so one refresh can follow several
// keystrokes, and each keystroke publishes its own change. Fold them into one
// change while each edits only the text of the same w:p (CT_P, ECMA-376 Part 1
// §17.3.1.22) in w:body (CT_Body, §17.2.2), and while both the package and the
// body story revisions advance by exactly one step per change. Any other change
// ends the run, so a mixed burst takes the complete search.
import type { OoxmlPackage, TreeModelChange } from '@docx-editor.dev/core/store';
import { editsOneBodyParagraph } from './body-search-order.ts';

export interface SearchEditRun {
  /** The folded change, in package revisions from the last search's revision. */
  readonly change: TreeModelChange;
  /** The body story revision after the last folded change. */
  readonly storyRevision: number;
  /** The package after the last folded change. A later shell write replaces it. */
  readonly pkg: OoxmlPackage;
}

/**
 * The run after `change`, or undefined when the next search must read the whole story.
 * `from` is the revision of the last search and `revision` the package revision after
 * `change`. The work is constant: no tree is read and no earlier change is kept.
 */
export function extendSearchEditRun(
  run: SearchEditRun | undefined,
  change: TreeModelChange,
  from: number,
  revision: number,
  pkg: OoxmlPackage
): SearchEditRun | undefined {
  if (!editsOneBodyParagraph(change)) return;
  const start = revision - 1 === from;
  if (
    !start &&
    (run?.change.toRevision !== revision - 1 ||
      run.storyRevision !== change.fromRevision ||
      run.change.dirty[0] !== change.dirty[0])
  )
    return;
  return {
    change: { ...change, fromRevision: from, toRevision: revision },
    storyRevision: change.toRevision,
    pkg,
  };
}
