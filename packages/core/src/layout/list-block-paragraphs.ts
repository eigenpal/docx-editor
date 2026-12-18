import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { StyleCascadeTable } from './style-cascade.ts';
import { paragraphListPrelude } from './list-paragraph-prelude.ts';
import { listNumFieldsOf } from './field-listnum-scan.ts';
import { TABLE_CELLS_PER_STEP, drainLayoutSteps } from './layout-steps.ts';
import { tableParagraphRows, walkStoryParagraphs } from './story-paragraph-walk.ts';

/** Numbered paragraphs of one top-level block, memoized per (immutable block, cascade). */
interface NumberedBlockMemo {
  readonly styleCascade: StyleCascadeTable | undefined;
  readonly numbered: readonly OoxmlElement[];
  /** Numbered paragraphs plus headings and paragraphs with LISTNUM fields: what the walk reads. */
  readonly walked: readonly OoxmlElement[];
}
const numberedBlockMemos = new WeakMap<OoxmlElement, NumberedBlockMemo>();
const numberedRows = new WeakMap<readonly OoxmlElement[], NumberedBlockMemo>();
const NO_NUMBERED_PARAGRAPHS: readonly OoxmlElement[] = Object.freeze([]);

/**
 * Whether any paragraph in `block` can carry a list item under `styleCascade`. Both list
 * resolves give items only to these paragraphs, so a block without one has no list token.
 */
export function blockHasNumberedParagraphs(
  block: OoxmlElement,
  styleCascade: StyleCascadeTable | undefined
): boolean {
  return numberedBlockMemo(block, styleCascade).numbered.length > 0;
}

function numberedBlockMemo(
  block: OoxmlElement,
  styleCascade: StyleCascadeTable | undefined
): NumberedBlockMemo {
  const cached = numberedBlockMemos.get(block);
  if (cached && cached.styleCascade === styleCascade) return cached;
  // An edit inside one w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65) keeps the
  // other rows. Check w:numPr (CT_NumPr, §17.3.1.19) once per projected
  // row and cascade, not for every cell on every keystroke.
  const memo =
    block.kind === 'table'
      ? drainLayoutSteps(tableMemo(block, styleCascade))
      : classify(walkStoryParagraphs([block], 8, true), styleCascade);
  numberedBlockMemos.set(block, memo);
  return memo;
}

export function* warmNumberedBlock(
  block: OoxmlElement,
  styleCascade: StyleCascadeTable | undefined
) {
  const cached = numberedBlockMemos.get(block);
  if (cached && cached.styleCascade === styleCascade) return;
  if (block.kind === 'table') {
    const memo = yield* tableMemo(block, styleCascade);
    numberedBlockMemos.set(block, memo);
  } else numberedBlockMemo(block, styleCascade);
}

function* tableMemo(
  table: OoxmlElement,
  styleCascade: StyleCascadeTable | undefined
): Generator<void, NumberedBlockMemo> {
  const numbered: OoxmlElement[] = [];
  const walked: OoxmlElement[] = [];
  let work = 0;
  for (const paragraphs of tableParagraphRows(table)) {
    let row = numberedRows.get(paragraphs);
    if (!row || row.styleCascade !== styleCascade) {
      row = classify(paragraphs, styleCascade);
      numberedRows.set(paragraphs, row);
    }
    for (const paragraph of row.numbered) numbered.push(paragraph);
    for (const paragraph of row.walked) walked.push(paragraph);
    work += Math.max(1, paragraphs.length);
    if (work >= TABLE_CELLS_PER_STEP) {
      work = 0;
      yield;
    }
  }
  return { styleCascade, numbered, walked };
}

function classify(
  paragraphs: readonly OoxmlElement[],
  styleCascade: StyleCascadeTable | undefined
): NumberedBlockMemo {
  const numbered: OoxmlElement[] = [];
  const walked: OoxmlElement[] = [];
  for (const paragraph of paragraphs) {
    const prelude = paragraphListPrelude(paragraph, styleCascade);
    if (prelude.numPr !== null) numbered.push(paragraph);
    if (
      prelude.numPr !== null ||
      prelude.numberedSectionMark ||
      prelude.outlineLevel !== null ||
      listNumFieldsOf(paragraph).length > 0
    )
      walked.push(paragraph);
  }
  return {
    styleCascade,
    numbered: numbered.length > 0 ? numbered : NO_NUMBERED_PARAGRAPHS,
    walked: walked.length > 0 ? walked : NO_NUMBERED_PARAGRAPHS,
  };
}

/** The paragraphs of one block the list walk reads. */
export function numberedParagraphsOfBlock(
  block: OoxmlElement,
  styleCascade: StyleCascadeTable | undefined
): readonly OoxmlElement[] {
  return numberedBlockMemo(block, styleCascade).walked;
}
