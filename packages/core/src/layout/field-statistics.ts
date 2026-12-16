// An explicit update takes one snapshot of the body. Count the authored text,
// excluding generated results (including the statistics themselves) so another
// update is stable. NUMWORDS §17.16.5.43, NUMCHARS §17.16.5.41, DOCPROPERTY
// §17.16.5.14. Leave the file's application-defined property part unchanged.
import { withFieldResultsMode } from '../store/package/field-result-mode.ts';
import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { piecesOfParagraph } from './field-projection.ts';
import type { RevisionDisplayMode } from './revision-projection.ts';
import { paragraphFragmentsOf } from './semantic-record-queries.ts';
import type { SemanticLayout } from './semantic-records.ts';
import {
  cascadeParagraphFormatting,
  cascadeRunProperties,
  type StyleCascadeTable,
} from './style-cascade.ts';

export function bodyStatistics(
  paragraphs: () => Iterable<OoxmlElement>,
  styles: StyleCascadeTable | undefined,
  displayMode: RevisionDisplayMode | undefined,
  layout: SemanticLayout | (() => string) | undefined
) {
  const tally = () => {
    let words = 0,
      chars = 0,
      spaces = 0,
      count = 0;
    const segmenter =
      typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter('en', { granularity: 'word' })
        : undefined;
    const cascade: Parameters<typeof piecesOfParagraph>[3] = styles
      ? (base, direct) => cascadeRunProperties(base, direct, styles)
      : undefined;
    for (const paragraph of paragraphs()) {
      count++;
      const inherited = styles
        ? cascadeParagraphFormatting(
            styles,
            paragraph.children.find((node) => node.kind === 'paragraphProperties')
          ).runProperties
        : [];
      const pieces = piecesOfParagraph(
        paragraph,
        inherited,
        undefined,
        cascade,
        undefined,
        undefined,
        displayMode
      );
      // Join formatting runs within words. A hidden result or a drawing between
      // two words must not concatenate those words or contribute its own characters.
      let text = '';
      for (const piece of pieces) {
        if (piece.style.hidden) continue;
        if (
          piece.fieldAtom ||
          piece.inlineDrawing ||
          piece.equation ||
          piece.noteNav ||
          piece.breakKind ||
          piece.positionalTab
        ) {
          text += '\n';
          continue;
        }
        text += piece.text;
      }
      for (const c of text) {
        if (c === '\n' || c === '\t' || c === '\r') continue;
        if (/\s/u.test(c)) spaces++;
        else chars++;
      }
      if (segmenter) {
        // A colon separates words, including in an authored time pattern. ICU
        // versions disagree on this boundary. Normalize it before segmentation.
        for (const word of segmenter.segment(text.replaceAll(':', ' ')))
          if (word.isWordLike) words++;
      } else for (const _ of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)) words++;
    }
    return {
      WORDS: words,
      CHARACTERS: chars,
      CHARACTERSWITHSPACES: chars + spaces,
      PARAGRAPHS: count,
    };
  };
  let counts: ReturnType<typeof tally> | undefined;
  let lines: number | undefined;
  return (key: string): string | undefined => {
    if (!layout) return;
    switch (key) {
      case 'WORDS':
      case 'CHARACTERS':
      case 'CHARACTERSWITHSPACES':
      case 'PARAGRAPHS':
        if (typeof layout === 'function') return layout();
        counts ??= withFieldResultsMode('atomic', tally);
        return String(counts[key]);
      case 'PAGES':
        return typeof layout === 'function' ? layout() : String(layout.pages.length);
      case 'LINES':
        if (typeof layout === 'function') return layout();
        if (lines === undefined) {
          lines = 0;
          for (const page of layout.pages)
            for (const p of paragraphFragmentsOf(page)) lines += p.lines.length;
        }
        return String(lines);
      default:
        return;
    }
  };
}
