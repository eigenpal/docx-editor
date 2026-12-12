import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { ROOT, run } from './common.mjs';

const scenarios = ['drain', 'clients-first', 'overlap', 'cold-rooms', 'missing-peer', 'crash'];

export function liveBaseline(releases, format, retryVersion) {
  const latest = releases.at(-1);
  // A retry can already have a catalog entry. Keep testing the original transition.
  if (latest.version === retryVersion && latest.format === format && releases.length > 1)
    return releases.at(-2);
  return latest;
}

export function liveUpgrade(entry, format, earlier, later, execute = run) {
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
    ...(changed ? [] : ['--only', 'same-format']),
  ]);
  const report = output.match(/^ROOM_RESULTS (.+)$/m);
  assert.ok(report, 'Missing live room report');
  const evidence = JSON.parse(report[1]);
  for (const name of changed ? scenarios : ['same-format'])
    assert.ok(evidence[name], `Missing live room test result for ${name}`);
  if (changed) {
    assert.ok(evidence.crash.before > 0, 'Crash test admitted no edits');
    assert.equal(evidence.crash.lostWithTheCrash, 0, 'Crash recovery lost edits');
  }
  console.log(output.replace(report[0], '').trim());
  return { from: entry.format, to: format, scenarios: evidence };
}
