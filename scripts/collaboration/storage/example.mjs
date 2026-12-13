import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

// The typecheck job has workspace sources but no built packages. Mount only the bundle.
// The client shares the selected service's isolated loopback. No ports or credentials.
export async function exampleProbe(name, compose, t) {
  if (name !== 'postgres' && name !== 's3') return;
  const directory = await mkdtemp(join(tmpdir(), 'room-driver-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bundle = join(directory, 'check.cjs');
  await exec(
    'bun',
    [
      'build',
      'server/storage/check.mjs',
      '--target=node',
      '--format=cjs',
      '--tsconfig-override',
      'tsconfig.json',
      '--external=harfbuzzjs',
      '--outfile',
      bundle,
    ],
    { cwd: resolve(import.meta.dirname, '../../../examples/collaboration-hocuspocus') }
  );
  const run = async (...args) => {
    const id = await compose('ps', '-q', name);
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Missing disposable storage container.');
    await exec(
      'docker',
      [
        'run',
        '--rm',
        '--read-only',
        '--user=node',
        '--cap-drop=ALL',
        '--network=container:' + id,
        '--env=ROOM_PROBE=isolated',
        '--mount=type=bind,src=' + bundle + ',dst=/check.cjs,readonly',
        'node:24-alpine',
        'node',
        '/check.cjs',
        name,
        ...args,
      ],
      { timeout: 120000 }
    );
  };
  await t.test('example driver: conditional writes, backup, upgrade and reopen', () => run());
  if (name === 'postgres')
    return () => t.test('example driver: reopen after database restart', () => run('reopen'));
}
