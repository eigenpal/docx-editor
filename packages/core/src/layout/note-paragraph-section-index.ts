import type { StyleCascadeTable } from './style-cascade.ts';
import type { NumberingIndex } from './numbering-index.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import type { RevisionAuthorFilter, RevisionDisplayMode } from './revision-projection.ts';
import type { DocumentSection } from './section-properties.ts';
import { paragraphMergeGroupOf, storyBlockChange, storyBlocks } from './story-roots.ts';
import type { NotesLayoutInput } from './note-pagination.ts';

interface ParagraphSectionIndexMemo {
  blocks: readonly OoxmlElement[];
  boundsFingerprint: string;
  map: ReadonlyMap<string, number>;
  refsOnly: boolean;
}

const indexMemos = new WeakMap<object, ParagraphSectionIndexMemo>();
const tableParagraphIdMemos = new WeakMap<OoxmlNode, readonly string[]>();

function sectionBoundsFingerprint(
  sections: readonly DocumentSection[],
  displayMode: RevisionDisplayMode,
  authorFilter?: RevisionAuthorFilter,
  omit?: number
): string {
  const bound = (i: number) => (omit !== undefined && i > omit ? i - 1 : i);
  const bounds = sections
    .map((section) => `${bound(section.blockStart)}-${bound(section.blockEndExclusive)}`)
    .join(',');
  return `${displayMode};${authorFilter?.cacheKey ?? ''};${bounds}`;
}

function paragraphIdsRepresentedBy(paragraph: OoxmlElement): readonly string[] {
  const merge = paragraphMergeGroupOf(paragraph);
  return merge ? merge.members.map((member) => member.id) : [paragraph.id];
}

function tableParagraphIdsOf(table: OoxmlNode): readonly string[] {
  const cached = tableParagraphIdMemos.get(table);
  if (cached) return cached;
  const ids: string[] = [];
  const walk = (node: OoxmlNode, depth: number): void => {
    if (depth > 32 || node.kind === 'textValue') return;
    if (node.kind === 'paragraph') {
      ids.push(node.id);
      return;
    }
    for (const child of node.children) walk(child, depth + 1);
  };
  walk(table, 0);
  tableParagraphIdMemos.set(table, ids);
  return ids;
}

function blockParagraphIdsEqual(next: OoxmlElement, previous: OoxmlElement): boolean {
  if (next.kind !== previous.kind) return false;
  const nextIds =
    next.kind === 'paragraph' ? paragraphIdsRepresentedBy(next) : tableParagraphIdsOf(next);
  const previousIds =
    previous.kind === 'paragraph'
      ? paragraphIdsRepresentedBy(previous)
      : tableParagraphIdsOf(previous);
  return (
    nextIds.length === previousIds.length && nextIds.every((id, index) => id === previousIds[index])
  );
}

type References = readonly { readonly paragraphId: string }[];

// w:pos (CT_FtnPos, CT_EdnPos, ECMA-376 Part 1 §§17.11.21, 17.11.22).
// Placing notes at section ends needs every paragraph on the last sheet.
// Else only the owners of w:footnoteReference and w:endnoteReference
// (CT_FtnEdnRef, §§17.11.14, 17.11.7) need section numbers.
export function referenceScope(input: NotesLayoutInput, refs: References): References | undefined {
  if (
    input.documentFootnoteProps.pos === 'sectEnd' ||
    input.documentEndnoteProps.pos === 'sectEnd' ||
    input.footnotePropsBySection.some((value) => value.pos === 'sectEnd') ||
    input.endnotePropsBySection.some((value) => value.pos === 'sectEnd')
  )
    return;
  return refs;
}

/** Map paragraph identities, including absorbed merge members, to sections.
 * Without a reference scope the caller always gets the complete index. */
export function paragraphSectionIndexOf(
  part: OoxmlPart,
  sections: readonly DocumentSection[],
  displayMode: RevisionDisplayMode,
  authorFilter: RevisionAuthorFilter | undefined,
  memoHost?: object,
  styles?: StyleCascadeTable,
  numberingIndex?: NumberingIndex,
  refs?: References
): ReadonlyMap<string, number> {
  const blocks = storyBlocks(part, displayMode, authorFilter, styles, numberingIndex);
  const boundsFingerprint = sectionBoundsFingerprint(sections, displayMode, authorFilter);
  const memo = memoHost ? indexMemos.get(memoHost) : undefined;
  const change = storyBlockChange(blocks);
  const direct =
    memo &&
    change &&
    change.previous.deref() === memo.blocks &&
    change.replaced.every((i) => blockParagraphIdsEqual(blocks[i]!, memo.blocks[i]!));
  // A split shifts section bounds by one. Remove the inserted slot from
  // the comparison and prove every requested id already had an owner.
  if (
    memo &&
    direct &&
    change.inserted !== undefined &&
    refs &&
    sectionBoundsFingerprint(sections, displayMode, authorFilter, change.inserted) ===
      memo.boundsFingerprint
  ) {
    const tailId = blocks[change.inserted]!.id;
    const subset = new Map<string, number>();
    for (const { paragraphId } of refs) {
      const section = memo.map.get(paragraphId);
      if (section !== undefined && paragraphId !== tailId) subset.set(paragraphId, section);
    }
    if (refs.every((ref) => subset.has(ref.paragraphId))) {
      indexMemos.set(memoHost!, { blocks, boundsFingerprint, map: subset, refsOnly: true });
      return subset;
    }
  }
  if (
    memo?.boundsFingerprint === boundsFingerprint &&
    (!memo.refsOnly || refs?.every((ref) => memo.map.has(ref.paragraphId))) &&
    memo.blocks.length === blocks.length &&
    (direct ||
      blocks.every(
        (block, index) =>
          block === memo.blocks[index] || blockParagraphIdsEqual(block, memo.blocks[index]!)
      ))
  ) {
    memo.blocks = blocks;
    return memo.map;
  }
  const map = new Map<string, number>();
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const section = sections[sectionIndex]!;
    for (let index = section.blockStart; index < section.blockEndExclusive; index += 1) {
      const block = blocks[index];
      if (!block) continue;
      const ids =
        block.kind === 'paragraph' ? paragraphIdsRepresentedBy(block) : tableParagraphIdsOf(block);
      for (const id of ids) map.set(id, sectionIndex);
    }
  }
  if (memoHost) indexMemos.set(memoHost, { blocks, boundsFingerprint, map, refsOnly: false });
  return map;
}
