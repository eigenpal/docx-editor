// Select All addresses the whole w:body (CT_Body, ECMA-376 Part 1 §17.2.2).
// The native range can only cover pages that have been published and built.
import { documentOrder, indexPositions } from '../layout/document-order.ts';
import type { createFormatBatch } from './surface-format-batch.ts';
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import {
  caretAt,
  paragraphTextFromLayout,
  type SemanticSelection,
} from '../layout/semantic-interaction.ts';
import { cellSelectionRects, type CellSelection } from '../layout/semantic-cell-selection.ts';
import type { SemanticLayout, TextMeasurer } from '../layout/semantic-records.ts';
import { selectionRectsOnPages } from '../layout/selection-rects.ts';
import { copyTextReader } from './surface-copy-text.ts';
import { planInteriorDeletion } from './surface-body-interior.ts';
import { wholeBodyRemoval, wholeBodyReplacement } from '../store/store/whole-body-removal.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { hostWindowOf } from './host-realm.ts';
import {
  canDeferFragmentPreparation,
  clipboardPolicySteps,
} from '../store/store/clipboard-object-policy.ts';
import { stylesPartOf } from '../store/package/ooxml-indexes.ts';
import { openingCopyText } from '../layout/opening-copy-text.ts';
import type { LayoutSession } from '../layout/layout-session.ts';
import { fullyCoveredBlocksIn } from './range-deletion-coverage.ts';
import { nameBodyCopy, matchesBodyCopy } from './clipboard-editor-copy.ts';
import { readDocumentProtection } from '../store/package/document-protection.ts';
import type { CopyFlavours, CopyFlavourInput } from './clipboard-copy-payload.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import { matchesLocalCut } from './clipboard-cut-link.ts';
import {
  buildCopyFlavours,
  linkedParagraphIds,
  DEFERRED_COPY_PARAGRAPHS,
} from './clipboard-copy-payload.ts';
import { captureAfterFormat } from './format-capture.ts';
import { selectionsEqual } from './dom-selection.ts';
import type { HistoryMark } from './surface-history-reveal.ts';
import { storyParagraphOrder } from './surface-scope.ts';
import {
  fragmentCoverageOf,
  type RangeDeletionPlan,
  surfaceSelectionMarkRects,
} from './surface-selection-ops.ts';

interface BodySelectionHost {
  session: TreeDocxSessionView;
  shared: boolean;
  owner: Node;
  directBody(): boolean;
  layout(): SemanticLayout;
  selection(): SemanticSelection;
  order(): readonly string[];
  select(range: SemanticSelection): void;
  flush(): void;
  limit(): number | null;
  complete(): void;
  snapshot(): (() => void) | null;
  resume(limit: number): void;
}

interface BodyCheckpoint {
  revision: number;
  body: object;
  after?: object;
  cut?: {
    part: OoxmlPart;
    end: SemanticSelection['head'];
    at?: SemanticSelection['head'];
    copy?: object;
  };
  confirm?: { first: TreeDocOp; source: NonNullable<BodyCheckpoint['cut']> };
  limit: number | null;
  restore?(): void;
}

export function createBodySelection(host: BodySelectionHost) {
  const { session } = host;
  let opening: SemanticSelection | undefined;
  let saved: BodyCheckpoint | undefined;

  function pending(range = host.selection()): boolean {
    return host.limit() !== null && !!opening && selectionsEqual(opening, range);
  }

  function order(mark: HistoryMark | null = host.selection()) {
    return mark && 'anchor' in mark && pending(mark)
      ? storyParagraphOrder(session, { kind: 'body' })
      : host.order();
  }

  // Keep the true endpoint for editing and history. Mirror only through
  // the last available w:p (CT_P, §17.3.1.22), advancing it after each pass.
  function paintedSelection(): SemanticSelection {
    const selection = host.selection();
    if (!pending(selection)) return selection;
    const id = host.order().at(-1);
    if (!id || id === selection.head.paragraphId) return selection;
    return {
      anchor: selection.anchor,
      head: { paragraphId: id, offset: paragraphTextFromLayout(host.layout(), id).length },
    };
  }

  function entireRange(layout: SemanticLayout, ids: readonly string[]): SemanticSelection | null {
    const first = ids[0],
      last = ids.at(-1);
    return first && last
      ? {
          anchor: { paragraphId: first, offset: 0 },
          head: { paragraphId: last, offset: paragraphTextFromLayout(layout, last).length },
        }
      : null;
  }

  function selectAll(batch: ReturnType<typeof createFormatBatch>) {
    // An intervening replacement may still have provisional paragraph ids.
    // Select the displayed text now. Find its live endpoints again after
    // publication, even when the previous model selection was also Select All.
    if (
      batch.moveInput(
        (layout) => entireRange(layout, documentOrder(layout)),
        () => selectAll(batch)
      )
    )
      return;
    if (!batch.canMove()) host.flush();
    if (host.limit() !== null && !host.shared && host.directBody()) {
      const whole = wholeBodyRemoval(session.part());
      if (whole) {
        opening = { anchor: { paragraphId: whole.first.id, offset: 0 }, head: whole.end };
        host.select(opening);
        return;
      }
    }
    host.complete();
    const range = entireRange(host.layout(), host.order());
    if (range) host.select(range);
  }

  function wholeCopy(layout: LayoutSession): CopyFlavourInput | null {
    if (!host.directBody()) return null;
    const part = session.part();
    const whole = wholeBodyRemoval(part, host.selection());
    if (!whole || !canDeferFragmentPreparation(part.root)) return null;
    const pkg = session.currentPackage();
    const copy = openingCopyText(part, stylesPartOf(pkg), layout);
    if (!copy || copy.paragraphIds.at(-1) !== whole.end.paragraphId) return null;
    const { text, paragraphIds } = copy;
    const covered = new Set(paragraphIds);
    return {
      pkg,
      text,
      cellRectangle: false,
      coverage: {
        partName: part.name,
        startOffset: 0,
        endOffset: whole.end.offset,
        lastMarkCovered: true,
        paragraphIds,
        coveredParagraphIds: paragraphIds,
        fullyCoveredBlockIds: fullyCoveredBlocksIn(part, covered, covered),
      },
    };
  }

  // Pasting a complete local copy over its unchanged source already has
  // the exact w:body (CT_Body, §17.2.2), including all tables. Avoid the
  // lossy plain fallback when the external fragment would exceed the limit.
  let copied:
    | {
        revision: number;
        identity: object;
        partial?: { range: SemanticSelection; end: SemanticSelection['head']; linked: boolean };
      }
    | undefined;
  function rememberCopy(copy: CopyFlavours): CopyFlavours {
    if (
      copy.pendingHtml &&
      !host.shared &&
      host.directBody() &&
      !readDocumentProtection(session.settingsRoot()).enforced
    ) {
      const range = host.selection();
      const whole = wholeBodyRemoval(session.part(), range);
      const near = whole ? null : interiorRange();
      if (whole || (near && wholeBodyRemoval(session.part()))) {
        copied = {
          revision: session.packageRevision(),
          identity: nameBodyCopy(copy),
          partial: near
            ? { range, end: near.to, linked: !!copy.sourceParagraphIds?.length }
            : undefined,
        };
      }
    }
    return copy;
  }
  function sameCopy(text: string, html: string | null) {
    if (
      !copied ||
      copied.revision !== session.packageRevision() ||
      !host.directBody() ||
      !matchesBodyCopy(host.owner, copied.identity, text, html)
    )
      return false;
    if (copied.partial && !selectionsEqual(copied.partial.range, host.selection())) return false;
    const end = copied.partial?.end ?? wholeBodyRemoval(session.part(), host.selection())?.end;
    if (!end) return false;
    host.select({ anchor: end, head: end });
    return true;
  }

  // Property edits keep the text and all coverage offsets. The browser
  // needs the plain flavour now. Its HTML must carry the new properties.
  function formattedCopy(layout: LayoutSession, deferHtml: () => Promise<void>) {
    let source = wholeCopy(layout);
    const near = source ? null : interiorRange();
    const range = host.selection();
    if (near && host.directBody() && canDeferFragmentPreparation(session.part().root)) {
      const { from, to, ids } = near;
      const body = host.layout();
      const part = session.part();
      // The short edit lane excludes revisions and locked content. Use
      // the same w:t (CT_Text, §17.3.3.31) offsets as a settled Copy.
      source = {
        pkg: session.currentPackage(),
        text: copyTextReader(body, true).range(part, from, to, ids, true),
        cellRectangle: false,
        coverage: fragmentCoverageOf(body, part, from, to, ids),
      };
    }
    if (!source?.coverage) return null;
    const sourceParagraphIds = linkedParagraphIds(source.coverage);
    // Record the source at the captured revision, before a later command
    // can publish. The rich clipboard promise may resolve much later.
    const captured = captureAfterFormat(session, () => {
      copied = {
        revision: session.packageRevision(),
        identity,
        partial: near ? { range, end: near.to, linked: !!sourceParagraphIds?.length } : undefined,
      };
      return session.currentPackage();
    });
    if (!captured) return null;
    const pendingHtml = captured
      .then((pkg) => {
        const rich = buildCopyFlavours({ ...source, pkg, deferHtml });
        return rich.pendingHtml ?? rich.html;
      })
      .catch(() => null);
    const copy = {
      text: source.text,
      html: null,
      pendingHtml,
      sourceParagraphIds,
    };
    const identity = nameBodyCopy(copy);
    return copy;
  }

  // One long selection can rewrite most of the body. Preserve the same
  // pagination checkpoints for a format command as for a replacement.
  function beforeFormat(ops: readonly TreeDocOp[]) {
    if (ops.length < 2048 || host.shared || !host.directBody()) return;
    if (
      !ops.every(
        (op) =>
          op.op === 'setRunProperties' ||
          op.op === 'setParagraphProperties' ||
          op.op === 'setParagraphMarkProperties' ||
          op.op === 'setListNumbering'
      )
    )
      return;
    const restore = host.snapshot();
    if (restore)
      saved = {
        revision: session.packageRevision(),
        body: session.part().root,
        limit: host.limit(),
        restore,
      };
  }

  function interiorRange() {
    const { anchor, head } = host.selection();
    if (anchor.paragraphId === head.paragraphId || host.limit() !== null) return null;
    const ids = host.order();
    if (ids.length < 4096) return null;
    const index = indexPositions(ids);
    const a = index.get(anchor.paragraphId),
      b = index.get(head.paragraphId);
    if (
      a === undefined ||
      b === undefined ||
      Math.abs(a - b) < 4096 ||
      ids.length - Math.abs(a - b) > 1024
    )
      return null;
    const [from, to] = a < b ? [anchor, head] : [head, anchor];
    return { from, to, index, ids };
  }

  function partialRemoval(replace: boolean, cut: boolean): RangeDeletionPlan | null {
    const range = interiorRange();
    if (!range || readDocumentProtection(session.settingsRoot()).enforced) return null;
    const { from, to, index } = range;
    const part = session.part();
    const layout = host.layout();
    const edges = planInteriorDeletion(part, layout, from, to, index, replace);
    if (!edges) return null;
    const restore = host.snapshot();
    const revision = session.packageRevision();
    const local =
      !replace &&
      copied?.revision === revision &&
      copied.partial &&
      selectionsEqual(copied.partial.range, host.selection())
        ? copied
        : undefined;
    if (restore || local) {
      saved = { revision, body: part.root, limit: null, restore: restore ?? undefined };
      if (local)
        saved.confirm = {
          first: edges.prefix[0]!,
          source: {
            part,
            end: to,
            at: edges.collapseTo,
            copy: cut && local.partial?.linked ? undefined : local.identity,
          },
        };
    }
    return { ops: [...edges.prefix, ...edges.ops], collapseTo: edges.collapseTo };
  }

  // A plan can be refused, or only inspected. Never associate that
  // clipboard with a subsequent, unrelated edit.
  function confirmRemoval(ops: readonly TreeDocOp[]) {
    if (
      !saved?.confirm ||
      saved.confirm.first !== ops[0] ||
      session.packageRevision() !== saved.revision + 1
    )
      return;
    saved.after = session.part().root;
    saved.cut = saved.confirm.source;
    saved.confirm = undefined;
  }

  function remove(replace = false, cut = false): RangeDeletionPlan | null {
    if (!host.directBody() || (replace && host.shared)) return null;
    const plan = replace ? wholeBodyReplacement : wholeBodyRemoval;
    const whole = plan(session.part(), host.selection());
    if (host.shared) return whole;
    if (!whole) return partialRemoval(replace, cut);
    const restore = host.snapshot();
    const revision = session.packageRevision();
    const copy =
      !cut && copied?.revision === revision && !copied.partial ? copied.identity : undefined;
    const source = !replace && (cut || copy) && whole.deleted.length >= DEFERRED_COPY_PARAGRAPHS;
    if (restore || source)
      saved = {
        revision,
        body: session.part().root,
        after: replace ? undefined : whole.remaining.root,
        ...(source ? { cut: { part: session.part(), end: whole.end, copy } } : {}),
        limit: restore ? host.limit() : null,
        ...(restore ? { restore } : {}),
      };
    return whole;
  }

  // A cut of the complete w:body (CT_Body, §17.2.2) already has an
  // immutable, validated source. Only reinsert it at the exact untouched
  // destination. A large w:tbl (CT_Tbl, §17.4.37) may exceed the untrusted
  // fragment budget. Neither the HTML nor its decoded tree is imported here.
  function cutSource(text: string, html: string | null) {
    if (
      !saved?.cut ||
      !host.directBody() ||
      host.shared ||
      session.packageRevision() !== saved.revision + 1 ||
      session.part().root !== saved.after ||
      (saved.cut.at &&
        !selectionsEqual(host.selection(), { anchor: saved.cut.at, head: saved.cut.at })) ||
      !(saved.cut.copy
        ? matchesBodyCopy(host.owner, saved.cut.copy, text, html)
        : matchesLocalCut(session, host.owner, text, html))
    )
      return null;
    return saved.cut;
  }

  // Keep one set of pagination checkpoints for this exact undo/redo pair.
  // Normal layout still checks keys, fonts and page geometry before reuse.
  function beforeLayout(revision: number) {
    if (!saved) return;
    const root = session.part().root;
    if (revision === saved.revision && root === saved.body) return;
    // A replacement also inserts into the retained paragraph. Remember
    // the committed root, including its validated insert and format ops.
    if (revision === saved.revision + 1) {
      saved.after ??= root;
      if (root === saved.after) return;
    }
    if (revision === saved.revision + 2 && root === saved.body) {
      saved.restore?.();
      saved.revision = revision;
      if (saved.limit !== null) host.resume(saved.limit);
    } else saved = undefined;
  }

  // Use the materialized set to avoid a scrollTop read on every arrow key.
  function pagesBuilt(pages: ReadonlySet<number> | undefined) {
    if (!pages) return true;
    const shown = paintedSelection();
    for (const position of [shown.anchor, shown.head]) {
      const caret = caretAt(host.layout(), position);
      if (caret && !pages.has(caret.pageIndex)) return false;
    }
    return true;
  }

  // Large selections are often followed by Copy or Cut. Use idle
  // time after selection paint to check the immutable source for
  // objects that cannot be copied. Do not retain obsolete revisions.
  const warmed = new WeakSet<OoxmlPart>();
  function warmClipboard(layout: SemanticLayout) {
    const { anchor, head } = host.selection();
    if (
      anchor.paragraphId === head.paragraphId ||
      layout.pages.length < 8 ||
      host.limit() !== null ||
      warmed.has(session.part())
    )
      return;
    const ids = host.order();
    if (ids.length < 4096) return;
    const index = indexPositions(ids);
    if (Math.abs((index.get(anchor.paragraphId) ?? 0) - (index.get(head.paragraphId) ?? 0)) < 4096)
      return;
    const win = hostWindowOf(host.owner);
    if (!win.requestIdleCallback) return;
    const part = session.part();
    warmed.add(part);
    const scan = clipboardPolicySteps(part.root);
    const run = (time: IdleDeadline) => {
      if (!host.owner.isConnected || part !== session.part()) return;
      do {
        if (scan.next().done) return;
      } while (time.timeRemaining() > 3);
      win.requestIdleCallback(run);
    };
    win.requestIdleCallback(run);
  }

  // Only materialized pages need rectangles. A scroll repaints those that enter the viewport.
  function overlay(
    layout: SemanticLayout,
    cells: CellSelection | null,
    retained: SemanticSelection | null,
    measurer: TextMeasurer,
    pages: ReadonlySet<number> | undefined
  ) {
    if (cells)
      return cellSelectionRects(layout, cells.cellIds).filter(
        (rect) => !pages || pages.has(rect.pageIndex)
      );
    if (retained)
      return selectionRectsOnPages(host.layout(), retained, host.order(), measurer, pages);
    warmClipboard(layout);
    return surfaceSelectionMarkRects(
      host.layout(),
      paintedSelection(),
      host.order,
      measurer,
      pages
    );
  }

  function settleSelectionLayout() {
    if (pending()) host.complete();
  }
  return {
    pending,
    order,
    paintedSelection,
    selectAll,
    remove,
    cutSource,
    confirmRemoval,
    // Full-body Cut uses model endpoints. Copy the very same paragraphs
    // while changed page breaks are still propagating through the body.
    openingCopy: (layout: LayoutSession, updating: boolean) =>
      pending() || updating ? wholeCopy(layout) : null,
    formattedCopy,
    rememberCopy,
    sameCopy,
    beforeLayout,
    beforeFormat,
    pagesBuilt,
    overlay,
    settleSelectionLayout,
  };
}
