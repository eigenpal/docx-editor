/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Picture brightness and contrast on an embedded image, as its `Decode` array.
//
// The transfer is `out = slope * in + intercept` per sRGB channel. A `Decode` range of
// `[intercept, slope + intercept]` maps each sample the same way, and the colour space clamps
// the result, so the image keeps its encoded samples. Shared by raster pictures and the
// images inside metafile pictures, so both take the adjustment the same way.

import { PDFArray, PDFHexString, PDFName, PDFStream, type PDFDocument, type PDFRef } from 'pdf-lib';
import type { LumTransfer } from '@docx-editor.dev/core/output';

/**
 * Map the RGB palette of an `Indexed` colour space through the transfer. An indexed image's
 * `Decode` array maps palette indexes, not colours, so the palette takes the adjustment.
 */
function paletteThroughTransfer(space: PDFArray, transfer: LumTransfer): boolean {
  const palette = space.size() === 4 ? space.get(3) : undefined;
  if (space.get(0) !== PDFName.of('Indexed') || space.get(1) !== PDFName.of('DeviceRGB'))
    return false;
  if (!(palette instanceof PDFHexString)) return false;
  const bytes = palette.asBytes();
  for (let at = 0; at < bytes.length; at += 1) {
    const value = transfer.slope * (bytes[at]! / 255) + transfer.intercept;
    bytes[at] = Math.round(255 * Math.min(1, Math.max(0, value)));
  }
  space.set(3, PDFHexString.of(Buffer.from(bytes).toString('hex')));
  return true;
}

/**
 * Set the transfer as the embedded image's `Decode` array, or map its palette. False, with the
 * image unchanged, when its samples are not `DeviceRGB` or `DeviceGray` channels or an RGB
 * palette, or it already has a `Decode`.
 */
export function decodeThroughTransfer(
  doc: PDFDocument,
  ref: PDFRef,
  transfer: LumTransfer
): boolean {
  const stream = doc.context.lookup(ref);
  const dict = stream instanceof PDFStream ? stream.dict : null;
  const space = dict?.get(PDFName.of('ColorSpace'));
  const components =
    space === PDFName.of('DeviceRGB') ? 3 : space === PDFName.of('DeviceGray') ? 1 : 0;
  if (!dict || dict.get(PDFName.of('Decode'))) return false;
  if (space instanceof PDFArray) return paletteThroughTransfer(space, transfer);
  if (!components) return false;
  const low = transfer.intercept;
  const high = transfer.slope + transfer.intercept;
  dict.set(
    PDFName.of('Decode'),
    doc.context.obj(Array.from({ length: components }, () => [low, high]).flat())
  );
  return true;
}
