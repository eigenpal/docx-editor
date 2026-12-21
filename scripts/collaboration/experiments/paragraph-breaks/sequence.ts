// A local experiment for one contiguous run of plain w:p elements (CT_P,
// ECMA-376 Part 1 §17.3.1.22). No production schema, editor, or migration code.
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { play, type Edit, type Scenario } from './cases.ts';

export type Mode = 'erase' | 'retain';
export type Delivery = 'normal' | 'reverse-duplicate' | 'merged';

export function seed(paragraphs: readonly string[]): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 10;
  const text = doc.getText('text');
  doc.transact(() => {
    paragraphs.forEach((value, i) => {
      if (i) text.insertEmbed(text.length, { break: 'seed/' + i });
      if (value) text.insert(text.length, value);
    });
  });
  const result = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return result;
}

interface Paragraph {
  readonly preceding: { id: string; index: number } | null;
  readonly start: number;
  content: string;
  // UTF-16 offsets for the short synthetic ASCII fixtures only.
  positions: number[];
  hidden: Map<number, string | null>;
}

/** One isolated writer. Update delivery and local undo use real Yjs transactions. */
export class Writer {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText('text');
  readonly joins = this.doc.getMap<string>('joins');
  private readonly restored = this.doc.getMap<string[]>('restored');
  private readonly history: Y.UndoManager;
  private serial = 0;
  private readonly outbox: Uint8Array[] = [];

  constructor(
    readonly id: number,
    bytes: Uint8Array,
    readonly mode: Mode
  ) {
    this.doc.clientID = id;
    Y.applyUpdate(this.doc, bytes, 'relay');
    this.history = new Y.UndoManager([this.text, this.joins, this.restored], {
      trackedOrigins: new Set([id]),
      captureTimeout: 0,
    });
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === id || origin === this.history) this.outbox.push(update);
    });
  }

  close() {
    this.history.destroy();
    this.doc.destroy();
  }

  // This intentionally simple reader scans the flow. It cannot serve an editor hot path.
  private read(): Paragraph[] {
    const restored = new Set([...this.restored.values()].flat());
    const hidden = new Set(
      [...this.joins].filter(([key]) => !restored.has(key)).map(([, id]) => id)
    );
    const paragraphs: Paragraph[] = [
      { preceding: null, start: 0, content: '', positions: [], hidden: new Map() },
    ];
    let index = 0;
    for (const { insert } of this.text.toDelta()) {
      if (typeof insert === 'string') {
        const last = paragraphs.at(-1)!;
        last.content += insert;
        for (let i = 0; i < insert.length; i++) last.positions.push(index++);
      } else {
        assert.equal(typeof insert?.break, 'string');
        if (!hidden.has(insert.break)) {
          paragraphs.push({
            preceding: { id: insert.break, index },
            start: index + 1,
            content: '',
            positions: [],
            hidden: new Map(),
          });
        } else {
          const last = paragraphs.at(-1)!;
          const at = last.content.length;
          last.hidden.set(at, last.hidden.has(at) ? null : insert.break);
        }
        index++;
      }
    }
    return paragraphs;
  }

  paragraphs() {
    return this.read().map((p) => p.content);
  }

  apply(edit: Edit) {
    const p = this.read()[edit[1]];
    assert(p, 'Unknown paragraph');
    this.history.stopCapturing();
    this.doc.transact(() => {
      if (edit[0] === 'join') {
        const boundary = p.preceding;
        assert(boundary, 'No preceding paragraph');
        if (this.mode === 'erase') this.text.delete(boundary.index, 1);
        // Each contributor owns its join. Undo removes only that contribution.
        else this.joins.set(this.id + '/' + ++this.serial, boundary.id);
        return;
      }
      const offset = edit[2];
      assert(offset >= 0 && offset <= p.content.length);
      const index = offset === 0 ? p.start : p.positions[offset - 1]! + 1;
      if (edit[0] === 'type') this.text.insert(index, edit[3]);
      else if (edit[0] === 'split') {
        const key = this.id + '/' + ++this.serial;
        // A single hidden break also identifies a gap at the paragraph edge.
        // Cancel only the joins seen here. A later join can still hide it.
        const boundary = p.hidden.get(offset);
        if (boundary) {
          this.restored.set(
            key,
            [...this.joins].filter(([, id]) => id === boundary).map(([id]) => id)
          );
        } else this.text.insertEmbed(index, { break: key });
      } else {
        assert(offset > 0);
        this.text.delete(index - 1, 1);
      }
    }, this.id);
  }

  bold(row: number, offset: number) {
    const index = this.read()[row]?.positions[offset];
    assert(index !== undefined);
    this.history.stopCapturing();
    this.doc.transact(() => this.text.format(index, 1, { bold: true }), this.id);
  }

  boldText() {
    let bold = '';
    for (const { insert, attributes } of this.text.toDelta()) {
      if (typeof insert === 'string' && attributes?.bold) bold += insert;
    }
    return bold;
  }

  undo() {
    assert(this.history.undo(), 'Nothing to undo');
  }

  redo() {
    assert(this.history.redo(), 'Nothing to redo');
  }

  deliver(other: Writer, delivery: Delivery) {
    const updates = this.outbox.splice(0);
    if (!updates.length) return;
    if (delivery === 'merged') Y.applyUpdate(other.doc, Y.mergeUpdates(updates), 'relay');
    else {
      if (delivery === 'reverse-duplicate') updates.reverse();
      for (const update of updates) {
        Y.applyUpdate(other.doc, update, 'relay');
        if (delivery === 'reverse-duplicate') Y.applyUpdate(other.doc, update, 'relay');
      }
    }
  }
}

export function replay(
  scenario: Scenario,
  ids: { alice: number; bob: number },
  mode: Mode,
  delivery: Delivery
) {
  const bytes = seed(scenario.seed);
  const a = new Writer(ids.alice, bytes, mode);
  const b = new Writer(ids.bob, bytes, mode);
  const checkpoint = () => {
    a.deliver(b, delivery);
    b.deliver(a, delivery);
    const late = new Writer(9, Y.encodeStateAsUpdate(a.doc), mode);
    try {
      const shown = a.paragraphs();
      assert.deepEqual(b.paragraphs(), shown, 'Live readers differ');
      assert.deepEqual(late.paragraphs(), shown, 'Late reader differs');
      return shown;
    } finally {
      late.close();
    }
  };
  try {
    const { ready, result } = play(
      scenario,
      (edit) => a.apply(edit),
      (edit) => b.apply(edit),
      (to) => {
        const [sender, recipient] = to === 'alice' ? [b, a] : [a, b];
        sender.deliver(recipient, delivery);
        return recipient.paragraphs();
      }
    );
    if (!ready) return result;
    const joined = checkpoint();
    b.undo();
    const undone = checkpoint();
    b.redo();
    const redone = checkpoint();
    return { ...result, joined, undone, redone };
  } finally {
    a.close();
    b.close();
  }
}
