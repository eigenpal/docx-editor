/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `bun run bench:pdf`: measure and check `exportPdf` of the built package on generated documents.
// See scripts/bench/README.md, "PDF export benchmark".
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { siblingsOf, staleness } from '../../../scripts/check-built-siblings.mjs';
import { validateOptions } from '../src/options.ts';
import {
  checkExports,
  checkPdf,
  checkWork,
  type BenchOutput,
  type BenchProblem,
} from './lib/pdf-bench-checks.ts';
import {
  BENCH_DOCUMENTS,
  benchDocument,
  type BenchDocumentName,
} from './lib/pdf-bench-documents.ts';
import { EXPORT_FAULTS, PDF_FAULTS, withFault } from './lib/pdf-bench-faults.ts';

const USAGE = `Usage: bun run bench:pdf [options]

  --pages N     pages in each generated document, 2 to 2000 (default 20)
  --rounds N    new processes for each document, 1 to 10 (default 3)
  --runs N      warm exports in each process, 1 to 20 (default 3)
  --json        print the full report as JSON
  --keep DIR    keep the DOCX and PDF files in DIR, which must not exist
  --self-test   add known defects and confirm that the checks report them`;

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const entry = join(packageRoot, 'dist/index.js');
/**
 * Packaged fonts only, so installed fonts cannot change the output. All other options keep the
 * package defaults, with the default limits on time, pages, and output bytes.
 */
export const EXPORT_OPTIONS = { useSystemFonts: false };
const PROCESS_LIMIT_MINUTES = 30;

interface ExportSample extends BenchOutput {
  readonly totalMs: number;
  readonly openMs: number;
  readonly layoutMs: number;
  readonly paintMs: number;
  readonly saveMs: number;
  readonly peakRssKiB: number;
}
interface ProcessSample {
  readonly importMs: number;
  readonly importPeakRssKiB: number;
  readonly exports: readonly ExportSample[];
}

function wholeNumber(name: string, value: string, minimum: number, maximum: number): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum)
    throw new Error(`--${name} must be a whole number from ${minimum} to ${maximum}.\n\n${USAGE}`);
  return number;
}

function readOptions() {
  try {
    return parseArgs({
      options: {
        pages: { type: 'string', default: '20' },
        rounds: { type: 'string', default: '3' },
        runs: { type: 'string', default: '3' },
        json: { type: 'boolean', default: false },
        keep: { type: 'string' },
        'self-test': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    }).values;
  } catch (error) {
    throw new Error(`${(error as Error).message}\n\n${USAGE}`);
  }
}

/**
 * Why a package's ES module scripts cannot be measured, or null when they are current. The build
 * records the scripts it wrote and each source file they contain. `staleness` covers only the
 * declarations, which a separate step of the build writes.
 */
export function scriptStaleness(name: string, directory: string): string | null {
  const record = join(directory, 'dist/metafile-esm.json');
  if (!existsSync(record)) return `${name} has no built scripts`;
  let inputs: string[];
  let scripts: string[];
  try {
    const { inputs: sources, outputs } = JSON.parse(readFileSync(record, 'utf8'));
    inputs = Object.keys(sources);
    // The build also writes source maps and lists them here, so check the scripts only.
    scripts = Object.keys(outputs).filter((file) => /\.m?js$/.test(file));
  } catch {
    return `${name} has an unreadable build record`;
  }
  if (!scripts.length) return `${name} has no built scripts`;
  const time = (file: string) =>
    statSync(join(directory, file), { throwIfNoEntry: false })?.mtimeMs;
  const oldest = scripts.reduce((a, file) => Math.min(a, time(file) ?? -Infinity), Infinity);
  // A file that no longer exists counts as changed.
  return inputs.some((file) => (time(file) ?? Infinity) > oldest)
    ? `${name}'s built scripts are missing or older than their source`
    : null;
}

/** Refuse a build that does not match the sources: its numbers and limits describe other code. */
function requireCurrentBuild(): void {
  const packages = [...siblingsOf(packageRoot), ['@docx-editor.dev/docx-to-pdf', packageRoot]];
  const problems = packages
    .flatMap(([name, directory]) => [staleness(name, directory), scriptStaleness(name, directory)])
    .filter(Boolean);
  if (problems.length) throw new Error(`Run \`bun run build:pdf\` first. ${problems.join('; ')}.`);
}

const NODE_ENVIRONMENT = {
  ...process.env,
  // Extra flags or preloaded modules would change what a process measures.
  NODE_OPTIONS: '',
  NODE_ENV: 'production',
  UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE ?? '4',
};

/**
 * Claim a directory for this run. `mkdir` fails for an existing file, directory, or symbolic
 * link, and only one of two simultaneous runs can create the same directory.
 */
export function claimDirectory(keep: string | undefined): string {
  if (keep === undefined) return mkdtempSync(join(tmpdir(), 'docx-pdf-bench-'));
  const directory = resolve(keep);
  mkdirSync(dirname(directory), { recursive: true });
  try {
    mkdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new Error(`--keep needs a new directory, but ${keep} exists. Choose another name.`);
  }
  return directory;
}

let running: Bun.Subprocess | undefined;

/** Remove only the directory that this run created. A stopping worker can still add a file. */
function removeOwned(directory: string): void {
  for (let attempt = 0; attempt < 10 && existsSync(directory); attempt++) {
    if (attempt) Bun.sleepSync(20);
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch (error) {
      if (attempt === 9) console.error(`Remove ${directory}: ${(error as Error).message}`);
    }
  }
}

/**
 * Stop the running export and remove the directory that `owned` names when the user interrupts
 * the command or closes its terminal. `owned` returns nothing for a `--keep` directory.
 *
 * The listeners stay registered. A terminal or a job runner can repeat a signal, and without a
 * listener the second one would end the process before it finishes the removal.
 */
export function stopOnInterrupt(owned: () => string | undefined): void {
  for (const [signal, code] of [
    ['SIGHUP', 129],
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)
    process.on(signal, () => {
      running?.kill('SIGKILL');
      const directory = owned();
      if (directory) removeOwned(directory);
      process.exit(code);
    });
}

interface ExportJob {
  readonly input: string;
  readonly output: string;
  readonly exports: number;
  readonly countWork?: boolean;
  readonly repeatExport?: boolean;
  /** The converter to import. The tests pass a stand-in. */
  readonly module?: string;
}

/** Export one document in a new Node.js process. The processes run one at a time. */
export async function exportInProcess(
  job: ExportJob,
  limitMinutes = PROCESS_LIMIT_MINUTES
): Promise<ProcessSample> {
  const complete = { module: pathToFileURL(entry).href, options: EXPORT_OPTIONS, ...job };
  const child = Bun.spawn(
    ['node', join(packageRoot, 'scripts/pdf-bench-worker.mjs'), JSON.stringify(complete)],
    { env: NODE_ENVIRONMENT, stdout: 'pipe', stderr: 'inherit' }
  );
  running = child;
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    child.kill('SIGKILL');
  }, limitMinutes * 60_000);
  const stdout = await new Response(child.stdout).text();
  await child.exited;
  clearTimeout(timer);
  running = undefined;
  if (child.exitCode === 0) return JSON.parse(stdout) as ProcessSample;
  const fail = (reason: string): never => {
    throw new Error(`${basename(job.input)}: ${reason} No report was written.`);
  };
  if (late)
    fail(
      `the export process reached the limit of ${limitMinutes} minutes for ${job.exports} exports. Use fewer pages or runs.`
    );
  if (!stdout.startsWith('{"failure"'))
    fail(
      `the export process stopped early (${child.signalCode ?? `exit code ${child.exitCode}`}).`
    );
  const { failure } = JSON.parse(stdout);
  return fail(
    `export ${failure.export} of ${job.exports} failed with ${failure.code}: ${failure.message}.`
  );
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

type Problem = BenchProblem & { readonly document: BenchDocumentName };

async function measure(
  directory: string,
  pages: number,
  rounds: number,
  runs: number,
  names: readonly BenchDocumentName[] = BENCH_DOCUMENTS
) {
  const documents = names.map((name) => {
    const { docx, pages: expected } = benchDocument(name, pages);
    const files = {
      input: join(directory, `${name}.docx`),
      output: join(directory, `${name}.pdf`),
    };
    writeFileSync(files.input, docx);
    return {
      name,
      expected,
      files,
      input: { bytes: docx.byteLength, sha256: sha256(docx) },
      processes: [] as ProcessSample[],
    };
  });
  // Reverse each second round, so neither document always runs first.
  for (let round = 0; round < rounds; round++)
    for (const document of round % 2 ? [...documents].reverse() : documents)
      document.processes.push(await exportInProcess({ ...document.files, exports: runs + 1 }));
  return documents;
}

type Measured = Awaited<ReturnType<typeof measure>>[number];

/** Check one document after all timing is complete, and count its work in another process. */
async function check({ name, expected, files, processes }: Measured) {
  const counted = (await exportInProcess({ ...files, exports: 2, countWork: true })).exports;
  const pdf = readFileSync(files.output);
  const { problems, streams } = await checkPdf(pdf, expected);
  const exports = [...processes.flatMap((sample) => sample.exports), ...counted];
  const written = { bytes: pdf.byteLength, sha256: sha256(pdf) };
  problems.push(...checkExports(exports, written, expected.length));
  const [first, warm] = counted;
  // Work cannot be compared with the streams of a file that a reader rejects.
  if (streams)
    problems.push(
      ...checkWork(first!.work!, streams, 'first'),
      ...checkWork(warm!.work!, streams, 'warm')
    );
  return {
    problems: problems.map((problem): Problem => ({ document: name, ...problem })),
    pdf,
    exports,
    written,
    work: {
      pdfStreams: streams,
      firstExport: { ...first!.work!, diagnostics: first!.diagnostics },
      warmExport: { ...warm!.work!, diagnostics: warm!.diagnostics },
    },
  };
}

function summarize(processes: readonly ProcessSample[]) {
  const phases = ['totalMs', 'openMs', 'layoutMs', 'paintMs', 'saveMs'] as const;
  const medians = (samples: readonly ExportSample[]) =>
    Object.fromEntries(
      phases.map((phase) => [phase, median(samples.map((sample) => sample[phase]))])
    ) as Record<(typeof phases)[number], number>;
  const mebibytes = (read: (sample: ProcessSample) => number) => median(processes.map(read)) / 1024;
  return {
    importMs: median(processes.map(({ importMs }) => importMs)),
    firstExport: medians(processes.map(({ exports }) => exports[0]!)),
    warmExport: medians(processes.flatMap(({ exports }) => exports.slice(1))),
    peakRssMiB: {
      afterImport: mebibytes(({ importPeakRssKiB }) => importPeakRssKiB),
      afterFirstExport: mebibytes(({ exports }) => exports[0]!.peakRssKiB),
      afterAllExports: mebibytes(({ exports }) => exports.at(-1)!.peakRssKiB),
    },
  };
}

async function report(directory: string, pages: number, rounds: number, runs: number) {
  const measured = await measure(directory, pages, rounds, runs);
  const checked: Awaited<ReturnType<typeof check>>[] = [];
  for (const document of measured) checked.push(await check(document));
  // The limits come from the source, so confirm that it still matches the measured build.
  requireCurrentBuild();
  const { timeoutMs, maxPages, maxBytes: maxOutputBytes } = validateOptions(EXPORT_OPTIONS);
  const node = Bun.spawnSync(['node', '--version'], { env: NODE_ENVIRONMENT });
  return {
    version: 1,
    settings: {
      pages,
      rounds,
      warmExportsPerRound: runs,
      exportOptions: EXPORT_OPTIONS,
      exportLimits: { timeoutMs, maxPages, maxOutputBytes },
      node: node.stdout.toString().trim(),
      nodeEnv: NODE_ENVIRONMENT.NODE_ENV,
      platform: `${process.platform} ${process.arch}`,
      availableParallelism: availableParallelism(),
      uvThreadpoolSize: NODE_ENVIRONMENT.UV_THREADPOOL_SIZE,
      peakRssSource: process.platform === 'linux' ? 'VmHWM' : 'maxRSS',
    },
    documents: measured.map(({ name, input, processes }, index) => {
      const { pageCount, bytes, sha256: hash, diagnostics } = processes[0]!.exports[0]!;
      return {
        name,
        input,
        output: { pageCount, bytes, sha256: hash, diagnostics },
        // Counts from a separate process. They do not depend on the speed of the machine.
        work: checked[index]!.work,
        median: summarize(processes),
        processes,
      };
    }),
    problems: checked.flatMap(({ problems }) => problems),
  };
}

type Report = Awaited<ReturnType<typeof report>>;

function table({ settings, documents }: Report): string {
  const line = (label: string, values: readonly string[]) =>
    label.padEnd(28) + values.map((value) => value.padStart(26)).join('');
  const row = (label: string, read: (document: Report['documents'][number]) => string) =>
    line(label, documents.map(read));
  const milliseconds = (value: number) => `${value.toFixed(value < 10 ? 1 : 0)} ms`;
  // The spread shows whether a difference between two medians is larger than the noise.
  const spread = (value: number, samples: readonly number[]) => {
    const [low, high] = [Math.min(...samples), Math.max(...samples)].map((ms) => ms.toFixed(0));
    return `${samples.length > 1 ? `(${low} to ${high}) ` : ''}${milliseconds(value)}`;
  };
  const totals = (exports: readonly ExportSample[]) => exports.map(({ totalMs }) => totalMs);
  const phases = (label: string, key: 'firstExport' | 'warmExport') => [
    row(label, ({ median: m, processes }) =>
      spread(
        m[key].totalMs,
        processes.flatMap(({ exports }) =>
          totals(key === 'firstExport' ? exports.slice(0, 1) : exports.slice(1))
        )
      )
    ),
    ...(['open', 'layout', 'paint', 'save'] as const).map((phase) =>
      row(`  ${phase}`, ({ median: m }) => milliseconds(m[key][`${phase}Ms`]))
    ),
  ];
  const memory = (label: string, key: keyof Report['documents'][number]['median']['peakRssMiB']) =>
    row(label, ({ median: m }) => `${m.peakRssMiB[key].toFixed(0)} MiB`);
  return [
    `Pages: ${settings.pages}. Processes for each document: ${settings.rounds}. Warm exports in each process: ${settings.warmExportsPerRound}.`,
    `Node.js ${settings.node}, ${settings.platform}, ${settings.availableParallelism} processors, ${settings.uvThreadpoolSize} libuv threads, packaged fonts`,
    '',
    line(
      'Medians (range)',
      documents.map(({ name }) => name)
    ),
    row('Import the package', ({ median: m, processes }) =>
      spread(
        m.importMs,
        processes.map(({ importMs }) => importMs)
      )
    ),
    ...phases('First export', 'firstExport'),
    ...phases('Warm export', 'warmExport'),
    'Peak memory since process start',
    memory('  after the import', 'afterImport'),
    memory('  after the first export', 'afterFirstExport'),
    memory('  after all exports', 'afterAllExports'),
    row('PDF pages', ({ output }) => String(output.pageCount)),
    row('PDF bytes', ({ output }) => String(output.bytes)),
    row('Diagnostics', ({ output }) =>
      String(Object.values(output.diagnostics).reduce((sum, count) => sum + count, 0))
    ),
    row('PDF SHA-256', ({ output }) => output.sha256.slice(0, 12)),
  ].join('\n');
}

/** Prove on the built package that a correct PDF passes and that each known defect is reported. */
async function selfTest(directory: string, pages: number): Promise<boolean> {
  // One document is enough: the defects do not depend on its words.
  const [document] = await measure(directory, pages, 1, 1, ['repeated']);
  const { files, expected } = document!;
  const { problems: clean, pdf, exports, written, work } = await check(document!);
  const list = (problems: readonly BenchProblem[]) =>
    problems.map(({ check: name, message }) => `\n          ${name}: ${message}`).join('');
  let passed = true;
  const result = (name: string, ok: boolean, details: string) => {
    passed &&= ok;
    console.log(ok ? `ok      ${name}` : `FAILED  ${name}${details}`);
  };
  const defect = (name: string, wanted: string, found: readonly BenchProblem[]) =>
    result(
      `${name}: ${wanted}`,
      found.some((problem) => problem.check === wanted),
      list(found) || '\n          No check reported it.'
    );
  result('a correct PDF passes', clean.length === 0, list(clean));
  for (const { name, check: wanted, apply } of PDF_FAULTS)
    defect(name, wanted, (await checkPdf(await apply(pdf), expected)).problems);
  for (const fault of EXPORT_FAULTS)
    defect(fault.name, fault.check, checkExports(withFault(exports, fault), written, pages));
  const repeated = await exportInProcess({
    ...files,
    exports: 1,
    countWork: true,
    repeatExport: true,
  });
  const found = checkWork(repeated.exports[0]!.work!, work.pdfStreams, 'first');
  for (const wanted of ['font-resolutions', 'compressions'])
    defect('an export runs twice', wanted, found);
  return passed;
}

async function main(): Promise<boolean> {
  const options = readOptions();
  if (options.help) {
    console.log(USAGE);
    return true;
  }
  const pages = wholeNumber('pages', options.pages, 2, 2000);
  const rounds = wholeNumber('rounds', options.rounds, 1, 10);
  const runs = wholeNumber('runs', options.runs, 1, 20);
  requireCurrentBuild();
  // Listen first, so no signal can arrive between the new directory and its listener.
  let owned: string | undefined;
  stopOnInterrupt(() => owned);
  const directory = claimDirectory(options.keep);
  if (options.keep === undefined) owned = directory;
  try {
    if (options['self-test']) return await selfTest(directory, pages);
    const result = await report(directory, pages, rounds, runs);
    console.log(options.json ? JSON.stringify(result, null, 2) : table(result));
    if (!options.json && !result.problems.length) console.log('\nAll output checks passed.');
    for (const { document, check: name, message } of result.problems)
      console.error(`\n${document}, ${name}: ${message}`);
    return result.problems.length === 0;
  } finally {
    if (owned) removeOwned(owned);
  }
}

if (import.meta.main) {
  try {
    if (!(await main())) process.exitCode = 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
