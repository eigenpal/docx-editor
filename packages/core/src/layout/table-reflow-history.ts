// An edit in a w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65) can move every later
// w:tr (CT_Row, §17.4.78). When undo restores the same immutable w:tbl (CT_Tbl,
// §17.4.37), the former pages can stand again under the same flow inputs.
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { commonKeyPrefix } from './flow-key-diff.ts';
import type { LayoutSession } from './layout-session.ts';
import { sectionPrepassInputsMatch } from './section-prepass-inputs.ts';
import type { SectionPrepass } from './section-prepass-types.ts';

/** Only the flow state. Keep the live prepass, notes, statistics and section state. */
function savedFlow(session: LayoutSession) {
  const {
    previous,
    checkpoints,
    keys,
    context,
    parityDependent,
    startPageParity,
    startLineCounter,
    endLineCounter,
    endCursorY,
    endSpaceAfter,
    endsOpenPage,
  } = session;
  return {
    previous,
    checkpoints,
    keys,
    context,
    parityDependent,
    startPageParity,
    startLineCounter,
    endLineCounter,
    endCursorY,
    endSpaceAfter,
    endsOpenPage,
  };
}

interface PreviousPass {
  readonly inputs: SectionPrepass;
  readonly flow: ReturnType<typeof savedFlow>;
}

// One previous reflow across all sections of this break cache. The next one
// replaces it, including on redo. Neither the layout session nor an old table
// stays alive for this record. Clearing the break cache changes its scope.
const lastReflow = new WeakMap<
  object,
  WeakMap<LayoutSession, WeakMap<OoxmlElement, PreviousPass>>
>();

/**
 * Called after the single-table check in tryUpdateTableSessionSteps and before
 * row pagination. A local text update that fits in its row never gets here.
 */
export function restoreTableReflow(
  session: LayoutSession,
  previous: SectionPrepass,
  current: SectionPrepass,
  at: number,
  keys: readonly string[],
  parity: number
): boolean {
  const scope = current.keyScope;
  const before = previous.prepared[at];
  const after = current.prepared[at];
  if (
    !scope ||
    scope !== previous.keyScope ||
    before?.kind !== 'table' ||
    after?.kind !== 'table' ||
    before.table === after.table ||
    !session.previous
  )
    return false;

  const saved = lastReflow.get(scope)?.get(session)?.get(after.table);
  if (session.previous.pages.length > 1 || saved) {
    const byTable = new WeakMap([[before.table, { inputs: previous, flow: savedFlow(session) }]]);
    lastReflow.set(scope, new WeakMap([[session, byTable]]));
  } else {
    lastReflow.delete(scope);
  }
  if (!saved) return false;
  const { flow, inputs } = saved;
  if (
    flow.context !== session.context ||
    flow.startPageParity !== parity ||
    !sectionPrepassInputsMatch(inputs, current) ||
    inputs.bodies.length !== current.bodies.length ||
    !inputs.bodies.every((block, index) => block === current.bodies[index]) ||
    flow.keys.length !== keys.length ||
    commonKeyPrefix(keys, flow.keys) !== keys.length
  )
    return false;
  Object.assign(session, flow);
  return true;
}
