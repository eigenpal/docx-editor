// What a heading paragraph shows, for the navigation outline and for table of contents rows.
//
// Model text gives every field, note reference, picture, and equation one placeholder character
// and keeps tracked deletions, because edits address them. A person reads something else: the
// saved result of a field (ECMA-376 Part 1, 17.16.18), and no deleted text (`w:del`, 17.13.5.14,
// and `w:moveFrom`, 17.13.5.22).

import { segmentsOf } from '../store/tree-op-segments.ts';
import { atomicFieldSpansOf } from './field-nodes.ts';
import { FieldResultsModeMemo } from './field-result-mode.ts';
import { fieldResultProjectionsOf, type FieldResultProjection } from './field-result-text.ts';
import { inlineCharacterValueOf, isSymbolElement, withDisplayedHyphens } from './hyphen-text.ts';
import { MAX_INLINE_CONTAINER_DEPTH, nextInlineContainerDepth } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlParagraphNode } from './ooxml-tree.ts';
import type { TocSymbol } from './toc-symbol-text.ts';

/** Flatten controls (tabs, stray C0/C1) to spaces INSIDE heading text, then trim. */
const CONTROL_CHARS_ALL = /[\u0000-\u001F\u007F-\u009F]/g;
/** Longest heading text the outline holds, in UTF-16 units. */
export const OUTLINE_TEXT_MAX = 200;

/** One stretch of a heading: text from one run, or a symbol. */
export interface HeadingPiece {
  /** The run that holds it, and so its formatting. */
  readonly runId: string;
  /** Text as shown, with controls as spaces. Empty for a symbol. */
  readonly text: string;
  readonly symbol?: TocSymbol;
}

/** The first `max` UTF-16 units of `text`, without half of a surrogate pair at the end. */
function sliceWholeCharacters(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Ids of the runs inside tracked deletions and move sources. */
function deletedRunIds(paragraph: OoxmlParagraphNode): ReadonlySet<string> {
  const ids = new Set<string>();
  const walk = (node: OoxmlNode, depth: number, deleted: boolean): void => {
    if (node.kind === 'textValue' || depth >= MAX_INLINE_CONTAINER_DEPTH) return;
    if (node.kind === 'run') {
      if (deleted) ids.add(node.id);
      return;
    }
    const gone = deleted || node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom';
    const next = nextInlineContainerDepth(node, depth);
    for (const child of node.children) walk(child, next, gone);
  };
  for (const child of paragraph.children) walk(child, 0, false);
  return ids;
}

function symbolOf(node: OoxmlElement): TocSymbol | null {
  const attribute = (name: string) =>
    node.attributes.find((entry) => entry.localName === name)?.value ?? null;
  const char = attribute('char');
  return char === null ? null : { font: attribute('font'), char };
}

/** A saved result by run. A symbol in it reads as "(", so it is left out. */
function resultPieces(result: FieldResultProjection): HeadingPiece[] {
  const symbols = new Set(result.symbols);
  return result.runs.map(({ runId, start, end }) => {
    let text = '';
    for (let at = start; at < end; at += 1) if (!symbols.has(at)) text += result.text[at];
    return { runId, text };
  });
}

const piecesCache = new FieldResultsModeMemo<OoxmlParagraphNode, readonly HeadingPiece[]>();

/** What a heading shows, with every tracked change accepted, in order. */
export function headingPiecesOf(paragraph: OoxmlParagraphNode): readonly HeadingPiece[] {
  const cached = piecesCache.get(paragraph);
  if (cached) return cached;
  const deleted = deletedRunIds(paragraph);
  let results: ReadonlyMap<string, FieldResultProjection> | undefined;
  const pieces: HeadingPiece[] = [];
  const add = (runId: string, text: string) => {
    const shown = withDisplayedHyphens(text).replace(CONTROL_CHARS_ALL, ' ');
    if (shown !== '') pieces.push({ runId, text: shown });
  };
  for (const { node, runId, removeNodeIds } of segmentsOf(paragraph)) {
    if (deleted.has(runId)) continue;
    if (node.kind === 'textValue') add(runId, node.value);
    else if (removeNodeIds?.length) {
      results ??= fieldResultProjectionsOf(paragraph, atomicFieldSpansOf(paragraph), 'current');
      const result = results.get(node.id);
      if (result) for (const piece of resultPieces(result)) add(piece.runId, piece.text);
    } else if (isSymbolElement(node)) {
      const symbol = symbolOf(node);
      if (symbol) pieces.push({ runId, text: '', symbol });
    } else if (node.kind === 'tab' || node.kind === 'hardBreak') add(runId, ' ');
    else add(runId, inlineCharacterValueOf(node) ?? '');
  }
  piecesCache.set(paragraph, pieces);
  return pieces;
}

/**
 * A heading paragraph's text as its outline entry reads, bounded to `max` UTF-16 units. An
 * entry, and the TOC row built from it, leaves symbols out.
 */
export function headingTextOf(paragraph: OoxmlParagraphNode, max: number): string {
  const text = headingPiecesOf(paragraph)
    .map((piece) => piece.text)
    .join('');
  return sliceWholeCharacters(text.trim(), max);
}
