// Test-only action scope. Never store document data or identities in a report.
import { reads } from './read-registry.ts';

type Read = keyof typeof reads;
type Phase = 'input' | 'preview' | 'deferred' | 'commit';
type Boundary = 'invalidation' | 'eviction' | 'validation';
type Identity = object | number | boolean | string | undefined;
interface Group {
  read: Read;
  calls: number;
  builds: number;
  visits: number;
  copied: number;
  callers: Map<string, number>;
  phases: Set<Phase>;
  boundary?: Boundary;
}

function caller() {
  const sources = new Error().stack?.match(
    /packages\/(?:core|react|vue)\/src\/[\w./-]+\.tsx?:\d+/g
  );
  return sources?.slice(0, 2).join(' via ') ?? 'test';
}

// The initiator owns the recorder. Deferred callbacks close over this instance,
// so another input cannot take ownership. Release keys at every terminal path.
export function actionAttribution(capacity = 128) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Invalid recording limit');
  const groups: { keys: readonly Identity[]; data: Group }[] = [];
  let ended = false;
  let incomplete = false;
  let observations = 0;
  function record(
    read: Read,
    keys: readonly Identity[],
    work: {
      built: boolean;
      copied?: number;
      visits?: number;
      boundary?: Boundary;
      phase?: Phase;
      source?: string;
    }
  ) {
    if (ended) throw new Error('Read after action completion or cancellation');
    if (incomplete) return;
    if (++observations > capacity || keys.length > 64) {
      incomplete = true;
      return;
    }
    const { built, copied = 0, visits = 0, phase = 'input', boundary } = work;
    if (
      typeof built !== 'boolean' ||
      ![copied, visits].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      throw new Error('Invalid work for ' + read);
    let group: Group | undefined;
    if (!boundary) {
      for (let i = groups.length - 1; i >= 0; --i) {
        const previous = groups[i]!;
        if (
          previous.data.read === read &&
          previous.keys.length === keys.length &&
          previous.keys.every((key, index) => key === keys[index])
        ) {
          group = previous.data;
          break;
        }
      }
    }
    if (!group) {
      group = {
        read,
        calls: 0,
        builds: 0,
        copied: 0,
        visits: 0,
        callers: new Map(),
        phases: new Set(),
        boundary,
      };
      groups.push({ keys: [...keys], data: group });
    }
    const source = work.source ?? caller();
    group.callers.set(source, (group.callers.get(source) ?? 0) + 1);
    group.phases.add(phase);
    group.calls++;
    if (built) group.builds++;
    group.copied += copied;
    group.visits += visits;
    if (!Number.isSafeInteger(group.visits) || !Number.isSafeInteger(group.copied))
      throw new Error('Invalid total for ' + read);
  }
  function cancel() {
    ended = true;
    groups.length = 0;
  }
  function finish() {
    if (ended) throw new Error('Action already closed');
    try {
      if (incomplete) throw new Error('Incomplete action measurement: recording limit exceeded');
      return groups.map(({ data }) => ({
        ...data,
        phases: [...data.phases],
        callers: Object.fromEntries(data.callers),
        owner: reads[data.read].owner,
      }));
    } finally {
      cancel();
    }
  }
  return { record, finish, cancel };
}

export type WorkGroup = ReturnType<ReturnType<typeof actionAttribution>['finish']>[number];
export function duplicates(groups: WorkGroup[]) {
  return groups
    .filter((group) => group.builds > 1)
    .map((group) => {
      const callers = Object.entries(group.callers)
        .map(([name, n]) => `${name} ×${n}`)
        .join(', ');
      return `${group.read} · ${group.phases.join('/')} · ${group.builds} builds for ${group.calls} requests (target 1), ${group.copied} copied, ${group.visits} visits · ${callers} · ${group.owner}`;
    });
}
