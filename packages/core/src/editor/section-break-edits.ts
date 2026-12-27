// Editing an EXISTING section break: find it, remove it, or change how the next section starts.
//
// A section break is the mark of the paragraph that ends a section. That paragraph's
// `w:pPr/w:sectPr` holds the properties of the section it ends (`sectPr`, ECMA-376 §17.6.18;
// `CT_SectPr`). The kind of break is the `w:type` of the section that FOLLOWS it, because
// `w:type` says how a section starts relative to the one before it (`type`, §17.6.22;
// `ST_SectionMark`, §17.18.77). So the break at the end of a section is named, and retyped,
// through the section after it.
//
// The commands act on the break at the end of the paragraph that holds the selection. Formatting
// marks draw the break there, so a right-click on the break leaves the caret in that paragraph,
// and a command can never reach a break pages away from what the user sees.

import type { SectionBreakKind } from '../contracts/editor-read-models.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { cachedUniqueNode, findNode } from '../store/package/ooxml-edit.ts';
import {
  bodySectionOf,
  sectionBreakTypeOf,
  sectionChild,
} from '../store/store/tree-op-section-address.ts';
import { tableParagraphAfter } from '../store/store/tree-op-join-into-table.ts';
import { paragraphPropertiesNodeOf } from '../store/store/tree-op-nodes.ts';
import { heldByControl, LOCKED_SECTION_BREAK_REFUSAL } from './surface-section-breaks.ts';

const KINDS: ReadonlySet<string> = new Set([
  'nextPage',
  'continuous',
  'evenPage',
  'oddPage',
  'nextColumn',
]);

/** The break at the end of one section, and the section it starts. */
export interface SectionBreakTarget {
  /** The paragraph whose mark is the break: it carries the ended section's `w:sectPr`. */
  readonly markParagraphId: string;
  /** The first paragraph after the mark, in any block, or null when none follows. */
  readonly nextParagraphId: string | null;
  /** Whether that paragraph is the mark's next sibling, so Delete can join the two. */
  readonly nextIsSibling: boolean;
  /** The paragraph that carries the FOLLOWING section's `w:sectPr`, or null for the body's. */
  readonly followingOwnerId: string | null;
  /** How the following section starts. */
  readonly kind: SectionBreakKind;
}

/** Refused when the paragraph that holds the selection ends no section. */
export const NO_SECTION_BREAK_REFUSAL = 'the selection is not at a section break';

/** A break whose paragraph a control holds. */
export const LOCKED_SECTION_BREAK_DELETE_REFUSAL =
  'a section break in locked or linked content cannot be removed';

/**
 * The break has no paragraph after it to join with: the table after it starts with a nested
 * table or a block content control, or the break ends the story. A table whose first cell starts
 * with a paragraph takes the joined content (`tree-op-join-into-table.ts`).
 */
export const SECTION_BREAK_BEFORE_TABLE_REFUSAL =
  'a section break with no paragraph after it cannot be removed';

/**
 * Delete at the end of a paragraph that a table follows joins the paragraph into the table's first
 * cell. A suggested paragraph mark deletion cannot record that join, so suggesting refuses it.
 */
export const TABLE_JOIN_SUGGESTING_REFUSAL =
  'a paragraph cannot be joined into a table while suggesting; turn off suggesting to join it';

/**
 * Changing how a section starts writes `w:type` on a paragraph the selection does not hold. The
 * tracked record for that change is `w:sectPrChange` (§17.13.5.32). Suggesting mode writes it only
 * together with an inserted break, so a type change on its own is refused.
 */
export const SUGGESTED_SECTION_TYPE_REFUSAL =
  'a section break type cannot be changed while suggesting; turn off suggesting to change it';

/** Section breaks exist only in the document body. */
export const SECTION_BREAK_SCOPE_REFUSAL = 'section breaks can only be edited in the document body';

/** Whether a paragraph's mark carries a `w:sectPr`, so the paragraph ends a section. */
export function endsSection(paragraph: OoxmlNode | null | undefined): boolean {
  if (!paragraph || paragraph.kind !== 'paragraph') return false;
  const pPr = paragraphPropertiesNodeOf(paragraph);
  return pPr !== undefined && pPr !== null && sectionChild(pPr, 'sectPr') !== null;
}

/**
 * The break at the end of paragraph `paragraphId`, or null when that paragraph ends no section.
 *
 * One walk of the body. A `w:sectPr` inside a table cell ends no section, so it does not count,
 * the same as `governingSectionAt` ignores it.
 */
export function sectionBreakAfter(part: OoxmlPart, paragraphId: string): SectionBreakTarget | null {
  // Only a w:p with w:pPr/w:sectPr (CT_SectPr, ECMA-376 Part 1, 17.6.18)
  // can own the break. Selection reads normally have a unique node index.
  // Keep the document-order walk for an absent index, duplicate ids or a mark.
  const anchor = cachedUniqueNode(part.root, paragraphId);
  if (anchor !== undefined && !endsSection(anchor)) return null;
  let seenAnchor = false;
  let mark: OoxmlNode | null = null;
  let markParent: OoxmlNode | null = null;
  let nextParagraphId: string | null = null;
  let nextIsSibling = false;
  let following: { section: OoxmlNode; ownerId: string } | null = null;
  const walk = (node: OoxmlNode, parent: OoxmlNode | null, inTable: boolean): void => {
    if (following || node.kind === 'textValue' || (seenAnchor && !mark)) return;
    if (node.kind === 'paragraph') {
      if (mark) {
        if (nextParagraphId === null) {
          nextParagraphId = node.id;
          nextIsSibling = parent !== null && parent === markParent && !inTable;
        }
        if (!inTable && endsSection(node)) {
          following = {
            section: sectionChild(paragraphPropertiesNodeOf(node)!, 'sectPr')!,
            ownerId: node.id,
          };
        }
        return;
      }
      if (node.id !== paragraphId) return;
      seenAnchor = true;
      if (!inTable && endsSection(node)) {
        mark = node;
        markParent = parent;
      }
      return;
    }
    const below = inTable || node.kind === 'table';
    for (const child of node.children ?? []) walk(child, node, below);
  };
  walk(part.root, null, false);
  if (!mark) return null;
  // The walk sets these through the closure; TypeScript cannot see that, so read them back.
  const markNode = mark as OoxmlNode;
  const resolved = following as { section: OoxmlNode; ownerId: string } | null;
  const section = resolved?.section ?? bodySectionOf(part);
  const type = sectionBreakTypeOf(section);
  return {
    markParagraphId: markNode.id,
    nextParagraphId,
    nextIsSibling,
    followingOwnerId: resolved?.ownerId ?? null,
    kind: (KINDS.has(type) ? type : 'nextPage') as SectionBreakKind,
  };
}

/**
 * Why the break after `paragraphId` cannot be removed, or null.
 *
 * Removing the break deletes the mark of the paragraph that ends the section, which joins it with
 * the next paragraph. In suggesting mode the deletion is a tracked paragraph-mark deletion.
 */
export function sectionBreakRemovalRefusal(
  part: OoxmlPart,
  target: SectionBreakTarget | null,
  suggesting = false
): string | null {
  if (!target) return NO_SECTION_BREAK_REFUSAL;
  if (heldByControl(part, target.markParagraphId)) return LOCKED_SECTION_BREAK_DELETE_REFUSAL;
  if (target.nextIsSibling) return null;
  // A table follows: Delete joins the paragraph into its first cell, when that cell starts with a
  // paragraph.
  if (tableParagraphAfter(part, target.markParagraphId)?.id !== target.nextParagraphId) {
    return SECTION_BREAK_BEFORE_TABLE_REFUSAL;
  }
  return suggesting ? TABLE_JOIN_SUGGESTING_REFUSAL : null;
}

/** Why the break after `paragraphId` cannot change to `kind`, or null. */
export function sectionBreakRetypeRefusal(
  part: OoxmlPart,
  target: SectionBreakTarget | null,
  kind: 'nextPage' | 'continuous',
  suggesting: boolean
): string | null {
  if (!target) return NO_SECTION_BREAK_REFUSAL;
  if (target.kind === kind) return null;
  if (target.followingOwnerId !== null && heldByControl(part, target.followingOwnerId)) {
    return LOCKED_SECTION_BREAK_REFUSAL;
  }
  return suggesting ? SUGGESTED_SECTION_TYPE_REFUSAL : null;
}

/**
 * The surface's section-break editing: the break at the end of the selection's paragraph.
 * Body only; every method answers "none" or refuses with {@link SECTION_BREAK_SCOPE_REFUSAL}
 * while a header, footer, or note is open.
 */
export interface SurfaceSectionBreakOps {
  /** The kind of the break that ends the selection's paragraph, or null when it ends none. */
  sectionBreakAtSelection(): SectionBreakKind | null;
  /** Why {@link removeSectionBreak} would refuse right now, or null. */
  sectionBreakRemovalRefusal(): string | null;
  /**
   * Remove the break at the end of the selection's paragraph, as Delete before it does: the
   * paragraph that ends the section joins the next one, and the joined content takes the
   * following section's properties. A tracked paragraph-mark deletion in suggesting mode.
   * One undo step. Returns whether it committed.
   */
  removeSectionBreak(): boolean;
  /** Why {@link setSectionBreakType} would refuse `kind` right now, or null. */
  sectionBreakTypeRefusal(kind: 'nextPage' | 'continuous'): string | null;
  /** Change how the section after the selection's paragraph starts. One undo step. */
  setSectionBreakType(kind: 'nextPage' | 'continuous'): boolean;
}

/** What {@link createSectionBreakEditing} needs from the surface. */
export interface SectionBreakEditingHost {
  /** The body part, read per call so it follows every commit. */
  part(): OoxmlPart;
  inBody(): boolean;
  suggesting(): boolean;
  /** The paragraph that holds the selection's head. */
  headParagraphId(): string;
  /** Put the caret at the end of the paragraph and press Delete. Returns whether it committed. */
  deleteMarkOf(paragraphId: string): boolean;
  /** Write `w:type` on the section that governs the anchor, as one undo step. */
  writeSectionType(anchorParagraphId: string, kind: 'nextPage' | 'continuous'): boolean;
  /** Record why a write refused, for `state().lastRejection`. */
  publishRefusal?(reason: string): void;
}

/**
 * The host over a surface's public methods. `textLength` is the surface's own paragraph text
 * length, so the caret lands where Delete would see the end of the paragraph.
 */
export function surfaceSectionBreakHost(
  surface: () => PaginatedSurface,
  textLength: (paragraphId: string) => number
): SectionBreakEditingHost {
  return {
    part: () => surface().session.part(),
    inBody: () => surface().storyScope().kind === 'body',
    suggesting: () => surface().editingMode() === 'suggest',
    headParagraphId: () => surface().state().selection.head.paragraphId,
    // Removing a break IS Delete in front of it, so the key and the command cannot disagree.
    deleteMarkOf(paragraphId) {
      const current = surface();
      const revision = current.session.packageRevision();
      const saved = current.state().selection;
      const end = { paragraphId, offset: textLength(paragraphId) };
      current.setSelection({ anchor: end, head: end });
      current.deleteForward();
      if (current.session.packageRevision() !== revision) return true;
      current.setSelection(saved);
      return false;
    },
    writeSectionType: (anchorParagraphId, breakType) =>
      surface().setSectionProperties({ anchorParagraphId, breakType }),
  };
}

/** The {@link SurfaceSectionBreakOps} over one surface. */
export function createSectionBreakEditing(host: SectionBreakEditingHost): SurfaceSectionBreakOps {
  // `snapshot()` asks on every tick, so the walk is kept for as long as the part and the
  // selection's paragraph hold. Every commit replaces the part, which drops it.
  let cached: { part: OoxmlPart; paragraphId: string; found: SectionBreakTarget | null } | null =
    null;
  const target = (): SectionBreakTarget | null => {
    if (!host.inBody()) return null;
    const part = host.part();
    const paragraphId = host.headParagraphId();
    if (cached?.part !== part || cached.paragraphId !== paragraphId) {
      cached = { part, paragraphId, found: sectionBreakAfter(part, paragraphId) };
    }
    return cached.found;
  };
  const removalRefusal = (): string | null =>
    host.inBody()
      ? sectionBreakRemovalRefusal(host.part(), target(), host.suggesting())
      : SECTION_BREAK_SCOPE_REFUSAL;
  const typeRefusal = (kind: 'nextPage' | 'continuous'): string | null => {
    if (!host.inBody()) return SECTION_BREAK_SCOPE_REFUSAL;
    const found = target();
    // The following section is addressed through one of its paragraphs. A break with nothing
    // after it starts a section with no content, so there is nothing to retype.
    if (found && found.nextParagraphId === null) return NO_SECTION_BREAK_REFUSAL;
    return sectionBreakRetypeRefusal(host.part(), found, kind, host.suggesting());
  };
  return {
    sectionBreakAtSelection: () => target()?.kind ?? null,
    sectionBreakRemovalRefusal: removalRefusal,
    removeSectionBreak() {
      const refusal = removalRefusal();
      if (refusal !== null) {
        host.publishRefusal?.(refusal);
        return false;
      }
      return host.deleteMarkOf(target()!.markParagraphId);
    },
    sectionBreakTypeRefusal: typeRefusal,
    setSectionBreakType(kind) {
      const refusal = typeRefusal(kind);
      if (refusal !== null) {
        host.publishRefusal?.(refusal);
        return false;
      }
      const found = target()!;
      if (found.kind === kind) return true;
      return host.writeSectionType(found.nextParagraphId!, kind);
    },
  };
}

/** {@link createSectionBreakEditing} over a surface's public methods. */
export function surfaceSectionBreakOps(
  surface: () => PaginatedSurface,
  textLength: (paragraphId: string) => number
): SurfaceSectionBreakOps {
  return createSectionBreakEditing(surfaceSectionBreakHost(surface, textLength));
}

/**
 * Backspace at the start of the paragraph after a section break. The break survives Backspace
 * (`sectPr`, §17.6.18): the key acts on the content in front of the break, as Backspace at the
 * end of the previous paragraph does, and only Delete in front of the break removes it. Returns
 * whether it handled the key; it never handles one outside the body.
 */
export function sectionBreakBackspace(
  surface: PaginatedSurface,
  previousId: string,
  previousLength: number
): boolean {
  if (surface.storyScope().kind !== 'body') return false;
  if (!endsSection(findNode(surface.session.part(), previousId))) return false;
  const end = { paragraphId: previousId, offset: previousLength };
  surface.setSelection({ anchor: end, head: end });
  surface.deleteBackward();
  return true;
}
