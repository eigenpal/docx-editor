/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Pauses in the synchronous loops over PNG samples.
//
// A large picture has hundreds of megabytes of samples. A loop over them yields to the event
// loop after each slice, so a deadline or a cancellation can stop the export, and other work
// can run.

/** Gives the event loop a turn. It can throw to stop the work. */
export type PngYield = () => Promise<void>;

/** Bytes of samples that a loop handles between two pauses. */
export const SLICE_BYTES = 2 << 20;

/** A macrotask turn: timers and I/O callbacks run before the loop continues. */
export const macrotaskYield: PngYield = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Counts the bytes a loop handles and says when it is time to pause. */
export class PngPace {
  readonly pause: PngYield;
  private done = 0;
  constructor(pause: PngYield = macrotaskYield) {
    this.pause = pause;
  }
  /** Count `bytes`. True when the loop must `await pause()` before it continues. */
  due(bytes: number): boolean {
    this.done += bytes;
    if (this.done < SLICE_BYTES) return false;
    this.done = 0;
    return true;
  }
}
