import {
  currentFieldResultsMode,
  withFieldResultsMode,
} from '../store/package/field-result-mode.ts';
import {
  canDeferFragmentPreparation,
  mayHaveRemovedMarks,
} from '../store/store/clipboard-deferral-policy.ts';
// Copy flavour assembly (rich-clipboard-fidelity tasks 3.3 and 3.5).
//
// One builder feeds both clipboard lanes — the DOM `copy`/`cut` event and the command
// lane — so they can never drift. Degrade is tiered when the payload outgrows its budget:
// first the media and embedded data leave the fragment, then only a name of the copy stands in
// the attribute; the interop HTML and plain text always ship. Either way this page remembers the
// full fragment, so a cut and paste in one page loses nothing. A main-story cell rectangle copies as grid text
// plus a fragment of one table of its cells; elsewhere it copies as grid text plus a
// flattened HTML table, with no fragment (design D8).

import type { FragmentCoverage, OoxmlPackage } from '@docx-editor.dev/core/store';
import {
  markOwnFragment,
  rememberKeptCopy,
  rememberOwnCopy,
} from '../store/store/clipboard-own-fragment.ts';
import { completeClipboardSteps } from '../store/store/clipboard-fragment-walk.ts';
import {
  prepareFragmentSteps,
  finishFragmentSteps,
  finishFragmentExtraction,
  prepareFragmentExtraction,
  type FragmentExtractResult,
  type PreparedFragment,
} from '../store/store/clipboard-fragment-extract.ts';
import { interopHtmlSteps } from './clipboard-html-write.ts';
import { wrapInteropHtmlSteps, type FragmentRows } from './clipboard-fragment-codec.ts';

/** Fragment zips above this stay off the clipboard (base64 grows them 4/3). */
export const MAX_COPY_FRAGMENT_BYTES = 12 * 1024 * 1024;

/**
 * From this many paragraphs, a copy that may defer builds its HTML flavor after the copy event
 * (`deferHtml`). Below it, building both flavors in the event takes a few tens of milliseconds.
 */
export const DEFERRED_COPY_PARAGRAPHS = 400;

export interface CopyFlavourInput {
  /** The plain-text flavour, exactly as `selectedText()` reports it. */
  readonly text: string;
  /** True when the selection is a table cell rectangle rather than a range. */
  readonly cellRectangle: boolean;
  /** The coverage description for a body-story range selection, or null. */
  readonly coverage: FragmentCoverage | null;
  readonly pkg: OoxmlPackage | null;
  /**
   * For a cell rectangle: what it holds ({@link FragmentRows}). The HTML wrapper marks the
   * fragment with it, and a paste reads it back. Absent for a range.
   */
  readonly rows?: FragmentRows;
  /** Test hook: overrides {@link MAX_COPY_FRAGMENT_BYTES}. */
  readonly maxFragmentBytes?: number;
  /**
   * Answer no HTML at all, with `oversized`, rather than a fragment without its media or no
   * fragment. A dragged range moves whole or not at all.
   */
  readonly requireFullFragment?: boolean;
  /**
   * Never write a fragment without its media: over the budget, the HTML only names the copy that
   * this page keeps. The answer has `oversized`. One copied drawing is nothing without its image.
   */
  readonly keepOversized?: boolean;
  /** Replace the rendered interop HTML, the clipboard's HTML flavor. */
  readonly interopHtml?: (rendered: string) => string;
  /**
   * Waits for the next task. When present, a selection of at least
   * {@link DEFERRED_COPY_PARAGRAPHS} paragraphs answers `html: null` and `pendingHtml`, which
   * builds the HTML in later tasks. Drawings need both flavors immediately.
   */
  readonly deferHtml?: () => Promise<void>;
  /**
   * Answer the fragment itself in `fragment`, with no HTML flavor. A text drag lands the
   * fragment in memory, so it skips the HTML rendering and the clipboard encoding.
   */
  readonly fragmentOnly?: boolean;
}

/** A copied fragment package in memory, as a paste lands it. */
export interface CopiedFragment {
  readonly bytes: Uint8Array;
  /** Whether the copy holds the last paragraph mark of its range. */
  readonly lastMarkCovered: boolean;
}

export interface CopyFlavours {
  /** @deprecated A copy no longer refuses, so this is never set. */
  readonly reason?: 'unsupported-content' | 'chart-content';
  readonly text: string;
  /** The `text/html` flavour, or null when only plain text should be written. */
  readonly html: string | null;
  /** The chart drawing these flavours copy, when the selection is one chart. A cut deletes it. */
  readonly chartDrawingNodeId?: string;
  /**
   * The drawing these flavours copy whole, when the selection is one drawing of any kind, a
   * chart included. A cut deletes it.
   */
  readonly drawingNodeId?: string;
  /** True when the fragment was over budget: `requireFullFragment` or `keepOversized` applied. */
  readonly oversized?: boolean;
  /**
   * The HTML flavor of a large copy, built after the copy event (`deferHtml`), or null when it
   * has none. `html` is then null.
   */
  readonly pendingHtml?: Promise<string | null>;
  /** The whole fragment, for a copy made with `fragmentOnly`. `html` is then null. */
  readonly fragment?: CopiedFragment;
  /**
   * The paragraphs the copied range touches, in document order, when the copy holds a
   * fragment of them: one fragment paragraph each. A cut names them (`clipboard-cut-link.ts`).
   */
  readonly sourceParagraphIds?: readonly string[];
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A cell rectangle as a plain HTML table: tabs are columns, newlines are rows. */
function gridHtmlOf(text: string): string {
  const rows = text
    .split('\n')
    .map(
      (row) =>
        `<tr>${row
          .split('\t')
          .map((cell) => `<td>${escapeHtml(cell)}</td>`)
          .join('')}</tr>`
    )
    .join('');
  return `<div><table>${rows}</table></div>`;
}

/**
 * The fragment coverage of a cell rectangle: one table of the selected cells. Each paragraph of
 * the cells travels whole, with its mark.
 */
export function cellBlockCoverage(
  partName: string,
  cells: { readonly tableId: string; readonly cellIds: readonly string[] },
  paragraphIds: readonly string[]
): FragmentCoverage {
  return {
    partName,
    paragraphIds,
    startOffset: 0,
    endOffset: Infinity,
    coveredParagraphIds: paragraphIds,
    fullyCoveredBlockIds: [],
    lastMarkCovered: true,
    cellBlock: { tableId: cells.tableId, cellIds: cells.cellIds },
  };
}

export function linkedParagraphIds(coverage: FragmentCoverage) {
  // Link complete paragraphs (w:p, CT_P, §17.3.1.22). A range can also end at
  // offset zero of the next paragraph without taking any of that paragraph.
  return coverage.startOffset === 0 && (coverage.lastMarkCovered || coverage.endOffset === 0)
    ? coverage.paragraphIds
    : undefined;
}

interface CompletedCopy {
  readonly coverage: FragmentCoverage;
  readonly mode: ReturnType<typeof currentFieldResultsMode>;
  readonly html: string;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && a.every((id, i) => id === b[i]));
}

// A selection can cross w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) or end
// before the mark of its last w:p (CT_P, §17.3.1.22). Match actual coverage,
// including hidden paragraphs, rather than display text or endpoints alone.
function sameRange(a: FragmentCoverage, b: FragmentCoverage): boolean {
  return (
    a.partName === b.partName &&
    a.startOffset === b.startOffset &&
    a.endOffset === b.endOffset &&
    a.lastMarkCovered === b.lastMarkCovered &&
    sameIds(a.paragraphIds, b.paragraphIds) &&
    sameIds(a.coveredParagraphIds, b.coveredParagraphIds) &&
    sameIds(a.fullyCoveredBlockIds, b.fullyCoveredBlockIds)
  );
}

// One completed range per surface. Undo history must not retain one HTML
// string per revision. Keep the package weak and bound the retained string.
// A repeat still makes a new cancellable write with fresh text and cut identity.
export function createRangeCopyBuilder() {
  let last = new WeakMap<OoxmlPackage, CompletedCopy>();
  return (input: CopyFlavourInput): CopyFlavours => {
    const { pkg, coverage, deferHtml } = input;
    if (
      !pkg ||
      !coverage ||
      !deferHtml ||
      input.cellRectangle ||
      coverage.cellBlock ||
      input.rows ||
      input.fragmentOnly ||
      input.requireFullFragment ||
      input.interopHtml ||
      input.maxFragmentBytes !== undefined ||
      coverage.paragraphIds.length < DEFERRED_COPY_PARAGRAPHS
    )
      return buildCopyFlavours(input);
    const mode = currentFieldResultsMode();
    const previous = last.get(pkg);
    if (previous && previous.mode === mode && sameRange(previous.coverage, coverage))
      return {
        text: input.text,
        html: null,
        sourceParagraphIds: linkedParagraphIds(coverage),
        pendingHtml: (async () => {
          await deferHtml();
          return previous.html;
        })().catch(handleCopyError),
      };
    const current = new WeakMap<OoxmlPackage, CompletedCopy>();
    last = current;
    return buildCopyFlavours(input, (html) => {
      if (last === current && html.length <= 32 * 1024 * 1024)
        current.set(pkg, { coverage, mode, html });
    });
  };
}

function handleCopyError(error: unknown): null {
  // A newer clipboard action stopped the build (clipboard-deferred-write.ts).
  if ((error as { name?: unknown } | null)?.name !== 'CancelledCopyError')
    console.error('docx-editor: copy HTML flavour failed to build', error);
  return null;
}

/** Assemble the clipboard flavours for the current selection. */
export function buildCopyFlavours(
  input: CopyFlavourInput,
  completed?: (html: string) => void
): CopyFlavours {
  if (input.cellRectangle) return { text: input.text, html: gridHtmlOf(input.text) };
  if (!input.coverage || !input.pkg) return { text: input.text, html: null };

  const { pkg, coverage, deferHtml: defer } = input;
  const later =
    defer && !input.fragmentOnly && coverage.paragraphIds.length >= DEFERRED_COPY_PARAGRAPHS;
  const part = later && pkg.parts.get(coverage.partName);
  const prepared =
    part && canDeferFragmentPreparation(part.root)
      ? null
      : prepareFragmentExtraction(pkg, coverage);
  if (prepared && !prepared.ok) return { text: input.text, html: null };
  if (input.fragmentOnly && prepared) {
    const full = finishFragmentExtraction(prepared.fragment);
    if (!full.ok) return { text: input.text, html: null };
    if (full.bytes.byteLength > (input.maxFragmentBytes ?? MAX_COPY_FRAGMENT_BYTES)) {
      return { text: input.text, html: null, oversized: true };
    }
    markOwnFragment(full.bytes);
    const fragment = { bytes: full.bytes, lastMarkCovered: full.lastMarkCovered };
    return { text: input.text, html: null, fragment };
  }
  const sourceParagraphIds = linkedParagraphIds(input.coverage);
  // A plain fallback cannot restore a w:drawing (CT_Drawing, §17.3.3.9).
  // Finish copies with drawings in the event, before Cut removes the source.
  if (later && !prepared?.fragment.hasDrawing) {
    const mode = currentFieldResultsMode();
    const pendingHtml = (async () => {
      await defer();
      // Keep the captured package and field mode. Yield between blocks,
      // XML chunks and compressed slices, even within a page-spanning table.
      const build = function* (): Generator<void, string | null> {
        const ready = prepared ?? (yield* prepareFragmentSteps(pkg, coverage));
        if (!ready.ok) return null;
        const full = yield* finishFragmentSteps(ready.fragment);
        if (!full.ok) return null;
        const result = yield* htmlSteps(input, ready.fragment, full);
        // A tracked deletion (w:del, CT_RunTrackChange, §17.13.5.14)
        // binds this extraction to its own paragraph list. A repeated Cut
        // must bind a fresh extraction to its new list.
        if (result.html && !result.degraded && part && !mayHaveRemovedMarks(part.root))
          completed?.(result.html);
        return result.html;
      };
      const steps = build();
      for (;;) {
        const next = withFieldResultsMode(mode, () => {
          const until = performance.now() + 8;
          do {
            const step = steps.next();
            if (step.done) return step;
          } while (performance.now() < until);
          return null;
        });
        if (next) return next.value;
        await defer();
      }
    })().catch(handleCopyError);
    return {
      text: input.text,
      html: null,
      pendingHtml,
      sourceParagraphIds,
    };
  }
  if (!prepared) return { text: input.text, html: null };
  const full = finishFragmentExtraction(prepared.fragment);
  if (!full.ok) return { text: input.text, html: null };
  const built = completeClipboardSteps(htmlSteps(input, prepared.fragment, full));
  return built.oversized
    ? { text: input.text, html: built.html, oversized: true }
    : { text: input.text, html: built.html, sourceParagraphIds };
}

/** The HTML flavour of an extracted fragment, with the size degrade tiers. */
function* htmlSteps(
  input: CopyFlavourInput,
  fragment: PreparedFragment,
  full: Extract<FragmentExtractResult, { ok: true }>
): Generator<
  void,
  { readonly html: string | null; readonly oversized?: true; readonly degraded?: boolean }
> {
  const budget = input.maxFragmentBytes ?? MAX_COPY_FRAGMENT_BYTES;
  let fragmentBytes = full.bytes;
  if (full.bytes.byteLength > budget && input.requireFullFragment)
    return { html: null, oversized: true };
  const kept = full.bytes.byteLength > budget && input.keepOversized === true;
  if (full.bytes.byteLength <= budget) rememberOwnCopy(full.bytes, full.bytes);
  else {
    // Tier 1: media stays home. Tier 2: a name only. Another page then pastes the interop HTML.
    const lean = kept
      ? null
      : yield* finishFragmentSteps(fragment, { omitMedia: true, distinguishCopy: true });
    if (lean?.ok && lean.bytes.byteLength <= budget) {
      fragmentBytes = lean.bytes;
      // A paste in this page takes the full fragment back, with its pictures.
      rememberOwnCopy(fragmentBytes, full.bytes);
    } else fragmentBytes = rememberKeptCopy(full.bytes);
  }

  // The HTML half renders from the extraction's own in-memory package — copy is
  // synchronous in the clipboard event, so it never re-inflates its own zip (the
  // twin is single-sourced with the zip inside extractFragmentPackage). A
  // renderer throw degrades to an empty HTML body WITH a diagnostic: re-reading
  // the bytes would just rethrow the same deterministic bug after paying a
  // synchronous inflate + parse inside the copy handler.
  let inner: string;
  let degraded = false;
  try {
    inner = yield* interopHtmlSteps(full.package);
  } catch (error) {
    console.error('docx-editor: copy HTML flavour failed to render', error);
    inner = '';
    degraded = true;
  }
  const html = yield* wrapInteropHtmlSteps(input.interopHtml ? input.interopHtml(inner) : inner, {
    bytes: fragmentBytes,
    lastMarkCovered: full.lastMarkCovered,
    ...(input.rows !== undefined ? { rows: input.rows } : {}),
  });
  return { html, degraded, ...(kept ? { oversized: true as const } : {}) };
}
