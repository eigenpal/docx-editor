/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text typed into an empty paragraph while a peer joins that paragraph into the one before it
// (#2947). The join moves no character of the empty paragraph, so typed text has nothing to
// follow. The joining edit records a boundary, and all replicas show the text there.
// Both a deletion and the rejection of an inserted paragraph mark can join paragraphs
// (w:pPr/w:rPr/w:ins, CT_TrackChange, ECMA-376 Part 1 §17.13.5.20), also before a table.
import { expect, test } from 'bun:test';
import {
  MAX_JOIN_SEQUENCE,
  NODE_JOINED_AFTER_FIELD,
  PACKAGE_NODES_KEY,
  nodeRecordJoinedAfter,
} from '../document/schema';
import * as Y from 'yjs';
import {
  ORDERS,
  THREE_PEER_ORDERS,
  type Order,
  type Room,
  registerEditorDOM,
  paragraphs,
  room,
  lines,
  queue,
  savedXml,
  converged,
  caret,
  typeAt,
  joinAfter,
  undoRedo,
} from './document-empty-join-support';

registerEditorDOM();

for (const order of Object.keys(ORDERS) as Order[]) {
  const remove = (editor: Room['alice'], offset: number) => {
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: offset + 1 },
    });
    expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
  };

  test(`${order}: deleting different repeated letters removes both after a join`, async () => {
    const r = await room(order, ['A', '', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 1, 0, 'XX'),
        () => joinAfter(r.bob, 0)
      );
      expect(await converged(r)).toEqual(['AXX', 'D']);
      r.concurrently(
        () => remove(r.alice, 1),
        () => remove(r.bob, 2)
      );
      expect(await converged(r)).toEqual(['A', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: edits after deleting the anchor return to the right on undo`, async () => {
    const r = await room(order, ['A', '', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 1, 0, 'XY'),
        () => joinAfter(r.bob, 0)
      );
      remove(r.alice, 0);
      r.sync();
      expect(await converged(r)).toEqual(['XY', 'D']);
      typeAt(r.alice, 0, 1, '!');
      r.sync();
      expect(await converged(r)).toEqual(['X!Y', 'D']);
      await undoRedo(r, ['', 'X!Y', 'D'], ['X!Y', 'D']);
    } finally {
      r.close();
    }
  });

  for (const empty of ['<w:r/>', '<w:r><w:t/></w:r>']) {
    test(`${order}: an empty run keeps offline typing through a join and undo: ${empty}`, async () => {
      const r = await room(
        order,
        [],
        false,
        paragraphs(['A']) + '<w:p>' + empty + '</w:p>' + paragraphs(['D'])
      );
      try {
        r.concurrently(
          () => typeAt(r.alice, 1, 0, 'X'),
          () => joinAfter(r.bob, 0)
        );
        expect(await converged(r)).toEqual(['AX', 'D']);
        await undoRedo(r, ['A', 'X', 'D'], ['AX', 'D']);
      } finally {
        r.close();
      }
    });
  }

  test(`${order}: text typed into an empty paragraph a peer deletes the break before shows`, async () => {
    const r = await room(order, ['First', 'Second', '', 'Third']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => joinAfter(r.bob, 1)
      );
      expect(await converged(r)).toEqual(['First', 'SecondX', 'Third']);
      await undoRedo(r, ['First', 'Second', 'X', 'Third'], ['First', 'SecondX', 'Third']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into an empty paragraph a peer backspaces into the one before shows`, async () => {
    const r = await room(order, ['First', 'Second', '', 'Third']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => {
          caret(r.bob, 2, 0);
          r.bob.surface!.deleteBackward();
        }
      );
      expect(await converged(r)).toEqual(['First', 'SecondX', 'Third']);
      await undoRedo(r, ['First', 'Second', 'X', 'Third'], ['First', 'SecondX', 'Third']);
    } finally {
      r.close();
    }
  });

  // Undo restores both sides of the break, including edits made after the join.
  for (const [label, edit, edited, restored] of [
    ['before the joined paragraph', (r: Room) => typeAt(r.alice, 0, 0, '!'), '!AXY', ['!A', 'XY']],
    ['inside the typed text', (r: Room) => typeAt(r.alice, 0, 2, '!'), 'AX!Y', ['A', 'X!Y']],
  ] as const)
    for (const concurrent of [false, true])
      test(`${order}: an edit ${label} returns to its side on undo${concurrent ? ', made while the undo is under way' : ''}`, async () => {
        const r = await room(order, ['A', '', 'D']);
        try {
          r.concurrently(
            () => typeAt(r.alice, 1, 0, 'XY'),
            () => joinAfter(r.bob, 0)
          );
          expect(await converged(r)).toEqual(['AXY', 'D']);
          const undo = () => expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
          if (concurrent) r.concurrently(() => edit(r), undo);
          else {
            edit(r);
            r.sync();
            undo();
            r.sync();
          }
          expect(await converged(r)).toEqual([...restored, 'D']);
          expect(r.bob.exec({ type: 'redo' }).ok).toBe(true);
          r.sync();
          expect(await converged(r)).toEqual([edited, 'D']);
        } finally {
          r.close();
        }
      });

  test(`${order}: a later join of the next paragraph adds its text after the typed text`, async () => {
    const r = await room(order, ['A', '', 'B', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 1, 0, 'XY'),
        () => {
          joinAfter(r.bob, 0);
          joinAfter(r.bob, 0);
        }
      );
      expect(await converged(r)).toEqual(['AXYB', 'D']);
      await undoRedo(r, ['AXY', 'B', 'D'], ['AXYB', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: a later join of the paragraph that shows the typed text takes it along`, async () => {
    const r = await room(order, ['A', 'B', '', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => {
          joinAfter(r.bob, 1);
          joinAfter(r.bob, 0);
        }
      );
      expect(await converged(r)).toEqual(['ABX', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: joins by two participants keep the order of text a third typed offline`, async () => {
    const r = await room(order, ['A', '', '', 'D'], true);
    try {
      const carol = r.carol!;
      typeAt(carol, 1, 0, 'X');
      typeAt(carol, 2, 0, 'Y');
      r.sync();
      joinAfter(r.alice, 0);
      r.sync();
      joinAfter(r.bob, 0);
      r.sync();
      r.deliverCarol();
      r.sync();
      expect(await converged(r)).toEqual(['AXY', 'D']);
      expect(lines(carol)).toEqual(['AXY', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into two empty paragraphs a peer joins one by one keeps its order`, async () => {
    const before = Array.from({ length: 8 }, () => 'P');
    const r = await room(order, [...before, 'A', '', '', 'D']);
    try {
      r.concurrently(
        () => {
          typeAt(r.alice, 9, 0, 'X');
          typeAt(r.alice, 10, 0, 'Y');
        },
        () => {
          joinAfter(r.bob, 8);
          joinAfter(r.bob, 8);
        }
      );
      expect(await converged(r)).toEqual([...before, 'AXY', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into a paragraph a peer joins still follows its text`, async () => {
    const r = await room(order, ['First', 'Second', 'Third']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 'Third'.length, '!'),
        () => joinAfter(r.bob, 1)
      );
      expect(await converged(r)).toEqual(['First', 'SecondThird!']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into an empty paragraph whose inserted break a peer rejects shows`, async () => {
    const r = await room(order, ['First', 'Second', 'Third']);
    try {
      expect(r.alice.setEditingMode('suggesting').ok).toBe(true);
      caret(r.alice, 1, 'Second'.length);
      expect(r.alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
      expect(r.alice.setEditingMode('editing').ok).toBe(true);
      r.sync();
      const key = queue(r.bob)[0]!.key;
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => expect(r.bob.rejectReviewItem(key).ok).toBe(true)
      );
      expect(await converged(r)).toEqual(['First', 'SecondX', 'Third']);
      await undoRedo(r, ['First', 'Second', 'X', 'Third'], ['First', 'SecondX', 'Third']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed after a suggested table a peer rejects shows`, async () => {
    const r = await room(order, ['First', 'Second', 'Third']);
    try {
      expect(r.alice.setEditingMode('suggesting').ok).toBe(true);
      caret(r.alice, 1, 'Second'.length);
      const html = '<p>A sentence.</p><table><tbody><tr><td>Cell</td></tr></tbody></table>';
      expect(r.alice.exec({ type: 'paste', html, text: 'A sentence.\nCell' }).ok).toBe(true);
      expect(r.alice.setEditingMode('editing').ok).toBe(true);
      r.sync();
      // First, the sentence, the cell, the paragraph after the table, Third.
      expect(lines(r.alice)).toEqual(['First', 'SecondA sentence.', 'Cell', '', 'Third']);
      r.concurrently(
        () => typeAt(r.alice, 3, 0, 'X'),
        () => expect(r.bob.exec({ type: 'rejectAllRevisions' }).ok).toBe(true)
      );
      expect(await converged(r)).toEqual(['First', 'SecondX', 'Third']);
    } finally {
      r.close();
    }
  });

  test(`${order}: an undo of one of two identical joins keeps the other join's typed text`, async () => {
    const r = await room(order, ['P', 'A', '', 'D'], true);
    try {
      typeAt(r.carol!, 2, 0, 'X');
      r.concurrently(
        () => joinAfter(r.alice, 1),
        () => joinAfter(r.bob, 1)
      );
      joinAfter(r.alice, 0);
      r.sync();
      r.deliverCarol();
      r.sync();
      expect(await converged(r)).toEqual(['PAX', 'D']);
      await undoRedo(r, ['PAX', 'D'], ['PAX', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: a change to a join's anchor alone shows the same text on every replica`, async () => {
    const r = await room(order, ['A', '', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 1, 0, 'X'),
        () => {
          joinAfter(r.bob, 0);
          joinAfter(r.bob, 0);
        }
      );
      expect(await converged(r)).toEqual(['AXD']);
      const nodes = r.aliceRecords.getMap(PACKAGE_NODES_KEY);
      let changed = 0;
      r.aliceRecords.transact(() => {
        nodes.forEach((record) => {
          if (!(record instanceof Y.Map) || !record.has(NODE_JOINED_AFTER_FIELD)) return;
          record.set(NODE_JOINED_AFTER_FIELD, 'oops');
          changed += 1;
        });
      });
      expect(changed).toBe(1);
      r.sync();
      const shown = await converged(r);
      const late = await r.late();
      expect(lines(late)).toEqual(shown);
      expect(await savedXml(late)).toBe(await savedXml(r.alice));
    } finally {
      r.close();
    }
  });

  test(`${order}: joins into an empty paragraph keep the order of text a third typed offline`, async () => {
    const r = await room(order, ['P', '', '', '', 'D'], true);
    try {
      const carol = r.carol!;
      typeAt(carol, 2, 0, 'X');
      typeAt(carol, 3, 0, 'Y');
      caret(r.alice, 2, 0);
      r.alice.surface!.deleteBackward();
      r.sync();
      caret(r.bob, 2, 0);
      r.bob.surface!.deleteBackward();
      r.sync();
      r.deliverCarol();
      r.sync();
      expect(await converged(r)).toEqual(['P', 'XY', 'D']);
      expect(lines(carol)).toEqual(['P', 'XY', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: text typed into a joined paragraph shows before text a later join adds`, async () => {
    const r = await room(order, ['P', 'A', '', 'D'], true);
    try {
      typeAt(r.carol!, 2, 0, 'X');
      r.concurrently(
        () => joinAfter(r.alice, 0),
        () => {
          joinAfter(r.bob, 1);
          joinAfter(r.bob, 1);
        }
      );
      r.deliverCarol();
      r.sync();
      expect(await converged(r)).toEqual(['PAXD']);
    } finally {
      r.close();
    }
  });
}

// A paragraph break can move again before the offline participant returns.
// Check the required order separately from agreement between the live and fresh readers.
for (const order of Object.keys(THREE_PEER_ORDERS) as Order[])
  for (const first of ['alice', 'bob'] as const)
    for (const [action, expected] of [
      ['move', ['PAXY', 'D']],
      ['split', ['P', '', 'AXY', 'D']],
      ['combine empty paragraphs', ['P', 'AXY', 'D']],
    ] as const)
      test(`${order}, deliver to ${first} first: offline typing keeps its position after ${action}`, async () => {
        const r = await room(order, ['P', 'A', '', '', 'D'], true);
        try {
          typeAt(r.carol!, 2, 0, 'X');
          typeAt(r.carol!, 3, 0, 'Y');
          r.sync();
          expect(lines(r.carol!)).toEqual(['P', 'A', 'X', 'Y', 'D']);
          if (action === 'combine empty paragraphs') {
            for (const index of [3, 2]) {
              caret(r.bob, index, 0);
              r.bob.surface!.deleteBackward();
              r.sync();
            }
          } else {
            joinAfter(r.alice, 1);
            r.sync();
            if (action === 'move') joinAfter(r.bob, 0);
            else {
              caret(r.alice, 1, 0);
              expect(r.alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
            }
            r.sync();
            joinAfter(r.bob, action === 'move' ? 0 : 2);
            r.sync();
          }
          r.deliverCarol(first);
          r.sync();
          expect(await converged(r)).toEqual([...expected]);
          expect(lines(r.carol!)).toEqual([...expected]);
          const late = await r.late();
          expect(lines(late)).toEqual([...expected]);
          expect(await savedXml(late)).toBe(await savedXml(r.alice));
          r.deliverCarol(first);
          r.sync();
          expect(await converged(r)).toEqual([...expected]);
        } finally {
          r.close();
        }
      });

for (const order of Object.keys(ORDERS) as Order[]) {
  // Text typed into the first empty paragraph stays before the second paragraph's text.
  // Text joined from a later paragraph follows both, even if the boundary moves again.
  for (const local of ['', 'X'])
    for (const steps of [1, 2, 3])
      test(`${order}: keep ${local}Y in paragraph order through ${steps} Backspace joins`, async () => {
        const r = await room(order, ['P', '', '', 'D']);
        try {
          r.concurrently(
            () => {
              if (local) typeAt(r.alice, 1, 0, local);
              typeAt(r.alice, 2, 0, 'Y');
            },
            () => {
              for (const index of [2, 2, 1].slice(0, steps)) {
                caret(r.bob, index, 0);
                r.bob.surface!.deleteBackward();
                r.sync();
              }
            }
          );
          const states = [
            ['P', local, 'Y', 'D'],
            ['P', local + 'Y', 'D'],
            ['P', local + 'YD'],
            ['P' + local + 'YD'],
          ];
          const joined = states[steps]!;
          expect(await converged(r)).toEqual(joined);
          expect(lines(await r.late())).toEqual(joined);
          await undoRedo(r, states[steps - 1]!, joined);
        } finally {
          r.close();
        }
      });

  test(`${order}: undo the second of two joins through an empty destination`, async () => {
    const r = await room(order, ['A', '', '', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => {
          for (const index of [2, 1]) {
            caret(r.bob, index, 0);
            r.bob.surface!.deleteBackward();
            r.sync();
          }
        }
      );
      expect(await converged(r)).toEqual(['AX', 'D']);
      expect(r.bob.exec({ type: 'undo' }).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['A', 'X', 'D']);
      expect(lines(await r.late())).toEqual(['A', 'X', 'D']);
      expect(r.bob.exec({ type: 'redo' }).ok).toBe(true);
      r.sync();
      expect(await converged(r)).toEqual(['AX', 'D']);
      expect(lines(await r.late())).toEqual(['AX', 'D']);
    } finally {
      r.close();
    }
  });

  test(`${order}: deleting visible joined text keeps it deleted on a fresh read`, async () => {
    const r = await room(order, ['A', '', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 1, 0, 'X'),
        () => joinAfter(r.bob, 0)
      );
      expect(await converged(r)).toEqual(['AX', 'D']);
      caret(r.bob, 0, 2);
      r.bob.surface!.deleteBackward();
      r.sync();
      expect(await converged(r)).toEqual(['A', 'D']);
      expect(lines(await r.late())).toEqual(['A', 'D']);
      await undoRedo(r, ['AX', 'D'], ['A', 'D']);
    } finally {
      r.close();
    }
  });

  for (const prefix of ['A', ''])
    test(`${order}: an unseen edit stays before appended text after deleting the last character of ${prefix}B`, async () => {
      const r = await room(order, [prefix + 'B', '', 'D']);
      try {
        r.concurrently(
          () => typeAt(r.alice, 1, 0, 'X'),
          () => {
            joinAfter(r.bob, 0);
            r.sync();
            caret(r.bob, 0, prefix.length + 1);
            r.bob.surface!.deleteBackward();
            r.sync();
            // A selection from offset zero deletes a whole paragraph. Backspace joins it.
            caret(r.bob, 1, 0);
            r.bob.surface!.deleteBackward();
          }
        );
        expect(await converged(r)).toEqual([prefix + 'XD']);
        expect(lines(await r.late())).toEqual([prefix + 'XD']);
      } finally {
        r.close();
      }
    });

  test(`${order}: an empty destination keeps offline typing before a later join`, async () => {
    const r = await room(order, ['A', '', '', 'D']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => {
          for (let step = 0; step < 2; step++) {
            caret(r.bob, 2, 0);
            r.bob.surface!.deleteBackward();
            r.sync();
          }
        }
      );
      expect(await converged(r)).toEqual(['A', 'XD']);
      expect(lines(await r.late())).toEqual(['A', 'XD']);
      await undoRedo(r, ['A', 'X', 'D'], ['A', 'XD']);
    } finally {
      r.close();
    }
  });

  test(`${order}: a join after deleting a neighboring character keeps unseen typing`, async () => {
    const r = await room(order, ['P', 'AB', '', 'C']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 2, 0, 'X'),
        () => {
          joinAfter(r.bob, 1);
          r.sync();
          caret(r.bob, 1, 2);
          r.bob.surface!.deleteBackward();
          r.sync();
          joinAfter(r.bob, 0);
        }
      );
      expect(await converged(r)).toEqual(['PAX', 'C']);
      expect(lines(await r.late())).toEqual(['PAX', 'C']);
    } finally {
      r.close();
    }
  });
}

// Generate commands independently of the client IDs. A number identifies the original
// paragraph break, even when an earlier command has changed its current index.
function permutations(breaks: readonly number[]): number[][] {
  if (!breaks.length) return [[]];
  return breaks.flatMap((first) =>
    permutations(breaks.filter((id) => id !== first)).map((rest) => [first, ...rest])
  );
}

for (const plan of permutations([1, 2, 3, 4])) {
  // A separate model joins visible strings. It never consults the shared records.
  const remaining = [0, 1, 2, 3, 4];
  const paragraphs = ['P', 'X', 'Y', 'Z', 'D'];
  let beforeLast: string[] = [];
  const commands = plan.map((id) => {
    const index = remaining.indexOf(id);
    beforeLast = [...paragraphs];
    paragraphs[index - 1] += paragraphs[index]!;
    paragraphs.splice(index, 1);
    remaining.splice(index, 1);
    return index;
  });
  for (const order of Object.keys(ORDERS) as Order[])
    test(`${order}: offline typing survives break order ${plan.join(',')}`, async () => {
      const r = await room(order, ['P', '', '', '', 'D']);
      try {
        r.concurrently(
          () => {
            for (const [i, text] of ['X', 'Y', 'Z'].entries()) typeAt(r.alice, i + 1, 0, text);
          },
          () => {
            for (const index of commands) {
              caret(r.bob, index, 0);
              r.bob.surface!.deleteBackward();
              r.sync();
            }
          }
        );
        expect(await converged(r)).toEqual(paragraphs);
        expect(lines(await r.late())).toEqual(paragraphs);
        await undoRedo(r, beforeLast, paragraphs);
      } finally {
        r.close();
      }
    });
}

for (const order of Object.keys(ORDERS) as Order[]) {
  test(`${order}: editing between two delayed inserts preserves the suffix`, async () => {
    const r = await room(order, ['P', '', '', 'DEF']);
    try {
      r.concurrently(
        () => {
          typeAt(r.alice, 1, 0, 'Xa');
          typeAt(r.alice, 2, 0, 'Yb');
        },
        () => {
          for (let step = 0; step < 2; step++) {
            caret(r.bob, 2, 0);
            r.bob.surface!.deleteBackward();
            r.sync();
          }
        }
      );
      expect(await converged(r)).toEqual(['P', 'XaYbDEF']);
      typeAt(r.bob, 1, 2, '!');
      r.sync();
      expect(await converged(r)).toEqual(['P', 'Xa!YbDEF']);
      expect(lines(await r.late())).toEqual(['P', 'Xa!YbDEF']);
      await undoRedo(r, ['P', 'XaYbDEF'], ['P', 'Xa!YbDEF']);
    } finally {
      r.close();
    }
  });
}

test('a join after the largest sequence still writes a readable boundary', async () => {
  const r = await room('Alice first', ['A', '', '', 'D']);
  try {
    joinAfter(r.alice, 0);
    r.sync();
    const nodes = r.aliceRecords.getMap(PACKAGE_NODES_KEY);
    nodes.forEach((record) => {
      if (!(record instanceof Y.Map)) return;
      const anchor = nodeRecordJoinedAfter(record);
      if (anchor?.identity)
        record.set(NODE_JOINED_AFTER_FIELD, `${MAX_JOIN_SEQUENCE}~${anchor.identity}`);
    });
    r.sync();
    joinAfter(r.alice, 0);
    r.sync();
    const sequences: (number | undefined)[] = [];
    nodes.forEach((record) => {
      if (record instanceof Y.Map && record.has(NODE_JOINED_AFTER_FIELD))
        sequences.push(nodeRecordJoinedAfter(record)?.sequence);
    });
    expect(sequences).toEqual([MAX_JOIN_SEQUENCE, MAX_JOIN_SEQUENCE]);
  } finally {
    r.close();
  }
});

for (const order of Object.keys(ORDERS) as Order[]) {
  for (const prefix of ['', '!', '?!'])
    test(`${order}: offline prefix "${prefix}" stays with its typing after two joins`, async () => {
      const r = await room(order, ['', '', 'DEF']);
      try {
        r.concurrently(
          () => {
            typeAt(r.alice, 0, 0, 'Xa');
            for (const character of [...prefix].reverse()) typeAt(r.alice, 0, 0, character);
            typeAt(r.alice, 1, 0, 'Y');
          },
          () => {
            for (let step = 0; step < 2; step++) {
              caret(r.bob, 1, 0);
              r.bob.surface!.deleteBackward();
              r.sync();
            }
          }
        );
        const joined = [prefix + 'XaYDEF'];
        expect(await converged(r)).toEqual(joined);
        expect(lines(await r.late())).toEqual(joined);
        await undoRedo(r, [prefix + 'XaY', 'DEF'], joined);
      } finally {
        r.close();
      }
    });

  test(`${order}: redo keeps original typing before text joined into an empty paragraph`, async () => {
    const r = await room(order, ['', 'DEF']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 0, 0, 'Xa'),
        () => {
          caret(r.bob, 1, 0);
          r.bob.surface!.deleteBackward();
        }
      );
      expect(await converged(r)).toEqual(['XaDEF']);
      await undoRedo(r, ['Xa', 'DEF'], ['XaDEF']);
      expect(lines(await r.late())).toEqual(['XaDEF']);
    } finally {
      r.close();
    }
  });

  test(`${order}: appending to a moved suffix before joining again preserves unseen typing`, async () => {
    const r = await room(order, ['P', '', 'DEF']);
    try {
      r.concurrently(
        () => typeAt(r.alice, 1, 0, 'X'),
        () => {
          caret(r.bob, 2, 0);
          r.bob.surface!.deleteBackward();
          r.sync();
          typeAt(r.bob, 1, 3, '!');
          r.sync();
          caret(r.bob, 1, 0);
          r.bob.surface!.deleteBackward();
        }
      );
      expect(await converged(r)).toEqual(['PXDEF!']);
      expect(lines(await r.late())).toEqual(['PXDEF!']);
      await undoRedo(r, ['P', 'XDEF!'], ['PXDEF!']);
    } finally {
      r.close();
    }
  });
}

test('a change at an empty destination refreshes its order without a text update', async () => {
  const r = await room('Bob first', ['', 'DEF']);
  try {
    r.concurrently(
      () => typeAt(r.alice, 0, 0, 'X'),
      () => {
        caret(r.bob, 1, 0);
        r.bob.surface!.deleteBackward();
      }
    );
    expect(await converged(r)).toEqual(['XDEF']);
    const records = [...r.aliceRecords.getMap(PACKAGE_NODES_KEY).values()];
    const source = records.find((record) => nodeRecordJoinedAfter(record)?.identity === null);
    if (!(source instanceof Y.Map)) throw new Error('Missing start of paragraph');
    for (const [value, expected] of [
      ['invalid', 'DEFX'],
      ['1~', 'XDEF'],
    ] as const) {
      source.set(NODE_JOINED_AFTER_FIELD, value);
      r.sync();
      expect(await converged(r)).toEqual([expected]);
      expect(lines(await r.late())).toEqual([expected]);
    }
  } finally {
    r.close();
  }
});
