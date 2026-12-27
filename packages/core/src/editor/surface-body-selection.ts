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
import { bodyCopyTextSteps } from '../layout/field-copy-text.ts';
import { withPart } from '../store/package/ooxml-package.ts';
import { copyTextReader } from './surface-copy-text.ts';
import { firstTablePages, planInteriorDeletion, prepareInterior } from './surface-body-interior.ts';
import {
  wholeBodyBlockRemoval,
  wholeBodyRemoval,
  wholeBodyReplacement,
} from '../store/store/whole-body-removal.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { hostWindowOf } from './host-realm.ts';
import {
  canDeferFragmentPreparation,
  clipboardPolicySteps,
} from '../store/store/clipboard-deferral-policy.ts';
import {
  currentFieldResultsMode,
  withFieldResultsMode,
} from '../store/package/field-result-mode.ts';
import { cachedUniqueNode } from '../store/package/ooxml-edit.ts';
import { hidingStylesOf, NO_HIDING_STYLES } from '../store/package/hiding-styles.ts';
import { stylesPartOf } from '../store/package/ooxml-indexes.ts';
import { openingCopyText } from '../layout/opening-copy-text.ts';
import type { LayoutSession } from '../layout/layout-session.ts';
import { fullyCoveredBlocksIn } from './range-deletion-coverage.ts';
import { nameBodyCopy, matchesBodyCopy } from './clipboard-editor-copy.ts';
import { noteLocalStyleSource } from '../store/store/tree-package-fragment.ts';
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
  insideDeletion,
  pendingCaretText,
  pendingLeftToRight,
  pendingRangeTexts,
  revisionTextKept,
  type PendingCaretText,
} from './surface-pending-range.ts';
import type { RevisionView } from './hidden-mark-joins.ts';
import {
  orderedRangeOf,
  rangePlainText,
  fragmentCoverageOf,
  type RangeDeletionPlan,
  surfaceSelectionMarkRects,
} from './surface-selection-ops.ts';

interface BodySelectionHost {
  session: TreeDocxSessionView;
  shared: boolean;
  owner: Node;
  directBody(): boolean;
  /** The body story is active in any editing mode, outside a text box. */
  bodyStory(): boolean;
  layout(): SemanticLayout;
  selection(): SemanticSelection;
  order(): readonly string[];
  select(range: SemanticSelection): void;
  flush(): void;
  limit(): number | null;
  complete(): void;
  snapshot(): (() => void) | null;
  resume(limit: number | null): void;
  visible(pin: boolean): ReadonlySet<number> | undefined;
  preview?(part: OoxmlPart): SemanticLayout;
  /** The revision view of the layout: All Markup keeps every tracked character in place. */
  revisionView?(): RevisionView;
}

interface BodyCheckpoint {
  revision: number;
  body: object;
  after?: object;
  landing?: string;
  previewed?: boolean;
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
    if (!mark || !('anchor' in mark)) return host.order();
    return pending(mark) || (storeEdits > 0 && storeRangeTexts(mark) !== null)
      ? storyParagraphOrder(session, { kind: 'body' })
      : host.order();
  }

  // A Delete, typing or picture replacement over a range that ends past the opening prefix.
  // Inside this scope the plan may read the canonical store order and the model text of plain
  // w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) past the prefix (`surface-pending-range.ts`), instead
  // of laying out the rest of the body. Every other reader settles the layout as before.
  let storeEdits = 0;
  let storeRange:
    | { root: object; selection: SemanticSelection; texts: ReadonlyMap<string, string> | null }
    | undefined;
  function storeOrderedEdit<T>(run: () => T): T {
    storeEdits += 1;
    try {
      return run();
    } finally {
      storeEdits -= 1;
      if (storeEdits === 0) storeRange = undefined;
    }
  }
  function storeRangeTexts(
    selection: SemanticSelection = host.selection()
  ): ReadonlyMap<string, string> | null {
    if (storeEdits === 0 || host.limit() === null || !host.directBody()) return null;
    // A caret has no range to order. The caret check below reads its text once.
    const { anchor, head } = selection;
    if (anchor.paragraphId === head.paragraphId && anchor.offset === head.offset) return null;
    if (!selectionsEqual(selection, host.selection()) || pending(selection)) return null;
    const root = session.part().root;
    if (storeRange?.root === root && selectionsEqual(storeRange.selection, selection)) {
      return storeRange.texts;
    }
    const texts = pastPrefix()
      ? pendingRangeTexts({
          part: session.part(),
          styles: stylesPartOf(session.currentPackage()),
          storeOrder: storyParagraphOrder(session, { kind: 'body' }),
          layoutOrder: host.order(),
          anchorId: selection.anchor.paragraphId,
          headId: selection.head.paragraphId,
        })
      : null;
    storeRange = { root, selection, texts };
    return texts;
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
      const whole = wholeBodyBlockRemoval(session.part());
      // A w:rStyle (CT_String, ECMA-376 Part 1 §17.3.2.29) can supply
      // w:vanish (CT_OnOff, §17.3.2.41). Ask layout for the visible
      // endpoint if a style could hide part of the last paragraph.
      // The first visible paragraph can follow a hidden paragraph mark.
      if (
        whole &&
        host.order()[0] === whole.first.id &&
        (whole.end.offset === 0 ||
          hidingStylesOf(stylesPartOf(session.currentPackage())?.root ?? null) === NO_HIDING_STYLES)
      ) {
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
  // The fragment carries literal fonts and colors for other documents.
  // Identify a local paste only while all the definitions it came from
  // remain the same. Never retain the old body or trust a clipboard id.
  let styleSource: { identity: object; parts: WeakSet<object>; size: number } | undefined;
  function localStyles(text: string, html: string, bytes: Uint8Array) {
    if (!styleSource || host.shared || !host.directBody()) return;
    if (!matchesBodyCopy(host.owner, styleSource.identity, text, html)) return;
    const pkg = session.currentPackage();
    if (pkg.parts.size !== styleSource.size || !styleSource.parts.has(pkg.relationships)) return;
    for (const [name, part] of pkg.parts) {
      if (name !== pkg.mainDocumentPart && !styleSource.parts.has(part)) return;
    }
    const styles = session.stylesRoot();
    if (styles) noteLocalStyleSource(bytes, styles);
  }
  function rememberCopy(copy: CopyFlavours): CopyFlavours {
    styleSource = undefined;
    if (copy.html && !host.shared && host.directBody() && session.stylesRoot()) {
      const pkg = session.currentPackage();
      const parts = new WeakSet<object>(pkg.parts.values());
      parts.add(pkg.relationships);
      styleSource = { identity: nameBodyCopy(copy), parts, size: pkg.parts.size };
    }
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

  // The whole replacement or a paragraph inside the measured prefix
  // supplies the w:t characters (CT_Text, §17.3.3.31) and their formatting.
  function previewSelection(batch: ReturnType<typeof createFormatBatch>) {
    const input = batch.editingInput('read') ?? batch.localCopy();
    if (!input) return;
    const order = documentOrder(input.layout);
    return { input, order, ...orderedRangeOf(input.layout, input.caret, order) };
  }

  function formattedText(batch: ReturnType<typeof createFormatBatch>) {
    const preview = previewSelection(batch);
    if (preview) {
      const { input, order, from, to } = preview;
      return rangePlainText(input.layout, from, to, order);
    }
    // Formatting alone preserves all text offsets. For a longer selection,
    // read the displayed fields only if both endpoints are on measured pages.
    if (!batch.canMove() || !host.directBody() || pending()) return;
    const body = batch.preview()?.layout;
    if (!body) return;
    const order = documentOrder(body);
    const { from, to } = orderedRangeOf(body, host.selection(), order);
    const index = indexPositions(order);
    if (index.has(from.paragraphId) && index.has(to.paragraphId))
      return rangePlainText(body, from, to, order);
  }

  // Property edits keep the text and all coverage offsets. The browser
  // needs the plain flavour now. Its HTML must carry the new properties.
  function formattedCopy(
    batch: ReturnType<typeof createFormatBatch>,
    layout: LayoutSession,
    deferHtml?: () => Promise<void>
  ) {
    const preview = previewSelection(batch);
    if (preview) {
      const { input, order, from, to } = preview;
      const { part, layout: body } = input;
      if (!canDeferFragmentPreparation(part.root)) return null;
      if (from.paragraphId === to.paragraphId && from.offset === to.offset)
        return { text: '', html: null };
      return buildCopyFlavours({
        pkg: withPart(input.resources ?? session.currentPackage(), part),
        text: copyTextReader(body, true).range(part, from, to, order, false),
        cellRectangle: false,
        coverage: fragmentCoverageOf(body, part, from, to, order),
        deferHtml,
      });
    }
    if (!deferHtml || !batch.canCopy()) return null;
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
    if (a === undefined || b === undefined || Math.abs(a - b) < 4096) return null;
    const [from, to] = a < b ? [anchor, head] : [head, anchor];
    return { from, to, index, ids };
  }

  let prepared: ReturnType<typeof prepareInterior> | undefined;
  function partialRemoval(replace: boolean, cut: boolean): RangeDeletionPlan | null {
    const range = interiorRange();
    if (!range || readDocumentProtection(session.settingsRoot()).enforced) return null;
    const { from, to, index } = range;
    const part = session.part();
    const layout = host.layout();
    const plan = prepared;
    prepared = undefined;
    const edges = planInteriorDeletion(part, layout, from, to, index, replace, plan);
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
      saved = {
        revision,
        body: part.root,
        landing: edges.collapseTo.paragraphId,
        limit: null,
        restore: restore ?? undefined,
      };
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
    const plan = replace ? wholeBodyReplacement : wholeBodyBlockRemoval;
    const whole = plan(session.part(), host.selection());
    if (host.shared) return whole;
    if (!whole) return partialRemoval(replace, cut);
    const restore = host.snapshot();
    const limit = host.limit();
    const revision = session.packageRevision();
    const copy =
      !cut && copied?.revision === revision && !copied.partial ? copied.identity : undefined;
    const source = !replace && (cut || copy) && whole.deleted.length >= DEFERRED_COPY_PARAGRAPHS;
    if (restore || source || limit !== null)
      saved = {
        revision,
        body: session.part().root,
        after: replace ? undefined : whole.remaining.root,
        ...(source ? { cut: { part: session.part(), end: whole.end, copy } } : {}),
        limit,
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
    prepared = undefined;
    if (!saved) return;
    const root = session.part().root;
    if (revision === saved.revision && root === saved.body) return;
    // A replacement also inserts into the retained paragraph. Remember
    // the committed root, including its validated insert and format ops.
    if (revision === saved.revision + 1) {
      saved.after ??= root;
      if (root === saved.after) {
        // A paused font update prevents a snapshot at the key press. The
        // scheduler has now dropped that pass, but has not laid out the
        // replacement w:body (CT_Body, §17.2.2). Keep the original prefix
        // so Undo can resume there without paginating the entire document.
        if (saved.limit !== null) saved.restore ??= host.snapshot() ?? undefined;
        return;
      }
    }
    if (revision === saved.revision + 2 && root === saved.body) {
      saved.restore?.();
      saved.revision = revision;
      if (saved.previewed || saved.limit !== null) host.resume(saved.limit);
      saved.previewed = false;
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

  // Large selections and toolbar availability share one proof of the
  // original body's structure. Check it once in idle time after opening.
  // Never start a cold index or repeat the scan on every typed character.
  let checkedOpening = false;
  function checkOpening(layout: SemanticLayout) {
    if (checkedOpening || layout.pages.length < 64 || host.shared || host.limit() !== null) return;
    checkedOpening = true;
    const part = session.part();
    const mode = currentFieldResultsMode();
    hostWindowOf(host.owner).requestIdleCallback?.(() => {
      if (
        host.owner.isConnected &&
        part === session.part() &&
        host.directBody() &&
        cachedUniqueNode(part.root, part.root.id) &&
        withFieldResultsMode(mode, () => wholeBodyBlockRemoval(part))
      )
        warmClipboard(part, host.layout());
    });
  }

  // Check eligibility once per immutable root. The visible text belongs
  // to the layout, so a change of fields or revision view gets a new pass.
  const warmed = new WeakSet<SemanticLayout>();
  function warmClipboard(part: OoxmlPart, layout: SemanticLayout) {
    const win = hostWindowOf(host.owner);
    if (!win.requestIdleCallback || warmed.has(layout)) return;
    warmed.add(layout);
    const scan = clipboardPolicySteps(part.root);
    const text = bodyCopyTextSteps(layout);
    const run = (time: IdleDeadline) => {
      if (!host.owner.isConnected || part !== session.part() || layout !== host.layout()) return;
      do {
        if (scan.next().done && text.next().done) return;
      } while (time.timeRemaining() > 5);
      win.requestIdleCallback(run);
    };
    win.requestIdleCallback(run);
  }

  // Prepare the interior of a partial selection only after it stops moving.
  let warming: SemanticSelection | undefined;
  function warmSelection(layout: SemanticLayout) {
    const selection = host.selection();
    if (warming && selectionsEqual(warming, selection) && layout === prepared?.layout) return;
    prepared = undefined;
    if (layout.pages.length < 8 || selection.anchor.paragraphId === selection.head.paragraphId)
      return;
    const win = hostWindowOf(host.owner);
    if (!win.requestIdleCallback) return;
    const range = interiorRange();
    if (!range) return;
    const { from, to, index, ids } = range;
    const part = session.part();
    warmClipboard(part, layout);
    const partial = from.offset || from.paragraphId !== ids[0] || to.paragraphId !== ids.at(-1);
    if (!partial || host.shared || !host.directBody()) return;
    const plan = prepareInterior(part, layout, from, to, index);
    warming = selection;
    prepared = plan;
    const run = (time: IdleDeadline) => {
      if (
        !host.owner.isConnected ||
        part !== session.part() ||
        plan !== prepared ||
        !selectionsEqual(host.selection(), selection) ||
        host.layout() !== layout
      )
        return;
      do {
        if (plan.advance()) return;
      } while (time.timeRemaining() > 5);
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
    checkOpening(layout);
    warmSelection(layout);
    return surfaceSelectionMarkRects(
      host.layout(),
      paintedSelection(),
      host.order,
      measurer,
      pages
    );
  }

  // A range plan reads layout text and order. A selection that automation set while the
  // opening runs can end in a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) past the laid-out
  // prefix. Lay out the rest first, or the range reverses and the edit keeps the text.
  // A collapsed caret in a w:p that `caretText` proves plain needs no layout: the plan is empty.
  function settleSelectionLayout(force = false) {
    if (pending()) host.complete();
    else if (pastPrefix() && !caretFromStore() && (force || storeRangeTexts() === null)) {
      host.complete();
    }
  }
  function caretFromStore(): boolean {
    const { anchor, head } = host.selection();
    if (anchor.paragraphId !== head.paragraphId || anchor.offset !== head.offset) return false;
    return typeof caretText(head.paragraphId) === 'string';
  }

  // Automation can put a caret in a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) past the opening
  // prefix. The layout holds no text for it, and an empty text made Backspace take the text
  // before the caret and Delete do nothing. Its model text is the answer when
  // `pendingCaretText` proves it plain; null means that it needs the layout. The last w:p of
  // the prefix reads its model text when plain, as the prefix can end inside it, and its
  // layout text otherwise. Undefined: the layout holds the w:p, or another story owns it.
  // A Suggesting edit wraps the text in w:ins or w:del (§17.13.5.18, §17.13.5.14). The view
  // decides whether the layout shows that text, so it is part of the cache key.
  // A caret strictly inside w:del text needs the layout: the insert moves past the deletion
  // (`positionPastDeletion`), and only the layout reports where it ends.
  let caretTexts:
    | {
        root: object;
        revision: number;
        allMarkup: boolean;
        texts: Map<string, PendingCaretText | null | undefined>;
      }
    | undefined;
  function caretText(paragraphId: string): string | null | undefined {
    if (host.limit() === null || !host.bodyStory()) return undefined;
    const order = host.order();
    const at = indexPositions(order).get(paragraphId);
    if (at !== undefined && at < order.length - 1) return undefined;
    const part = session.part();
    const view = host.revisionView?.();
    const allMarkup = !!view && revisionTextKept(view.displayMode, view.authorFilter);
    // A style edit can change the displayed text without replacing the body root.
    const revision = session.packageRevision();
    if (
      caretTexts?.root !== part.root ||
      caretTexts.revision !== revision ||
      caretTexts.allMarkup !== allMarkup
    ) {
      caretTexts = { root: part.root, revision, allMarkup, texts: new Map() };
    }
    if (!caretTexts.texts.has(paragraphId)) {
      // Limit retained model text when automation moves the caret through a long document.
      if (caretTexts.texts.size >= 64) caretTexts.texts.clear();
      const styles = stylesPartOf(session.currentPackage());
      caretTexts.texts.set(paragraphId, pendingCaretText(part, styles, paragraphId, allMarkup));
    }
    let caret = caretTexts.texts.get(paragraphId);
    const { head } = host.selection();
    if (caret && head.paragraphId === paragraphId && insideDeletion(caret, head.offset)) {
      caret = null;
    }
    const text = caret ? caret.text : caret;
    return at === undefined ? text : (text ?? undefined);
  }
  // Deleting a word stops at each boundary of a laid-out w:del span (`deletedTextBoundaries`).
  // Shaping can split one deletion into several spans, so the model cannot name those stops:
  // a word deletion in an unplaced w:p that holds deleted text lays out the rest first.
  function settleDeletedWords(paragraphId: string): void {
    if (typeof caretText(paragraphId) !== 'string') return;
    if (caretTexts?.texts.get(paragraphId)?.deleted.length) host.complete();
  }
  // Backspace at the start or Delete at the end of a w:p joins it to its neighbour. The join
  // reads the layout order and both w:p, so a w:p at or past the prefix end lays out the rest.
  function settleCaretEdge(paragraphId: string): void {
    if (host.limit() === null) return;
    const order = host.order();
    const at = indexPositions(order).get(paragraphId);
    if (at === undefined || at === order.length - 1) host.complete();
  }
  // Readers such as remote carets never lay out the body. Backspace and Delete `settle` a w:p
  // past the prefix that needs the layout, so they take the right character.
  function unplacedText(paragraphId: string, settle = false): string | null {
    const text = caretText(paragraphId);
    if (text === null && settle) host.complete();
    return text ?? null;
  }
  // Keyboard motion reads caret stops, lines and bidi order from the layout. A selection end in a
  // w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) past the opening prefix has no stops, and the last w:p
  // of the prefix can be cut short. Model text cannot stand in: soft line wraps, shaped clusters
  // and bidi order decide where a step lands. True means that motion needs more layout.
  // Left or Right that collapses a selection inside one such w:p needs only its direction: a w:p
  // that `pendingLeftToRight` proves left to right collapses to the logical end without layout.
  function unplacedEndpoint(collapsing = false): boolean {
    if (host.limit() === null || !host.bodyStory()) return false;
    const { anchor, head } = host.selection();
    const order = host.order();
    const index = indexPositions(order);
    const last = order.length - 1;
    const one = anchor.paragraphId === head.paragraphId;
    const a = index.get(anchor.paragraphId);
    const h = one ? a : index.get(head.paragraphId);
    if (a !== undefined && h !== undefined && a !== last && h !== last) return false;
    if (!collapsing || !one || anchor.offset === head.offset) return true;
    const styles = stylesPartOf(session.currentPackage());
    return !pendingLeftToRight(session.part(), styles, anchor.paragraphId);
  }
  function pastPrefix(): boolean {
    if (host.limit() === null) return false;
    const { anchor, head } = host.selection();
    const index = indexPositions(host.order());
    return !index.has(anchor.paragraphId) || !index.has(head.paragraphId);
  }
  // The old viewport can be hundreds of pages past the caret after
  // deleting a long forward selection. Lay out its landing page first.
  function pageAfterRemoval() {
    if (
      !saved?.landing ||
      saved.after !== session.part().root ||
      session.packageRevision() !== saved.revision + 1
    )
      return;
    const { anchor, head } = host.selection();
    if (
      head.paragraphId !== saved.landing ||
      anchor.paragraphId !== head.paragraphId ||
      anchor.offset !== head.offset
    )
      return;
    const caret = caretAt(host.layout(), head);
    return caret ? caret.pageIndex + 1 : undefined;
  }

  let firstPages: SemanticLayout['pages'] | undefined;
  function firstScreen(local: boolean) {
    if (!host.preview) return;
    // A keystroke can replace the next opening pass before it publishes.
    // Keep measuring just the visible rows while the caret stays here.
    const typing = local && host.limit() !== null && host.layout().pages === firstPages;
    firstPages = undefined;
    if (!typing && (!saved?.landing || saved.previewed || pageAfterRemoval() !== 1)) return;
    const prefix = firstTablePages(session.part(), host.preview);
    if (!prefix || !caretAt(prefix.layout, host.selection().head)) return;
    // Use the same incomplete-layout contract as a progressive open.
    // Select All and other model reads must still see the entire body.
    firstPages = prefix.layout.pages;
    if (!typing && saved) {
      saved.previewed = true;
      host.resume(prefix.limit);
    }
    return prefix.layout;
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
    formattedText,
    formattedCopy,
    rememberCopy,
    localStyles,
    sameCopy,
    beforeLayout,
    pageAfterView() {
      const landing = pageAfterRemoval();
      if (landing !== undefined) return landing;
      const visible = host.visible(!pending());
      return visible && visible.size > 0 ? Math.max(...visible) + 1 : undefined;
    },
    firstScreen,
    beforeFormat,
    pagesBuilt,
    overlay,
    settleSelectionLayout,
    storeOrderedEdit,
    storeRangeTexts: () => storeRangeTexts(),
    unplacedText,
    unplacedEndpoint,
    settleCaretEdge,
    settleDeletedWords,
  };
}
