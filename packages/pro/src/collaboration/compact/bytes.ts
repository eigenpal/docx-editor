/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Bytes of a compact room's baseline. A baseline comes from the room, so any participant can
 * have written it: every read here is bounded, and a read past the end throws.
 */
import { Inflate, deflateSync } from 'fflate';

/** Compressed input fed per step, so one step inflates at most about 16 MiB (ratio 1032:1). */
const INPUT_SLICE = 16 * 1024;

/** A baseline this build cannot read. The bridge reports it as `invalid-baseline`. */
export class BaselineError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'BaselineError';
  }
}

/** Appends variable-length unsigned numbers and byte ranges. */
export class ByteWriter {
  private bytes = new Uint8Array(1024);
  private at = 0;

  private reserve(count: number): void {
    if (this.at + count <= this.bytes.length) return;
    const next = new Uint8Array(Math.max(this.bytes.length * 2, this.at + count));
    next.set(this.bytes.subarray(0, this.at));
    this.bytes = next;
  }

  uint(value: number): this {
    this.reserve(8);
    let rest = value;
    while (rest > 127) {
      this.bytes[this.at++] = 128 | (rest % 128);
      rest = Math.floor(rest / 128);
    }
    this.bytes[this.at++] = rest;
    return this;
  }

  raw(bytes: Uint8Array): this {
    this.reserve(bytes.length);
    this.bytes.set(bytes, this.at);
    this.at += bytes.length;
    return this;
  }

  /** A byte range with its length first. */
  sized(bytes: Uint8Array): this {
    return this.uint(bytes.length).raw(bytes);
  }

  done(): Uint8Array {
    return this.bytes.slice(0, this.at);
  }
}

/** Reads what {@link ByteWriter} wrote. */
export class ByteReader {
  private at = 0;

  constructor(private readonly bytes: Uint8Array) {}

  /** The bytes left: no honest count of entries is larger. */
  get left(): number {
    return this.bytes.length - this.at;
  }

  uint(): number {
    let value = 0;
    let scale = 1;
    for (let step = 0; step < 8; step += 1) {
      const byte = this.bytes[this.at++];
      if (byte === undefined) throw new BaselineError('truncated');
      value += (byte & 127) * scale;
      if (byte < 128) {
        if (!Number.isSafeInteger(value)) break;
        return value;
      }
      scale *= 128;
    }
    throw new BaselineError('number');
  }

  sized(): Uint8Array {
    const length = this.uint();
    if (length > this.left) throw new BaselineError('truncated');
    this.at += length;
    return this.bytes.subarray(this.at - length, this.at);
  }

  rest(): Uint8Array {
    return this.bytes.subarray(this.at);
  }
}

/**
 * Text with one letter for each unit, to cut strings of ASCII from. One call of the decoder for
 * each string is several times slower. The letter of a unit above 127 means nothing.
 */
export function asciiText(units: Uint8Array): string {
  const ascii = new Uint8Array(units.length);
  for (let at = 0; at < units.length; at += 1) ascii[at] = units[at]! & 127;
  return new TextDecoder().decode(ascii);
}

export function deflate(bytes: Uint8Array): Uint8Array {
  return deflateSync(bytes, { level: 6 });
}

/** Inflate `bytes`, and stop as soon as the result is longer than `limit`. */
export function inflateWithin(bytes: Uint8Array, limit: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let length = 0;
  let ended = false;
  const inflater = new Inflate((chunk, final) => {
    length += chunk.length;
    ended ||= final;
    if (length <= limit) chunks.push(chunk);
  });
  for (let at = 0; at < bytes.length; at += INPUT_SLICE) {
    try {
      inflater.push(bytes.subarray(at, at + INPUT_SLICE), at + INPUT_SLICE >= bytes.length);
    } catch {
      throw new BaselineError('compression');
    }
    if (length > limit) throw new BaselineError('too-large');
  }
  if (!ended) throw new BaselineError('truncated');
  const whole = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return whole;
}
