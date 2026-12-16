import { boundedStructuralFontValidator, type FontByteValidator } from './font-resource.ts';
import type { TextShaper, VersionedShapingLibrary } from './shaped-run.ts';
import {
  harfBuzzScriptUnavailableDiagnostic,
  harfBuzzUnsupportedRuntimeDiagnostic,
  harfBuzzVersionMismatchDiagnostic,
  harfBuzzWasmUnavailableDiagnostic,
  isUnsupportedNodeRuntime,
} from './harfbuzz-wasm-binary.ts';

export { roundFontUnitToFixedPoint } from './harfbuzz-font-units.ts';

type HarfBuzzModule = typeof import('harfbuzzjs');

/**
 * The exact HarfBuzz build this engine shapes against.
 *
 * Pinned and verified at load: a runtime reporting a different version is REFUSED rather than
 * used, because glyph positioning can change between releases and a cached measurement taken
 * under one build must not be trusted under another.
 */
export const HARFBUZZ_SHAPING_LIBRARY: VersionedShapingLibrary = Object.freeze({
  name: 'HarfBuzz',
  version: '15.0.0',
});

interface LoadedShaper {
  module: HarfBuzzModule;
  Shaper: typeof import('./harfbuzz-text-shaper.ts').ProductionHarfBuzzTextShaper;
}

let loadedShaper: LoadedShaper | null = null;
let harfBuzzInitialization: Promise<void> | null = null;

/** Load and verify the HarfBuzz WASM runtime without adding top-level await to import graphs. */
export function initializeHarfBuzz(): Promise<void> {
  if (loadedShaper) return Promise.resolve();
  if (harfBuzzInitialization) return harfBuzzInitialization;
  // A browser can fetch the shaper and the runtime in parallel. Publish them
  // together after the version check, so creation stays synchronous.
  const shaper = import('./harfbuzz-text-shaper.ts').catch((cause: unknown) => {
    throw new HarfBuzzShapingError('notInitialized', {
      diagnostic: harfBuzzScriptUnavailableDiagnostic(cause),
      cause,
    });
  });
  harfBuzzInitialization = Promise.all([import('harfbuzzjs'), shaper])
    .then(([module, { ProductionHarfBuzzTextShaper }]) => {
      const version = module.versionString();
      if (version !== HARFBUZZ_SHAPING_LIBRARY.version) {
        throw new HarfBuzzShapingError('shapingLibraryMismatch', {
          // A self-hosted binary makes this the SECOND step of the workflow the docs send
          // esbuild and Bun consumers down: copy the file, then upgrade the package and
          // forget to re-copy it. `expected X, loaded Y` alone names no file and no remedy,
          // which is the dead end the rest of this error handling exists to remove.
          diagnostic: harfBuzzVersionMismatchDiagnostic(HARFBUZZ_SHAPING_LIBRARY.version, version),
        });
      }
      loadedShaper = { module, Shaper: ProductionHarfBuzzTextShaper };
    })
    .catch((error: unknown) => {
      harfBuzzInitialization = null;
      // The script import and version check already identify their own failures.
      if (error instanceof HarfBuzzShapingError) throw error;
      // Deliberately NOT a match on the abort text. Emscripten words each failure
      // differently — `both async and sync fetching of the wasm failed` for a 404,
      // `expected magic word` when a SPA dev server answers with its HTML fallback,
      // `ENOENT` when a deploy step copied the JS but not the asset, and an `EvalError`
      // under a CSP without `wasm-unsafe-eval`. Matching phrases meant the two most likely
      // server and enterprise failures fell through to a raw abort with no remedy attached.
      // Except the one failure no URL fixes: a Node that predates `process.getBuiltinModule`.
      // Its own code keeps hosts branching on `wasmUnavailable` from prescribing a WASM fix
      // for a runtime problem.
      if (isUnsupportedNodeRuntime(error)) {
        throw new HarfBuzzShapingError('unsupportedRuntime', {
          diagnostic: harfBuzzUnsupportedRuntimeDiagnostic(error),
          cause: error,
        });
      }
      throw new HarfBuzzShapingError('wasmUnavailable', {
        diagnostic: harfBuzzWasmUnavailableDiagnostic(error),
        cause: error,
      });
    });
  return harfBuzzInitialization;
}

/** Whether the WASM runtime is loaded and shaping can proceed synchronously. */
export function isHarfBuzzInitialized(): boolean {
  return loadedShaper !== null;
}

function requireLoadedShaper(): LoadedShaper {
  if (!loadedShaper) {
    throw new HarfBuzzShapingError('notInitialized', {
      diagnostic: 'Call initializeHarfBuzz() before creating a text shaper',
    });
  }
  return loadedShaper;
}

/**
 * Why shaping refused.
 *
 * Mostly RESOURCE limits, because every input here derives from a file: text length, codepoint
 * count, glyph count and outline size are all attacker-influenced, and an unbounded shape call is
 * a denial-of-service vector rather than a rendering bug.
 */
export type HarfBuzzShapingErrorCode =
  | 'notInitialized'
  | 'wasmUnavailable'
  | 'unsupportedRuntime'
  | 'fontOverLimit'
  | 'malformedFont'
  | 'textOverLimit'
  | 'codepointsOverLimit'
  | 'glyphOverLimit'
  | 'outlineOverLimit'
  | 'shapedRunOverLimit'
  | 'unsupportedVariationAxes'
  | 'unsupportedFallback'
  | 'unsupportedColorFont'
  | 'unsupportedNormalization'
  | 'invalidBidiLevel'
  | 'shapingLibraryMismatch'
  | 'disposed';

/**
 * A shaping call that was refused, carrying the limit it exceeded where there was one.
 *
 * Thrown rather than returned: unlike a missing font, a run that cannot be shaped has no sensible
 * fallback measurement, and continuing would lay text out at made-up widths.
 */
export class HarfBuzzShapingError extends Error {
  readonly name = 'HarfBuzzShapingError';
  readonly code: HarfBuzzShapingErrorCode;
  readonly limit?: number;
  readonly actual?: number;
  readonly diagnostic?: string;

  constructor(
    code: HarfBuzzShapingErrorCode,
    details: {
      readonly limit?: number;
      readonly actual?: number;
      readonly diagnostic?: string;
      readonly cause?: unknown;
    } = {}
  ) {
    super(`HarfBuzz shaping failed (${code})`, { cause: details.cause });
    this.code = code;
    this.limit = details.limit;
    this.actual = details.actual;
    this.diagnostic = details.diagnostic;
  }
}

/**
 * Resource budgets and cache sizes for one shaper. Every field optional.
 *
 * The caches exist because shaping is the expensive step: a face is opened once and reused, and
 * identical runs return their previous result. The caps exist because file-derived input decides
 * how much work is asked for.
 */
export interface HarfBuzzTextShaperOptions {
  readonly maxFontBytes?: number;
  readonly maxInputUtf16?: number;
  readonly maxCodepoints?: number;
  readonly maxGlyphs?: number;
  readonly maxCachedFaces?: number;
  /** Aggregate retained native font bytes; oversized faces are shaped without retention. */
  readonly maxCachedFontBytes?: number;
  readonly maxCachedShapes?: number;
  readonly maxOutlineBytes?: number;
  readonly maxCachedOutlineBytes?: number;
  readonly maxShapedRunBytes?: number;
  readonly maxCachedShapeBytes?: number;
  readonly instrumentation?: HarfBuzzTextShaperInstrumentation;
}

/** One face-cache transition, for instrumentation. */
export interface HarfBuzzFaceCacheEvent {
  readonly kind: 'created' | 'hit' | 'evicted';
  readonly identity: string;
}

/**
 * Optional counters for the work a shaper is expected to do rarely.
 *
 * Exists so tests can assert the ABSENCE of work — re-opening a face or re-copying its bytes per
 * shape call would not change any output, only make typing slow, which no rendering assertion
 * would catch.
 */
export interface HarfBuzzTextShaperInstrumentation {
  readonly onFaceCacheEvent?: (event: HarfBuzzFaceCacheEvent) => void;
  readonly onShapeCacheEvent?: (event: HarfBuzzShapeCacheEvent) => void;
  readonly onByteCopy?: () => void;
  readonly onTableScan?: () => void;
  readonly onShapeCall?: () => void;
  readonly onOutlinePathCall?: () => void;
  readonly onOutlineCacheEvent?: (event: HarfBuzzOutlineCacheEvent) => void;
}

/** One shape-cache transition, for instrumentation. */
export interface HarfBuzzShapeCacheEvent {
  readonly kind: 'hit' | 'miss' | 'stored' | 'evicted' | 'skipped' | 'cleared';
  readonly retainedBytes: number;
}

/** One outline-cache transition, for instrumentation. */
export interface HarfBuzzOutlineCacheEvent {
  readonly kind: 'created' | 'hit' | 'evicted' | 'skipped' | 'cleared';
  readonly retainedBytes: number;
}

/**
 * A {@link TextShaper} backed by HarfBuzz, holding WASM resources.
 *
 * {@link HarfBuzzTextShaper.dispose} is not optional housekeeping: the cached faces are WASM
 * allocations that garbage collection cannot reclaim, so a shaper outliving its editor leaks
 * until the page goes away.
 */
export interface HarfBuzzTextShaper extends TextShaper {
  dispose(): void;
}

/** Required by the structural check and the loaded shaper. @internal */
export const REQUIRED_TABLES = ['cmap', 'head', 'hhea', 'hmtx', 'maxp'] as const;

const readUint16 = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset]! << 8) | bytes[offset + 1]!;

const readUint32 = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset]! * 0x1000000 +
    (bytes[offset + 1]! << 16) +
    (bytes[offset + 2]! << 8) +
    bytes[offset + 3]!) >>>
  0;

const sfntOffset = (bytes: Uint8Array, faceIndex: number): number => {
  const signature = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  return signature === 'ttcf' ? readUint32(bytes, 12 + faceIndex * 4) : 0;
};

const tableTags = (bytes: Uint8Array, faceIndex: number): ReadonlySet<string> => {
  const base = sfntOffset(bytes, faceIndex);
  const count = readUint16(bytes, base + 4);
  const tags = new Set<string>();
  for (let index = 0; index < count; index += 1) {
    const record = base + 12 + index * 16;
    tags.add(
      String.fromCharCode(
        bytes[record]!,
        bytes[record + 1]!,
        bytes[record + 2]!,
        bytes[record + 3]!
      )
    );
  }
  return tags;
};

const validateRequiredTables: FontByteValidator = (bytes, faceIndex) => {
  const structural = boundedStructuralFontValidator(bytes, faceIndex);
  if (!structural.valid) return structural;
  const tags = tableTags(bytes, faceIndex);
  for (const required of REQUIRED_TABLES) {
    if (!tags.has(required)) {
      return { valid: false, diagnostic: `missing required ${required} table` };
    }
  }
  return { valid: true };
};

/** Structural sfnt validation that does not construct native HarfBuzz objects. */
export const harfBuzzFontValidator: FontByteValidator = validateRequiredTables;

/**
 * Build a HarfBuzz-backed shaper.
 *
 * Requires `initializeHarfBuzz()` to have resolved — shaping is synchronous, so the WASM runtime
 * must already be loaded. Dispose the result when the editor goes away, or its cached faces leak.
 */
export const createHarfBuzzTextShaper = (
  options: HarfBuzzTextShaperOptions = {}
): HarfBuzzTextShaper => {
  const { module, Shaper } = requireLoadedShaper();
  return new Shaper(module, options);
};
