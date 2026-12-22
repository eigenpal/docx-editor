// CC-20 and CC-26. Read the submitted program against the merge base's data.
// Never execute code from the base or use a branch tip as the common ancestor.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { git, sha } from '../../common.mjs';
import type { Evidence, Failure } from './baseline.ts';

const path = 'scripts/collaboration/experiments/paragraph-breaks/known-failures.jsonl';

const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function readBaseRecords(base: string, read = git): string {
  assert(commit.test(base), 'Invalid base commit');
  if (read('ls-tree', '--name-only', base, '--', path) === path)
    return read('show', base + ':' + path);

  // The format branch can predate the pilot. When it takes main, use only
  // the reviewed records in the main history that actually reached HEAD.
  assert(read('rev-parse', '--is-shallow-repository') === 'false', 'Fetch the full history');
  assert(
    !read('log', '--full-history', '-1', '--format=%H', base, '--', path),
    'The base removed the paragraph records'
  );
  const inherited = read('merge-base', '--all', 'HEAD', 'refs/remotes/origin/main');
  assert(
    commit.test(inherited) && inherited !== base && inherited !== read('rev-parse', 'HEAD'),
    'Base predates the pilot. Include the reviewed records from main or use --rule paragraph-join to inspect the editor separately.'
  );
  return read('show', inherited + ':' + path);
}

// A weekly integration can include two reviewed advances of one failure.
// Only an unchanged row already in shared main history can carry its review
// through the integration. Never trust an arbitrary new branch tip.
export function inheritedReview(base: string, parse: (raw: string) => Evidence[], read = git) {
  let rows: Map<string, Evidence> | undefined;
  return (row: Evidence) => {
    if (!row.review || !row.failure) return false;
    if (!rows) {
      rows = new Map();
      const main = read('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main');
      if (!commit.test(main)) return false;
      const ref = read('merge-base', '--all', 'HEAD', main);
      if (!commit.test(ref) || ref === base || ref === read('rev-parse', 'HEAD')) return false;
      if (read('ls-tree', '--name-only', ref, '--', path) !== path) return false;
      for (const prior of parse(read('show', ref + ':' + path))) rows.set(prior.id, prior);
    }
    return isDeepStrictEqual(rows.get(row.id), row);
  };
}

function sameResult(a: Evidence['failure'], b: Evidence['failure']) {
  // The submitted link already passed checkInventory. A correction to
  // that link does not change the observed reader, checkpoint or value.
  return !a || !b ? a === b : isDeepStrictEqual({ ...a, issue: b.issue }, b);
}

// A later checkpoint can fail only after the earlier one started passing.
// The digest identifies both observations. A reviewer still approves the change.
// checkInventory has already verified the link between the PB and the fixture.
function replacement(previous: Evidence, current: Evidence, inherited: (row: Evidence) => boolean) {
  const before = previous.failure!;
  const after = current.failure!;
  const { id, history, review } = current;
  const steps = history?.map(([step]) => step) ?? ['received', 'joined', 'undone', 'redone'];
  const from = steps.indexOf(before.checkpoint);
  assert(from >= 0 && steps.indexOf(after.checkpoint) > from, 'Changed failure for ' + id);
  // History holds every expectation, including formatting. Pairs put the
  // entire expected result in the failure even at the first difference.
  if (!history)
    assert(isDeepStrictEqual(before.expected, after.expected), 'Changed expectation for ' + id);
  // Main can correct the link after accepting the later checkpoint.
  // Keep the ordering and expectation checks above for inherited records too.
  if (inherited(current)) return;
  assert(after.issue.startsWith('PB-'), 'Link a paragraph requirement for ' + id);
  const change = sha(JSON.stringify([id, before, after]));
  if (review?.change !== change || typeof review.reason !== 'string' || !review.reason.trim())
    return 'Review both results for ' + id + '. Document the reason and change ' + change;
}

/** Return the original expectations to verify before dropping an exception. */
export function compareRecords(
  base: readonly Evidence[],
  submitted: ReadonlyMap<string, Evidence>,
  inherited: (row: Evidence) => boolean = () => false
) {
  const pending: string[] = [];
  assert(base.length, 'Empty base inventory');
  const seen = new Set<string>();
  const retired = new Map<string, Failure>();
  for (const previous of base) {
    const { id } = previous;
    assert(!seen.has(id), 'Duplicate base schedule ' + id);
    seen.add(id);
    const current = submitted.get(id);
    assert(current, 'Missing base schedule ' + id);
    assert(isDeepStrictEqual(previous.history, current.history), 'Changed history for ' + id);
    if (previous.failure && !current.failure) {
      retired.set(id, previous.failure);
    } else if (!sameResult(previous.failure, current.failure)) {
      assert(previous.failure, 'Passing schedule gained an exception ' + id);
      const request = replacement(previous, current, inherited);
      if (request) pending.push(request);
    } else {
      assert(isDeepStrictEqual(previous.review, current.review), 'Unrelated review for ' + id);
    }
  }
  for (const row of submitted.values())
    if (row.review && (!seen.has(row.id) || !row.failure))
      assert(row.failure && inherited(row), 'Unused review for ' + row.id);
  assert(!pending.length, pending.join('\n'));
  return retired;
}
