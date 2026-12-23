/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BENCH_CHECKS,
  checkExports,
  checkPdf,
  checkWork,
} from '../scripts/lib/pdf-bench-checks.ts';
import { benchDocument } from '../scripts/lib/pdf-bench-documents.ts';
import { EXPORT_FAULTS, PDF_FAULTS, withFault } from '../scripts/lib/pdf-bench-faults.ts';
import {
  claimDirectory,
  EXPORT_OPTIONS,
  exportInProcess,
  scriptStaleness,
} from '../scripts/pdf-bench.ts';
import { exportPdf, exportPdfFrom, openDocumentForExport } from '../src/index.ts';

const PAGES = 2;
const repeated = benchDocument('repeated', PAGES);
const varied = benchDocument('varied', PAGES);
let pdf: Uint8Array;
let directory: string;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'pdf-bench-test-'));
  pdf = (await exportPdf(repeated.docx, EXPORT_OPTIONS)).bytes;
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

test('the paired documents are reproducible and differ only in letter order', () => {
  expect(benchDocument('varied', PAGES).docx).toEqual(varied.docx);
  const xml = (docx: Uint8Array) => strFromU8(unzipSync(docx)['word/document.xml']!);
  const shape = (docx: Uint8Array) => xml(docx).replace(/>[^<]+</g, '><');
  expect(shape(varied.docx)).toBe(shape(repeated.docx));
  const words = (text: string) => text.split(' ').map((word) => word.split('').sort().join(''));
  expect(varied.pages.map(words)).toEqual(repeated.pages.map(words));
  const withoutNumber = (text: string) => text.replace(/^Page \d+ /, '');
  expect(new Set(repeated.pages.map(withoutNumber)).size).toBe(1);
  expect(new Set(varied.pages.map(withoutNumber)).size).toBe(PAGES);
});

test('correct PDFs pass', async () => {
  expect((await checkPdf(pdf, repeated.pages)).problems).toEqual([]);
  const other = await exportPdf(varied.docx, EXPORT_OPTIONS);
  expect(other.diagnostics).toEqual([]);
  expect((await checkPdf(other.bytes, varied.pages)).problems).toEqual([]);
  // The content of one document must not pass as the other.
  expect((await checkPdf(pdf, varied.pages)).problems).toMatchObject([{ check: 'text' }]);
});

test.each(PDF_FAULTS.map((fault) => [fault.name, fault] as const))(
  'a check reports that %s',
  async (_name, { apply, check }) => {
    const { problems } = await checkPdf(await apply(pdf), repeated.pages);
    expect(problems.map((problem) => problem.check)).toContain(check);
  }
);

test('every export must report the expected pages and the checked PDF', () => {
  const good = { pageCount: PAGES, bytes: 10, sha256: 'ab', diagnostics: {} };
  const checks = (exports: (typeof good)[]) =>
    checkExports(exports, good, PAGES).map(({ check }) => check);
  expect(checks([good, good, good])).toEqual([]);
  // The earlier exports are correct. Only the last one differs.
  for (const fault of EXPORT_FAULTS)
    expect(checks(withFault([good, good, good], fault) as (typeof good)[])).toEqual([fault.check]);
});

test('the self-test has a known defect for each check', () => {
  const faults: string[] = [...PDF_FAULTS, ...EXPORT_FAULTS].map(({ check }) => check);
  // The self-test repeats an export of the built package for these two.
  faults.push('font-resolutions', 'compressions');
  expect([...new Set(faults)].sort()).toEqual([...BENCH_CHECKS].sort());
});

test('--keep claims a new directory and changes nothing that exists', () => {
  const root = join(directory, 'keep');
  const claimed = claimDirectory(join(root, 'run'));
  writeFileSync(join(claimed, 'repeated.docx'), 'mine');
  writeFileSync(join(root, 'file'), 'mine');
  symlinkSync(claimed, join(root, 'link'));
  symlinkSync(join(root, 'missing'), join(root, 'broken-link'));
  mkdirSync(join(root, 'empty'));
  // A second run with the same name loses, as a simultaneous run does.
  for (const name of ['run', 'file', 'link', 'broken-link', 'empty'])
    expect(() => claimDirectory(join(root, name))).toThrow('--keep needs a new directory');
  expect(readdirSync(claimed)).toEqual(['repeated.docx']);
  expect(readFileSync(join(claimed, 'repeated.docx'), 'utf8')).toBe('mine');
  expect(readFileSync(join(root, 'file'), 'utf8')).toBe('mine');
  expect(readdirSync(root).sort()).toEqual(['broken-link', 'empty', 'file', 'link', 'run']);
});

/** A small stand-in for the built package. `body` runs in each export. */
function converter(name: string, body: string) {
  const module = join(directory, `${name}.mjs`);
  writeFileSync(
    module,
    `import { deflate, deflateSync } from 'node:zlib';
    import { promisify } from 'node:util';
    const compress = promisify(deflate);
    let calls = 0;
    let earlier;
    export async function exportPdf(source, options) {
      const call = ++calls;
      const diagnostics = [];
      options.onFontResolution?.();
      ${body}
      return { bytes: source, pageCount: 1, diagnostics, timings: {} };
    }`
  );
  const input = join(directory, 'input');
  writeFileSync(input, 'source');
  return {
    module: pathToFileURL(module).href,
    input,
    output: join(directory, 'output'),
    exports: 2,
    countWork: true,
  };
}
async function measure(name: string, body: string, repeatExport = false) {
  return (await exportInProcess({ ...converter(name, body), repeatExport })).exports;
}
const TWO_STREAMS = 'deflateSync(source); await compress(source);';

test('the worker counts the work of each export', async () => {
  const checks = (exports: Awaited<ReturnType<typeof measure>>) =>
    exports.map(({ work }) => checkWork(work!, 2, 'first').map(({ check }) => check));
  const correct = await measure('correct', TWO_STREAMS);
  expect(correct.map(({ work }) => work)).toEqual([
    { compressions: 2, fontResolutions: 1 },
    { compressions: 2, fontResolutions: 1 },
  ]);
  expect(checks(correct)).toEqual([[], []]);
  // A page that is compressed again and discarded, then a complete export that is discarded.
  const page = await measure('page', `${TWO_STREAMS} await compress(source);`);
  expect(checks(page)).toEqual([['compressions'], ['compressions']]);
  const repeatedExport = await measure('repeated', TWO_STREAMS, true);
  expect(checks(repeatedExport)[0]).toEqual(['font-resolutions', 'compressions']);
});

test('an export that reports no font resolution gets a matching hint', () => {
  const message = (fontResolutions: number) =>
    checkWork({ compressions: 2, fontResolutions }, 2, 'warm').map((problem) => problem.message);
  expect(message(0)).toEqual([expect.stringContaining('did not report a font resolution')]);
  expect(message(0)[0]).not.toContain('repeated open');
  expect(message(2)).toEqual([expect.stringContaining('2 times. Look for a repeated open.')]);
});

test('a converter that avoids the counted functions cannot pass', () => {
  const work = { compressions: 0, fontResolutions: 1 };
  expect(checkWork(work, 2, 'first')).toMatchObject([{ check: 'compressions' }]);
  expect(checkWork(work, 2, 'warm')).toEqual([]);
});

test('the worker releases each PDF before the next export', async () => {
  // The stand-in collects garbage itself. The worker never does.
  const [, warm] = await measure(
    'release',
    `if (earlier) {
      const { setFlagsFromString } = await import('node:v8');
      const { runInNewContext } = await import('node:vm');
      setFlagsFromString('--expose-gc');
      await new Promise((resolve) => setImmediate(resolve));
      runInNewContext('gc')();
      if (earlier.deref()) diagnostics.push({ code: 'retained' });
      else diagnostics.push({ code: 'released' });
    }
    source = new Uint8Array(1 << 20).fill(call);
    earlier = new WeakRef(source);`
  );
  expect(warm!.diagnostics).toEqual({ released: 1 });
  // The last PDF is still there for the output checks.
  const output = readFileSync(join(directory, 'output'));
  expect([output.byteLength, output[0]]).toEqual([1 << 20, 2]);
});

test('stale scripts are found even when the declarations are current', () => {
  const root = join(directory, 'package');
  for (const folder of ['src', 'dist']) mkdirSync(join(root, folder), { recursive: true });
  const at = (file: string, seconds: number, text = '') => {
    writeFileSync(join(root, file), text);
    utimesSync(join(root, file), seconds, seconds);
  };
  expect(scriptStaleness('example', root)).toBe('example has no built scripts');
  at('src/index.ts', 100);
  at('src/part.ts', 100);
  at('dist/index.js', 200);
  at('dist/index.d.ts', 400);
  const record = {
    inputs: { 'src/index.ts': {}, 'src/part.ts': {} },
    outputs: { 'dist/index.js': {} },
  };
  at('dist/metafile-esm.json', 400, JSON.stringify(record));
  expect(scriptStaleness('example', root)).toBeNull();
  const stale = "example's built scripts are missing or older than their source";
  at('src/part.ts', 300);
  expect(scriptStaleness('example', root)).toBe(stale);
  at('src/part.ts', 100);
  rmSync(join(root, 'dist/index.js'));
  expect(scriptStaleness('example', root)).toBe(stale);
  at('dist/index.js', 200);
  rmSync(join(root, 'src/part.ts'));
  expect(scriptStaleness('example', root)).toBe(stale);
  // Some packages write `.mjs` scripts.
  at('src/part.ts', 100);
  record.outputs = { 'dist/index.mjs': {} } as never;
  at('dist/metafile-esm.json', 400, JSON.stringify(record));
  expect(scriptStaleness('example', root)).toBe(stale);
  at('dist/index.mjs', 50);
  expect(scriptStaleness('example', root)).toBe(stale);
  at('dist/index.mjs', 200);
  expect(scriptStaleness('example', root)).toBeNull();
});

test('a build record that cannot be read names the package', () => {
  const root = join(directory, 'record');
  mkdirSync(join(root, 'dist'), { recursive: true });
  const reason = (text: string) => {
    writeFileSync(join(root, 'dist/metafile-esm.json'), text);
    return scriptStaleness('example', root);
  };
  for (const text of ['', '{"inputs":{"src/ind', 'null', '{}', '{"inputs":{}}'])
    expect(reason(text)).toBe('example has an unreadable build record');
  expect(reason('{"inputs":{},"outputs":{"dist/index.js.map":{}}}')).toBe(
    'example has no built scripts'
  );
});

test('exports run in production with the default limits, and a failed export is named', async () => {
  const [sample] = await measure('mode', 'diagnostics.push({ code: process.env.NODE_ENV });');
  expect(sample!.diagnostics).toEqual({ production: 1 });
  expect(EXPORT_OPTIONS).toEqual({ useSystemFonts: false });
  await expect(
    measure(
      'late',
      `if (call === 2) throw Object.assign(new Error('Too slow'), { code: 'timedOut' });`
    )
  ).rejects.toThrow('input: export 2 of 2 failed with timedOut: Too slow. No report was written.');
});

/**
 * A stand-in export that does not finish. It ends by itself when the test removes `hold`, when the
 * test folder is gone, or after 30 seconds. It then writes `ended`, so a test can tell that end
 * from a stop by the command. The tests never signal a process by its number.
 */
function endless(root: string) {
  const file = (name: string) => JSON.stringify(join(root, name));
  writeFileSync(join(root, 'hold'), '');
  return converter(
    `endless-${basename(root)}`,
    `const { existsSync, writeFileSync } = await import('node:fs');
    const end = performance.now() + 30_000;
    writeFileSync(${file('started')}, '');
    while (existsSync(${file('hold')}) && performance.now() < end)
      await new Promise((done) => setTimeout(done, 20));
    writeFileSync(${file('ended')}, '');
    throw new Error('The stand-in ended by itself');`
  );
}

test('a process that reaches its limit names the document and the limit', async () => {
  const root = join(directory, 'limit');
  mkdirSync(root);
  try {
    await expect(exportInProcess(endless(root), 0.01)).rejects.toThrow(
      'input: the export process reached the limit of 0.01 minutes for 2 exports.'
    );
    expect(existsSync(join(root, 'ended'))).toBe(false);
  } finally {
    rmSync(join(root, 'hold'), { force: true });
  }
}, 60_000);

test('a worker that another process stops is reported', async () => {
  const stopped = converter('stopped', `process.kill(process.pid, 'SIGKILL');`);
  await expect(exportInProcess(stopped)).rejects.toThrow(
    'input: the export process stopped early (SIGKILL). No report was written.'
  );
});

/** Wait for a condition, but never longer than `seconds`. */
async function until(condition: () => boolean, seconds: number, failure: () => string) {
  const end = performance.now() + seconds * 1000;
  while (!condition()) {
    if (performance.now() > end) throw new Error(failure());
    await Bun.sleep(5);
  }
}

test.each([
  { signal: 'SIGINT', code: 130, keep: false },
  { signal: 'SIGTERM', code: 143, keep: false },
  { signal: 'SIGHUP', code: 129, keep: false },
  { signal: 'SIGTERM', code: 143, keep: true },
] as const)(
  'repeated $signal stops the export, keep: $keep',
  async ({ signal, code, keep }) => {
    const root = join(directory, `${signal}-${keep}`);
    const files = join(root, 'files');
    mkdirSync(files, { recursive: true });
    // Enough files that a second signal arrives before the removal ends.
    for (let index = 0; index < 1000; index++) writeFileSync(join(files, String(index)), '');
    mkdirSync(join(root, 'other'));
    const script = join(root, 'command.ts');
    writeFileSync(
      script,
      `import { exportInProcess, stopOnInterrupt } from ${JSON.stringify(join(import.meta.dir, '../scripts/pdf-bench.ts'))};
      stopOnInterrupt(() => ${keep ? undefined : JSON.stringify(files)});
      await exportInProcess(${JSON.stringify(endless(root))});`
    );
    const command = Bun.spawn([process.execPath, script], { stderr: 'pipe' });
    // The command and its worker share this pipe. It closes when both processes are gone.
    let errors = '';
    let allStopped = false;
    const pipe = (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of command.stderr) errors += decoder.decode(chunk, { stream: true });
      allStopped = true;
    })();
    const exited = () => command.exitCode !== null || command.signalCode !== null;
    try {
      const started = () => existsSync(join(root, 'started'));
      await until(
        () => started() || exited(),
        15,
        () => `The export did not start. ${errors}`
      );
      expect(started(), `The command ended before its export. ${errors}`).toBe(true);
      await until(
        () => exited() || (command.kill(signal), false),
        10,
        () => `The command did not stop. ${errors}`
      );
      expect([command.exitCode, command.signalCode]).toEqual([code, null]);
      await until(
        () => allStopped,
        5,
        () => 'The worker continues after its command.'
      );
      // `ended` would mean that the worker outlived the command and stopped by itself.
      expect(readdirSync(root).sort()).toEqual(
        ['command.ts', ...(keep ? ['files'] : []), 'hold', 'other', 'started'].sort()
      );
      if (keep) expect(readdirSync(files)).toHaveLength(1000);
    } finally {
      // Also after a failed assertion: release the worker, and stop this child by its handle.
      rmSync(join(root, 'hold'), { force: true });
      command.kill('SIGKILL');
      await Promise.race([pipe, Bun.sleep(10_000)]);
    }
  },
  60_000
);

// The command cannot see a layout whose result is discarded. `exportPdf` and `exportPdfFrom`
// share the code that requests the layout, so a counted session covers both.
test('each export requests one layout', async () => {
  const opened = await openDocumentForExport(repeated.docx, EXPORT_OPTIONS);
  if (!opened.ok) throw new Error(opened.reason);
  const { session } = opened;
  try {
    const requests: string[] = [];
    const counted: typeof session = {
      ...session,
      layout: () => (requests.push('default'), session.layout()),
      layoutFor: (mode) => (requests.push(mode), session.layoutFor(mode)),
    };
    const requestsOf = async (options?: Parameters<typeof exportPdfFrom>[1]) => {
      requests.length = 0;
      expect((await exportPdfFrom(counted, options)).pageCount).toBe(PAGES);
      return [...requests];
    };
    expect(await requestsOf()).toEqual(['default']);
    expect(await requestsOf()).toEqual(['default']);
    expect(await requestsOf({ displayMode: 'proposed' })).toEqual(['proposed']);
    expect(await requestsOf({ displayMode: 'proposed' })).toEqual(['proposed']);
  } finally {
    session.dispose();
  }
});
