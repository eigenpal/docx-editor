import assert from 'node:assert/strict';

// Read the requests that Carol received. Two seeds can produce the same
// order. Only count a delivery after both editor and export checks pass.
export function observedFirstWriter(requests, reader, alice, bob) {
  assert.ok(alice.length && bob.length && alice[0] !== bob[0], 'Expected two independent writers');
  const reads = requests.filter((request) => request.peer === reader);
  const aliceFirst = reads[0]?.update === alice[0];
  let next = 0;
  for (const batch of aliceFirst ? [alice, bob] : [bob, alice]) {
    for (const update of batch) {
      for (let copy = 0; copy < 2; copy++) {
        const delivery = reads[next++];
        assert.ok(
          delivery?.command === 'apply' && delivery.update === update,
          'Expected two copies of each update after undo'
        );
      }
    }
    assert.equal(reads[next++]?.command, 'snapshot', 'Missing editor check after delivery');
    assert.equal(reads[next++]?.command, 'export', 'Missing export check after delivery');
  }
  assert.equal(next, reads.length, 'Extra requests during delivery after undo');
  return aliceFirst ? 'Alice' : 'Bob';
}

function describe({ seed, creator, alice, bob, carol, first }) {
  return `seed=${seed} creator=${creator} Alice=${alice} Bob=${bob} Carol=${carol} first=${first}`;
}

// Define the required version assignments independently of the peer
// rotations. No planned run earns credit for an observation.
export function checkWriterCoverage(seeds, observations, mode) {
  assert.ok(mode === 'mixed' || mode === 'candidate');
  assert.ok(
    seeds.length && seeds.every(Number.isSafeInteger) && new Set(seeds).size === seeds.length
  );
  const missing = new Set();
  for (const seed of seeds) {
    for (const creator of mode === 'mixed' ? ['candidate', 'release'] : ['candidate']) {
      const other = creator === 'candidate' ? 'release' : 'candidate';
      for (const single of mode === 'mixed' ? ['alice', 'bob', 'carol'] : [null]) {
        const roles = { alice: creator, bob: creator, carol: creator };
        if (single) roles[single] = other;
        for (const first of ['Alice', 'Bob']) {
          missing.add(describe({ seed, creator, ...roles, first }));
        }
      }
    }
  }
  for (const row of observations) {
    const key = describe(row);
    assert.ok(
      Number.isSafeInteger(row.seed) &&
        [row.creator, row.alice, row.bob, row.carol].every(
          (role) => role === 'candidate' || role === 'release'
        ) &&
        (row.first === 'Alice' || row.first === 'Bob') &&
        missing.delete(key),
      `Unexpected or repeated check after undo. ${key}`
    );
  }
  assert.equal(missing.size, 0, `Missing check after undo. ${missing.values().next().value}`);
}

/** Keep completed rotations in the failure report even if the next one throws. */
export async function runWriterChecks(mode, seeds, context, trace, run) {
  const mixed = mode === 'mixed';
  const rows = [];
  context.afterUndo = rows;
  for (const seed of seeds) {
    for (const creates of mixed ? [false, true] : [true]) {
      context.phase = mixed ? 'mixed' : 'candidate-only';
      context.seed = seed;
      if (mixed) context.candidateCreates = creates;
      trace.length = 0;
      await run(seed, creates, rows);
    }
  }
  // A coverage failure can span seeds. Replay the whole set in that case.
  context.phase = mixed ? 'mixed-coverage' : 'candidate-coverage';
  context.seed = seeds.length === 1 ? seeds[0] : null;
  delete context.candidateCreates;
  trace.length = 0;
  checkWriterCoverage(seeds, rows, mode);
  return rows;
}
