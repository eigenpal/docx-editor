/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A failure that is not bad PNG data, such as a failed allocation while the image data
// inflates, rejects with its own error. It never escapes as an uncaught exception, and the
// image writer does not keep the sound picture as refused.
import { afterEach, expect, test } from 'bun:test';
import { crc32, deflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import type { FontBackedExportCapabilities } from '@docx-editor.dev/core/export';
import { Work } from '../src/context.ts';
import { ImageWriter } from '../src/images.ts';
import { embedPng, PngDataError } from '../src/png-alpha.ts';
import { setRowAllocatorForTests } from '../src/png-chunks.ts';

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A sound 64 × 64 RGB PNG. */
function soundPng(): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(64, 0);
  header.writeUInt32BE(64, 4);
  header.set([8, 2], 8);
  const stride = 64 * 3 + 1;
  // Filter type 0 on each scanline, grey samples.
  const rows = Buffer.alloc(64 * stride).map((_, at) => (at % stride === 0 ? 0 : 128));
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(rows)),
      chunk('IEND', new Uint8Array(0)),
    ])
  );
}

const allocationFailure = new RangeError('Array buffer allocation failed');

/** The next scanline allocations fail `times` times, then succeed. */
function failAllocations(times: number): void {
  let left = times;
  setRowAllocatorForTests((size) => {
    if (left > 0) {
      left -= 1;
      throw allocationFailure;
    }
    return new Uint8Array(size);
  });
}

afterEach(() => setRowAllocatorForTests());

test('a failed allocation while the data inflates rejects with the original error', async () => {
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown): void => void uncaught.push(error);
  process.on('uncaughtException', onUncaught);
  try {
    failAllocations(1);
    const error = await embedPng(await PDFDocument.create(), soundPng()).catch((e: unknown) => e);
    expect(error).toBe(allocationFailure);
    expect(error).not.toBeInstanceOf(PngDataError);
    // Give a stray listener throw a turn to surface.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(uncaught).toEqual([]);
  } finally {
    process.off('uncaughtException', onUncaught);
  }
});

test('the image writer does not keep a transient failure as a refused picture', async () => {
  const doc = await PDFDocument.create();
  const writer = new ImageWriter(
    doc,
    {} as FontBackedExportCapabilities,
    new Work(new AbortController().signal)
  );
  const embed = (
    writer as unknown as {
      embedChecked(key: string, mime: string, bytes: Uint8Array): Promise<unknown>;
    }
  ).embedChecked.bind(writer);
  const bytes = soundPng();
  failAllocations(1);
  await expect(embed('image/png\0one', 'image/png', bytes)).rejects.toBe(allocationFailure);
  // The second use converts the same picture.
  expect(await embed('image/png\0one', 'image/png', bytes)).toBeDefined();
});

test('bad image data still rejects with PngDataError', async () => {
  const bytes = soundPng();
  // Break the zlib stream after its header.
  const at = bytes.indexOf(0x78, 33);
  bytes.fill(0xff, at + 2, at + 8);
  await expect(embedPng(await PDFDocument.create(), bytes)).rejects.toBeInstanceOf(PngDataError);
});
