// Test processes write only to the current coverage run's private directory.
// A passing process alone does not prove that the assertion ran (filters, skips).
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export function checked(action: string, routes: string[]) {
  const directory = process.env.ACTION_EVIDENCE_DIR;
  if (directory)
    appendFileSync(join(directory, 'results'), JSON.stringify({ action, routes }) + '\n');
}

export function observeCaller(kind: string) {
  const directory = process.env.ACTION_EVIDENCE_DIR;
  const site = new Error().stack?.match(/packages\/(?:react|vue)\/src\/[\w./-]+\.tsx?:\d+/)?.[0];
  if (site && directory) appendFileSync(join(directory, 'callers'), site + ':' + kind + '\n');
  return site;
}
