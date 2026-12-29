import { bindSearchPositions } from './surface-format-positions.ts';
import { documentOrder, indexPositions } from '../layout/document-order.ts';
import type { ListKind } from './surface-list-switch.ts';
import { insertBreak } from './content-control-keys.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { markerHolding } from '../layout/line-segments.ts';
import { paragraphTextFromLayout } from '../layout/semantic-interaction.ts';
import { errorOf, throwFirst, type ThrownError } from './surface-commit-state.ts';
import { registerPendingInput } from '../binding/session-input-order.ts';
import { paragraphHasNoDrawing } from '../layout/drawing-paragraph-change.ts';
import { cachedUniqueNode } from '../store/package/ooxml-edit.ts';
import {
  joinPreviewPages,
  leadingParagraphCount,
  leadingPart,
  previewRunPages,
  trailingPart,
  withTrailingParagraphs,
} from './surface-format-preview.ts';
import { firstTablePages } from './surface-body-interior.ts';
import type { LinkedCut } from './clipboard-cut-link.ts';
import { placeWindow } from './surface-format-window.ts';
import { paragraphTextOf } from '../store/store/paragraph-model-text.ts';
import { createFormatCaptures, flushCapturedFormat } from './format-capture.ts';
import { sameParts } from './surface-stable-positions.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import {
  previewInput,
  recordInput,
  type InputFormat,
  caretOnly,
  undoInput,
  type Input,
  type InputCommand,
  type BreakCommand,
  type FollowUp,
} from './surface-format-input.ts';
export type { BreakCommand } from './surface-format-input.ts';
import { mergedProperties } from '../store/store/direct-properties.ts';
import type { SurfaceProperty } from './surface-formatting.ts';
import { collectDocumentFonts, collectSymbolFontFamilies } from '../binding/document-catalog.ts';
import { storyCarriesCommentAnchor } from '../binding/story-text-reads.ts';
import { textboxStoriesInPart } from '../store/package/textbox-stories.ts';
import { hasRevisionSite } from '../store/store/tree-op-revisions.ts';
import { walkStoryParagraphs } from '../layout/story-paragraph-walk.ts';
import { storyBlocks } from '../layout/story-roots.ts';
import { warmNumberedBlock } from '../layout/list-block-paragraphs.ts';
import type { StyleCascadeTable } from '../layout/style-cascade.ts';
import { glyphFontWarmCalls, prepareNumberingFonts } from './resolver-glyph-font-families.ts';
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import type { LayoutScope } from '../layout/layout-scheduler.ts';
import type { SemanticLayout, TextMeasurer } from '../layout/semantic-records.ts';
import type { SemanticSelection, SemanticPosition } from '../layout/semantic-interaction.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import {
  currentFieldResultsMode,
  withFieldResultsMode,
} from '../store/package/field-result-mode.ts';
import { readDocumentProtection } from '../store/package/document-protection.ts';
import { collectNoteReferences, resolveNotesPart } from '../store/package/note-references.ts';
import { createBodyFormatDraft } from '../store/store/body-format-draft.ts';
import { wholeBodyRemoval } from '../store/store/whole-body-removal.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import { selectionsEqual } from './dom-selection.ts';
import { hostWindowOf } from './host-realm.ts';
import { queueTask } from './sliced-steps.ts';

export interface RangeFormat {
  readonly ids: readonly string[];
  /** When set, ids covers the entire story, including the unselected ends. */
  readonly bounds?: {
    readonly firstIndex: number;
    readonly lastIndex: number;
    readonly from: SemanticPosition;
    readonly to: SemanticPosition;
  };
  listResult?(): ListKind | null;
  readonly clearsFormatting?: boolean;
  readonly properties?: SurfaceProperty | readonly SurfaceProperty[];
  /** A half-open interval of paragraph positions in the original selection. */
  ops(start: number, end: number, part: OoxmlPart): readonly TreeDocOp[];
  commit(ops: readonly TreeDocOp[]): void;
}

interface Host {
  readonly session: TreeDocxSessionView;
  readonly inputFormat: InputFormat;
  now(): number;
  measurer(): TextMeasurer;
  surface(): HTMLElement;
  eligible(): boolean;
  visible(): ReadonlySet<number> | undefined;
  opening(): boolean;
  selectedWhileOpening(): boolean;
  completeOpening(): void;
  styleCascade(): StyleCascadeTable | undefined;
  selection(): SemanticSelection;
  select(next: SemanticSelection): void;
  typing(properties: readonly SurfaceProperty[] | null): void;
  notifyAfter(run: () => void): void;
  layout(): SemanticLayout;
  preview(part: OoxmlPart): SemanticLayout;
  paint(follow?: boolean): void;
  replace(text: string): void;
  undo(): void;
  stale(): void;
  busy(active: boolean): void;
}

// Only interactive controls opt in. A direct editor.exec call always
// finishes the whole command before returning its revision result.
let gesture: object | undefined;
export function finishFormatBeforeCommand(container: object | null, session?: TreeDocxSessionView) {
  if (session && gesture !== container) flushCapturedFormat(session);
}

export function asFormatGesture<T>(surface: object, press: () => T): T {
  const prior = gesture;
  gesture = surface;
  try {
    return press();
  } finally {
    gesture = prior;
  }
}

const SLICE_MS = 9;
const CHUNK = 128;

interface AppliedMarks {
  readonly range: SemanticSelection;
  readonly properties: readonly SurfaceProperty[];
  readonly list?: ListKind | null;
  /** A clear removes inherited style choices too. Read the resulting cascade. */
  readonly cleared?: SemanticLayout;
}

interface Job extends AppliedMarks {
  readonly plan: RangeFormat;
  readonly prefix: OoxmlPart;
  readonly prefixIds: readonly string[];
  readonly pages: SemanticLayout['pages'];
  readonly mode: ReturnType<typeof currentFieldResultsMode>;
  work?: Generator<void, void>;
}

function* warmDocument(part: OoxmlPart, host: Host) {
  const { session } = host;
  // The toolbar and the review pane read these immutable subtrees
  // synchronously on publication. Spread their first reads too.
  wholeBodyRemoval(part);
  yield;
  const pkg = session.currentPackage();
  if (resolveNotesPart(pkg, 'footnote') || resolveNotesPart(pkg, 'endnote')) {
    collectNoteReferences(part);
    yield;
  }
  const blocks = storyBlocks(part);
  const roots = [part.root];
  collectDocumentFonts(roots, session.documentThemeFonts());
  yield;
  collectSymbolFontFamilies(roots);
  yield;
  storyCarriesCommentAnchor(part.root);
  yield;
  hasRevisionSite(part);
  yield;
  textboxStoriesInPart(part);
  yield;
  for (const warm of glyphFontWarmCalls(session, blocks, 0, blocks.length)) {
    warm();
    yield;
  }
  yield* prepareNumberingFonts(session, part);
  const styles = host.styleCascade();
  for (const block of blocks) {
    yield* warmNumberedBlock(block, styles);
    yield;
  }
}

/** Prepare a long format in idle slices with one publication and one undo step. */
export function createFormatBatch(host: Host) {
  const { session } = host;
  const captures = createFormatCaptures(session, flush);
  const writes = registerPendingInput(session, flush);
  const jobs: Job[] = [];
  const undone: Job[] = [];
  let revision = -1;
  let scheduled: (() => void) | undefined;
  let afterInput: (() => void) | undefined;
  let driving = false;
  let input: Input | undefined;
  const pending = () => jobs.length > 0 || !!input;
  let inputMode = currentFieldResultsMode();
  // A listener can throw after a successful transaction. The next accepted
  // press must still run against that revision. Report the first listener
  // error to the caller after draining the queue, like buffered typing.
  let held: ThrownError | undefined;
  function deliver(run: () => void) {
    const before = session.packageRevision();
    const error = errorOf(run);
    if (!error) return;
    if (session.packageRevision() === before) throw error.value;
    hold(error);
  }
  function hold(error: ThrownError) {
    if (!held) held = error;
    else
      queueMicrotask(() => {
        throw error.value;
      });
  }
  const earlierInput: Input[] = [];
  const redoInputs: Input[] = [];
  // Save and Copy own the revision at the instant they were pressed.
  // Show Undo immediately, but run the history step after those readers
  // have captured their package. Later saves then see the undo result.
  let pendingUndo: object | undefined;
  const displayedInput = () => (pendingUndo ? earlierInput.at(-1) : input);
  const displayedJob = () => jobs.at(pendingUndo && !input ? -2 : -1);
  function finishCapture(step: object, changed: boolean) {
    captures.capture(step);
    if (!pendingUndo || jobs.length || input) return;
    const undo = pendingUndo;
    pendingUndo = undefined;
    captures.follow(undefined);
    if (changed) deliver(host.undo);
    captures.capture(undo);
  }
  // A move changes the selection but preserves redo. An earlier, still
  // pending format may publish before redo. Follow its resulting package.
  let redoBase: OoxmlPackage | undefined;
  function clearRedo() {
    redoBase = undefined;
    redoInputs.length = undone.length = 0;
  }
  let replayTail: string | undefined;
  let localInput: Input | undefined;
  function replay(step: Input, next?: Input) {
    // Change listeners may move the selection after each publication.
    // Restore the accepted target and bind the next edit to the real w:p
    // (CT_P, §17.3.1.22) before listeners can change it again.
    const target = step.target ?? step.before;
    if (!selectionsEqual(target, host.selection())) host.select(target);
    if (!selectionsEqual(target, host.selection())) {
      cancel();
      host.stale();
      return;
    }
    if (step.restoreTyping) host.typing(step.restoreTyping);
    replayTail = step.tailStart;
    localInput = step.window ? step : undefined;
    // The following press can arrive before pagination has produced the
    // preceding split's layout. Undo must move to that exact suffix.
    if (replayTail || localInput) remember(session.currentPackage(), host.layout());
    try {
      if (step.action) step.action.replay();
      else host.replace(step.text);
      bindSearchPositions(step, session);
      // A later Redo needs its original target even if the user moved
      // elsewhere after Undo. Resolve it against the real split ids.
      const original = next?.previous?.moves;
      if (next && original && !original.every((move, i) => move === step.moves[i])) {
        const after = host.selection();
        for (const move of original) move();
        next.target = host.selection();
        host.select(after);
      }
      const boundary = original?.length ?? step.moves.length;
      for (let i = 0; i <= step.moves.length; i++) {
        if (next && !next.target && i === boundary) next.target = host.selection();
        step.moves[i]?.();
      }
    } finally {
      replayTail = undefined;
      localInput = undefined;
    }
  }
  interface Prefix {
    readonly ids: readonly string[];
    readonly marks?: AppliedMarks;
  }
  let interim: (Prefix & { part: OoxmlPart; display: SemanticLayout }) | undefined;
  let visiblePrefix: (Prefix & { pages: SemanticLayout['pages'] }) | undefined;
  // Until pagination reaches the last paragraph the old tail cannot
  // answer a toggle over the whole body. Keep just the applied marks.
  function list() {
    const current = displayedJob() ?? visiblePrefix?.marks;
    return current && !input && selectionsEqual(current.range, host.selection())
      ? current.list
      : undefined;
  }
  function clearedLayout() {
    const current = displayedJob() ?? visiblePrefix?.marks;
    return current && !input && selectionsEqual(current.range, host.selection())
      ? current.cleared
      : undefined;
  }
  function properties() {
    const edit = displayedInput();
    if (edit && !driving) return edit.moves.length ? null : (edit.typing?.armed.properties ?? null);
    const job = displayedJob();
    if (job) return sameSelection(job) ? job.properties : null;
    const marks = visiblePrefix?.marks;
    return marks && selectionsEqual(marks.range, host.selection()) ? marks.properties : null;
  }
  // Retain a bounded set of first screens. Undo after a whole replacement
  // can restore an exact package whose pagination was still running.
  const history: { pkg: OoxmlPackage; display: SemanticLayout; prefix?: Prefix }[] = [];
  let restoring = -1;
  function remember(pkg: OoxmlPackage, display: SemanticLayout, prefix?: Prefix) {
    if (history.some((entry) => sameParts(entry.pkg, pkg))) return;
    history.push({ pkg, display, prefix });
    if (history.length > 3) history.shift();
  }
  function firstScreen(scope: LayoutScope) {
    const prefix = visiblePrefix;
    visiblePrefix = undefined;
    if (interim && interim.part === session.part()) {
      visiblePrefix = { pages: interim.display.pages, ids: interim.ids, marks: interim.marks };
      return interim.display;
    }
    if (localInput?.window && !scope.structural && scope.paragraphIds.size === 1) {
      const { id } = localInput.window;
      const text = paragraphTextOf(session.part(), id);
      if (
        text !== null &&
        scope.paragraphIds.has(id) &&
        text === paragraphTextOf(localInput.part, id)
      )
        return localInput.layout;
    }
    if (replayTail) {
      // A split creates new live ids. Refresh the same suffix with those
      // ids before any later keystroke reads the new caret.
      const suffix = trailingPart(session.part(), replayTail);
      if (suffix)
        return withTrailingParagraphs(host.layout(), host.preview(suffix), replayTail) ?? undefined;
    }
    // A keystroke on the first screen can overtake repagination. Rebuild
    // that screen from the committed part, without measuring all the tables
    // again. A settled pass always publishes a different pages array.
    if (
      prefix &&
      host.layout().pages === prefix.pages &&
      host.eligible() &&
      !scope.structural &&
      (scope.impact === 'text-local' || scope.impact === 'paragraph-local') &&
      scope.paragraphIds.size &&
      [...scope.paragraphIds].every((id) => prefix.ids.includes(id))
    ) {
      const leading = leadingPart(session.part(), prefix.ids, prefix.ids.length);
      if (leading?.end === prefix.ids.length) {
        const pages = previewPages(leading.part);
        const result = withLeadingPages(pages);
        visiblePrefix = { pages: result.pages, ids: prefix.ids };
        return result;
      }
    }
    if (restoring !== session.packageRevision()) return;
    restoring = -1;
    const pkg = session.currentPackage();
    const restored = history.find((entry) => sameParts(entry.pkg, pkg));
    if (restored?.prefix) visiblePrefix = { ...restored.prefix, pages: restored.display.pages };
    return restored?.display;
  }

  let openingOrder: { part: OoxmlPart; ids: string[] } | undefined;
  function selectingDuringOpen() {
    return gesture === host.surface() && !input && host.selectedWhileOpening() && host.eligible();
  }

  function order() {
    if (!selectingDuringOpen()) return null;
    const job = jobs.at(-1);
    if (job && sameSelection(job)) return job.plan.ids;
    const part = session.part();
    // Exactly the order of the body list walk. A w:vMerge continuation
    // (CT_VMerge, §17.4.84) contributes no visible paragraph.
    if (openingOrder?.part !== part) {
      const blocks = storyBlocks(part);
      const ids = walkStoryParagraphs(blocks, 1, true).map((p) => p.id);
      openingOrder = { part, ids };
    }
    return openingOrder.ids;
  }

  function previewPages(part: OoxmlPart) {
    const pages = host.preview(part).pages;
    return pages.slice(0, -1);
  }

  function withLeadingPages(
    pages: SemanticLayout['pages'],
    layout = host.layout()
  ): SemanticLayout {
    return { ...layout, pages: joinPreviewPages(layout, pages).pages };
  }
  let shown: { job: Job; layout: SemanticLayout; result: SemanticLayout } | undefined;
  function display(job: Job, layout = host.layout()): SemanticLayout {
    if (shown?.job === job && (shown.layout === layout || shown.result === layout))
      return shown.result;
    const result = previewRunPages(
      layout,
      job.pages,
      host.visible(),
      job.properties,
      // The cascade's fonts also carry `w:noLeading`, as the layout under the preview does.
      host.styleCascade()?.themeFonts ?? session.documentThemeFonts(),
      job.plan.bounds
        ? { ...job.plan.bounds, ids: job.plan.ids, measurer: host.measurer() }
        : undefined
    );
    shown = { job, layout, result };
    return result;
  }

  function setBusy(active: boolean) {
    host.busy(active);
    if (!active && afterInput) {
      const wake = afterInput;
      afterInput = undefined;
      wake();
    }
  }

  function cancel(error: unknown = new Error('format-canceled')) {
    captures.cancel(error);
    pendingUndo = undefined;
    scheduled = undefined;
    shown = undefined;
    jobs.length = 0;
    input = undefined;
    earlierInput.length = 0;
    clearRedo();
    setBusy(false);
  }

  function schedule() {
    if (scheduled || !pending() || host.opening()) return;
    const run = () => {
      if (scheduled !== run) return;
      scheduled = undefined;
      drive(host.now() + SLICE_MS);
    };
    scheduled = run;
    queueTask(run, hostWindowOf(host.surface()));
  }

  function refresh(follow = false) {
    captures.follow(pendingUndo ?? input ?? jobs.at(-1));
    setBusy(pending());
    schedule();
    // Refreshing the preview between two publications may also run the
    // change listener. Its failure cannot invalidate the remaining edits.
    if (!driving) return host.paint(follow);
    const error = errorOf(() => host.paint(follow));
    if (error) hold(error);
  }

  function* prepare(job: Job) {
    // Read the previous press's result. A second formatting command can
    // arrive before the first one has reached the end of the document.
    const { plan } = job;
    const before = session.part();
    const draft = createBodyFormatDraft(session.currentPackage(), before);
    while (!draft.index(() => true)) yield;
    let ok = true;
    let changed = false;
    for (let at = 0; ok && at < plan.ids.length; at += CHUNK) {
      const chunk = plan.ops(at, Math.min(plan.ids.length, at + CHUNK), before);
      if (chunk.length) {
        changed = true;
        ok = draft.apply(chunk);
        // The next layout compares drawing projections on both immutable
        // trees. Do this a chunk at a time, before the next edit needs it.
        for (let i = at; ok && i < Math.min(plan.ids.length, at + CHUNK); i++) {
          const id = plan.ids[i]!;
          const previous = cachedUniqueNode(before.root, id);
          const next = cachedUniqueNode(draft.part().root, id);
          if (previous && next && previous !== next) {
            paragraphHasNoDrawing(previous);
            paragraphHasNoDrawing(next);
          }
        }
      }
      yield;
    }
    if (changed && ok) yield* warmDocument(draft.part(), host);
    jobs.shift();
    captures.follow(pendingUndo ?? input ?? jobs.at(-1));
    setBusy(pending());
    if (ok && changed) {
      remember(session.currentPackage(), host.layout());
      const marks = {
        range: job.range,
        properties: job.properties,
        list: job.list,
        cleared: job.cleared,
      };
      interim = {
        part: draft.part(),
        display: display(job),
        ids: job.prefixIds,
        marks,
      };
      try {
        deliver(() => draft.publish(plan.commit));
      } finally {
        interim = undefined;
      }
      if (session.part() === draft.part())
        remember(session.currentPackage(), display(job), {
          ids: job.prefixIds,
          marks,
        });
    } else if (!ok) deliver(() => plan.commit(plan.ops(0, plan.ids.length, before)));
    finishCapture(job, session.part() !== before);
    revision = session.packageRevision();
    if (redoBase) redoBase = session.currentPackage();
    if (jobs.length || session.part() === before) refresh();
    if (!jobs.length) shown = undefined;
    if (!jobs.length) inputMode = job.mode;
  }

  // Publication and each following edit can each take a frame. Check
  // the deadline between them, including when a split precedes typing.
  function replayNext() {
    const step = earlierInput.shift() ?? input!;
    if (step === input) input = undefined;
    captures.follow(pendingUndo ?? input);
    setBusy(pending());
    const before = session.packageRevision();
    deliver(() => replay(step, earlierInput[0] ?? input ?? redoInputs.at(-1)));
    finishCapture(step, session.packageRevision() !== before || caretOnly(step));
    revision = session.packageRevision();
    if (!input && redoInputs.length) redoBase = session.currentPackage();
  }

  // A listener can issue a synchronous command. Deliver notifications
  // only after the step has recorded its revision, captured earlier saves
  // and released the guard. The command can then flush the remaining
  // input in order, even while the outer scheduler still has time left.
  function advance(deadline: number) {
    const job = jobs[0];
    if (!job) return withFieldResultsMode(inputMode, replayNext);
    const work = (job.work ??= prepare(job));
    withFieldResultsMode(job.mode, () => {
      do {
        if (work.next().done) return;
      } while (host.now() < deadline);
    });
  }

  function publish(action: () => void) {
    host.notifyAfter(() => {
      driving = true;
      try {
        action();
      } finally {
        driving = false;
      }
    });
  }

  function drive(deadline: number) {
    if (driving || !pending()) return;
    scheduled = undefined;
    try {
      do {
        if (session.packageRevision() !== revision) {
          cancel();
          host.stale();
          host.paint();
          return;
        }
        let completed = false;
        const error = errorOf(() =>
          publish(() => {
            advance(deadline);
            completed = true;
          })
        );
        if (error) {
          if (!completed) throw error.value;
          hold(error);
        }
      } while (pending() && host.now() < deadline);
      schedule();
    } catch (error) {
      cancel(error);
      host.paint();
      throw error;
    } finally {
      if (!pending() && held) {
        const first = held;
        held = undefined;
        throwFirst(first, undefined);
      }
    }
  }

  function sameSelection(job: Job) {
    return session.packageRevision() === revision && selectionsEqual(job.range, host.selection());
  }

  function localRange(job: Job) {
    const { anchor, head } = host.selection();
    if (
      anchor.paragraphId !== head.paragraphId ||
      anchor.offset === head.offset ||
      revision !== session.packageRevision() ||
      !job.prefixIds.includes(anchor.paragraphId)
    )
      return null;
    return anchor.offset < head.offset ? { from: anchor, to: head } : { from: head, to: anchor };
  }

  function start(request: RangeFormat): boolean {
    let plan = request;
    const active = jobs.at(-1);
    if (
      plan.ids.length === 1 &&
      active &&
      !input &&
      !pendingUndo &&
      !driving &&
      gesture === host.surface() &&
      localRange(active)
    ) {
      const ops = (part: OoxmlPart) => plan.ops(0, 1, part);
      if (
        replace('', {
          command: 'format',
          ops,
          replay() {
            const ready = ops(session.part());
            if (ready.length) plan.commit(ready);
          },
        })
      )
        return true;
      // A refused local preview must read its base after the pending
      // command, including the direct properties that command wrote.
      flush();
      return false;
    }
    if (
      pendingUndo ||
      input ||
      plan.ids.length < 4096 ||
      gesture !== host.surface() ||
      driving ||
      !writes.exclusive() ||
      !host.eligible() ||
      readDocumentProtection(session.settingsRoot()).enforced
    )
      return false;
    const before = session.part();
    const range = host.selection();
    const prior = jobs.at(-1);
    if (prior && !sameSelection(prior)) return false;
    if (!wholeBodyRemoval(before, range)) {
      const body = wholeBodyRemoval(before);
      if (!body || host.opening()) return false;
      const ids = documentOrder(host.layout());
      if (ids[0] !== body.first.id || ids.at(-1) !== body.end.paragraphId) return false;
      const { anchor, head } = range;
      const [from, to] = request.ids[0] === anchor.paragraphId ? [anchor, head] : [head, anchor];
      const firstIndex = indexPositions(ids).get(from.paragraphId);
      const lastIndex = indexPositions(ids).get(to.paragraphId);
      // The list planner can join a neighboring list outside the selection.
      // Use its normal synchronous path when either neighbor exists.
      if (
        firstIndex === undefined ||
        lastIndex === undefined ||
        firstIndex >= lastIndex ||
        request.ids.length !== lastIndex - firstIndex + 1 ||
        (request.listResult && request.ids.length !== ids.length) ||
        !request.ids.every((id, i) => id === ids[firstIndex + i])
      )
        return false;
      // The first pages and the short replacement preview use body order.
      // The original planner always receives a slice of the selected ids.
      plan = {
        ...request,
        ids,
        bounds: { firstIndex, lastIndex, from, to },
        ops(begin, limit, part) {
          const start = Math.max(begin, firstIndex);
          const end = Math.min(limit, lastIndex + 1);
          return start < end ? request.ops(start - firstIndex, end - firstIndex, part) : [];
        },
      };
    }
    const leading = leadingPart(
      prior?.prefix ?? before,
      plan.ids,
      leadingParagraphCount(host.layout())
    );
    if (!leading) return false;
    const first = [
      ...plan.ops(0, leading.end, leading.part),
      ...(leading.touchesLast ? plan.ops(plan.ids.length - 1, plan.ids.length, leading.part) : []),
    ];
    // A previous command may have changed the indent of every paragraph.
    // Even when the first slice is a no-op, use that command as the base
    // for the remaining paragraphs. Never fall back to the old revision.
    if (!first.length && ((!prior && !plan.bounds) || plan.listResult)) return false;
    const short = createBodyFormatDraft(session.currentPackage(), leading.part);
    if (first.length && !short.apply(first)) return false;
    const prefix = short.part();
    const layout = host.preview(prefix);
    const pages = layout.pages.slice(0, -1);
    const applied = plan.clearsFormatting
      ? []
      : mergedProperties(properties() ?? [], plan.properties ?? []);
    revision = session.packageRevision();
    clearRedo();
    jobs.push({
      range,
      plan,
      prefix,
      prefixIds: plan.ids.slice(0, leading.end),
      pages,
      properties: applied,
      cleared: plan.clearsFormatting || clearedLayout() ? layout : undefined,
      list: plan.listResult ? plan.listResult() : plan.clearsFormatting ? null : list(),
      mode: currentFieldResultsMode(),
    });
    refresh();
    return true;
  }
  function canRedo() {
    return !!redoBase && sameParts(redoBase, session.currentPackage());
  }

  function replace(text: string, action?: FollowUp) {
    const job = jobs.at(-1);
    if (!job || pendingUndo || driving || revision !== session.packageRevision()) return false;
    if (action?.command === 'cut' && !input && !sameSelection(job) && !localRange(job))
      return false;
    // Keep an intervening save or clipboard read at the preceding edit.
    // Other consecutive typing coalesces as it does in the type buffer.
    const merge =
      !!input && !input.action && !input.moves.length && !action && !captures.requested(input);
    if (merge) text = input!.text + text;
    const before = host.selection();
    const previous = merge ? earlierInput.at(-1) : input;
    const next = previewInput(session.currentPackage(), job, before, previous, text, action, {
      format: host.inputFormat,
      part: session.part(),
      layout: host.layout(),
      jobs,
    });
    if (!next) return false;
    const page = next.shortenedTable
      ? firstTablePages(next.part, host.preview, true)?.layout
      : host.preview(next.part);
    if (!page) return false;
    const layout = next.window
      ? placeWindow(display(job), page, next.window)
      : next.tailStart
        ? withTrailingParagraphs(display(job), page, next.tailStart)
        : next.keepTail
          ? withLeadingPages(page.pages.slice(0, Math.max(1, page.pages.length - 1)))
          : page;
    if (!layout) return false;
    if (!merge && input) earlierInput.push(input);
    input = recordInput(next, previous, merge ? input : undefined, {
      before,
      text,
      action,
      layout,
    });
    clearRedo();
    refresh(true);
    return true;
  }
  function flush() {
    if (!pending() || driving) return;
    if (host.opening()) host.completeOpening();
    drive(Infinity);
  }

  return {
    start,
    replace,
    editingInput(use: 'read' | 'write' | 'move') {
      if (driving || revision !== session.packageRevision()) return;
      if (use === 'write' && (pendingUndo || gesture !== host.surface() || !host.eligible()))
        return;
      const edit = displayedInput();
      const job = displayedJob();
      if (!edit || !job || job.plan.bounds || edit.shortenedTable) return;
      // Only a complete replacement supplies the inherited paragraph mark.
      // A horizontal move can also stay in a measured, surviving paragraph.
      if (use === 'move' || (!edit.keepTail && !edit.tailStart)) return edit;
    },
    breakInput(surface: PaginatedSurface, command: BreakCommand, fromKey = false) {
      if (!pending() || driving) return false;
      if (fromKey && command === 'splitParagraph') {
        const { head, anchor } = input?.caret ?? host.selection();
        if (head.offset === 0 && head.paragraphId === anchor.paragraphId && anchor.offset === 0) {
          const job = jobs.at(-1);
          const layout = input?.layout ?? (job ? display(job) : host.layout());
          // Enter on an empty list item changes the list. A paragraph
          // split cannot preview that change. Let the usual handler run.
          if (
            (markerHolding(layout, head.paragraphId) || job?.list) &&
            !paragraphTextFromLayout(layout, head.paragraphId).length
          ) {
            flush();
            return false;
          }
        }
      }
      return replace('', { command, replay: () => insertBreak(surface, command, fromKey) });
    },
    follow(command: InputCommand, replay: () => void, word?: LinkedCut['word']) {
      if (command.startsWith('delete') && gesture !== host.surface()) return false;
      return replace('', { command, replay, word });
    },
    paste(text: string, html: string | null, replay: () => void) {
      const spaceWords = !!html && html === input?.action?.word?.html;
      return (
        gesture === host.surface() &&
        replace('', { command: 'paste', text, html, replay, spaceWords })
      );
    },
    pending,
    afterInput(run: () => void) {
      if (pending()) afterInput = run;
      else run();
    },
    canUndo: () => !!displayedJob() || !!displayedInput(),
    canRedo: () => (pendingUndo || canRedo() ? true : pending() ? false : undefined),
    beforeCommit() {
      if (!driving) {
        flush();
        clearRedo();
      }
    },
    canCopy: () => !pendingUndo && !input && jobs.length > 0 && sameSelection(jobs.at(-1)!),
    localCopy() {
      const job = displayedJob();
      if (
        !job ||
        input ||
        pendingUndo ||
        !localRange(job) ||
        jobs.some(({ plan }) => plan.listResult)
      )
        return;
      return {
        part: job.prefix,
        caret: host.selection(),
        layout: display(job),
        resources: undefined,
      };
    },
    selected: () => input?.before,
    pageCount: () => displayedInput()?.layout.pages.length,
    // A hit on an incomplete replacement needs the live paragraphs first.
    settlePartialInput() {
      if (pendingUndo || (input && !this.editingInput('read'))) flush();
    },
    moveInput(
      move: (layout: SemanticLayout, caret: SemanticSelection) => SemanticSelection | null,
      replay: () => void,
      follow = true
    ) {
      if (!input || pendingUndo || driving || session.packageRevision() !== revision) return false;
      const next = move(input.layout, input.caret);
      if (!next) return false;
      input.caret = next;
      input.moves.push(replay);
      host.paint(follow);
      return true;
    },
    canMove: () =>
      !!jobs.length && !pendingUndo && !input && revision === session.packageRevision(),
    order,
    viewportMoved() {
      shown = undefined;
    },
    preview() {
      const last = displayedJob();
      return displayedInput() ?? (last ? { layout: display(last), caret: undefined } : undefined);
    },
    resume() {
      if (visiblePrefix && host.layout().pages !== visiblePrefix.pages) visiblePrefix = undefined;
      if (!host.opening()) {
        openingOrder = undefined;
        schedule();
      }
    },
    properties,
    clearedLayout,
    list,
    reflowing: () => pending() || !!visiblePrefix || selectingDuringOpen(),
    // Pending whole-body properties overlay the published formatting
    // answer. Only a smaller, moved selection needs the preview spans.
    localLayout() {
      const job = displayedJob();
      return job && !input && localRange(job) ? display(job) : undefined;
    },
    range(format?: 'run') {
      const job = jobs.at(-1);
      if (!job && selectingDuringOpen() && order()!.length >= 4096) {
        const { anchor, head } = host.selection();
        return { from: anchor, to: head };
      }
      if (input || pendingUndo || !job || gesture !== host.surface() || driving) return null;
      if (!sameSelection(job)) return format === 'run' ? localRange(job) : null;
      const { anchor, head } = job.range;
      return anchor.paragraphId === (job.plan.bounds?.from.paragraphId ?? job.plan.ids[0])
        ? { from: anchor, to: head }
        : { from: head, to: anchor };
    },
    interim: firstScreen,
    restored(revision = session.packageRevision()) {
      if (history.length) restoring = revision;
    },
    flush,
    dispose() {
      writes.dispose();
      cancel();
    },
    history(direction: 'undo' | 'redo') {
      if (driving) return false;
      if (!jobs.length && input) flush();
      if (pendingUndo) {
        if (direction === 'redo' && !captures.requested(pendingUndo)) {
          pendingUndo = undefined;
          refresh();
          return true;
        }
        flush();
        return false;
      }
      if (direction === 'undo' && jobs.length) {
        const job = jobs.at(-1)!;
        const restore = !input && !sameSelection(job);
        if (captures.requested(input ?? job)) {
          pendingUndo = {};
          if (restore) publish(() => host.select(job.range));
          refresh();
          return true;
        }
        redoBase = session.currentPackage();
        if (input) {
          const previous = earlierInput.pop();
          redoInputs.push(undoInput(input, previous, () => host.typing(null)));
          input = previous;
        } else {
          undone.push(jobs.pop()!);
          if (!jobs.length) scheduled = undefined;
          if (restore) host.select(job.range);
        }
      } else if (direction === 'redo' && canRedo()) {
        revision = session.packageRevision();
        const job = undone.pop();
        if (job) {
          host.select(job.range);
          jobs.push(job);
        } else {
          const pending = redoInputs.pop()!;
          if (!jobs.length) {
            publish(() => {
              replay(pending, redoInputs.at(-1));
              if (redoInputs.length) redoBase = session.currentPackage();
              else clearRedo();
            });
            return true;
          }
          host.select(pending.before);
          pending.restoreTyping = undefined;
          if (input) {
            if (pending.previous) {
              input.moves = pending.previous.moves.slice();
              input.caret = pending.previous.caret;
            }
            earlierInput.push(input);
          }
          input = pending;
        }
        if (!undone.length && !redoInputs.length) clearRedo();
      } else return direction === 'redo' && !!jobs.length;
      refresh();
      return true;
    },
  };
}
