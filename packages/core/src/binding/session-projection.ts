import {
  readOoxmlPackage,
  type TreeModelChange,
  type TreePackageStore,
} from '@docx-editor.dev/core/store';
import { docToTreeOps, reconcileDoc, treeToDoc } from './tree-binding.ts';
import {
  openSession,
  type OpenTreeSessionOptions,
  type OpenTreeSessionResult,
  type TreeDocxSession,
  type TreeDocxSessionView,
} from './tree-session.ts';

/**
 * Open DOCX bytes into a tree-backed session.
 *
 * Returns a typed rejection rather than throwing: every failure here is a property of the FILE,
 * and a host needs to tell "this is not a package" from "this package is malicious" from "this
 * document has no body".
 *
 * The read is BOUNDED — decompression ratio, part count, XML depth and element counts are all
 * capped — because the bytes are untrusted by definition.
 */
export function openTreeSession(
  bytes: Uint8Array,
  options: OpenTreeSessionOptions = {}
): OpenTreeSessionResult {
  return openSession(readOoxmlPackage(bytes, options.limits), options, sessionProjection);
}

// Only the binding entry exchanges ProseMirror documents. Keep these methods out of
// the paginated editor so it need not load the projection schema or the model runtime.
function sessionProjection(
  store: TreePackageStore,
  change: () => TreeModelChange | null
): Omit<TreeDocxSession, keyof TreeDocxSessionView> {
  return {
    projectDoc: () => treeToDoc(store.bodyStore().part),

    reconcile: (previousDoc) => reconcileDoc(previousDoc, store.bodyStore().part, change()),

    lastCommitWasStructural() {
      const lastChange = change();
      return (
        lastChange !== null &&
        (lastChange.created.length > 0 ||
          lastChange.deleted.length > 0 ||
          lastChange.splitJoin.length > 0 ||
          lastChange.impact === 'global')
      );
    },

    applyPmDoc(doc) {
      const body = store.bodyStore();
      const mapped = docToTreeOps(body.part, doc);
      if (!mapped.ok) {
        return { committed: false, rejected: true, opCount: 0, reason: mapped.reason };
      }
      if (mapped.ops.length === 0) return { committed: false, rejected: false, opCount: 0 };
      const result = store.transact({ kind: 'body' }, (ctx) => {
        for (const op of mapped.ops) ctx.apply(op);
      });
      if (!result.ok) {
        return {
          committed: false,
          rejected: true,
          opCount: mapped.ops.length,
          reason: result.reason,
        };
      }
      return { committed: true, rejected: false, opCount: mapped.ops.length };
    },
  };
}
