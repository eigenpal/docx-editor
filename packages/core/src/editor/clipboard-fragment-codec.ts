// Fragment ↔ HTML attribute codec (rich-clipboard-fidelity task 3.1).
//
// The fragment package rides base64-encoded on ONE wrapper element inside the `text/html`
// clipboard flavour (design D1), so it survives cross-tab and cross-window paste while
// every external receiver just reads the visible markup. Reading back is a BOUNDED string
// scan — no DOM, no regex over attacker-sized input — and the decoded bytes then face
// `readOoxmlPackage`'s own zip/XML caps.

import { DESKTOP_HTML_MATH_NAMESPACE, hasEquationHtml } from './clipboard-html-write-equations.ts';
import { completeClipboardSteps } from '../store/store/clipboard-fragment-walk.ts';
import { clipboardBase64Steps, clipboardDecodeBase64 } from './clipboard-html-base64.ts';

/** Decoded fragment payloads above this cap never reach the package reader. */
export const MAX_FRAGMENT_ATTRIBUTE_DECODED_BYTES = 16 * 1024 * 1024;
/** The attribute scan gives up beyond this many characters of HTML. */
const MAX_ATTRIBUTE_SCAN_CHARS = 64 * 1024 * 1024;

const FRAGMENT_ATTRIBUTE = 'data-docx-fragment';
const END_ATTRIBUTE = 'data-docx-fragment-end';
/** The id of the cut that wrote the copy (`clipboard-cut-link.ts`). */
const CUT_ATTRIBUTE = 'data-docx-cut';
/** A cut id: hexadecimal, as `clipboard-cut-link.ts` mints it. Other values are ignored. */
const CUT_ID = /^[0-9a-f]{32}$/;
/**
 * Marks a fragment copied from a cell selection, with one of the {@link FragmentRows} values.
 * `rows` is written as `whole`, the value that earlier versions write.
 */
const ROWS_ATTRIBUTE = 'data-docx-fragment-rows';
const ROWS_VALUES: Readonly<Record<FragmentRows, string>> = {
  rows: 'whole',
  'row-cells': 'row-cells',
  cells: 'cells',
};

/**
 * What a copy from a cell selection holds (`tr`, `CT_Row`, ECMA-376 Part 1, 17.4.78; `tc`,
 * `CT_Tc`, 17.4.65):
 *
 * - `rows`: whole rows with their row ends, from a row selection (`CellSelection.selectedAsRows`).
 *   A paste at a caret in a table cell, or over rows selected as rows, inserts the rows above.
 * - `row-cells`: every cell of whole rows, from a drag across them, without the row ends. A paste
 *   at a caret in a table cell inserts the rows above. A paste over selected cells replaces
 *   their contents.
 * - `cells`: cells that are not whole rows. A paste over selected cells replaces their contents,
 *   and a paste at a caret adds no rows.
 */
export type FragmentRows = 'rows' | 'row-cells' | 'cells';

/** The fragment that the clipboard wrapper embeds beside the visible HTML. */
interface WrappedFragment {
  readonly bytes: Uint8Array;
  readonly lastMarkCovered: boolean;
  readonly rows?: FragmentRows;
}

/** The clipboard-facing wrapper: interop HTML plus the embedded fragment. */
export function wrapInteropHtml(innerHtml: string, fragment: WrappedFragment | null): string {
  return completeClipboardSteps(wrapInteropHtmlSteps(innerHtml, fragment));
}

/** {@link wrapInteropHtml}, yielding while the fragment encodes. */
export function* wrapInteropHtmlSteps(
  innerHtml: string,
  fragment: WrappedFragment | null
): Generator<void, string> {
  const end = fragment?.lastMarkCovered ? 'covered' : 'open';
  const rows =
    fragment?.rows === undefined ? '' : ` ${ROWS_ATTRIBUTE}="${ROWS_VALUES[fragment.rows]}"`;
  // One encoder for the whole clipboard lane, in clipboard-html-base64.ts.
  const div = fragment
    ? `<div ${FRAGMENT_ATTRIBUTE}="${yield* clipboardBase64Steps(fragment.bytes)}" ` +
      `${END_ATTRIBUTE}="${end}"${rows}>${innerHtml}</div>`
    : `<div>${innerHtml}</div>`;
  // Receivers read equation OMML only when the document root declares the `m` prefix.
  return hasEquationHtml(innerHtml)
    ? `<html xmlns:m="${DESKTOP_HTML_MATH_NAMESPACE}"><body>${div}</body></html>`
    : div;
}

export interface DecodedFragmentPayload {
  readonly bytes: Uint8Array;
  readonly lastMarkCovered: boolean;
  /** What a copy from a cell selection holds; null for any other copy. */
  readonly rows: FragmentRows | null;
}

/** One attribute's value from raw HTML, found by bounded string scan. */
function attributeValueIn(html: string, attribute: string): string | null {
  const needle = `${attribute}="`;
  const at = html.indexOf(needle);
  if (at === -1 || at > MAX_ATTRIBUTE_SCAN_CHARS) return null;
  const start = at + needle.length;
  const end = html.indexOf('"', start);
  if (end === -1) return null;
  return html.slice(start, end);
}

/**
 * The embedded fragment payload, when the pasted HTML carries one. Malformed or oversized
 * payloads answer null and the caller degrades to the next flavour.
 */
export function fragmentFromHtml(
  html: string,
  maxDecodedBytes: number = MAX_FRAGMENT_ATTRIBUTE_DECODED_BYTES
): DecodedFragmentPayload | null {
  if (html.length > MAX_ATTRIBUTE_SCAN_CHARS) return null;
  const encoded = attributeValueIn(html, FRAGMENT_ATTRIBUTE);
  if (encoded === null || encoded.length === 0) return null;
  const bytes = clipboardDecodeBase64(encoded, maxDecodedBytes);
  if (bytes === null || bytes.byteLength === 0) return null;
  const end = attributeValueIn(html, END_ATTRIBUTE);
  const rowsValue = attributeValueIn(html, ROWS_ATTRIBUTE);
  const rows =
    (Object.keys(ROWS_VALUES) as FragmentRows[]).find((kind) => ROWS_VALUES[kind] === rowsValue) ??
    null;
  return { bytes, lastMarkCovered: end === 'covered', rows };
}

/**
 * The same payload, with the last paragraph mark left out of the embedded fragment. A paste of
 * it lands the last paragraph's content in the paragraph at the caret and adds no paragraph.
 * HTML without an embedded fragment returns unchanged.
 */
export function withOpenFragmentEnd(html: string): string {
  if (html.length > MAX_ATTRIBUTE_SCAN_CHARS) return html;
  const covered = `${END_ATTRIBUTE}="covered"`;
  const at = html.indexOf(covered);
  if (at === -1 || attributeValueIn(html, FRAGMENT_ATTRIBUTE) === null) return html;
  return `${html.slice(0, at)}${END_ATTRIBUTE}="open"${html.slice(at + covered.length)}`;
}

/** The HTML with the cut id on its fragment wrapper. HTML without a fragment is unchanged. */
export function withCutId(html: string, cutId: string): string {
  if (!CUT_ID.test(cutId) || html.length > MAX_ATTRIBUTE_SCAN_CHARS) return html;
  const wrapper = `<div ${FRAGMENT_ATTRIBUTE}="`;
  const at = html.indexOf(wrapper);
  if (at === -1) return html;
  return `${html.slice(0, at)}<div ${CUT_ATTRIBUTE}="${cutId}" ${html.slice(at + 5)}`;
}

/** The cut id that pasted HTML carries beside an embedded fragment, or null. */
export function cutIdFromHtml(html: string): string | null {
  if (html.length > MAX_ATTRIBUTE_SCAN_CHARS) return null;
  if (attributeValueIn(html, FRAGMENT_ATTRIBUTE) === null) return null;
  const value = attributeValueIn(html, CUT_ATTRIBUTE);
  return value !== null && CUT_ID.test(value) ? value : null;
}

// Browsers can rewrite the surrounding HTML on the clipboard. The local
// fragment itself must still match the exact bytes that the editor wrote.
export function sameClipboardFragment(a: string, b: string): boolean {
  if (a.length > MAX_ATTRIBUTE_SCAN_CHARS || b.length > MAX_ATTRIBUTE_SCAN_CHARS) return false;
  const encoded = attributeValueIn(a, FRAGMENT_ATTRIBUTE);
  return (
    !!encoded &&
    encoded === attributeValueIn(b, FRAGMENT_ATTRIBUTE) &&
    attributeValueIn(a, END_ATTRIBUTE) === attributeValueIn(b, END_ATTRIBUTE) &&
    attributeValueIn(a, ROWS_ATTRIBUTE) === attributeValueIn(b, ROWS_ATTRIBUTE)
  );
}
