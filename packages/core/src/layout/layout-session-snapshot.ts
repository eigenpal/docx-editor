// A layout session as it stood before a pass, for a host that drops a paused pass.
//
// A pass replaces the session's fields rather than mutating them, so a shallow copy restores
// a single-section session. A multi-section pass also writes each section's session and the
// shared multi-section state, and a notes pass writes its search memo and the reserves each
// section session's checkpoints were laid out under. Putting all of that back is what lets a
// newer edit drop such a pass instead of first finishing it.

import { snapshotListResolve } from './list-resolve.ts';
import { saveBodyLimit } from './body-block-limit.ts';
import { saveFirstPassSession } from './furniture-page-count.ts';
import type { LayoutSession } from './layout-session.ts';
import { saveReserveContext, takeReadReserves } from './note-reserve-resume.ts';
import { takeMovedSeedReserves } from './note-reserves.ts';

// Only a growing prefix moves the boundary between a completed page group
// and later blocks. Ordinary edit snapshots need no copy of that cut.
export function snapshotBodyPrefix(session: LayoutSession): () => void {
  const restore = snapshotLayoutSession(session);
  const restoreLimit = saveBodyLimit(session);
  const restoreLists = snapshotListResolve(session);
  return () => {
    restore();
    restoreLimit?.();
    restoreLists();
  };
}

/**
 * Save `session`, its section sessions, its notes memo, and the session of its uncounted
 * furniture pass; the answer puts them back.
 */
export function snapshotLayoutSession(session: LayoutSession): () => void {
  const fields = { ...session };
  const restoreReserves = saveReserveContext(session);
  const restoreFirstPass = saveFirstPassSession(session, snapshotLayoutSession);
  const multi = session.multi;
  const multiFields = multi ? { ...multi } : null;
  const sections = multi ? multi.sections.map(snapshotLayoutSession) : [];
  const notes = typeof session.notes === 'object' ? session.notes : null;
  const notesFields = notes ? { ...notes } : null;
  return () => {
    Object.assign(session, fields);
    restoreReserves();
    restoreFirstPass();
    if (multi && multiFields) Object.assign(multi, multiFields);
    for (const restore of sections) restore();
    if (notes && notesFields) Object.assign(notes, notesFields);
    // Recorded and taken within one pass: a dropped pass may leave one behind.
    takeMovedSeedReserves(session);
    takeReadReserves(session);
  };
}
