/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Following text whose anchor shows only inside another paragraph's following text goes to
// the paragraph that shows that text (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22).
import { describe, expect, test } from 'bun:test';
import type { LogicalId } from '../document/identity.ts';
import type { FollowingText } from '../document/paragraph-text-follow.ts';
import { placeAfterFollowing } from '../document/paragraph-text-follow-chain.ts';
import { MAX_FOLLOW_NESTING } from '../document/paragraph-text-placement.ts';

const id = (value: string) => value as LogicalId;

function piece(source: string, after: string, identities: string[]): FollowingText {
  return {
    source: id(source),
    after,
    before: false,
    positions: identities.map((_, at) => at),
    identities,
    items: identities.map((identity) => `item-${identity}`),
  };
}

function place(
  waiting: { following: FollowingText; after: string[]; adjoins?: true }[],
  incoming: [string, FollowingText[]][]
): [string, string, string][] {
  const placed: [string, string, string][] = [];
  placeAfterFollowing(
    waiting,
    new Map(incoming.map(([target, pieces]) => [id(target), pieces])),
    {
      copyTarget: () => null,
      identitiesOf: (shown) => shown.identities,
      // No other paragraph shows the text.
      shownCopy: () => null,
    },
    (entry, following, target) => placed.push([entry.following.source, following.after, target]),
    () => undefined
  );
  return placed;
}

describe('placeAfterFollowing', () => {
  test('goes after the nearest character another source shows', () => {
    const shown = piece('joined', '1:1', ['1:5', '1:6', '1:7']);
    const waiting = { following: piece('deleted', '9:9', ['1:8']), after: ['9:9', '1:7', '1:6'] };
    expect(place([waiting], [['target', [shown]]])).toEqual([['deleted', '1:7', 'target']]);
  });

  test('stays unplaced when no character it went in after shows', () => {
    const shown = piece('joined', '1:1', ['1:5']);
    const waiting = { following: piece('deleted', '9:9', ['1:8']), after: ['9:9', '4:4'] };
    expect(place([waiting], [['target', [shown]]])).toEqual([]);
  });

  test('does not go after its own text', () => {
    const own = piece('deleted', '1:1', ['1:5']);
    const waiting = { following: piece('deleted', '9:9', ['1:8']), after: ['1:5'] };
    expect(place([waiting], [['target', [own]]])).toEqual([]);
  });

  test('takes the lower paragraph ID when two show the character, whatever the read order', () => {
    const waiting = { following: piece('deleted', '9:9', ['1:8']), after: ['1:5'] };
    for (const incoming of [
      [
        ['b', [piece('one', '1:1', ['1:5'])]],
        ['a', [piece('two', '1:1', ['1:5'])]],
      ],
      [
        ['a', [piece('two', '1:1', ['1:5'])]],
        ['b', [piece('one', '1:1', ['1:5'])]],
      ],
    ] as [string, FollowingText[]][][]) {
      expect(place([waiting], incoming)).toEqual([['deleted', '1:5', 'a']]);
    }
  });

  test('goes with the piece it stands behind when no character it went in after shows', () => {
    const at = (start: number, following: FollowingText) => ({
      ...following,
      positions: following.positions.map((position) => position + start),
    });
    const shown = piece('deleted', '1:1', ['1:5', '1:6']);
    const typed = { following: at(2, piece('deleted', '9:9', ['1:7'])), after: ['9:9'] };
    const next = { following: at(3, piece('deleted', '9:8', ['1:8'])), after: ['9:8'] };
    const adjoining = [
      { ...typed, adjoins: true as const },
      { ...next, adjoins: true as const },
    ];
    const incoming: [string, FollowingText[]][] = [['target', [shown]]];
    expect(place(adjoining, incoming)).toEqual([
      ['deleted', '1:1', 'target'],
      ['deleted', '1:1', 'target'],
    ]);
    // Without `adjoins`, or with a gap between them, it stays unplaced.
    expect(place([typed], incoming)).toEqual([]);
    expect(place([adjoining[1]!], incoming)).toEqual([]);
  });

  test('follows a piece placed the same way, and stops at the nesting limit', () => {
    const shown = piece('joined', '1:1', ['1:0']);
    const chain = Array.from({ length: MAX_FOLLOW_NESTING + 2 }, (_, at) => ({
      following: piece(`deleted-${at}`, '9:9', [`2:${at}`]),
      after: [at === 0 ? '1:0' : `2:${at - 1}`],
    }));
    const placed = place([...chain].reverse(), [['target', [shown]]]);
    expect(placed.length).toBe(MAX_FOLLOW_NESTING);
    expect(placed.every(([, , target]) => target === 'target')).toBe(true);
  });
});
