import { spawn } from 'bun';

// The same Bun test command owns every pass, exit code and watch rerun.
// The optional source preview reports changes while those tests run.
const args = process.argv.slice(2);
const tests = spawn([process.execPath, 'test', ...args], {
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
});

function interrupt() {
  tests.kill('SIGINT');
}
function terminate() {
  tests.kill('SIGTERM');
}
process.once('SIGINT', interrupt);
process.once('SIGTERM', terminate);
let close: (() => void) | undefined;
if (args.includes('--watch')) {
  try {
    const { watchReads } = await import('./read-preview.ts');
    close = watchReads();
  } catch {
    console.warn('[read preview] Cannot watch sources. The generated checks still run.');
  }
}
process.exitCode = await tests.exited;
process.off('SIGINT', interrupt);
process.off('SIGTERM', terminate);
close?.();
