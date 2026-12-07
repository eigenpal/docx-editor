// The faces that earlier font origins declared but failed to load, for the origins after them.
//
// An origin that fills the gaps of a family (`standInFontResolver`) points each face that the
// family lacks at its nearest face. A face that failed to load is not such a gap: bold (`w:b`,
// `CT_OnOff`, ECMA-376 Part 1, §17.3.2.1) selects the bold face, so a failed regular face must
// not draw in it. The composition therefore tells each origin which faces failed before it.
// The list travels in a side table keyed by the request object, so the public request type
// does not change.

import type { FontFaceRequest, FontSourceSubstitution } from '../contracts/editor.ts';
import { fontRequestKey } from './font-resource.ts';
import { wellFormedFace } from './served-font-families.ts';

const failedByRequest = new WeakMap<object, readonly FontFaceRequest[]>();

/** The key of the composition's source faces (`faceKey` in `font-resolver.ts`). */
const key = (face: FontFaceRequest): string =>
  `${face.family.trim().toLowerCase()} ${face.weight} ${face.style}`;

type Substitution = Pick<FontSourceSubstitution, 'from' | 'to'>;

/** The failed faces of one composition (`composeFontOrigins`). */
export interface FailedOriginFaces {
  /**
   * Record the face of `cause`, when the cause names one: a per-face load failure or a dropped
   * source carries its face as `request`. Causes are host-supplied, so a malformed one is
   * ignored and the count is bounded.
   */
  note(cause: unknown): void;
  /** Attach the failed faces to the request that the next origin receives. */
  attach<T extends object>(request: T): T;
  /**
   * Release each committed substitution whose target face failed to load and has no bytes, so
   * a later origin can answer for its face. A document names `Calibri`, and the file that did
   * not load is `Carlito`: the `Calibri` face failed with it. The substitution itself stays
   * until a later origin replaces it (`replaced`): a later origin can still supply the target.
   */
  release(
    substitutions: readonly Substitution[],
    sourceFaces: ReadonlyMap<string, unknown>,
    committed: Set<string>
  ): void;
  /** `substitutions` without the released ones that `answer` replaces. */
  replaced<T extends Substitution>(substitutions: T[], answer: readonly Substitution[]): T[];
  /** The failed faces recorded so far. */
  faces(): readonly FontFaceRequest[];
}

export function failedOriginFaceLedger(): FailedOriginFaces {
  const failed = new Map<string, FontFaceRequest>();
  /** The released faces, by `fontRequestKey`. */
  const released = new Set<string>();
  return {
    note(cause) {
      if (failed.size >= 1024 || typeof cause !== 'object' || cause === null) return;
      const face = wellFormedFace((cause as { readonly request?: unknown }).request);
      if (face && !failed.has(key(face))) failed.set(key(face), face);
    },
    attach(request) {
      if (failed.size > 0) failedByRequest.set(request, [...failed.values()]);
      return request;
    },
    release(substitutions, sourceFaces, committed) {
      if (failed.size === 0) return;
      for (const { from, to } of substitutions) {
        if (!failed.has(key(to)) || sourceFaces.has(key(to))) continue;
        released.add(fontRequestKey(from));
        committed.delete(fontRequestKey(from));
        if (!failed.has(key(from))) failed.set(key(from), from);
      }
    },
    replaced(substitutions, answer) {
      if (released.size === 0) return substitutions;
      const again = new Set(
        answer.map((one) => fontRequestKey(one.from)).filter((one) => released.has(one))
      );
      return again.size === 0
        ? substitutions
        : substitutions.filter((one) => !again.has(fontRequestKey(one.from)));
    },
    faces: () => [...failed.values()],
  };
}

/** The faces that origins before this one failed to load. Empty outside a composition. */
export function failedOriginFaces(request: object): readonly FontFaceRequest[] {
  return failedByRequest.get(request) ?? [];
}
