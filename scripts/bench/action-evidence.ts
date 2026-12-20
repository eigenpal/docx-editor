// Test processes write only to the current coverage run's private directory.
// A passing process alone does not prove that the assertion ran (filters, skips).
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

// A frame list belongs to one assertion. A test cannot reuse a previous
// assertion's list or pass a hand-written line number as evidence.
const captured = new WeakSet<readonly string[]>();

export function checked(action: string, routes: string[], frames?: readonly string[]) {
  if (frames && !captured.delete(frames))
    throw new Error('Use a fresh editorFrames() capture for ' + action);
  const directory = process.env.ACTION_EVIDENCE_DIR;
  if (directory)
    appendFileSync(
      join(directory, 'results'),
      JSON.stringify({ action, routes, frames: frames ?? [] }) + '\n'
    );
}

// Take the stack inside a spy reached by the action. Pass only this action's
// frames to checked(), even when an earlier action failed before its assertion.
export function editorFrames(): readonly string[] {
  let stack: string | undefined;
  const limit = Error.stackTraceLimit;
  try {
    Error.stackTraceLimit = 200;
    stack = new Error().stack;
  } finally {
    Error.stackTraceLimit = limit;
  }
  const frames = Object.freeze(editorFrameLocations(stack));
  captured.add(frames);
  return frames;
}

export function editorFrameLocations(stack: string | undefined): string[] {
  const root = join(import.meta.dir, '../..').replaceAll('\\', '/') + '/';
  const frames: string[] = [];
  for (const line of stack?.split('\n') ?? []) {
    const path = line
      .replaceAll('\\', '/')
      .trim()
      .replace(/^at (?:.*? \()?/, '')
      .replace(/^file:\/\//, '');
    if (!path.startsWith(root)) continue;
    const site = path.slice(root.length).replace(/\)$/, '');
    if (/^packages\/core\/src\/editor\/[\w./-]+\.ts:\d+:\d+$/.test(site)) frames.push(site);
  }
  return frames;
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
  if (!directory) return;
  const site = callerSite(new Error().stack, source);
  if (site) recordCaller(site, kind);
}

// Record a site that a test has already attributed, such as an adapter
// selector that ran inside a wrapped hook.
export function recordCaller(site: string, kind: string) {
  const directory = process.env.ACTION_EVIDENCE_DIR;
  if (directory) appendFileSync(join(directory, 'callers'), site + ':' + kind + '\n');
}
