// Costly reference model for one retained break and synthetic ASCII. Each letter
// gets a stable identity. One Yjs item can have a different ID after restoration.
// This deliberately uses individual atoms and full reads. It is not a room schema.
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { replayHistory, type HistoryCase } from './history.ts';

type Atom = { id: string; value: string };
const breakId = 'seed/break';

function sample() {
  const doc = new Y.Doc();
  doc.clientID = 10;
  doc.getArray<Atom>('flow').push([
    { id: 'seed/0', value: 'A' },
    { id: breakId, value: '' },
  ]);
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return bytes;
}

class ObservedText {
  private readonly doc = new Y.Doc();
  private readonly flow = this.doc.getArray<Atom>('flow');
  private readonly joins = this.doc.getMap<string>('joins');
  private readonly edits = this.doc.getMap<string[]>('edits');
  private readonly marks = this.doc.getMap<boolean>('bold');
  private readonly history: Y.UndoManager;
  private serial = 0;

  constructor(
    private readonly actor: number,
    bytes: Uint8Array
  ) {
    this.doc.clientID = actor;
    Y.applyUpdate(this.doc, bytes, 'relay');
    this.history = new Y.UndoManager([this.flow, this.joins, this.edits, this.marks], {
      trackedOrigins: new Set([actor]),
      captureTimeout: 0,
    });
  }

  private key() {
    return this.actor + '/' + ++this.serial;
  }

  private read() {
    const atoms = this.flow.toArray();
    const boundary = atoms.findIndex((a) => a.id === breakId);
    assert(boundary >= 0);
    const joined = this.joins.size > 0;
    const observed = new Set([...this.edits.values()].flat());
    const rows: number[][] = joined ? [[]] : [[], []];
    atoms.forEach((atom, i) => {
      if (i === boundary) return;
      rows[joined || i < boundary || observed.has(atom.id) ? 0 : 1]!.push(i);
    });
    return { atoms, rows, boundary, joined };
  }

  paragraphs() {
    const { atoms, rows } = this.read();
    return rows.map((row) => row.map((position) => atoms[position]!.value).join(''));
  }

  join() {
    assert(!this.joins.size);
    this.doc.transact(() => this.joins.set(this.key(), breakId), this.actor);
  }

  type(row: number, offset: number, value: string) {
    const { atoms, rows, boundary, joined } = this.read();
    const positions = rows[row];
    assert(positions && offset >= 0 && offset <= positions.length);
    assert(/^[!-~]+$/.test(value));
    const index = offset ? positions[offset - 1]! + 1 : row ? boundary + 1 : 0;
    const key = this.key();
    const added = Array.from(value, (character, i) => ({ id: key + '/' + i, value: character }));
    this.doc.transact(() => {
      this.flow.insert(index, added);
      // Each edit owns its own observations. Undo withdraws that edit's contribution
      // alone. A later edit to the restored left paragraph can still follow a letter
      // physically stored on the right, even when unseen text sorts before it.
      // Only a continuation of the right span claims it. Prefix typing and
      // typing at the left edge do not claim a span merely because it is visible.
      const keep =
        joined && index > boundary
          ? positions.filter((i) => i > boundary).map((i) => atoms[i]!.id)
          : [];
      if (row === 0 && index > boundary) keep.push(...added.map((a) => a.id));
      if (keep.length) this.edits.set(key, keep);
    }, this.actor);
  }

  erase(row: number, offset: number) {
    const index = this.read().rows[row]?.[offset - 1];
    assert(index !== undefined);
    this.doc.transact(() => this.flow.delete(index, 1), this.actor);
  }

  bold(row: number, offset: number) {
    const { rows, atoms } = this.read();
    const index = rows[row]?.[offset];
    assert(index !== undefined);
    this.doc.transact(() => this.marks.set(atoms[index]!.id, true), this.actor);
  }

  boldText() {
    const { rows, atoms } = this.read();
    return rows
      .flat()
      .map((i) => atoms[i]!)
      .filter((atom) => this.marks.get(atom.id))
      .map((atom) => atom.value)
      .join('');
  }

  undo() {
    assert(this.history.undo());
  }

  redo() {
    assert(this.history.redo());
  }

  bytes() {
    return Y.encodeStateAsUpdate(this.doc);
  }

  receive(other: ObservedText) {
    Y.applyUpdate(this.doc, other.bytes(), 'relay');
  }

  close() {
    this.history.destroy();
    this.doc.destroy();
  }
}

export async function checkObservedText(
  scenario: HistoryCase,
  recordOrder?: (text: string) => void
) {
  const bytes = sample();
  const a = new ObservedText(scenario.alice, bytes);
  const b = new ObservedText(scenario.bob, bytes);
  const c = new ObservedText(scenario.carol, bytes);
  try {
    return await replayHistory(
      scenario,
      a,
      b,
      c,
      (from, to) => to.receive(from),
      async (readers, bold) => {
        const first = readers[0]!;
        const fresh = new ObservedText(9, first.bytes());
        try {
          const paragraphs = first.paragraphs();
          for (const reader of [...readers, fresh]) {
            assert.deepEqual(reader.paragraphs(), paragraphs);
            assert.equal(reader.boldText(), bold ?? '');
          }
          return paragraphs;
        } finally {
          fresh.close();
        }
      },
      'either',
      recordOrder
    );
  } finally {
    a.close();
    b.close();
    c.close();
  }
}
