/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type * as Y from 'yjs';
import { intervalRoomCheck, readCollaborationDocument } from './document-read.ts';

// Bound this optimization per server. Charge the last encoded state size, not
// an estimate of resident memory. Neither bound limits the rooms we can save.
const ROOM_LIMIT = 16;
const STATE_LIMIT = 32 * 1024 * 1024;
type Entry = { reader: ReturnType<typeof intervalRoomCheck>; bytes: number };

/** Reuse the last full read between exports. Eviction never clears a recovery obligation. */
export class RoomValidation {
  private readonly recent = new Map<string, Entry>();
  private bytes = 0;
  private closed = false;

  /** Only a fresh read can supply a published export. */
  start(name: string, document: Y.Doc, bytes: number): Uint8Array {
    this.forget(name);
    return this.read(name, document, bytes);
  }

  /** Check exportability and discard the result, even if a full read was necessary. */
  check(name: string, document: Y.Doc, bytes: number): void {
    this.read(name, document, bytes);
  }

  forget(name: string): void {
    this.take(name)?.reader.destroy();
  }

  clear(): void {
    for (const name of this.recent.keys()) this.forget(name);
  }

  close(): void {
    this.closed = true;
    this.clear();
  }

  private take(name: string): Entry | undefined {
    const entry = this.recent.get(name);
    if (entry) {
      this.recent.delete(name);
      this.bytes -= entry.bytes;
    }
    return entry;
  }

  private read(name: string, document: Y.Doc, bytes: number): Uint8Array {
    // A queued store can start after shutdown. Finish it without retaining a reader.
    if (this.closed || bytes > STATE_LIMIT) {
      this.forget(name);
      return readCollaborationDocument(document);
    }
    let reader = this.take(name)?.reader;
    if (reader && !reader.appliesTo(document)) {
      reader.destroy();
      reader = undefined;
    }
    while (this.recent.size >= ROOM_LIMIT || this.bytes + bytes > STATE_LIMIT) {
      const oldest = this.recent.keys().next();
      if (oldest.done) break;
      this.forget(oldest.value);
    }
    reader ??= intervalRoomCheck(document);
    try {
      const docx = reader.validate();
      this.recent.set(name, { reader, bytes });
      this.bytes += bytes;
      return docx;
    } catch (error) {
      reader.destroy();
      throw error;
    }
  }
}
