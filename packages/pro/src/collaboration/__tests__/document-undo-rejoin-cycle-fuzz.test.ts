/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Seeded join and undo cycles over paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22). Bob
// joins two paragraphs with Backspace or Delete, Alice types a character at the start, inside,
// or at the end of the joined text, and Bob undoes the join, sometimes with a redo and a second
// undo between. After one to three cycles, Bob types `Z` over a range across three paragraphs,
// which deletes the range and joins its edge paragraphs (Backspace or Delete over a range from
// inside a paragraph keeps them apart, #2400). Alice types in the joined paragraph, and Bob
// undoes that step too. In other seeds, Alice types and Bob
// undoes while the replicas are apart. A typed character always stays after the character it
// was typed after, so each step has one expected text. Both replicas converge at each step, and
// a late joiner and a saved copy read the same paragraphs. Set UNDO_REJOIN_CYCLE_FUZZ_CASES to
// run more seeds.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, nodeText, walk, zipDocument } from './document-peer-support.ts';
import { loadPackage, packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;

const CASES = Number(process.env.UNDO_REJOIN_CYCLE_FUZZ_CASES ?? 24);

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

function random(seed: number): (limit: number) => number {
  let state = seed >>> 0 || 1;
  return (limit) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** The text of each paragraph of the main story. */
function texts(pkg: OoxmlPackage): string[] {
  const found: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found;
}

/**
 * What the paragraphs hold, character by character. Each character has an ID, so a model undo
 * puts back the paragraphs as they were and puts each character typed since after the
 * character it was typed after.
 */
interface Char {
  readonly id: number;
  readonly char: string;
}
type Model = Char[][];
interface Typed extends Char {
  /** The character it was typed after. */
  readonly after: number;
}

class Story {
  private nextId = 0;
  paragraphs: Model;
  /** Characters typed so far, in typing order. */
  private readonly typed: Typed[] = [];

  constructor(initial: readonly string[]) {
    this.paragraphs = initial.map((text) => [...text].map((char) => this.char(char)));
  }

  private char(char: string): Char {
    return { id: this.nextId++, char };
  }

  texts(): string[] {
    return this.paragraphs.map((chars) => chars.map((c) => c.char).join(''));
  }

  snapshot(): { readonly paragraphs: Model; readonly typed: number } {
    return { paragraphs: this.paragraphs.map((chars) => [...chars]), typed: this.typed.length };
  }

  /** Delete from `[p0, o0]` to `[p1, o1]`; the rest of `p1` joins `p0`. */
  deleteRange(p0: number, o0: number, p1: number, o1: number): void {
    const joined = [...this.paragraphs[p0]!.slice(0, o0), ...this.paragraphs[p1]!.slice(o1)];
    this.paragraphs.splice(p0, p1 - p0 + 1, joined);
  }

  /** Type `char` over `[p0, o0]` to `[p1, o1]`: delete and join, then insert at the join. */
  typeOver(p0: number, o0: number, p1: number, o1: number, char: string): void {
    this.deleteRange(p0, o0, p1, o1);
    this.paragraphs[p0]!.splice(o0, 0, this.char(char));
  }

  type(paragraph: number, offset: number, char: string): void {
    const chars = this.paragraphs[paragraph]!;
    const typed: Typed = { ...this.char(char), after: chars[offset - 1]!.id };
    chars.splice(offset, 0, typed);
    this.typed.push(typed);
  }

  /** Undo back to `before`, keeping each character typed since after its anchor. */
  undo(before: ReturnType<Story['snapshot']>): void {
    const paragraphs = before.paragraphs.map((chars) => [...chars]);
    for (const typed of this.typed.slice(before.typed)) {
      const at = paragraphs.findIndex((chars) => chars.some((c) => c.id === typed.after));
      const chars = paragraphs[at]!;
      chars.splice(chars.findIndex((c) => c.id === typed.after) + 1, 0, typed);
    }
    this.paragraphs = paragraphs;
  }
}

/** Where Alice types in joined text: at the join point, inside the joined text, or at its end. */
const PLACES = ['start', 'middle', 'end'] as const;
type Place = (typeof PLACES)[number];

function offsetFor(place: Place, joinPoint: number, length: number): number {
  if (place === 'start') return joinPoint;
  if (place === 'end') return length;
  return Math.min(length, joinPoint + 1 + Math.floor((length - joinPoint) / 2));
}

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    const harness = createPeerHarness(
      `undo-rejoin-cycle-fuzz-${order.alice}`,
      { offlineEditing: true },
      order
    );
    const editors: Editor[] = [];
    afterEach(() => {
      for (const editor of editors.splice(0)) editor.destroy();
      harness.cleanup();
      setSystemTime();
    });

    async function peers(initial: readonly string[]) {
      const pair = await harness.pair(zipDocument(`${initial.map(p).join('')}<w:sectPr/>`));
      const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
        peer.detach();
        const editor = createDocxEditor({
          container: document.createElement('div'),
          document: peer.room.document,
          modules: [collaborationModule({ session: peer.room.session })],
        });
        editors.push(editor);
        return editor;
      }) as [Editor, Editor];
      const flush = () => {
        pair.alice.room.session.flushPendingJournals();
        pair.bob.room.session.flushPendingJournals();
      };
      return { pair, alice, bob, flush };
    }

    function select(editor: Editor, paragraph: number, offset: number, to?: [number, number]) {
      const ids = editor.surface!.session.paragraphIds();
      editor.surface!.setSelection({
        anchor: { paragraphId: ids[paragraph]!, offset },
        head: { paragraphId: ids[to?.[0] ?? paragraph]!, offset: to?.[1] ?? offset },
      });
    }

    for (let seed = 1; seed <= CASES; seed += 1) {
      const next = random(seed * 7919 + order.alice);
      const apart = seed % 3 === 0;
      test(`seed ${seed}${apart ? ' (apart)' : ''}`, async () => {
        const initial = ['Alpha', 'Inside', 'Omega'];
        const story = new Story(initial);
        const { pair, alice, bob, flush } = await peers(initial);
        const steps: string[] = [];
        const expectBoth = (step: string) => {
          steps.push(step);
          flush();
          const label = steps.join(' > ');
          expect(packageFingerprint(alice.surface!.session.currentPackage()), label).toBe(
            packageFingerprint(bob.surface!.session.currentPackage())
          );
          expect(texts(alice.surface!.session.currentPackage()), label).toEqual(story.texts());
        };
        /** Alice types and Bob undoes, connected or apart and then synchronized. */
        const typeThenUndo = (type: () => void, undo: () => void) => {
          if (!apart) {
            type();
            expectBoth('alice types');
            later();
            undo();
            return;
          }
          pair.pause();
          type();
          later();
          undo();
          flush();
          pair.resume();
        };
        const typedChars = ['!', '?', '#', '%'];
        const cycles = 1 + next(3);
        for (let cycle = 0; cycle < cycles; cycle += 1) {
          later();
          const before = story.snapshot();
          const joinPoint = story.paragraphs[1]!.length;
          const backspace = next(2) === 0;
          if (backspace) {
            select(bob, 2, 0);
            bob.surface!.deleteBackward();
          } else {
            select(bob, 1, joinPoint);
            bob.surface!.deleteForward();
          }
          story.deleteRange(1, joinPoint, 2, 0);
          expectBoth(`cycle ${cycle} join with ${backspace ? 'Backspace' : 'Delete'}`);
          const types = next(4) !== 0;
          const place = PLACES[next(PLACES.length)]!;
          const cycleRedo = next(3) === 0;
          later();
          const char = typedChars[cycle]!;
          const offset = offsetFor(place, joinPoint, story.paragraphs[1]!.length);
          typeThenUndo(
            () => {
              if (!types) return;
              select(alice, 1, offset);
              alice.surface!.type(char);
              story.type(1, offset, char);
            },
            () => expect(bob.exec({ type: 'undo' }).ok).toBe(true)
          );
          const joined = story.texts();
          story.undo(before);
          expectBoth(`cycle ${cycle} undo (${types ? `typed ${place}` : 'no typing'})`);
          if (cycleRedo) {
            later();
            expect(bob.exec({ type: 'redo' }).ok).toBe(true);
            flush();
            expect(texts(alice.surface!.session.currentPackage()), steps.join(' > ')).toEqual(
              joined
            );
            later();
            expect(bob.exec({ type: 'undo' }).ok).toBe(true);
            expectBoth(`cycle ${cycle} redo and undo`);
          }
        }
        // Bob types over a range from inside the first paragraph to inside the last one. Alice
        // types before `Z` at the join point, or after it in the joined text.
        later();
        const before = story.snapshot();
        const from = 1 + next(story.paragraphs[0]!.length - 1);
        const to = 1 + next(story.paragraphs[2]!.length - 1);
        select(bob, 0, from, [2, to]);
        bob.surface!.type('Z');
        story.typeOver(0, from, 2, to, 'Z');
        expectBoth(`type over [0,${from}]-[2,${to}]`);
        const place = PLACES[next(PLACES.length)]!;
        const offset = offsetFor(place, from, story.paragraphs[0]!.length);
        later();
        typeThenUndo(
          () => {
            select(alice, 0, offset);
            alice.surface!.type('X');
            story.type(0, offset, 'X');
          },
          () => expect(bob.exec({ type: 'undo' }).ok).toBe(true)
        );
        const deleted = story.texts();
        story.undo(before);
        expectBoth(`undo type over (typed ${place})`);
        if (next(2) === 0) {
          later();
          expect(bob.exec({ type: 'redo' }).ok).toBe(true);
          flush();
          expect(texts(alice.surface!.session.currentPackage()), steps.join(' > ')).toEqual(
            deleted
          );
          later();
          expect(bob.exec({ type: 'undo' }).ok).toBe(true);
          expectBoth('redo and undo type over');
        }
        // A replica that joins later and a saved copy read the same paragraphs.
        const carol = await harness.join(pair.bob, 'carol');
        expect(texts(harness.packageOf(carol)), steps.join(' > ')).toEqual(story.texts());
        const saved = writeOoxmlPackage(alice.surface!.session.currentPackage());
        expect(texts(loadPackage(saved)), steps.join(' > ')).toEqual(story.texts());
      });
    }
  });
}
