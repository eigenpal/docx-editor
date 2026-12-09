// `setAutoHyphenation`: the document setting `w:autoHyphenation` (ECMA-376 Part 1,
// §17.15.1.10, `CT_OnOff`) as one package-level write in `settings.xml`.
//
// The write rides the lifecycle lane that document protection and watermarks use, so it is one
// undo step and reaches other participants as an ordinary settings-part change. A settings
// change has no tracked form, so suggesting mode writes it directly. The style cascade keys on
// the settings part (`document-style-deps.ts`), so the next layout pass hyphenates or keeps
// words whole at once.

import type { ExecResult } from '../contracts/editor.ts';
import { autoHyphenationWriteChanges } from '../store/package/settings-write.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { SurfaceLifecycleOp } from './surface-hf-editing.ts';

/** Turn automatic hyphenation on or off; a write that changes nothing reports `changed: false`. */
export function execSetAutoHyphenation(mounted: PaginatedSurface, enabled: boolean): ExecResult {
  if (typeof mounted.applyHeaderFooterLifecycle !== 'function')
    return { ok: false, code: 'unsupported', reason: 'document settings are not available' };
  if (typeof enabled !== 'boolean')
    return { ok: false, code: 'invalidArgs', reason: 'enabled must be true or false' };
  // A setting that is already as asked writes nothing; on in another form, such as `w:val="1"`
  // or a duplicate element, is written once in its plain form. A refused real write is an error.
  if (!autoHyphenationWriteChanges(mounted.session.currentPackage(), enabled))
    return { ok: true, changed: false };
  const op: SurfaceLifecycleOp = { op: 'setAutoHyphenation', on: enabled };
  const result = mounted.applyHeaderFooterLifecycle(op);
  if (result.ok) return { ok: true, changed: true };
  return {
    ok: false,
    code: result.reason === 'locked' ? 'locked' : 'unsupported',
    reason: `automatic hyphenation was not changed: ${result.reason}`,
  };
}
