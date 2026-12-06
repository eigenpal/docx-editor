/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A static instance of a variable face, for embedding.
//
// A run asks for a weight through `w:b` (`CT_OnOff`, ECMA-376 Part 1, §17.3.2.1). Core layout
// shapes a variable face at the `wght` instance that answers the request weight, clamped to the
// axis, with every other axis at its default. A PDF font program cannot carry variation data,
// so the writer embeds that same instance: the HarfBuzz instancer pins the axes and writes a
// static face with the instance's outlines and advances. Every glyph is kept, so the glyph IDs
// that layout shaped stay valid.
//
// Font bytes are file-supplied. The instancer runs in its own WebAssembly memory, and its
// result is checked again by the caller before it is embedded.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

/** The HarfBuzz subset exports this module calls. The build exports them with no imports. */
interface HarfBuzzSubsetExports {
  readonly memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(size: number): number;
  free(pointer: number): void;
  hb_blob_create(
    data: number,
    length: number,
    mode: number,
    userData: number,
    destroy: number
  ): number;
  hb_blob_destroy(blob: number): void;
  hb_blob_get_length(blob: number): number;
  hb_blob_get_data(blob: number, length: number): number;
  hb_face_create(blob: number, index: number): number;
  hb_face_destroy(face: number): void;
  hb_face_reference_blob(face: number): number;
  hb_subset_input_create_or_fail(): number;
  hb_subset_input_destroy(input: number): void;
  hb_subset_input_keep_everything(input: number): void;
  hb_subset_input_pin_all_axes_to_default(input: number, face: number): number;
  hb_subset_input_pin_axis_location(
    input: number,
    face: number,
    tag: number,
    value: number
  ): number;
  hb_subset_or_fail(face: number, input: number): number;
}

/** `HB_MEMORY_MODE_READONLY`: HarfBuzz reads the bytes in place and copies before a write. */
const MEMORY_MODE_READONLY = 1;

let subsetExports: HarfBuzzSubsetExports | undefined;

function harfBuzzSubset(): HarfBuzzSubsetExports {
  if (subsetExports) return subsetExports;
  // The ESM build has no `require`; the CommonJS build has no `import.meta.url`.
  const resolve =
    typeof require === 'function' ? require.resolve : createRequire(import.meta.url).resolve;
  const module = new WebAssembly.Module(
    readFileSync(resolve('harfbuzzjs/dist/harfbuzz-subset.wasm'))
  );
  const instance = new WebAssembly.Instance(module, {});
  const exports = instance.exports as unknown as HarfBuzzSubsetExports;
  exports._initialize();
  subsetExports = exports;
  return exports;
}

const tagValue = (tag: string): number =>
  ((tag.charCodeAt(0) << 24) |
    (tag.charCodeAt(1) << 16) |
    (tag.charCodeAt(2) << 8) |
    tag.charCodeAt(3)) >>>
  0;

/** One variation axis as fontkit reads it from `fvar`. */
export interface VariationAxisRange {
  readonly min: number;
  readonly default: number;
  readonly max: number;
}

/**
 * The `wght` value that layout shapes a request of `weight` at: the weight, clamped to the axis.
 * Undefined for a face without a `wght` axis.
 */
export function instanceWeight(
  axes: Readonly<Record<string, unknown>>,
  weight: number
): number | undefined {
  const axis = axes.wght as Partial<VariationAxisRange> | undefined;
  if (!axis || typeof axis.min !== 'number' || typeof axis.max !== 'number') return undefined;
  return Math.min(axis.max, Math.max(axis.min, weight));
}

/**
 * The static instance of face `faceIndex` with every axis at its default and `wght` at
 * `weight`, as one face (never a collection). Throws when the instancer refuses the face.
 */
export function staticFontInstance(
  bytes: Uint8Array,
  faceIndex: number,
  weight: number | undefined
): Uint8Array {
  const hb = harfBuzzSubset();
  const data = hb.malloc(bytes.byteLength);
  if (data === 0) throw new Error('The variable font is too large to instance');
  let blob = 0;
  let face = 0;
  let input = 0;
  let result = 0;
  let resultBlob = 0;
  try {
    new Uint8Array(hb.memory.buffer, data, bytes.byteLength).set(bytes);
    blob = hb.hb_blob_create(data, bytes.byteLength, MEMORY_MODE_READONLY, 0, 0);
    face = hb.hb_face_create(blob, faceIndex);
    input = hb.hb_subset_input_create_or_fail();
    if (input === 0) throw new Error('The variable font could not be instanced');
    // Keep every glyph, table, and name: only the variation data goes.
    hb.hb_subset_input_keep_everything(input);
    if (!hb.hb_subset_input_pin_all_axes_to_default(input, face))
      throw new Error('The variable font could not be instanced');
    if (
      weight !== undefined &&
      !hb.hb_subset_input_pin_axis_location(input, face, tagValue('wght'), weight)
    )
      throw new Error('The variable font could not be instanced');
    result = hb.hb_subset_or_fail(face, input);
    if (result === 0) throw new Error('The variable font could not be instanced');
    resultBlob = hb.hb_face_reference_blob(result);
    const length = hb.hb_blob_get_length(resultBlob);
    const pointer = hb.hb_blob_get_data(resultBlob, 0);
    if (length === 0 || pointer === 0) throw new Error('The variable font could not be instanced');
    return new Uint8Array(hb.memory.buffer, pointer, length).slice();
  } finally {
    if (resultBlob) hb.hb_blob_destroy(resultBlob);
    if (result) hb.hb_face_destroy(result);
    if (input) hb.hb_subset_input_destroy(input);
    if (face) hb.hb_face_destroy(face);
    if (blob) hb.hb_blob_destroy(blob);
    hb.free(data);
  }
}
