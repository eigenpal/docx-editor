import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOoxmlPackage } from '../../packages/core/src/store/package/ooxml-package.ts';
import { OPEN_CASES } from './open-bench-cases.ts';
import { callCounts, profileWindow, stageOf, type CpuProfile } from './open-bench-profile.ts';

const frame = (functionName: string, url = 'http://bench/app.js', lineNumber = 0) => ({
  functionName,
  url,
  lineNumber,
  columnNumber: 0,
});

describe('opening benchmark documents', () => {
  test('are the same bytes on every build, and the engine opens each of them', () => {
    for (const [name, { build }] of Object.entries(OPEN_CASES)) {
      const bytes = build(0.05);
      expect(Bun.hash(bytes), name).toBe(Bun.hash(build(0.05)));
      const result = readOoxmlPackage(bytes);
      if (!result.ok) throw new Error(`${name}: ${result.reason}`);
      expect(result.package.unreadParts).toBeUndefined();
    }
  });
});

describe('opening benchmark command', () => {
  const run = (...args: string[]) => {
    const { exitCode, stderr } = Bun.spawnSync([
      process.execPath,
      join(import.meta.dirname, 'open-bench.ts'),
      ...args,
    ]);
    return { exitCode, message: stderr.toString().trim() };
  };

  test('does not build over files that it did not write', () => {
    const directory = mkdtempSync(join(tmpdir(), 'open-bench-'));
    try {
      writeFileSync(join(directory, 'notes.txt'), 'keep');
      const { exitCode, message } = run('--case', 'table-nested', '--keep-build', directory);
      expect(exitCode).toBe(1);
      expect(message).toStartWith(`${directory} holds files`);
      expect(readFileSync(join(directory, 'notes.txt'), 'utf8')).toBe('keep');
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  test('says what is wrong with an argument, without a stack trace', () => {
    for (const [args, message] of [
      [['--case', 'nope'], 'No generated document is named "nope". Run bun run bench:open --list.'],
      [['--runs', '0'], '--runs needs a positive count'],
      [['--case', 'table-nested', '--build', '/nowhere'], 'There is no build in /nowhere.'],
      [['--file', '/nowhere.docx'], 'There is no file at /nowhere.docx.'],
      [['--top', 'few'], '--top needs a positive count'],
      [['--top', '5'], '--top needs --profile or --counts'],
      [['--callers', 'layout'], '--callers needs --profile'],
      [
        ['--build', 'a', '--keep-build', 'b'],
        '--build measures a kept build, and --keep-build makes one. Give one.',
      ],
      [
        ['--keep-build', import.meta.path],
        `${import.meta.path} is a file. Give --keep-build a directory.`,
      ],
      [
        ['--compare', import.meta.path],
        `${import.meta.path} is not a report of bun run bench:open --json.`,
      ],
    ] as const)
      expect(run(...args)).toEqual({ exitCode: 1, message });
    const { exitCode, message } = run('--file', import.meta.path);
    expect(exitCode).toBe(1);
    expect(message).toStartWith(`${import.meta.path} is not a document: `);
    for (const args of [['--unknown'], ['table-nested'], ['--runs']]) {
      const { exitCode, message } = run(...args);
      expect(exitCode).toBe(1);
      expect(message).toEndWith('Run bun run bench:open --help.');
      expect(message).not.toContain('\n');
    }
  });
});

describe('opening profile', () => {
  // root > open > (read, layout > layout > measure)
  const profile: CpuProfile = {
    startTime: 0,
    nodes: [
      { id: 1, callFrame: frame('(root)', ''), children: [2, 7] },
      { id: 2, callFrame: frame('open', undefined, 1), children: [3, 4] },
      { id: 3, callFrame: frame('read', undefined, 2) },
      { id: 4, callFrame: frame('layout', undefined, 3), children: [5] },
      { id: 5, callFrame: frame('layout', undefined, 3), children: [6] },
      { id: 6, callFrame: frame('measure', undefined, 4) },
      { id: 7, callFrame: frame('(idle)', '') },
    ],
    samples: [3, 3, 6, 5, 7],
    timeDeltas: [10_000, 10_000, 5_000, 3_000, 50_000],
  };
  const sources = ['', 'store/facade.ts', 'store/package/zip.ts', 'layout/flow.ts', 'layout/x.ts'];
  const locate = (_url: string, line: number) => `core/src/${sources[line]}:1`;

  test('adds time to the function, its callers, and its stage', () => {
    const window = profileWindow(profile, locate);
    expect(window.busyMs).toBe(28);
    expect(window.self['read core/src/store/package/zip.ts:1']).toBe(20);
    expect(window.total['open core/src/store/facade.ts:1']).toBe(28);
    // A recursive call counts once.
    expect(window.total['layout core/src/layout/flow.ts:1']).toBe(8);
    expect(window.callers['measure core/src/layout/x.ts:1']).toEqual({
      'layout core/src/layout/flow.ts:1': 5,
    });
    expect(window.stages).toEqual({ idle: 50, unzip: 20, layout: 8 });
  });

  test('reports only the requested part of the open', () => {
    expect(profileWindow(profile, locate, 0, 20).busyMs).toBe(20);
    expect(profileWindow(profile, locate, 20.5).busyMs).toBe(8);
  });

  test('names the most specific stage', () => {
    expect(stageOf('x core/src/store/package/zip.ts:1')).toBe('unzip');
    expect(stageOf('x core/src/store/package/ooxml-tree.ts:1')).toBe('parse');
    expect(stageOf('x core/src/layout/table-rows.ts:1')).toBe('table layout');
    expect(stageOf('x https://elsewhere/app.js')).toBe('other');
  });

  test('counts calls by source position and skips scripts without a source', () => {
    const functions = [
      { functionName: 'first', ranges: [{ startOffset: 0, count: 3 }] },
      { functionName: 'second', ranges: [{ startOffset: 8, count: 7 }] },
      { functionName: 'never', ranges: [{ startOffset: 8, count: 0 }] },
    ];
    const counts = callCounts(
      [
        { url: 'app.js', functions },
        { url: 'gone.js', functions },
      ],
      (url) => (url === 'app.js' ? 'line 0\nline 1\n' : undefined),
      (_url, line, column) => `source.ts:${line}:${column}`
    );
    expect(counts).toEqual({ 'second source.ts:1:1': 7, 'first source.ts:0:0': 3 });
  });
});
