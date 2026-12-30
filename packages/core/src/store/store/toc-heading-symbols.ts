// The symbols a table of contents row copies from its heading.
//
// A TOC op carries each row's text as its heading's outline entry reads, which leaves symbols
// out. Applying the op reads the heading paragraph itself from canonical content and, when its
// text is the row's text, writes the row with the heading's symbols in place. Every replica
// derives the same row from the same tree, so the op carries nothing new.

import { findNode } from '../package/ooxml-edit.ts';
import { headingPiecesOf } from '../package/heading-text.ts';
import type { OoxmlParagraphNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { tocEntryText, type TocEntryPlan } from '../package/toc-build.ts';
import { TOC_ENTRY_TEXT_MAX } from '../package/toc-instruction.ts';
import { TOC_SYMBOL_MARK } from '../package/toc-symbol-text.ts';

/**
 * The entry bound applied to marked text: marks do not count, and leading whitespace
 * after a mark does not either, since the outline trims the text with its symbols left out.
 * A surrogate pair that does not fit is left out whole, as in `headingTextOf`.
 */
function sliceUnmarked(text: string): string {
  let kept = '';
  let counted = 0;
  let started = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char !== TOC_SYMBOL_MARK && !started && /\s/.test(char)) {
      kept += char;
      continue;
    }
    if (char !== TOC_SYMBOL_MARK) {
      const pair = char >= '\uD800' && char <= '\uDBFF';
      if (counted + (pair ? 1 : 0) >= TOC_ENTRY_TEXT_MAX) break;
      started = true;
      counted += 1;
    }
    kept += char;
  }
  return kept;
}

/**
 * A heading's text by run, with a mark for each symbol. Text that already holds the mark loses
 * it when the heading has symbols, so every mark then stands for one symbol.
 */
export function markedHeadingPieces(
  heading: OoxmlParagraphNode
): readonly { readonly runId: string; readonly text: string; readonly symbol: boolean }[] {
  const pieces = headingPiecesOf(heading);
  const marks = pieces.some((piece) => piece.symbol);
  return pieces.map(({ runId, text, symbol }) => ({
    runId,
    symbol: !!symbol,
    text: symbol ? TOC_SYMBOL_MARK : marks ? text.replaceAll(TOC_SYMBOL_MARK, '') : text,
  }));
}

/** The entry with its heading's symbols, or the entry unchanged when there are none. */
export function withHeadingSymbols(part: OoxmlPart, entry: TocEntryPlan): TocEntryPlan {
  const heading = findNode(part, entry.headingParagraphId);
  if (!heading || heading.kind !== 'paragraph') return entry;
  const symbols = headingPiecesOf(heading).flatMap((piece) => piece.symbol ?? []);
  if (symbols.length === 0) return entry;
  const marked = markedHeadingPieces(heading)
    .map((piece) => piece.text)
    .join('');
  const rowText = tocEntryText(sliceUnmarked(marked.trim()));
  // Only a row that is this heading's text gets its symbols; any other text is kept as given.
  if (tocEntryText(rowText.replaceAll(TOC_SYMBOL_MARK, '')) !== entry.text) return entry;
  const kept = rowText.split(TOC_SYMBOL_MARK).length - 1;
  return { ...entry, text: rowText, symbols: symbols.slice(0, kept) };
}
