/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Where each record of a room's baseline lives in the shared room.
 *
 * A session works on its own document, where one Yjs client wrote the whole seed. The shared
 * room holds the same records only once somebody edits near them, in groups of neighbouring
 * blocks. Each group has a client ID of its own there, so two participants who add the same
 * group at the same time write identical items, and Yjs keeps one copy. This layout names the
 * group of every clock of the seed, and translates item IDs between the two documents.
 */
import * as Y from 'yjs';
import { BaselineError, ByteWriter, type ByteReader } from './bytes.ts';

/** Yjs draws the client ID of a document from the numbers below this one. */
const CLIENT_RANGE = 2 ** 32;
/** The IDs of a compact room's baselines start here. */
const BASELINE_RANGE = 2 * CLIENT_RANGE;
/** The IDs one baseline can use. */
const BASELINE_IDS = 2 ** 20;
/** Keeps every ID in five bytes of an update. */
const BASELINE_RANGE_END = 2 ** 35;
const BASELINE_SLOTS = (BASELINE_RANGE_END - BASELINE_RANGE) / BASELINE_IDS;
/** The seed itself and the writer of the baseline come before the groups. */
const FIRST_GROUP = 2;
/** More characters and records than any seed within the document limits holds. */
const MAX_SEED_CLOCK = 2 ** 28;
/** A run starts before and after a node's records, so 200,000 nodes have fewer than this. */
const MAX_RUNS = 2 ** 19;

/** Sessions write with the IDs above every baseline's. */
const SESSION_RANGE = BASELINE_RANGE_END;
/** How many of those IDs each host ID has. The highest one is still an exact integer. */
const SESSIONS_OF_HOST = 2 ** 20;

/** Whether a host's document can have this ID. Every other ID belongs to sessions or baselines. */
export const isHostClient = (client: number): boolean =>
  Number.isInteger(client) && client >= 0 && client < CLIENT_RANGE;

function randomUint32(): number {
  const word = new Uint32Array(1);
  globalThis.crypto.getRandomValues(word);
  return word[0]!;
}

// Draw only the bits needed for a slot. The 24,576 baseline slots use 15 bits.
// Retry the unused values instead of assigning them to the first 8,192 slots.
// All 20-bit session slots are valid, so a session needs only one draw.
function drawSlot(count: number): number {
  const mask = 2 ** Math.ceil(Math.log2(count)) - 1;
  let slot: number;
  do {
    slot = randomUint32() & mask;
  } while (slot >= count);
  return slot;
}

const drawSession = (hostClient: number): number =>
  SESSION_RANGE + hostClient * SESSIONS_OF_HOST + drawSlot(SESSIONS_OF_HOST);

/**
 * Draws the client ID a session writes with. Two sessions that write with one ID divide the
 * room without an error, so an ID never depends on the host document's alone: an app can give
 * two documents the same fixed ID, and Yjs can replace that one later. It follows the host's
 * ID, so participants keep their order. It is never the ID of a host: a host can write its own
 * data to the room while a session's change is on its way there.
 */
export function sessionClientOf(
  hostClient: number,
  taken: (client: number) => boolean = () => false
): number {
  let client = drawSession(hostClient % CLIENT_RANGE);
  // Anybody can take all IDs of one host.
  while (taken(client)) client = drawSession(randomUint32());
  return client;
}

/** The host ID that a session's ID follows. */
export const hostOfSession = (client: number): number =>
  Math.floor((client - SESSION_RANGE) / SESSIONS_OF_HOST);

/** Whether an ID belongs to a baseline: only a reader of that baseline can place its items. */
export const isBaselineClient = (client: number): boolean =>
  client >= BASELINE_RANGE && client < BASELINE_RANGE_END;

/** A new baseline's first ID. Two seeds of one room must not write the same items. */
export function drawBaselineIds(): number {
  return BASELINE_RANGE + drawSlot(BASELINE_SLOTS) * BASELINE_IDS;
}

/** The client ID of the item that holds the baseline in the room. */
export const baselineWriterOf = (seed: number): number => seed + 1;

export type Struct = Y.Item | Y.GC;
export type MapId = (id: Y.ID) => Y.ID;

/** A piece of the seed that belongs to one group. */
export interface SeedRun {
  /** Its first clock. It ends where the next run starts. */
  readonly start: number;
  readonly group: number;
}

/** The last index in `[0, count)` whose value is at most `clock`. Values ascend from 0. */
function lastAtMost(count: number, valueAt: (index: number) => number, clock: number): number {
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (valueAt(middle) <= clock) low = middle;
    else high = middle - 1;
  }
  return low;
}

export class SeedLayout {
  /** Where each run starts within its group. */
  private readonly offsets: number[] = [];
  private readonly runsOf = new Map<number, number[]>();

  constructor(
    /** The client that wrote the seed, in a session's document. */
    readonly seed: number,
    private readonly runs: readonly SeedRun[],
    /** The clock after the seed's last item. */
    readonly end: number
  ) {
    const filled = new Map<number, number>();
    runs.forEach(({ start, group }, run) => {
      const at = filled.get(group) ?? 0;
      this.offsets.push(at);
      filled.set(group, at + this.endOf(run) - start);
      const own = this.runsOf.get(group);
      if (own) own.push(run);
      else this.runsOf.set(group, [run]);
    });
  }

  private endOf(run: number): number {
    return this.runs[run + 1]?.start ?? this.end;
  }

  private clientOf(group: number): number {
    return this.seed + FIRST_GROUP + group;
  }

  private groupRuns(client: number): readonly number[] | undefined {
    return this.runsOf.get(client - this.seed - FIRST_GROUP);
  }

  /** Whether a client of the shared room has one of the IDs of this baseline. */
  owns(client: number): boolean {
    return client >= this.seed && client < this.seed + BASELINE_IDS;
  }

  /** Whether a client of the shared room is one of this baseline's groups. */
  isGroup(client: number): boolean {
    return this.groupRuns(client) !== undefined;
  }

  /** How many clocks a group has, or null for a client that is not one of the groups. */
  lengthOf(client: number): number | null {
    const last = this.groupRuns(client)?.at(-1);
    if (last === undefined) return null;
    return this.offsets[last]! + this.endOf(last) - this.runs[last]!.start;
  }

  /** Whether `room` holds a group. */
  hasGroup(room: Y.Doc, client: number): boolean {
    return Y.getState(room.store, client) >= (this.lengthOf(client) ?? 0);
  }

  private runAt(clock: number): number {
    if (clock >= this.end) throw new BaselineError('range');
    return lastAtMost(this.runs.length, (run) => this.runs[run]!.start, clock);
  }

  /** The room's ID of an item in a session's document. */
  toRoom(id: Y.ID): Y.ID {
    if (id.client !== this.seed) return id;
    const run = this.runAt(id.clock);
    const { start, group } = this.runs[run]!;
    return Y.createID(this.clientOf(group), this.offsets[run]! + id.clock - start);
  }

  /**
   * The ID in a session's document of an item in the room. An ID that no group holds stays as
   * it is: a participant can write anything to the room, and what names such an item waits.
   */
  toSession(id: Y.ID): Y.ID {
    for (const range of this.rangesInSession(id.client, id.clock, 1)) {
      return Y.createID(range.client, range.clock);
    }
    return id;
  }

  /** A range of the seed as the ranges of the groups that hold it. */
  *rangesInRoom(client: number, clock: number, length: number): Generator<ClockRange> {
    if (client !== this.seed) return yield { client, clock, length };
    const end = clock + length;
    if (end > this.end) throw new BaselineError('range');
    let run = this.runAt(clock);
    for (let at = clock; at < end; run += 1) {
      const until = Math.min(end, this.endOf(run));
      const { start, group } = this.runs[run]!;
      yield {
        client: this.clientOf(group),
        clock: this.offsets[run]! + at - start,
        length: until - at,
      };
      at = until;
    }
  }

  /** What a range of a room's client covers in a session's document. */
  *rangesInSession(client: number, clock: number, length: number): Generator<ClockRange> {
    const runs = this.groupRuns(client);
    if (!runs) return yield { client, clock, length };
    const end = clock + length;
    let index = lastAtMost(runs.length, (at) => this.offsets[runs[at]!]!, clock);
    for (let at = clock; at < end; index += 1) {
      const run = runs[index];
      if (run === undefined) return;
      const { start } = this.runs[run]!;
      const shift = at - this.offsets[run]!;
      const size = Math.min(end - at, this.endOf(run) - start - shift);
      if (size <= 0) return;
      yield { client: this.seed, clock: start + shift, length: size };
      at += size;
    }
  }

  /** A group's items as a session's document holds them, for the room. */
  groupSection(document: Y.Doc, client: number, change: RoomChange): void {
    const structs = structsOf(document, this.seed);
    const pieces: [struct: Struct, offset: number, length: number][] = [];
    for (const run of this.groupRuns(client)!) {
      const end = this.endOf(run);
      let at = this.runs[run]!.start;
      for (let index = Y.findIndexSS(structs, at); at < end; index += 1) {
        const struct = structs[index]!;
        const until = Math.min(end, struct.id.clock + struct.length);
        pieces.push([struct, at - struct.id.clock, until - at]);
        at = until;
      }
    }
    change.section(client, 0, pieces);
  }

  /**
   * Checks the items of the seed one after the other. Throws unless every run starts with one,
   * and no item names one of another group. A participant can then add each group to the room
   * alone.
   */
  checkGroups(): {
    /** The item at `clock` names these: its neighbours, and the one that holds its parent. */
    next(clock: number, origin: Y.ID | null, rightOrigin: Y.ID | null, holder: Y.ID | null): void;
    end(): void;
  } {
    const { runs } = this;
    let run = -1;
    let following = runs[0]!.start;
    return {
      next: (clock, origin, rightOrigin, holder) => {
        if (clock > following) throw new BaselineError('split');
        if (clock === following) following = runs[(run += 1) + 1]?.start ?? Infinity;
        const shared =
          (!origin || this.sharesGroup(run, origin)) &&
          (!rightOrigin || this.sharesGroup(run, rightOrigin)) &&
          (!holder || this.sharesGroup(run, holder));
        if (!shared) throw new BaselineError('group');
      },
      end: () => {
        if (run !== runs.length - 1) throw new BaselineError('split');
      },
    };
  }

  private sharesGroup(run: number, { client, clock }: Y.ID): boolean {
    const { start, group } = this.runs[run]!;
    if (client !== this.seed) return false;
    return clock >= start || this.runs[this.runAt(clock)]!.group === group;
  }

  write(writer: ByteWriter): void {
    if (this.end > MAX_SEED_CLOCK || this.runs.length > MAX_RUNS) {
      throw new BaselineError('too-large');
    }
    writer.uint(this.seed).uint(this.end).uint(this.runs.length);
    for (const { group } of this.runs) writer.uint(group);
    this.runs.forEach(({ start }, run) => writer.uint(this.endOf(run) - start));
  }

  static read(reader: ByteReader): SeedLayout {
    const [seed, end, count] = [reader.uint(), reader.uint(), reader.uint()];
    const slot = (seed - BASELINE_RANGE) / BASELINE_IDS;
    if (!Number.isInteger(slot) || slot < 0 || slot >= BASELINE_SLOTS) {
      throw new BaselineError('client');
    }
    if (end > MAX_SEED_CLOCK || count === 0 || count > Math.min(MAX_RUNS, reader.left)) {
      throw new BaselineError('range');
    }
    const groups: number[] = [];
    for (let run = 0; run < count; run += 1) {
      const group = reader.uint();
      if (group >= BASELINE_IDS - FIRST_GROUP) throw new BaselineError('group');
      groups.push(group);
    }
    const runs: SeedRun[] = [];
    let start = 0;
    for (const group of groups) {
      const length = reader.uint();
      if (length === 0) throw new BaselineError('range');
      runs.push({ start, group });
      start += length;
    }
    if (start !== end) throw new BaselineError('range');
    return new SeedLayout(seed, runs, end);
  }
}

export interface ClockRange {
  readonly client: number;
  readonly clock: number;
  readonly length: number;
}

export const structsOf = (document: Y.Doc, client: number): Struct[] =>
  (document.store.clients.get(client) ?? []) as Struct[];

/** Writes items with their references to other items translated. */
class MappedEncoder extends Y.UpdateEncoderV1 {
  constructor(private readonly mapId: MapId) {
    super();
  }
  override writeLeftID(id: Y.ID): void {
    super.writeLeftID(this.mapId(id));
  }
  override writeRightID(id: Y.ID): void {
    super.writeRightID(this.mapId(id));
  }
}

/** Collects the parts of one Yjs update for the other document. */
export class RoomChange {
  private readonly sections: Uint8Array[] = [];
  private readonly deletes = new Map<number, ClockRange[]>();

  constructor(private readonly mapId: MapId) {}

  get empty(): boolean {
    return this.sections.length === 0 && this.deletes.size === 0;
  }

  /** The items of one client from `clock`: whole ones, apart from the first and collected ones. */
  section(
    client: number,
    clock: number,
    pieces: readonly (readonly [struct: Struct, offset: number, length: number])[]
  ): void {
    const encoder = new MappedEncoder(this.mapId);
    let at = clock;
    for (const [struct, offset, length] of pieces) {
      if (offset + length === struct.length) struct.write(encoder as never, offset);
      // Collected neighbours merge, across groups too.
      else if (struct instanceof Y.GC) new Y.GC(struct.id, length).write(encoder as never, 0);
      else throw new BaselineError('split');
      // A document that keeps its deleted content says so only in its deletions.
      if (struct instanceof Y.Item && struct.deleted) this.delete({ client, clock: at, length });
      at += length;
    }
    const head = new ByteWriter().uint(pieces.length).uint(client).uint(clock);
    this.sections.push(head.raw(encoder.toUint8Array()).done());
  }

  /** Every item `document` holds of `client` from `clock` on. */
  itemsFrom(document: Y.Doc, client: number, clock: number): void {
    const structs = structsOf(document, client);
    const first = Y.findIndexSS(structs, clock);
    this.section(
      client,
      clock,
      structs.slice(first).map((struct, index) => {
        const offset = index === 0 ? clock - struct.id.clock : 0;
        return [struct, offset, struct.length - offset] as const;
      })
    );
  }

  delete(range: ClockRange): void {
    const known = this.deletes.get(range.client);
    if (known) known.push(range);
    else this.deletes.set(range.client, [range]);
  }

  /** The update, in the encoding `Y.applyUpdate` reads. */
  update(): Uint8Array {
    const writer = new ByteWriter().uint(this.sections.length);
    for (const section of this.sections) writer.raw(section);
    writer.uint(this.deletes.size);
    for (const [client, ranges] of this.deletes) {
      writer.uint(client).uint(ranges.length);
      for (const { clock, length } of ranges) writer.uint(clock).uint(length);
    }
    return writer.done();
  }
}
