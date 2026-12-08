/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/** What `paragraph-text-follow.ts` reads from one text's identities. */
import { parseClientClock } from './identity.ts';
import { identityRuns, type IdentityRun } from './paragraph-identity-index.ts';
import { isCopyAt, type Identity, type TextIdentities } from './paragraph-text-identity.ts';

/** The identities of the copies one text holds: moved, or put back by an undo. */
export function copiesIn(identities: TextIdentities): Set<Identity> {
  const copies = new Set<Identity>();
  identities.ids.forEach((id, position) => {
    if (id !== null && isCopyAt(identities, position)) {
      copies.add(id);
    }
  });
  return copies;
}

/**
 * The identities whose showing decides where a source's following text goes: its own
 * characters, which follow only while no copy of them shows, and the characters it was
 * typed after or copied after.
 */
export function dependencyRuns(identities: TextIdentities): IdentityRun[] {
  const runs = identityRuns(identities).map((run) => ({ ...run, kind: 'original' as const }));
  const add = (identity: Identity): void => {
    const parsed = parseClientClock(identity);
    if (parsed)
      runs.push({
        client: parsed.client,
        start: parsed.clock,
        end: parsed.clock + 1,
        kind: 'original',
      });
  };
  for (const anchors of identities.anchors)
    for (const anchor of anchors ?? []) add(anchor.identity);
  for (const copied of identities.copiedAfter) for (const identity of copied ?? []) add(identity);
  return runs;
}
