// Test processes write only to the current coverage run's private directory.
// A passing process alone does not prove that the assertion ran (filters, skips).
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export function checked(action: string, routes: string[]) {
  const directory = process.env.ACTION_EVIDENCE_DIR;
  if (directory)
    appendFileSync(join(directory, 'results'), JSON.stringify({ action, routes }) + '\n');
}

// Record a relative source location only. For an engine consumer, name
// its source explicitly to skip the public facade and shared helpers.
export function callerSite(stack: string | undefined, source?: string) {
  const frames = stack?.match(/packages\/(?:core|react|vue)\/src\/[\w./-]+\.tsx?:\d+/g);
  return frames?.find((frame) =>
    source ? frame.startsWith(source + ':') : !frame.startsWith('packages/core/')
  );
}

export function observeCaller(kind: string, source?: string) {
  const directory = process.env.ACTION_EVIDENCE_DIR;
  const site = callerSite(new Error().stack, source);
  if (site && directory) appendFileSync(join(directory, 'callers'), site + ':' + kind + '\n');
  return site;
}
