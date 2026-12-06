// Font problems that a load reports once.
//
// One load can resolve its fonts several times: a large open asks for the faces of later pages
// while it lays them out (`opening-font-scan.ts`), and each answer composes the same sources
// again. A source over the byte budget, an embedded face dropped, or a face the validator
// refused is the same problem each time, so the host hears it once per load.

import type { EditorFontError } from '../contracts/editor.ts';

/**
 * A reporter that passes each font error on once per load. `load` names the load; a new name
 * forgets what the last one reported. Two errors are the same when their code, message, and
 * requested face match.
 */
export function createFontReportOnce(): (
  load: string,
  error: EditorFontError,
  report: (error: EditorFontError) => void
) => void {
  let current: string | undefined;
  let seen = new Set<string>();
  return (load, error, report) => {
    if (load !== current) {
      current = load;
      seen = new Set();
    }
    const face = error.request;
    const key = `${error.code}\u0000${error.message}\u0000${face ? `${face.family.trim().toLowerCase()}\u0000${face.weight}\u0000${face.style}` : ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    report(error);
  };
}
