// Run the read watcher against controlled child processes. Each test can release
// a process after an edit and verify which results the watcher still accepts.
import { spawn } from 'node:child_process';
import { CheckRunner, type ChildRun, type Exit, type Stream } from './check-reads-run.ts';

export const PASS = ' 2 pass\n 0 fail\n 5 expect() calls\nRan 2 tests across 1 file.\n';

export interface FakeRun {
  file: string;
  killed: boolean;
  /** Write a chunk to the process's stderr before it exits. */
  write(chunk: string): void;
  finish(
    code?: number,
    output?: string,
    loaded?: string[],
    sources?: Exit['sources']
  ): Promise<void>;
}

export function runner(
  dir: string,
  files: string[],
  jobs = 2,
  canStart?: () => boolean,
  batches?: Map<string, string[]>,
  /** Runs when a process starts, before the watcher prepares the next one. */
  onLaunch?: (file: string) => void
) {
  const runs: FakeRun[] = [];
  const reports: string[] = [];
  const streams: Record<Stream, string> = { stdout: '', stderr: '' };
  const launch = (file: string, onStderr: (chunk: string) => void): ChildRun => {
    let end!: (exit: Exit) => void;
    const done = new Promise<Exit>((resolveDone) => (end = resolveDone));
    let written = '';
    const run: FakeRun = {
      file,
      killed: false,
      write(chunk) {
        written += chunk;
        onStderr(chunk);
      },
      // The test runner writes results to stderr.
      async finish(code = 0, output = PASS, loaded = [], sources) {
        onStderr(output);
        end({ code, stdout: '', stderr: written + output, loaded, sources });
        await done;
        await Bun.sleep(0);
      },
    };
    runs.push(run);
    onLaunch?.(file);
    return { done, kill: () => (run.killed = true) };
  };
  const checks = new CheckRunner({
    root: dir,
    files,
    jobs,
    launch,
    canStart,
    batches,
    report: (text, stream) => {
      reports.push(text);
      streams[stream] += text;
    },
  });
  return { checks, runs, reports, streams };
}

/** The environment without the package script variables of an outer `bun run`. */
function cleanEnv() {
  const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: '1' };
  for (const key of Object.keys(env)) if (key.startsWith('npm_')) delete env[key];
  return env;
}

/** Start the runner in a scratch checkout, and read its output. */
export function start(dir: string, args: string[]) {
  const child = spawn(process.execPath, args, {
    cwd: dir,
    env: cleanEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
  const closed = new Promise<number | null>((done) => child.once('close', (code) => done(code)));
  /** A runner that keeps watching fails the wait, with its output. */
  const exited = () =>
    Promise.race([
      closed,
      Bun.sleep(10_000).then(() => {
        throw new Error('The runner did not exit:\n' + output);
      }),
    ]);
  const waitFor = async (text: string, from = 0) => {
    for (let tries = 0; tries < 400; tries++) {
      const at = output.indexOf(text, from);
      if (at >= 0) return at;
      await Bun.sleep(25);
    }
    throw new Error('Timed out waiting for ' + JSON.stringify(text) + ' in:\n' + output);
  };
  return {
    output: () => output,
    waitFor,
    exited,
    stop: () => child.kill('SIGINT'),
  };
}
