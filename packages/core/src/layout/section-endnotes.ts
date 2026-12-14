import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { wmlChildNamed } from '../store/store/tree-op-table-shared.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import type { NotesLayoutInput } from './note-pagination.ts';
import type { PageRefHit } from './note-ref-hit.ts';

export function endnotePropsFor(input: NotesLayoutInput, sectionIndex: number) {
  return (
    input.endnotePropsBySection[sectionIndex] ??
    input.endnotePropsBySection[0] ??
    input.documentEndnoteProps
  );
}

/** Section membership for this body pass, before note areas have page positions. */
export interface SectionEndnoteContext {
  readonly sectionsWithEndnotes?: ReadonlySet<number>;
}

/**
 * ECMA-376 Part 1 §17.11.7 w:endnoteReference (CT_FtnEdnRef) belongs to its
 * citing section when w:endnotePr (§17.11.4, CT_EdnDocProps) sets w:pos
 * (§17.11.22, CT_EdnPos) to sectEnd (§17.18.22, ST_EdnPos). Reuse the
 * visible references so deleted citations cannot change the spacing.
 */
export function sectionEndnoteContext(
  hits: readonly PageRefHit[],
  input: NotesLayoutInput
): SectionEndnoteContext {
  if (
    !input.endnotesPart ||
    !hasCompatibilityRule(input.compatibilityMode, 'sectionEndnotesAfterTable')
  )
    return {};
  const sectionsWithEndnotes = new Set<number>();
  for (const { noteKind, sectionIndex } of hits) {
    if (noteKind === 'endnote' && endnotePropsFor(input, sectionIndex).pos === 'sectEnd')
      sectionsWithEndnotes.add(sectionIndex);
  }
  return { sectionsWithEndnotes };
}

/**
 * A legacy section with endnotes after an inline table uses the table bottom
 * for its separator (w:separator, CT_Empty, ECMA-376 Part 1 §17.11.23).
 * The flow pass still checks for a bare w:sectPr (CT_SectPr, §17.6.18).
 */
export function endnotesFollowTable(
  context: SectionEndnoteContext,
  index: number,
  blocks: readonly OoxmlElement[]
): boolean {
  if (!context.sectionsWithEndnotes?.has(index)) return false;
  const table = blocks.at(-2);
  if (table?.kind !== 'table') return false;
  const props = wmlChildNamed(table, 'tblPr');
  return !props || !wmlChildNamed(props, 'tblpPr');
}
