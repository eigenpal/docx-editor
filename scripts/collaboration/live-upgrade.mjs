import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { ROOT, run } from './common.mjs';

const scenarios = ['drain', 'clients-first', 'overlap', 'cold-rooms', 'missing-peer', 'crash'];
// The last 1.5.5.1 release before 2.45.0 introduced the live drain protocol.
const LAST_PRE_BRIDGE_RELEASE = '2.44.0';

export function liveBaseline(releases, format, retryVersion) {
  const latest = releases.at(-1);
  // A retry can already have a catalog entry. Keep testing the original transition.
  if (latest.version === retryVersion && latest.format === format && releases.length > 1)
    return releases.at(-2);
  return latest;
}

// Keep testing the last release without the drain protocol even after bridge patches.
// Later formats already support drains. Test their own same-format predecessor instead.
export function originalRelease(releases, entry, format) {
  if (format === entry.format) return;
  const index = releases.indexOf(entry);
  const legacy = releases
    .slice(0, index)
    .find((release) => release.version === LAST_PRE_BRIDGE_RELEASE);
  if (legacy && legacy.format === entry.format) return legacy;
  const previous = releases[index - 1];
  if (previous?.format === entry.format) return previous;
}

export function liveUpgrade(entry, format, earlier, later, execute = run, previous) {
  const changed = entry.format !== format;
  if (changed) {
    const capable = execute(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import * as sdk from '@docx-editor.dev/pro/collaboration'; console.log(typeof sdk.collaborationUpgradeActionOf)",
      ],
      resolve(earlier)
    );
    assert.equal(
      capable.trim(),
      'function',
      `Release ${entry.version} cannot drain live rooms. Publish and catalog a bridge on ${entry.format} before changing to ${format}.`
    );
  }
  const output = execute(process.execPath, [
    resolve(ROOT, 'benchmarks/collaboration-server/upgrade/hands-off/check.mjs'),
    '--installed',
    '--earlier',
    resolve(earlier),
    '--later',
    resolve(later),
    ...(previous ? ['--previous', resolve(previous)] : []),
    ...(changed ? [] : ['--only', 'same-format']),
  ]);
  const report = output.match(/^ROOM_RESULTS (.+)$/m);
  assert.ok(report, 'Missing live room report');
  const evidence = JSON.parse(report[1]);
  for (const name of changed ? scenarios : ['same-format'])
    assert.ok(evidence[name], `Missing live room test result for ${name}`);
  if (changed) {
    if (previous) assert.ok(evidence.drain.original > 0, 'No edits from the pre-bridge room');
    assert.equal(evidence.drain.asked, 2, 'Expected both participants in the drain');
    assert.equal(evidence.drain.answered, evidence.drain.asked, 'Incomplete room drain');
    assert.ok(evidence.crash.before > 0, 'Crash test admitted no edits');
    assert.equal(evidence.crash.lostWithTheCrash, 0, 'Crash recovery lost edits');
  }
  console.log(output.replace(report[0], '').trim());
  return { from: entry.format, to: format, scenarios: evidence };
}
