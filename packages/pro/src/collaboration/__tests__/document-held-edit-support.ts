/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Held edits: the edits a listener makes while its session installs a remote package. The
// session applies their journals synchronously and combines the follow-up reads.
//
// Two routes reach a listener inside that install, and each case runs on both:
// - `port`: a `CollaborationDocumentPort.subscribe` listener that writes to the package store.
// - `editor`: a public `change` listener that runs editor commands.
//
// Both replicas share one thread, so each session's passes are counted around that session's own
// materializer. Whatever the module counted and neither session claims is `unowned`.

import type { JournalIntake } from '../document-journal-intake.ts';
import { recordsCopy } from './room-records-support.ts';
import { jest } from 'bun:test';
import * as Y from 'yjs';
import { ORIGIN_IDS, type OoxmlPackage, type TreeDocOp } from '@docx-editor.dev/core/store';
import type { CanonicalPrimitiveJournal } from '@docx-editor.dev/core/collaboration/replication';
import {
  DocumentRegistry,
  PackageMaterializer,
  type BlobBytesStore,
  type LogicalId,
} from '../document/index.ts';
import {
  materializedBlobBytesRead,
  materializedNodeBuilds,
  materializedNodeReads,
  materializedPassCounts,
  materializedPlacementClaims,
} from '../document/materialize.ts';
import {
  BODY,
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { mountRemoteEditor, unmountRemoteEditors } from './review-rail-remote-support.ts';

export type HeldRoute = 'port' | 'editor';
export const HELD_ROUTES: readonly HeldRoute[] = ['port', 'editor'];
export const HELD_BURSTS = [1, 5, 20] as const;
export const PARAGRAPH_COUNTS = [2, 100] as const;

/** The members of a session that these tests read. None is public. */
interface SessionInternals {
  readonly registry: DocumentRegistry;
  readonly materializer: PackageMaterializer;
  readonly identityMap: { resolve(id: string): LogicalId };
  readonly journals: JournalIntake;
}

export function internalsOf(peer: Peer): SessionInternals {
  return peer.room.session as unknown as SessionInternals;
}

/** Every count that the materializer module keeps, for all materializers together. */
const modulePasses = () => {
  const { passes, full } = materializedPassCounts();
  return {
    passes,
    fullPasses: full,
    /** Shared records the passes read. */
    recordReads: materializedNodeReads(),
    nodeBuilds: materializedNodeBuilds(),
    /**
     * Nodes the passes visited to claim reused subtrees. Always 0 today: only an incremental
     * pass reuses a subtree, and only a full pass claims one whole (`materialize.ts`).
     */
    placementClaims: materializedPlacementClaims(),
    /** Bytes of binary parts the passes copied. */
    blobBytes: materializedBlobBytesRead(),
  };
};
type PassWork = ReturnType<typeof modulePasses>;

const difference = (left: PassWork, right: PassWork): PassWork => {
  const result = { ...left };
  for (const key of Object.keys(left) as (keyof PassWork)[]) result[key] -= right[key];
  return result;
};

/** What one session did to keep its view of shared state. */
export interface SessionWork extends PassWork {
  indexRebuilds: number;
  /**
   * Shared records that existed at each index rebuild, added up. A size, not a count of visits:
   * a rebuild reads each record at least once, and nothing counts how often.
   */
  recordsAtIndexRebuilds: number;
}

/** Add up the work of one session from now on. */
function countSessionWork(peer: Peer): SessionWork {
  const { materializer, registry } = internalsOf(peer);
  const none = difference(modulePasses(), modulePasses());
  const work: SessionWork = { ...none, indexRebuilds: 0, recordsAtIndexRebuilds: 0 };
  // `rebuildFull` calls `rebuild`, so this one wrapper sees each pass once.
  const rebuild = materializer.rebuild.bind(materializer);
  const rebuildIndexes = registry.rebuildDerivedIndexes.bind(registry);
  materializer.rebuild = () => {
    const before = modulePasses();
    try {
      return rebuild();
    } finally {
      const spent = difference(modulePasses(), before);
      for (const key of Object.keys(spent) as (keyof PassWork)[]) work[key] += spent[key];
    }
  };
  registry.rebuildDerivedIndexes = () => {
    work.indexRebuilds += 1;
    work.recordsAtIndexRebuilds += registry.schema.nodes.size;
    rebuildIndexes();
  };
  return work;
}

/** Work since `openHeldPair` returned. */
export interface Ledger {
  readonly author: SessionWork;
  readonly receiver: SessionWork;
  /** Passes that neither session's materializer made: any other materializer in the process. */
  readonly unowned: PassWork;
}

/**
 * Run the timers and animation frames that wait, and the ones they schedule, until none is left.
 * `openHeldPair` starts Bun's fake timers, so a timer of any length runs now, and a cancelled one
 * never does. Each round also waits one turn of the event loop. Microtasks run in it, and so do
 * the immediates and messages that wait by then. A longer chain of those is not followed: Bun
 * does not count them, and an open session schedules none.
 */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 100; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    if (jest.getTimerCount() === 0) return;
    jest.runOnlyPendingTimers();
  }
  throw new Error('timers never end');
}

/** Close every editor and replica, drop the timers they leave, and give the real ones back. */
export function closeHeldPairs(harness: Harness): void {
  try {
    unmountRemoteEditors();
  } finally {
    try {
      harness.cleanup();
    } finally {
      jest.useRealTimers();
    }
  }
}

export const lineOf = (index: number): string => `Paragraph ${index} abcdefghijklmnopqrstuvwxyz`;

export const linesDocument = (count: number): Uint8Array =>
  zipDocument(
    Array.from(
      { length: count },
      (_, index) => `<w:p><w:r><w:t>${lineOf(index)}</w:t></w:r></w:p>`
    ).join('')
  );

/** A paragraph (`w:p`, `CT_P`, ECMA-376 Part 1, 17.3.1.22) as a package shows it. */
export interface ShownParagraph {
  readonly text: string;
  readonly nodeId: string;
  readonly paraId: string;
}

export function paragraphsIn(pkg: OoxmlPackage): ShownParagraph[] {
  const shown: ShownParagraph[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind !== 'paragraph') return;
    const paraId = node.attributes.find((attribute) => attribute.localName === 'paraId');
    shown.push({ text: nodeText(node), nodeId: node.id, paraId: paraId?.value ?? '' });
  });
  return shown;
}

/** The paragraph text after Alice types `A ` and Bob splits off `burst` single characters. */
export function splitTexts(size: number, burst: number): string[] {
  const head = `A ${lineOf(0)}`;
  const rest = Array.from({ length: size - 1 }, (_, index) => lineOf(index + 1));
  return [...head.slice(0, burst), head.slice(burst), ...rest];
}

/** One edit's return value, on either route. */
export interface EditResult {
  readonly ok: boolean;
  /** Whether the document changed. */
  readonly changed: boolean;
}

/** Bob, on one route: his document, and the edits a listener can make. */
export interface HeldAuthor {
  package(): OoxmlPackage;
  /** The DOCX as it is when this is called. */
  save(): Promise<Uint8Array>;
  split(index: number, offset: number): EditResult;
  type(index: number, offset: number, text: string): EditResult;
  /** Run `act` once, in the listener call of the next remote install. */
  onNextInstall(act: () => void): void;
}

function portAuthor(peer: Peer): HeldAuthor {
  let armed: (() => void) | null = null;
  peer.port.subscribe((change) => {
    if (!armed || change.origin !== ORIGIN_IDS.mutationRemote) return;
    const act = armed;
    armed = null;
    act();
  });
  const idAt = (index: number) => paragraphsIn(peer.store.currentPackage())[index]!.nodeId;
  const apply = (op: TreeDocOp): EditResult => {
    const result = peer.store.transact(BODY, (context) => context.apply(op));
    return { ok: result.ok, changed: result.ok && result.change !== null };
  };
  return {
    package: () => peer.store.currentPackage(),
    save: async () => peer.port.save(),
    split: (index, offset) => apply({ op: 'splitParagraph', paragraphId: idAt(index), offset }),
    type: (index, offset, text) =>
      apply({ op: 'insertText', paragraphId: idAt(index), offset, text }),
    onNextInstall: (act) => {
      armed = act;
    },
  };
}

function editorAuthor(peer: Peer): HeldAuthor {
  peer.detach();
  const editor = mountRemoteEditor(peer);
  const surface = editor.surface!;
  let armed: (() => void) | null = null;
  editor.on('change', () => {
    const act = armed;
    armed = null;
    act?.();
  });
  const select = (index: number, offset: number): void => {
    const { nodeId } = paragraphsIn(surface.session.currentPackage())[index]!;
    const at = { paragraphId: nodeId, offset };
    surface.setSelection({ anchor: at, head: at });
  };
  const run = (...args: Parameters<typeof editor.exec>): EditResult => {
    const result = editor.exec(...args);
    return { ok: result.ok, changed: result.ok && result.changed };
  };
  return {
    package: () => surface.session.currentPackage(),
    save: async () => new Uint8Array(await editor.save()),
    split: (index, offset) => {
      select(index, offset);
      return run({ type: 'splitParagraph' });
    },
    type: (index, offset, text) => {
      select(index, offset);
      return run({ type: 'insertText', text });
    },
    onNextInstall: (act) => {
      armed = act;
    },
  };
}

export interface HeldPair {
  readonly alice: Peer;
  readonly bob: Peer;
  readonly author: HeldAuthor;
  readonly ledger: () => Ledger;
  /** The journals Bob's session took, in order. */
  readonly applied: readonly CanonicalPrimitiveJournal[];
  /**
   * Alice types `A ` before the first paragraph. Bob's listener runs `act` in the install of
   * that edit. Returns when the install returns, with nothing awaited. An error of `act` stays
   * out of the product, which would report a failed install or an uncaught error. It throws here.
   */
  readonly install: (act: () => void) => void;
}

type Harness = ReturnType<typeof createPeerHarness>;

export async function openHeldPair(
  harness: Harness,
  route: HeldRoute,
  document: Uint8Array
): Promise<HeldPair> {
  jest.useFakeTimers();
  const { alice, bob, pause, resume } = await harness.pair(document);
  // Each `Awareness` renews itself on an interval, which would never let `settle` end.
  for (const { awareness } of [alice, bob]) clearInterval(awareness._checkInterval);
  const author = route === 'port' ? portAuthor(bob) : editorAuthor(bob);
  const session = internalsOf(bob);
  const applied: CanonicalPrimitiveJournal[] = [];
  const take = session.journals.take.bind(session.journals);
  session.journals.take = (journal, port) => {
    take(journal, port);
    // Compare the shared identities before a subsequent read clears the mapping.
    applied.push({
      ...journal,
      effects: journal.effects.map((effect) =>
        effect.kind === 'putNode'
          ? {
              ...effect,
              descriptor: {
                ...effect.descriptor,
                logicalId: session.identityMap.resolve(effect.descriptor.logicalId),
              },
            }
          : effect
      ),
    });
  };
  await settle();
  const authorWork = countSessionWork(bob);
  const receiverWork = countSessionWork(alice);
  const start = modulePasses();
  return {
    alice,
    bob,
    author,
    applied,
    ledger: () => {
      const all = difference(modulePasses(), start);
      return {
        author: { ...authorWork },
        receiver: { ...receiverWork },
        unowned: difference(difference(all, authorWork), receiverWork),
      };
    },
    install: (act) => {
      pause();
      harness.apply(alice, [
        { op: 'insertText', paragraphId: harness.paragraphIdAt(alice, 0), offset: 0, text: 'A ' },
      ]);
      let ran = false;
      const thrown: unknown[] = [];
      author.onNextInstall(() => {
        ran = true;
        try {
          act();
        } catch (error) {
          thrown.push(error);
        }
      });
      try {
        resume();
      } catch (error) {
        thrown.push(error);
      }
      if (thrown.length > 1) throw new AggregateError(thrown, 'the listener and the install threw');
      if (thrown.length > 0) throw thrown[0];
      if (!ran) throw new Error('the listener did not run inside the install');
    },
  };
}

/** The view a session builds from shared state, without the document its editor holds. */
export function readView(peer: Peer): OoxmlPackage {
  const view = internalsOf(peer).materializer.current();
  if (!view.ok) throw new Error(`no view: ${view.code}`);
  return view.package;
}

/** Owned by `document-session.ts`. The cold read uses the same shared blobs. */
const BLOBS_KEY = 'docx-package-blobs-v1';

/** The package a new replica builds from a copy of `source`, with no cache and no listener. */
export function coldPackage(source: Y.Doc): OoxmlPackage {
  const copy = recordsCopy(source);
  const registry = new DocumentRegistry(copy);
  registry.rebuildDerivedIndexes();
  const shared = copy.getMap<Uint8Array>(BLOBS_KEY);
  const blobs: BlobBytesStore = {
    get: (digest) => shared.get(digest) ?? null,
    put: () => {
      throw new Error('a cold read never writes');
    },
  };
  const materializer = new PackageMaterializer(registry, blobs);
  try {
    const result = materializer.rebuildFull();
    if (!result.ok) throw new Error(`cold read failed: ${result.code}`);
    return result.package;
  } finally {
    materializer.destroy();
    registry.destroy();
    copy.destroy();
  }
}
