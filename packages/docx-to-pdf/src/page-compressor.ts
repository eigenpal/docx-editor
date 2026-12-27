/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { PDFContext, PDFRawStream } from 'pdf-lib';
import { compressPage, flateStream, pageCompressionConcurrency, type Work } from './context.ts';

/**
 * Compresses page contents as pages finish, on the Node worker pool. At most `width` pages are
 * in the pool, and {@link add} waits for a free place, so paint cannot run ahead of compression.
 * The caller must await {@link idle} on every path: a started zlib call must end before the
 * owning session can be disposed.
 */
export class PageCompressor {
  private readonly width: number;
  /** Keeps the worker pool input under 4 MiB for each conversion. */
  private readonly maxPooledLength: number;
  private readonly running = new Set<Promise<void>>();
  private readonly streams: PDFRawStream[] = [];
  private failure: { readonly error: unknown } | undefined;

  constructor(
    private readonly context: PDFContext,
    pages: number,
    private readonly work: Work
  ) {
    this.width = pageCompressionConcurrency(pages);
    this.maxPooledLength = pages < 4 ? -1 : (4 * 1024 * 1024) / this.width;
  }

  /** Compress the contents of page `index`. Resolves when the page has a place in the pool. */
  async add(index: number, contents: string): Promise<void> {
    while (this.running.size >= this.width) await Promise.race(this.running);
    this.check();
    if (contents.length > this.maxPooledLength) {
      this.streams[index] = flateStream(this.context, contents);
      return;
    }
    const task: Promise<void> = compressPage(this.context, contents)
      .then(
        (stream) => void (this.streams[index] = stream),
        (error: unknown) => void (this.failure ??= { error })
      )
      .finally(() => this.running.delete(task));
    this.running.add(task);
  }

  /** The compressed streams by page index, after every added page is done. */
  async finish(): Promise<readonly PDFRawStream[]> {
    await this.idle();
    this.check();
    return this.streams;
  }

  /** Wait for the started pages. Never rejects. */
  async idle(): Promise<void> {
    await Promise.all(this.running);
  }

  private check(): void {
    if (this.failure) throw this.failure.error;
    this.work.check();
  }
}
