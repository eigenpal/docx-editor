import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { drainLayoutSteps, type LayoutSteps } from './layout-steps.ts';
import {
  LARGE_TABLE_CHILDREN,
  prepareLargeTableStructures,
  readTableStructure,
} from './semantic-table.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from './revision-projection.ts';

export function hasFloatingTables(
  blocks: readonly OoxmlElement[],
  width: number,
  styles: StyleCascadeTable | undefined,
  mode: RevisionDisplayMode,
  authors: RevisionAuthorFilter | undefined,
  compatibilityMode?: number
): boolean {
  return drainLayoutSteps(
    hasFloatingTablesSteps(blocks, width, styles, mode, authors, compatibilityMode)
  );
}

/**
 * Check w:tblpPr (CT_TblPPr, ECMA-376 Part 1 §17.4.57) before placing the first row.
 * Only prepare a long w:tbl (CT_Tbl, §17.4.37) when discovery reaches that table.
 * A cached answer, a floating table earlier in the story, or an active exclusion
 * pass must not trigger another walk of the body.
 */
export function* hasFloatingTablesSteps(
  blocks: readonly OoxmlElement[],
  width: number,
  styles: StyleCascadeTable | undefined,
  mode: RevisionDisplayMode,
  authors: RevisionAuthorFilter | undefined,
  compatibilityMode?: number
): LayoutSteps<boolean> {
  // By list and inputs: a pass asks again for the same list, and the blocks never change.
  const previous = floatingTableLists.get(blocks);
  if (
    previous &&
    previous.width === width &&
    previous.styles === styles &&
    previous.mode === mode &&
    previous.authors === authors &&
    previous.compatibilityMode === compatibilityMode
  ) {
    return previous.floating;
  }
  let floating = false;
  for (const block of blocks) {
    if (block.kind !== 'table') continue;
    if (block.children.length >= LARGE_TABLE_CHILDREN)
      yield* prepareLargeTableStructures([block], width, styles, mode, authors, compatibilityMode);
    const float = readTableStructure(
      block,
      width,
      0,
      styles,
      mode,
      authors,
      compatibilityMode
    )?.float;
    if (float !== undefined && float.ySpec !== 'inline') {
      floating = true;
      break;
    }
  }
  floatingTableLists.set(blocks, { width, styles, mode, authors, compatibilityMode, floating });
  return floating;
}

const floatingTableLists = new WeakMap<
  readonly OoxmlElement[],
  {
    readonly width: number;
    readonly styles: StyleCascadeTable | undefined;
    readonly mode: RevisionDisplayMode;
    readonly authors: RevisionAuthorFilter | undefined;
    readonly compatibilityMode: number | undefined;
    readonly floating: boolean;
  }
>();
