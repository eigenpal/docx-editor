// `bun scripts/bench/check-reads-staged.ts`
//
// Report whether the commit changes a test file that `check:reads` runs. The commit hook asks
// this after it finds no staged editor source. The status has the meaning that it has in
// `git diff --quiet`: 0 without a change, 1 with a change, and a higher number for an error.
// The hook runs the read checks for each status except 0, so an error cannot skip them.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { splitWords } from './check-reads-contract.ts';

/** The test files that the `check:reads` script names in the text of a package file. */
function registeredFiles(text: string) {
  const { scripts } = JSON.parse(text) as { scripts?: Record<string, string> };
  const words = splitWords(scripts?.['check:reads'] ?? '');
  if (!words) throw new Error('The check:reads script uses shell syntax.');
  return words.filter((word) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(word));
}

try {
  // A commit can delete a test file and its registration together, so read both versions.
  const before = execFileSync('git', ['show', 'HEAD:package.json'], { encoding: 'utf8' });
  const files = new Set([
    ...registeredFiles(before),
    ...registeredFiles(readFileSync('package.json', 'utf8')),
  ]);
  // Without a path, `git diff` compares every file.
  if (files.size) {
    const { status } = spawnSync(
      'git',
      ['--literal-pathspecs', 'diff', '--cached', '--quiet', '--', ...files],
      { stdio: ['ignore', 'ignore', 'inherit'] }
    );
    process.exitCode = status ?? 2;
  }
} catch (error) {
  console.error('[check:reads] Cannot find the registered test files. The checks run now.', error);
  process.exitCode = 2;
}
