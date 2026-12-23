// Find checks that a passing run left out. The name filter skips a renamed check without a
// failure, and other matching tests in its file hide the loss. The test runner's JUnit report
// lists every test, including the skipped ones, so one run gives both results.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** The name filter in the `check:reads` package script. */
export const CHECK_FILTER = 'read limits';

/** Tests in the registered script files that `check:reads` leaves out on purpose, and why. */
export const LEFT_OUT: Record<string, Record<string, string>> = {
  'scripts/bench/action-work.test.ts': {
    'picture replacement after opening 4250 formatted and bookmarked paragraphs':
      'Too slow for each save. The test suite runs it.',
  },
  'scripts/bench/action-pointer.test.ts': {
    'pointer selection page scans on 128 pages': 'Too slow for each save. The test suite runs it.',
  },
  'scripts/bench/action-composition.test.ts': {
    'composition page reads on 128 pages': 'Too slow for each save. The test suite runs it.',
  },
  'scripts/bench/action-review-controls.test.ts': {
    'typing near a control on 1024 paragraphs, empty queue':
      'Too slow for each save. The test suite runs it.',
    'typing near a control on 1024 paragraphs, populated queue':
      'Too slow for each save. The test suite runs it.',
    'acceptRevision near a control on 1024 paragraphs':
      'Too slow for each save. The test suite runs it.',
    'rejectRevision near a control on 1024 paragraphs':
      'Too slow for each save. The test suite runs it.',
    'the review control limits fail on extra work and name its source':
      'Injects faults to check the limits.',
  },
  'scripts/bench/action-clipboard.test.ts': {
    'clipboard commands keep the edit when the browser refuses the write':
      'Checks clipboard behavior and has no read limit.',
  },
  'scripts/bench/action-lifecycle.test.ts': {
    'the saved document must use the exact namespace': 'Checks the reader in the test file.',
    'the lifecycle limits fail on an extra parse or serialization':
      'Injects faults to check the limits.',
  },
};

const root = resolve(import.meta.dir, '../..');

type Element = Bun.XML.Element;

/** The child elements with this name. The parser gives one child directly and several as a list. */
function children(parent: Element, name: string) {
  const value = parent[name];
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return list.filter((child): child is Element => typeof child !== 'string');
}

interface Skipped {
  /** The block names and the test name. */
  names: string[];
  line: number;
}

/** The skipped tests in a suite, with the names of their `describe` blocks. */
function skipped(suite: Element, blocks: string[] = []): Skipped[] {
  return [
    ...children(suite, 'testcase')
      .filter((test) => test.skipped !== undefined)
      .map((test) => ({
        names: [...blocks, String(test['@name'])],
        line: Number(test['@line']),
      })),
    ...children(suite, 'testsuite').flatMap((block) =>
      skipped(block, [...blocks, String(block['@name'])])
    ),
  ];
}

/**
 * The report gives the line in the module that calls `test`, but always names the test file. Give
 * the line only when the test file has part of the name there. This is a best-effort hint: a line
 * number from a helper can match similar text in the test file.
 */
function location(file: string, name: string, line: number) {
  let source: string[];
  try {
    source = readFileSync(resolve(root, file), 'utf8').split('\n');
  } catch {
    return file;
  }
  // A long call has its name on the next line.
  const call = source.slice(line - 1, line + 1).join('\n');
  const parts = [...call.matchAll(/['"`]([^'"`$]{4,})/g)].map((match) => match[1]!);
  return line > 0 && parts.some((part) => name.includes(part)) ? `${file}:${line}` : file;
}

export interface ReportOptions {
  leftOut?: Record<string, Record<string, string>>;
  /** The runs of each file, from `--rerun-each`. The report lists each test once per run. */
  repeats?: number;
  /** The caller asked for a report where each test name includes its block names. */
  flat?: boolean;
}

/**
 * Name each check that `files` did not run. A registered script file holds only read checks, so
 * every skipped test in it needs a reason. An adapter file also holds other tests, so only a
 * skipped test that the filter selects counts there. Returns no text when nothing is left out.
 */
export function omittedChecks(
  report: string,
  files: string[],
  { leftOut = LEFT_OUT, repeats = 1, flat = false }: ReportOptions = {}
) {
  const list = Bun.XML.parse(report).testsuites;
  const suites = list && typeof list === 'object' ? children(list, 'testsuite') : [];
  const lines = new Set<string>();
  for (const file of files) {
    const own = suites.filter((suite) => String(suite['@file']).replaceAll('\\', '/') === file);
    if (!own.length) throw new Error('It has no results for ' + file + '.');
    // Own keys only, so a test with the name `constructor` has no reason. One reason covers one
    // test, so a second test with the same name still fails.
    const reasons = new Map(
      Object.keys(Object.hasOwn(leftOut, file) ? leftOut[file]! : {}).map((name) => [name, repeats])
    );
    for (const { names, line } of own.flatMap((suite) => skipped(suite))) {
      const name = names.join(' > ');
      // The filter sees the names with spaces between them. A flat report has only the joined
      // name, which cannot show whether ` > ` separates two names.
      const filtered = flat ? name.replaceAll(' > ', ' ') : names.join(' ');
      const selected = filtered.includes(CHECK_FILTER);
      if (!selected && !file.startsWith('scripts/')) continue;
      const left = reasons.get(name);
      if (left) {
        reasons.set(name, left - 1);
        continue;
      }
      const fix =
        left === 0
          ? 'Another test with this name has the reason. Rename one of them.'
          : selected
            ? 'It is skipped. Remove the skip or its condition.'
            : `Its name does not match the filter. Add "${CHECK_FILTER}" to the name.`;
      lines.add(
        `[check:reads] ${location(file, name, line)} did not run ${JSON.stringify(name)}. ${fix}\n`
      );
    }
  }
  if (!lines.size) return '';
  return (
    [...lines].join('') +
    '[check:reads] To leave a test out, add a reason to scripts/bench/check-reads-omitted.ts.\n'
  );
}
