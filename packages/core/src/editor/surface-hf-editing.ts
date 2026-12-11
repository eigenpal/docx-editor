// Header/footer scope enter/exit for the paginated surface.
//
// Keeps the composition root under the max-lines budget while owning the furniture
// scope transitions that bind EditorScope { kind: 'headerFooter', rId }.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type {
  LayoutSession,
  RevisionAuthorFilter,
  RevisionDisplayMode,
  SemanticLayout,
  SemanticPosition,
  SemanticSelection,
} from '@docx-editor.dev/core/layout';
import { paragraphTextOf, type TreeDocOp } from '@docx-editor.dev/core/store';
import type { ViewScope } from '../contracts/editor.ts';
import {
  enumerateDocumentSections,
  projectedSectionSourceIndexes,
} from '../layout/section-properties.ts';
import {
  type ActiveHeaderFooterScope,
  clampSelectionToScope,
  findStoryForRId,
  resolvePreferredFurniturePage,
  storyOnPage,
  storyScopeOf,
  viewScopeOf,
} from './surface-scope.ts';

/**
 * The section a page belongs to, and where that section starts.
 *
 * A page is the only thing a pointer entry knows, and a header belongs to a SECTION: one
 * header may be referenced by several, and their page geometry can differ. Without this the
 * entry defaulted to section 0, so double-clicking the header on a landscape page answered
 * with the first section's portrait width — which is the ruler's clamp and the grid width
 * `insertTableOp` divides.
 *
 * A single-section document has no spans and every page belongs to section 0.
 */
export function sectionForPage(
  layout: LayoutSession,
  pageIndex: number
): { sectionIndex: number; sectionStart: number } {
  const spans = layout.multi?.spans;
  let sectionIndex = 0;
  let sectionStart = 0;
  if (spans && spans.length > 0) {
    for (let index = 0; index < spans.length; index += 1) {
      const span = spans[index]!;
      sectionIndex = index;
      sectionStart = span.startIndex;
      if (pageIndex < span.startIndex + span.pageCount) break;
    }
  }
  return { sectionIndex, sectionStart };
}

export type HeaderFooterStateSnapshot = {
  readonly editing: 'header' | 'footer' | null;
  readonly sectionIndex: number;
  readonly variant?: 'default' | 'first' | 'even';
  readonly rId?: string;
  readonly partName?: string;
  readonly inherited?: boolean;
  readonly titlePage?: boolean;
  readonly evenAndOddHeaders?: boolean;
  /** Section `w:pgMar w:header` — header distance from sheet edge, twips. */
  readonly headerDistanceTwips?: number;
  /** Section `w:pgMar w:footer` — footer distance from sheet edge, twips. */
  readonly footerDistanceTwips?: number;
};

export interface HeaderFooterScopeController {
  getActive(): ActiveHeaderFooterScope | null;
  activeScope(): ViewScope;
  setActiveScope(scope: ViewScope): boolean;
  enterHeaderFooter(args: {
    readonly rId: string;
    readonly pageIndex?: number;
    readonly sectionIndex?: number;
    readonly kind?: 'header' | 'footer';
    readonly variant?: 'default' | 'first' | 'even';
    readonly position?: SemanticPosition;
  }): boolean;
  exitHeaderFooter(): void;
  /**
   * Keep the visual occurrence on a page that still paints the open story after
   * scroll/materialization. Does not change canonical selection or EditorScope, except
   * when the open part is gone: then the scope closes and the caret returns to the body.
   */
  reconcileOccurrence(): void;
  headerFooterState(): HeaderFooterStateSnapshot | null;
  /**
   * The part to create with a furniture options change, so the page the reader edits keeps a
   * story of the open kind to edit. Null when the page still shows the open story's type, when
   * that type already resolves in the section, or when no story is open.
   */
  furnitureOptionsFollowUp(op: {
    readonly sectionIndex?: number;
    readonly titlePage?: boolean;
    readonly evenAndOddHeaders?: boolean;
  }): FurnitureCreateOp | null;
  /** Stable frozen snapshot for Editor.getHeaderFooterState / selectors. */
  headerFooterStateStable(packageRevision: number): HeaderFooterStateSnapshot | null;
}

export function createHeaderFooterScopeController(deps: {
  session: TreeDocxSessionView;
  layout(): SemanticLayout;
  /**
   * The section a painted page belongs to.
   *
   * One header part can be the default of SEVERAL sections, so "the first section that names
   * this rId" is a different page's geometry from the one the reader is on. Binding the
   * PAINTED page's section is what keeps a programmatic entry agreeing with a pointer entry,
   * which already forwards it.
   */
  sectionAtPage(pageIndex: number): { sectionIndex: number; sectionStart: number };
  revisionDisplayMode(): RevisionDisplayMode;
  revisionAuthorFilter(): RevisionAuthorFilter | undefined;
  selection(): SemanticSelection;
  setScopeSelection(next: SemanticSelection): void;
  noteModelMoved(): void;
  render(): void;
  mirrorToDom(): void;
  notify(): void;
  /** Pages currently built in the viewport; absent/undefined treats every page as available. */
  materializedPages?(): ReadonlySet<number> | undefined;
  /**
   * Whether entering a furniture story is refused right now.
   *
   * Asked HERE rather than at each caller because there are three of them — the pointer's
   * double click, the surface's own `enterHeaderFooter`, and `setActiveScope` — and gating
   * one left the other two opening the dimmed body, the active band and the whole
   * header options bar on a document open for viewing.
   */
  entryRefused?(): boolean;
  /**
   * Close any OTHER story that is open before this one takes over.
   *
   * Two stories cannot both be the reader's. A note left open behind a header put the two
   * scope resolvers into disagreement — one answers by header first, the other by note first
   * — so `paragraphOrder()` listed the note's paragraphs while the selection sat in the
   * header, and Select All followed by typing was refused as `unknown-paragraph`. The pointer
   * path already refuses to cross stories; the toolbar command and the review rail did not.
   */
  leaveOtherStories?(): void;
}): HeaderFooterScopeController {
  let activeHf: ActiveHeaderFooterScope | null = null;
  let cachedState: HeaderFooterStateSnapshot | null = null;
  let cachedStateKey = '';

  const sectionProjection = () => {
    const part = deps.session.part();
    const displayMode = deps.revisionDisplayMode();
    const authorFilter = deps.revisionAuthorFilter();
    return {
      sections: enumerateDocumentSections(part, displayMode, authorFilter),
      sourceIndexes: projectedSectionSourceIndexes(part, displayMode, authorFilter),
    };
  };

  const projectedIndexForSource = (sourceIndex: number): number => {
    const { sourceIndexes } = sectionProjection();
    const exact = sourceIndexes.indexOf(sourceIndex);
    if (exact !== -1) return exact;
    const following = sourceIndexes.findIndex((candidate) => candidate > sourceIndex);
    return following === -1 ? Math.max(0, sourceIndexes.length - 1) : following;
  };

  // The page the reader works on. It differs from `activeHf.pageIndex` only after a lifecycle
  // edit moves the open part off that page (Unlink, Link to previous): the band then follows
  // the old part until the caller rebinds it, and the rebind returns to this page.
  let readerPage: number | null = null;

  /**
   * Undo or redo of Unlink, Link to previous, or a create can change the part that the open
   * section uses, or remove the part that the band edits. The band then rebinds to the part
   * that its section now uses for the same kind and type (CT_HdrFtrRef, ECMA-376 Part 1
   * §17.10.5), so the reader stays in the header or footer of the same section and page.
   *
   * It runs on each paint, so it reads the section projection only when the references,
   * the body part, or the bound slot changed since the last check.
   */
  let rebindChecked: readonly unknown[] = [];
  const rebindToSectionSlot = (): void => {
    if (!activeHf || activeHf.sectionIndex === undefined) return;
    const resolution = deps.session.headerFooterResolutionBySection();
    const key = [
      resolution,
      deps.session.part(),
      deps.revisionDisplayMode(),
      deps.revisionAuthorFilter(),
      activeHf.scope.rId,
      activeHf.sectionIndex,
      activeHf.kind,
      activeHf.variant,
    ];
    if (key.length === rebindChecked.length && key.every((v, i) => v === rebindChecked[i])) {
      return;
    }
    rebindChecked = key;
    const source =
      sectionProjection().sourceIndexes[activeHf.sectionIndex] ?? activeHf.sectionIndex;
    const section = resolution[source];
    const slots = activeHf.kind === 'header' ? section?.headers : section?.footers;
    const slot = slots?.get(activeHf.variant);
    if (!slot || slot.rId === activeHf.scope.rId) return;
    // Read from the live package: a read through the story store would retain a story slot.
    const parts = deps.session.currentPackage().parts;
    const part = parts.get(slot.partName);
    if (!part) return;
    // The old part is still open for editing when it is still in the package.
    const oldIds =
      activeHf.partName !== undefined && parts.has(activeHf.partName)
        ? deps.session.paragraphIdsIn(storyScopeOf(activeHf))
        : [];
    activeHf = {
      ...activeHf,
      scope: { kind: 'headerFooter', rId: slot.rId },
      partName: slot.partName,
    };
    const ids = deps.session.paragraphIdsIn(storyScopeOf(activeHf));
    const { anchor, head } = deps.selection();
    if (ids.includes(anchor.paragraphId) && ids.includes(head.paragraphId)) return;
    // The same place in the new part when the old part is still there (a copy has the same
    // paragraphs), else the start of the new part.
    const carry = (point: SemanticPosition): SemanticPosition | null => {
      const index = oldIds.indexOf(point.paragraphId);
      const id = index === -1 ? undefined : ids[index];
      if (!id) return null;
      const length = (paragraphTextOf(part, id) ?? '').length;
      return { paragraphId: id, offset: Math.min(point.offset, length) };
    };
    const first = ids[0];
    if (!first) return;
    const start = { paragraphId: first, offset: 0 };
    const nextAnchor = carry(anchor);
    const nextHead = carry(head);
    deps.setScopeSelection(
      nextAnchor && nextHead
        ? { anchor: nextAnchor, head: nextHead }
        : { anchor: start, head: start }
    );
  };

  /**
   * The section flags that choose which header or footer type a page shows: `w:titlePg`
   * (CT_OnOff, ECMA-376 Part 1 §17.10.6) and `w:evenAndOddHeaders` (CT_OnOff, §17.10.1).
   * Recorded at entry, so a later change to them is seen as a change, not as the state the
   * story was opened in.
   */
  let flagsSeen: string | null = null;
  // Whether the reader's page showed the open story when the flags were last recorded. A story
  // opened where no page shows it (an even header on a one-page document) is not followed away.
  let shownWhenSeen = false;
  // A flag change waits here until the page shows a story to move to: a collaborator's change
  // can arrive as the flag first and the new part in a later update.
  let followPending = false;
  // The caret when the follow began to wait. Once the reader moves it or types, the wait ends:
  // a story created later is a separate change and must not take the caret away.
  let pendingCaret = '';
  const caretKey = (): string => {
    const { anchor, head } = deps.selection();
    return `${anchor.paragraphId}:${anchor.offset}:${head.paragraphId}:${head.offset}`;
  };
  const sourceSectionOf = (pageIndex: number): number => {
    const { sectionIndex } = deps.sectionAtPage(pageIndex);
    return sectionProjection().sourceIndexes[sectionIndex] ?? sectionIndex;
  };
  const flagsOf = (sourceIndex: number): string | null => {
    const section = deps.session.headerFooterResolutionBySection()[sourceIndex];
    return section ? `${section.titlePage}|${section.evenAndOddHeaders}` : null;
  };
  const recordFlags = (pageIndex: number): void => {
    flagsSeen = flagsOf(sourceSectionOf(pageIndex));
    const page = deps.layout().pages[pageIndex];
    shownWhenSeen = !!activeHf && !!page && !!storyOnPage(page, activeHf);
    followPending = false;
  };

  /**
   * After a flag change (Different first page, Different odd and even pages, their undo or
   * redo, or a collaborator's change), the page the reader edits can show another type of the
   * open kind. The band then moves to the story that page now shows, on the same page, so the
   * caret stays in a header or footer that the reader can see.
   */
  const followReaderPage = (): void => {
    if (!activeHf) return;
    const pageIndex = readerPage ?? activeHf.pageIndex;
    const page = deps.layout().pages[pageIndex];
    const flags = flagsOf(sourceSectionOf(pageIndex));
    if (flags !== flagsSeen) {
      flagsSeen = flags;
      if (shownWhenSeen) {
        followPending = true;
        pendingCaret = caretKey();
      }
    }
    if (followPending && caretKey() !== pendingCaret) followPending = false;
    if (!page) return;
    if (storyOnPage(page, activeHf)) {
      shownWhenSeen = true;
      followPending = false;
      return;
    }
    if (!followPending) return;
    const shown = activeHf.kind === 'header' ? page.header : page.footer;
    if (!shown?.rId || deps.session.partFor({ kind: 'headerFooter', rId: shown.rId }) === null) {
      return;
    }
    followPending = false;
    shownWhenSeen = true;
    activeHf = {
      ...activeHf,
      scope: { kind: 'headerFooter', rId: shown.rId },
      pageIndex,
      sectionIndex: deps.sectionAtPage(pageIndex).sectionIndex,
      variant: shown.variant,
      partName: shown.partName,
    };
    const first = deps.session.paragraphIdsIn(storyScopeOf(activeHf))[0];
    if (!first) return;
    const start = { paragraphId: first, offset: 0 };
    deps.setScopeSelection({ anchor: start, head: { ...start } });
  };

  const reconcileOccurrence = (): void => {
    rebindToSectionSlot();
    followReaderPage();
    if (!activeHf) return;
    // The open part is gone: a collaborator removed it with its reference (ECMA-376 Part 1
    // §17.10.5 `w:headerReference`, §17.10.2 `w:footerReference`, `CT_HdrFtrRef`), or an undo
    // or a direct transaction did. No section references its rId any more, a pure read.
    // Keystrokes in its scope would land nowhere and be dropped without a refusal, so the
    // scope closes and the caret goes back to the body. Only state changes here: this runs
    // inside the render that paints the body, so it must not render again.
    const { rId } = activeHf.scope;
    const referenced = deps.session
      .headerFooterResolutionBySection()
      .some((section) =>
        [...section.headers.values(), ...section.footers.values()].some((slot) => slot.rId === rId)
      );
    if (!referenced) {
      const restore = activeHf.savedBodySelection;
      activeHf = null;
      deps.setScopeSelection(clampSelectionToScope(deps.layout(), restore, null));
      deps.noteModelMoved();
      return;
    }
    const layout = deps.layout();
    const next = resolvePreferredFurniturePage(layout, activeHf, deps.materializedPages?.());
    if (next === activeHf.pageIndex) return;
    const page = layout.pages[activeHf.pageIndex];
    if (page && storyOnPage(page, activeHf)) readerPage = next;
    // The SECTION moves with the page. `resolvePreferredFurniturePage` scans every page
    // hosting this story and takes the first materialized one, and for a header shared across
    // sections that page can be in a different section from the one bound at entry. Carrying
    // the old index over meant a repagination or a scroll left the bound section pointing at a
    // page the reader is no longer on — the same wrong-section write the entry path was just
    // fixed for, arriving by a different route.
    activeHf = {
      ...activeHf,
      pageIndex: next,
      sectionIndex: deps.sectionAtPage(next).sectionIndex,
    };
  };

  /**
   * The page that a newly bound story opens on, when the caller names no page.
   *
   * Link to Previous, Unlink, and opening an inherited slot rebind the band to an rId that
   * other sections also paint (`w:headerReference` / `w:footerReference`, CT_HdrFtrRef,
   * ECMA-376 Part 1 §17.10.5 and §17.10.2). The first page that paints that rId is often
   * page 1, so taking it moved the view away from the section that the reader edits. The
   * view stays where it is: the page already open keeps the band when it paints the rId,
   * else the first page of the named section that paints it.
   */
  const pageNearReader = (
    layout: SemanticLayout,
    rId: string,
    kind: 'header' | 'footer',
    prior: ActiveHeaderFooterScope | null,
    sectionIndex: number | undefined
  ): number | null => {
    const paints = (pageIndex: number): boolean => {
      const page = layout.pages[pageIndex];
      return !!page && page[kind]?.rId === rId;
    };
    const inSection = (pageIndex: number): boolean =>
      sectionIndex === undefined || deps.sectionAtPage(pageIndex).sectionIndex === sectionIndex;
    if (prior) {
      for (const candidate of [readerPage, prior.pageIndex]) {
        if (candidate !== null && paints(candidate) && inSection(candidate)) return candidate;
      }
    }
    if (sectionIndex === undefined) return null;
    for (const page of layout.pages) {
      if (paints(page.index) && inSection(page.index)) return page.index;
    }
    return null;
  };

  const enterHeaderFooter = (args: {
    readonly rId: string;
    readonly pageIndex?: number;
    readonly sectionIndex?: number;
    readonly kind?: 'header' | 'footer';
    readonly variant?: 'default' | 'first' | 'even';
    readonly position?: SemanticPosition;
  }): boolean => {
    // Re-entering the story that is ALREADY open is a caret move inside it, not an entry —
    // a mode that changed under an open band must not strand the caret there.
    if (deps.entryRefused?.() === true && activeHf?.scope.rId !== args.rId) return false;
    if (!args.rId || deps.session.partFor({ kind: 'headerFooter', rId: args.rId }) === null) {
      return false;
    }
    // Before anything is resolved against it: leaving a note or a text box re-scopes the layout
    // this entry reads, so doing it afterwards would resolve the header against their order. A
    // box in this same story closes too: the entry moves the caret out of it.
    deps.leaveOtherStories?.();
    const layout = deps.layout();
    const found = findStoryForRId(layout, args.rId);
    const prior = activeHf;
    const alreadyOpen = prior?.scope.rId === args.rId;
    // Even (or first) furniture may not paint on the current page set — e.g. even on a
    // one-page document. Fall back to package resolution so programmatic editHeaderFooter
    // can still open the story after create.
    const fromPackage = found ? null : resolveFurnitureByRId(deps.session, args.rId);
    if (!found && !fromPackage) return false;

    const kind =
      args.kind ?? (alreadyOpen && prior ? prior.kind : (found?.kind ?? fromPackage!.kind));
    const pageIndex =
      args.pageIndex ??
      (alreadyOpen && prior
        ? prior.pageIndex
        : (pageNearReader(layout, args.rId, kind, prior, args.sectionIndex) ??
          found?.pageIndex ??
          0));
    const variant =
      args.variant ??
      (alreadyOpen && prior ? prior.variant : (found?.story.variant ?? fromPackage!.variant));
    const partName =
      alreadyOpen && prior ? prior.partName : (found?.story.partName ?? fromPackage!.partName);
    const page = layout.pages[pageIndex] ?? layout.pages[found?.pageIndex ?? 0];
    const story = (page
      ? storyOnPage(page, {
          scope: { kind: 'headerFooter', rId: args.rId },
          pageIndex,
          kind,
          variant,
          partName,
        })
      : null) ??
      found?.story ?? {
        scope: { kind: 'headerFooter' as const, rId: args.rId },
        pageIndex,
        kind,
        variant,
        partName,
      };

    const selection = deps.selection();
    const savedBodySelection = prior
      ? prior.savedBodySelection
      : {
          anchor: { ...selection.anchor },
          head: { ...selection.head },
        };

    // The PAGE the reader is on decides the section, and only a re-scope that names no new
    // page keeps the prior one.
    //
    // Leaving this undefined for a painted story sent every downstream reader to "the first
    // section naming this rId" — which, for a header shared by several sections, is not the
    // page the reader is looking at. Page Setup then wrote that other section's `w:sectPr` and
    // the ruler clamped to its geometry. Keeping the prior section when the caller DID name a
    // new page is the same defect a step later: the page moves and the section it belongs to
    // does not.
    const staysOnPriorPage =
      alreadyOpen && prior?.sectionIndex !== undefined && pageIndex === prior.pageIndex;
    const sectionIndex =
      args.sectionIndex ??
      (staysOnPriorPage
        ? prior.sectionIndex
        : found
          ? deps.sectionAtPage(pageIndex).sectionIndex
          : fromPackage
            ? projectedIndexForSource(fromPackage.sectionIndex)
            : undefined);

    readerPage = pageIndex;
    activeHf = {
      scope: { kind: 'headerFooter', rId: args.rId },
      pageIndex,
      ...(sectionIndex !== undefined ? { sectionIndex } : {}),
      kind,
      variant: story.variant,
      partName: story.partName,
      savedBodySelection,
    };
    recordFlags(pageIndex);

    const ids = deps.session.paragraphIdsIn(storyScopeOf(activeHf));
    const first = ids[0];
    if (!first) {
      activeHf = null;
      return false;
    }
    // Same shared part, new visual occurrence: keep the canonical selection unless the
    // pointer supplied a position. Fresh enter still starts at the story head.
    const next = args.position
      ? clampSelectionToScope(layout, { anchor: args.position, head: args.position }, activeHf)
      : alreadyOpen
        ? clampSelectionToScope(layout, selection, activeHf)
        : {
            anchor: { paragraphId: first, offset: 0 },
            head: { paragraphId: first, offset: 0 },
          };
    deps.setScopeSelection(next);
    deps.noteModelMoved();
    deps.render();
    deps.mirrorToDom();
    deps.notify();
    return true;
  };

  const exitHeaderFooter = (): void => {
    if (!activeHf) return;
    // A box open in the story closes first, so the body caret is restored against the
    // document's order rather than the box's.
    deps.leaveOtherStories?.();
    const restore = activeHf.savedBodySelection;
    activeHf = null;
    deps.setScopeSelection(clampSelectionToScope(deps.layout(), restore, null));
    deps.noteModelMoved();
    deps.render();
    deps.mirrorToDom();
    deps.notify();
  };

  return {
    getActive: () => activeHf,
    activeScope: () => viewScopeOf(activeHf),
    setActiveScope(scope) {
      if (scope.kind === 'body') {
        exitHeaderFooter();
        return true;
      }
      if (scope.kind === 'headerFooter') {
        return enterHeaderFooter({ rId: scope.rId });
      }
      return false;
    },
    enterHeaderFooter,
    exitHeaderFooter,
    reconcileOccurrence,
    furnitureOptionsFollowUp(op) {
      if (!activeHf) return null;
      if (op.titlePage === undefined && op.evenAndOddHeaders === undefined) return null;
      const pageIndex = readerPage ?? activeHf.pageIndex;
      const { sectionIndex, sectionStart } = deps.sectionAtPage(pageIndex);
      const sourceIndex = sourceSectionOf(pageIndex);
      const section = deps.session.headerFooterResolutionBySection()[sourceIndex];
      if (!section) return null;
      const layout = deps.layout();
      // Only a story the page shows now is followed: one opened where no page shows it stays.
      const page = layout.pages[pageIndex];
      if (!page || !storyOnPage(page, activeHf)) return null;
      const variant = furnitureVariantShownOnPage({
        // `w:titlePg` belongs to one section; `w:evenAndOddHeaders` to the whole document.
        titlePage:
          op.titlePage !== undefined &&
          (op.sectionIndex === undefined || op.sectionIndex === sectionIndex)
            ? op.titlePage
            : section.titlePage,
        evenAndOddHeaders: op.evenAndOddHeaders ?? section.evenAndOddHeaders,
        firstOfSection: pageIndex === sectionStart,
        pageNumber: layout.pages[pageIndex]?.pageFieldSource?.pageNumber ?? pageIndex + 1,
      });
      if (variant === activeHf.variant) return null;
      // A type that resolves, declared or inherited from the previous section, is shown as it
      // is (§17.10.5). Only a type with no story at all gets an empty part.
      const slots = activeHf.kind === 'header' ? section.headers : section.footers;
      if (slots.get(variant)) return null;
      return { op: 'createHeaderFooter', sectionIndex: sourceIndex, kind: activeHf.kind, variant };
    },
    headerFooterState() {
      if (!activeHf) return null;
      const bySection = deps.session.headerFooterResolutionBySection();
      let sectionIndex = activeHf.sectionIndex ?? 0;
      const projection = sectionProjection();
      let inherited: boolean | undefined;
      let titlePage: boolean | undefined;
      let evenAndOddHeaders: boolean | undefined;

      const applySection = (projectedIndex: number): boolean => {
        const sourceIndex = projection.sourceIndexes[projectedIndex] ?? projectedIndex;
        const section = bySection[sourceIndex];
        if (!section) return false;
        const slots = activeHf!.kind === 'header' ? section.headers : section.footers;
        const slot = slots.get(activeHf!.variant);
        if (!slot || slot.rId !== activeHf!.scope.rId) return false;
        sectionIndex = projectedIndex;
        inherited = slot.inherited;
        titlePage = section.titlePage;
        evenAndOddHeaders = section.evenAndOddHeaders;
        return true;
      };

      if (!(activeHf.sectionIndex !== undefined && applySection(activeHf.sectionIndex))) {
        // Shared rIds appear in multiple sections — prefer declared over inherited, then
        // the lowest section index, so chrome "Same as Previous" matches the authored ref.
        let bestInherited: boolean | undefined;
        bySection.forEach((section, sourceIndex) => {
          const slots = activeHf!.kind === 'header' ? section.headers : section.footers;
          const slot = slots.get(activeHf!.variant);
          if (!slot || slot.rId !== activeHf!.scope.rId) return;
          const better =
            bestInherited === undefined ||
            (bestInherited && !slot.inherited) ||
            (bestInherited === slot.inherited &&
              projectedIndexForSource(sourceIndex) < sectionIndex);
          if (!better) return;
          sectionIndex = projectedIndexForSource(sourceIndex);
          inherited = slot.inherited;
          titlePage = section.titlePage;
          evenAndOddHeaders = section.evenAndOddHeaders;
          bestInherited = slot.inherited;
        });
      }
      const sectionProps =
        projection.sections[sectionIndex]?.properties ?? projection.sections.at(-1)?.properties;
      const headerDistanceTwips = sectionProps?.margins.headerTwips;
      const footerDistanceTwips = sectionProps?.margins.footerTwips;
      return {
        editing: activeHf.kind,
        sectionIndex,
        variant: activeHf.variant,
        rId: activeHf.scope.rId,
        partName: activeHf.partName,
        ...(inherited !== undefined ? { inherited } : {}),
        ...(titlePage !== undefined ? { titlePage } : {}),
        ...(evenAndOddHeaders !== undefined ? { evenAndOddHeaders } : {}),
        ...(headerDistanceTwips !== undefined ? { headerDistanceTwips } : {}),
        ...(footerDistanceTwips !== undefined ? { footerDistanceTwips } : {}),
      };
    },
    headerFooterStateStable(packageRevision) {
      if (!activeHf) {
        cachedState = null;
        cachedStateKey = '';
        return null;
      }
      const fresh = this.headerFooterState();
      if (!fresh) return null;
      const key = [
        packageRevision,
        fresh.editing,
        fresh.sectionIndex,
        fresh.variant ?? '',
        fresh.rId ?? '',
        fresh.partName ?? '',
        String(fresh.inherited),
        String(fresh.titlePage),
        String(fresh.evenAndOddHeaders),
        String(fresh.headerDistanceTwips ?? ''),
        String(fresh.footerDistanceTwips ?? ''),
      ].join('|');
      if (cachedState && cachedStateKey === key) return cachedState;
      cachedState = Object.freeze({ ...fresh });
      cachedStateKey = key;
      return cachedState;
    },
  };
}

/**
 * Whether a batch is the PROTECTION write and nothing else.
 *
 * The one write a document open for viewing still takes: a read-only document opens viewing
 * because it is protected, so refusing this would leave the reader at a lock with no key.
 * `length > 0` is load-bearing — `every` on no ops is vacuously true, and the refusal it
 * guards is asked with none (a selection probe, a keystroke gate).
 */
export function isDocumentProtectionBatch(ops: readonly { readonly op: string }[]): boolean {
  return ops.length > 0 && ops.every((op) => op.op === 'setDocumentProtection');
}

const AWAY_FROM_CARET_OPS: ReadonlySet<string> = new Set([
  'createHeaderFooter',
  'deleteHeaderFooter',
  'linkToPrevious',
  'unlinkFromPrevious',
  'setSectionFurnitureOptions',
  'setDocumentProtection',
  'setAutoHyphenation',
  'setWatermark',
  'setSectionProperties',
  'deleteNote',
  'convertNote',
  'convertAllNotes',
  'setNoteProperties',
  'deleteBookmark',
]);

/**
 * Whether every op writes away from the caret: a package-level write (headers, footers,
 * watermark, protection, page setup), a note lifecycle write, or a bookmark removal by name.
 * The caret's position has nothing to say about such a write; its ops are judged alone.
 */
export function isWriteAwayFromCaret(ops: readonly { readonly op: string }[]): boolean {
  return ops.length > 0 && ops.every((op) => AWAY_FROM_CARET_OPS.has(op.op));
}

/** Lifecycle op kinds the surface may commit as package-level undo units. */
export type SurfaceLifecycleOp = Extract<
  TreeDocOp,
  | { op: 'createHeaderFooter' }
  | { op: 'deleteHeaderFooter' }
  | { op: 'linkToPrevious' }
  | { op: 'unlinkFromPrevious' }
  | { op: 'setSectionFurnitureOptions' }
  | { op: 'setDocumentProtection' }
  | { op: 'setAutoHyphenation' }
  | { op: 'setWatermark' }
>;

function resolveFurnitureByRId(
  session: TreeDocxSessionView,
  rId: string
): {
  readonly sectionIndex: number;
  readonly kind: 'header' | 'footer';
  readonly variant: 'default' | 'first' | 'even';
  readonly partName: string;
} | null {
  const bySection = session.headerFooterResolutionBySection();
  for (let sectionIndex = 0; sectionIndex < bySection.length; sectionIndex += 1) {
    const section = bySection[sectionIndex]!;
    for (const kind of ['header', 'footer'] as const) {
      const slots = kind === 'header' ? section.headers : section.footers;
      for (const [variant, slot] of slots) {
        if (slot.rId === rId) {
          return { sectionIndex, kind, variant, partName: slot.partName };
        }
      }
    }
  }
  return null;
}

type SectionResolutions = ReturnType<TreeDocxSessionView['headerFooterResolutionBySection']>;

/** Creates one header or footer part for a section, as one package lifecycle op. */
export type FurnitureCreateOp = {
  readonly op: 'createHeaderFooter';
  readonly sectionIndex: number;
  readonly kind: 'header' | 'footer';
  readonly variant: 'default' | 'first' | 'even';
};

/**
 * The header or footer type a page shows. The first page of a section with `w:titlePg` shows
 * the first-page type (ECMA-376 Part 1 §17.10.6), and that wins over the even/odd choice.
 * Otherwise an even page number shows the even type when `w:evenAndOddHeaders` is on (§17.10.1),
 * and every other page shows the default (odd) type.
 */
export function furnitureVariantShownOnPage(page: {
  readonly titlePage: boolean;
  readonly evenAndOddHeaders: boolean;
  readonly firstOfSection: boolean;
  readonly pageNumber: number;
}): 'default' | 'first' | 'even' {
  if (page.titlePage && page.firstOfSection) return 'first';
  if (page.evenAndOddHeaders && page.pageNumber % 2 === 0) return 'even';
  return 'default';
}

/**
 * Open the header or footer that a press on a page's blank band asks for, and create the part
 * first when the page has none. The variant is the one the page DISPLAYS: `even` on an even page
 * only when the document separates them, `first` on a section's first page only when it
 * declares a title page.
 */
export function openBlankHeaderFooter(
  deps: {
    readonly session: TreeDocxSessionView;
    readonly layout: SemanticLayout;
    sectionAtPage(pageIndex: number): { sectionIndex: number; sectionStart: number };
    create(op: {
      readonly op: 'createHeaderFooter';
      readonly sectionIndex: number;
      readonly kind: 'header' | 'footer';
      readonly variant: 'default' | 'first' | 'even';
      readonly titlePage?: boolean;
      readonly evenAndOddHeaders?: boolean;
    }): { readonly ok: boolean } | undefined;
    /** The band only exists in the post-create layout, and the create may defer its pass. */
    flushLayout(): void;
    enter: HeaderFooterScopeController['enterHeaderFooter'];
  },
  kind: 'header' | 'footer',
  pageIndex: number
): void {
  // A single-section document has no spans, and every page belongs to section 0.
  const { sectionIndex, sectionStart } = deps.sectionAtPage(pageIndex);
  const sectionOf = (resolution: SectionResolutions) =>
    resolution[Math.min(sectionIndex, Math.max(0, resolution.length - 1))];
  const slotsOf = (resolution: SectionResolutions) => {
    const section = sectionOf(resolution);
    return kind === 'header' ? section?.headers : section?.footers;
  };
  const resolution = deps.session.headerFooterResolutionBySection();
  const section = sectionOf(resolution);
  const pageNumber = deps.layout.pages[pageIndex]?.pageFieldSource?.pageNumber ?? pageIndex + 1;
  const variant = furnitureVariantShownOnPage({
    titlePage: section?.titlePage === true,
    evenAndOddHeaders: section?.evenAndOddHeaders === true,
    firstOfSection: pageIndex === sectionStart,
    pageNumber,
  });
  let rId = slotsOf(resolution)?.get(variant)?.rId;
  if (!rId) {
    const created = deps.create({
      op: 'createHeaderFooter',
      sectionIndex,
      kind,
      variant,
      ...(variant === 'first' ? { titlePage: true } : {}),
      ...(variant === 'even' ? { evenAndOddHeaders: true } : {}),
    });
    if (!created?.ok) return;
    rId = slotsOf(deps.session.headerFooterResolutionBySection())?.get(variant)?.rId;
    deps.flushLayout();
  }
  if (rId) deps.enter({ rId, pageIndex, sectionIndex, kind, variant });
}
