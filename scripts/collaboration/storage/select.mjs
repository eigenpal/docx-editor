import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const services = ['postgres', 'mysql', 'redis', 's3'];
const probes = 'scripts/collaboration/storage/';
const example = 'examples/collaboration-hocuspocus/';
const drivers = example + 'server/storage/';
const sdk = 'packages/pro/src/collaboration/';
const shared = new Set([
  sdk + 'collaboration-server.ts',
  sdk + 'collaboration-server-types.ts',
  sdk + 'room-generation.ts',
  sdk + 'room-migration.ts',
  sdk + 'room-recovery.ts',
  sdk + 'room-storage.ts',
]);

export function affected(files) {
  const selected = new Set();
  for (const file of files) {
    if (shared.has(file)) return services;
    if (file === example + 'package.json' || file === probes + 'example.mjs') {
      selected.add('postgres');
      selected.add('s3');
      continue;
    }
    const root = [probes, drivers, sdk + 'storage/'].find((prefix) => file.startsWith(prefix));
    if (!root || /\.mdx?$/.test(file)) continue;
    const path = file.slice(root.length);
    // These run in the default unit suite and have no Docker dependencies.
    if (root === drivers && path.endsWith('.test.ts')) continue;
    if (root === probes && ['select.test.ts', 'recovery.test.ts'].includes(path)) continue;
    const [module] = path.split(/[./]/, 1);
    if (services.includes(module)) selected.add(module);
    else if (root === drivers) {
      selected.add('postgres');
      selected.add('s3');
    } else if (module === 'sql') {
      selected.add('postgres');
      selected.add('mysql');
    } else return services; // A shared helper or an unclassified storage change.
  }
  return services.filter((name) => selected.has(name));
}

export function select(names, base, cwd = resolve(import.meta.dirname, '../../..')) {
  if (base === undefined) {
    for (const name of names) {
      if (!services.includes(name)) throw new Error(`Unknown storage service: ${name}`);
    }
    return names.length ? [...new Set(names)] : services;
  }
  if (names.length || !base || base.startsWith('-')) throw new Error('Use --changed <base> alone.');
  if (/^0{40}$/.test(base)) return services; // First push without a previous commit.

  // A rename must select both the former and the new backend. Never treat a
  // failed diff as an empty diff. Include local changes for the same command in development.
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const mergeBase = git('merge-base', 'HEAD', base).trim();
  const paths = [probes, sdk, drivers, example + 'package.json'];
  const tracked = git('diff', '--name-only', '--no-renames', '-z', mergeBase, '--', ...paths);
  const added = git('ls-files', '--others', '--exclude-standard', '-z', '--', ...paths);
  return affected((tracked + added).split('\0'));
}
