/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Tombstoning a node that no child array lists.
//
// The registry learns of child-array insertions from Yjs events. Inside one transaction, an id
// inserted or moved earlier is in an array but has no listing yet. The unlink must still find
// that array, and it must not scan every record to do so: a scan for each removed node made a
// whole-document delete cost the size of the document per node.
import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { DocumentRegistry } from '../document/registry.ts';
import { asLogicalId } from '../document/identity.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const id = asLogicalId;

function element(registry: DocumentRegistry, logicalId: string, localName: string): void {
  registry.putElement({
    logicalId: id(logicalId),
    kind: localName === 'p' ? 'paragraph' : 'generic',
    namespaceUri: W,
    localName,
    attributes: [],
    bindings: [],
  });
}

function seeded(): { doc: Y.Doc; registry: DocumentRegistry } {
  const doc = new Y.Doc();
  const registry = new DocumentRegistry(doc);
  doc.transact(() => {
    element(registry, 'root', 'body');
    for (let index = 0; index < 50; index += 1) element(registry, `p${index}`, 'p');
    registry.spliceChildren(
      id('root'),
      0,
      0,
      Array.from({ length: 50 }, (_, index) => id(`p${index}`))
    );
    // A record no array lists, as a paragraph's property shell is.
    element(registry, 'loose', 'pPr');
  });
  return { doc, registry };
}

/** Count full scans of the node records during `run`. */
function recordScans(registry: DocumentRegistry, run: () => void): number {
  const nodes = registry.schema.nodes;
  const forEach = nodes.forEach.bind(nodes);
  let scans = 0;
  nodes.forEach = ((...args: Parameters<typeof forEach>) => {
    scans += 1;
    return forEach(...args);
  }) as typeof nodes.forEach;
  try {
    run();
  } finally {
    nodes.forEach = forEach;
  }
  return scans;
}

describe('tombstoning a node that no child array lists', () => {
  test('does not scan every record when the node was never listed', () => {
    const { doc, registry } = seeded();
    const scans = recordScans(registry, () =>
      doc.transact(() => {
        // An earlier write in the same transaction leaves the indexes unobserved.
        registry.spliceChildren(id('root'), 0, 1, []);
        registry.tombstone(id('loose'));
      })
    );
    expect(scans).toBe(0);
    expect(registry.isTombstoned(id('loose'))).toBe(true);
  });

  test('still unlinks a node inserted earlier in the same transaction', () => {
    const { doc, registry } = seeded();
    doc.transact(() => {
      element(registry, 'fresh', 'p');
      registry.spliceChildren(id('root'), 3, 0, [id('fresh')]);
      registry.tombstone(id('fresh'));
    });
    expect(registry.childArray(id('root')).toArray()).not.toContain(id('fresh'));
    expect(registry.childArray(id('root')).length).toBe(50);
  });

  test('still unlinks a node moved earlier in the same transaction', () => {
    const { doc, registry } = seeded();
    doc.transact(() => {
      element(registry, 'holder', 'tc');
      registry.spliceChildren(id('root'), 0, 0, [id('holder')]);
      registry.moveNode(id('p7'), id('holder'), 0);
      registry.tombstone(id('p7'));
    });
    expect(registry.childArray(id('holder')).toArray()).toEqual([]);
    expect(registry.childArray(id('root')).toArray()).not.toContain(id('p7'));
  });

  test('still unlinks a node listed by a transaction whose events another batch precedes', () => {
    const { doc, registry } = seeded();
    doc.transact(() => {
      element(registry, 'holder', 'tc');
      element(registry, 'fresh', 'p');
      registry.spliceChildren(id('root'), 0, 0, [id('holder')]);
    });
    // Transactions opened during another one's cleanup deliver their events in order, later.
    let step = 0;
    const chain = () => {
      step += 1;
      if (step === 1) {
        doc.transact(() => registry.spliceChildren(id('root'), 1, 1, []));
        doc.transact(() => registry.spliceChildren(id('holder'), 0, 0, [id('fresh')]));
      } else if (step === 2) {
        // The first batch's events arrived; the listing of 'fresh' has not.
        doc.transact(() => registry.tombstone(id('fresh')));
      }
    };
    doc.on('afterTransaction', chain);
    try {
      doc.transact(() => registry.spliceChildren(id('root'), 1, 1, []));
    } finally {
      doc.off('afterTransaction', chain);
    }
    expect(step).toBeGreaterThanOrEqual(3);
    expect(registry.childArray(id('holder')).toArray()).toEqual([]);
  });
});
