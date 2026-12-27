import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { json, run, option, writeJSON, versions, formatOf } from './common.mjs';
import { catalog, verifyCatalog, verifyReleaseFiles } from './catalog.mjs';
import {
  CACHE,
  packCandidate,
  releaseInstallation,
  verifyCandidate,
  install,
} from './installation.mjs';
import { liveBaseline, liveUpgrade, originalRelease } from './live-upgrade.mjs';
import { Peer } from './peer.mjs';
import { runWriterChecks } from './mixed-coverage.mjs';
import { commentEditScenario } from './comment-edit-scenario.mjs';
import {
  mixedScenario,
  savedRoomScenario,
  basicSplitScenario,
  blockReorderScenario,
} from './scenarios.mjs';

import { TEST_HELP, testOptions } from './arguments.mjs';

const trace = [],
  results = [];
let candidate;
let candidateOnly = [];
let context;
let replay;
try {
  const args = testOptions(process.argv.slice(2));
  if (args.help) {
    console.log(TEST_HELP);
    process.exit(0);
  }
  const all = args.all,
    release = args.release;
  const shard = (args.shard ?? '1/1').split('/').map(Number);
  const seeds = args.seed !== undefined ? [Number(args.seed)] : [592, 2180];
  context = { phase: 'catalog', release: release ?? null, seed: null, shard: shard.join('/') };
  replay = `bun run collaboration:test ${all ? '--all' : `--release ${release}`}`;
  if (args['allow-current']) replay += ' --allow-current';
  const reportPath = resolve(CACHE, `report-${shard.join('-')}.json`);
  rmSync(reportPath, { force: true });
  rmSync(resolve(CACHE, 'failure.json'), { force: true });
  const value = all
    ? await verifyCatalog({ allowCurrent: process.argv.includes('--allow-current') })
    : catalog();
  const entries = release
    ? value.releases.filter((entry) => entry.version === release)
    : value.releases;
  assert.ok(entries.length, 'Requested release is not in the catalog');
  // Targeted runs protect saved fixtures too, including the candidate-only reference.
  if (!all) {
    for (const entry of new Set([...entries, value.releases.at(-1)])) verifyReleaseFiles(entry);
  }
  context.phase = 'candidate';
  candidate = option('candidate') ?? (await packCandidate());
  verifyCandidate(candidate);
  if (option('candidate')) install(candidate);
  const candidatePeer = new Peer(candidate, 'candidate-info');
  let info;
  try {
    info = await candidatePeer.request('info');
  } finally {
    await candidatePeer.close();
  }
  assert.equal(info.format, formatOf(versions()), 'Packed format differs from source');
  if (shard[0] === 1) {
    const fixture = json(`${value.releases.at(-1).directory}/fixture.json`);
    context = { release: null, shard: shard.join('/') };
    candidateOnly = await runWriterChecks(
      'candidate',
      seeds,
      context,
      trace,
      (seed, creates, rows) =>
        mixedScenario(candidate, candidate, fixture, seed, creates, trace, rows)
    );
  }
  context = {
    phase: 'live-baseline',
    release: release ?? null,
    seed: null,
    shard: shard.join('/'),
  };
  const baseline = liveBaseline(
    value.releases,
    info.format,
    args['allow-current'] ? json('packages/pro/package.json').version : undefined
  );
  for (const [index, entry] of entries.entries()) {
    if (index % shard[1] !== shard[0] - 1) continue;
    context = {
      phase: 'release-install',
      release: entry.version,
      seed: null,
      shard: shard.join('/'),
    };
    trace.length = 0;
    console.log(`Checking ${entry.version} (${entry.format}) against ${info.format}`);
    const directory = releaseInstallation(entry);
    try {
      const fixture = json(`${entry.directory}/fixture.json`);
      context.phase = 'saved-room';
      await savedRoomScenario(directory, candidate, fixture, trace);
      let liveRooms;
      if (entry === baseline) {
        context.phase = 'live-room-upgrade';
        trace.length = 0;
        console.log(
          `Checking live rooms from ${entry.version} (${entry.format}) to ${info.format}`
        );
        const original = originalRelease(value.releases, entry, info.format);
        if (original) verifyReleaseFiles(original);
        const previous = original && releaseInstallation(original);
        try {
          liveRooms = liveUpgrade(entry, info.format, directory, candidate, run, previous);
          if (original) liveRooms.originalVersion = original.version;
        } finally {
          if (previous) rmSync(previous, { recursive: true, force: true });
        }
      }
      let afterUndo = [];
      if (entry.format === info.format) {
        context.phase = 'comment-edit';
        await commentEditScenario(directory, candidate, fixture, trace);
        context.phase = 'basic-split';
        trace.length = 0;
        await basicSplitScenario(directory, candidate, fixture, trace);
        context.phase = 'block-reorder';
        trace.length = 0;
        await blockReorderScenario(directory, candidate, fixture, trace);
        afterUndo = await runWriterChecks('mixed', seeds, context, trace, (seed, creates, rows) => {
          console.log(`  seed=${seed}, creator=${creates ? 'candidate' : entry.version}`);
          return mixedScenario(directory, candidate, fixture, seed, creates, trace, rows);
        });
      }
      results.push({
        version: entry.version,
        status: 'passed',
        mixed: afterUndo.length > 0,
        afterUndo,
        migration: true,
        liveRooms,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  mkdirSync(CACHE, { recursive: true });
  writeJSON(reportPath, {
    candidate,
    format: info.format,
    candidateOnly,
    results,
  });
  console.log(`Compatibility passed for ${results.length} releases. Candidate: ${candidate}`);
  if (option('candidate-output')) writeJSON(option('candidate-output'), { candidate });
} catch (error) {
  console.error(error.stack);
  if (context) {
    const retryLive =
      context.phase === 'live-room-upgrade' && process.argv.includes('--allow-current');
    const reproduce =
      context.release && !retryLive
        ? `bun run collaboration:test --release ${context.release}${context.seed === null ? '' : ` --seed ${context.seed}`}`
        : `${replay}${context.seed === null ? '' : ` --seed ${context.seed}`}`;
    mkdirSync(CACHE, { recursive: true });
    writeJSON(resolve(CACHE, 'failure.json'), {
      error: error.stack,
      candidate,
      candidateOnly,
      context,
      reproduce,
      results,
      trace,
    });
    console.error(`Trace: .cache/collaboration/failure.json\nReproduce: ${reproduce}`);
    if (option('candidate'))
      console.error(
        'To reuse the failed package build, add --candidate with the recorded candidate directory.'
      );
  }
  process.exitCode = 1;
}
