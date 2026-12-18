import { paragraphHasNoDrawing } from '../layout/drawing-paragraph-change.ts';
import { cachedUniqueNode } from '../store/package/ooxml-edit.ts';
import {
  leadingParagraphCount,
  previewRunPages,
  trailingPart,
  withTrailingParagraphs,
} from './surface-format-preview.ts';
import { createFormatCaptures, flushCapturedFormat } from './format-capture.ts';
import { sameParts } from './surface-stable-positions.ts';
import type { OoxmlPackage } from '../store/package/ooxml-package.ts';
import {
  previewInput,
  type Input,
  type InputCommand,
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
import { numberedParagraphsOfBlock } from '../layout/list-block-paragraphs.ts';
import type { StyleCascadeTable } from '../layout/style-cascade.ts';
import { glyphFontWarmCalls, prepareNumberingFonts } from './resolver-glyph-font-families.ts';
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import type { LayoutScope } from '../layout/layout-scheduler.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import type { OoxmlPart, OoxmlElement, OoxmlNode } from '../store/package/ooxml-tree.ts';
import {
  currentFieldResultsMode,
  withFieldResultsMode,
} from '../store/package/field-result-mode.ts';
import { readDocumentProtection } from '../store/package/document-protection.ts';
import { createBodyFormatDraft } from '../store/store/body-format-draft.ts';
import { wholeBodyRemoval } from '../store/store/whole-body-removal.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import { selectionsEqual } from './dom-selection.ts';
import type { HostTimers } from './host-realm.ts';

export interface RangeFormat {
  readonly ids: readonly string[];
  readonly numbering?: boolean;
  readonly clearsFormatting?: boolean;
  readonly properties?: SurfaceProperty | readonly SurfaceProperty[];
  /** A half-open interval of paragraph positions in the original selection. */
  ops(start: number, end: number, part: OoxmlPart): readonly TreeDocOp[];
  commit(ops: readonly TreeDocOp[]): void;
}

interface Host {
  readonly session: TreeDocxSessionView;
  readonly timers: HostTimers;
  now(): number;
  surface(): object;
  eligible(): boolean;
  visible(): ReadonlySet<number> | undefined;
  opening(): boolean;
  selectedWhileOpening(): boolean;
  completeOpening(): void;
  styleCascade(): StyleCascadeTable | undefined;
  selection(): SemanticSelection;
  select(next: SemanticSelection): void;
  layout(): SemanticLayout;
  preview(part: OoxmlPart): SemanticLayout;
  paint(): void;
  replace(text: string): void;
  undo(): void;
  busy(active: boolean): void;
}

// Only interactive controls opt in. A direct editor.exec call always
// finishes the whole command before returning its revision result.
let gesture: object | undefined;
export function finishFormatBeforeCommand(container: object | null) {
  if (container && gesture !== container) flushCapturedFormat(container);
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

// A long w:body (CT_Body, §17.2.2) with a single ending w:sectPr
// (CT_SectPr, §17.6.17) can lay out its leading paragraphs independently.
// Keep the real margins, styles, and page size. Do not cut into a table.
function leadingPart(part: OoxmlPart, ids: readonly string[], count: number) {
  const body = part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') return null;
  let end = 0;
  let past = 0;
  const blocks: readonly OoxmlNode[] = body.children;
  // A body-level bookmark boundary does not interrupt the paragraph order.
  // w:bookmarkStart / w:bookmarkEnd (CT_Bookmark / CT_MarkupRange,
  // ECMA-376 Part 1 §§17.13.6.2 and 17.13.6.1).
  for (const child of blocks) {
    if (end === count) break;
    if (child.kind === 'paragraph' && child.id === ids[end]) end++;
    else if (child.kind !== 'bookmarkStart' && child.kind !== 'bookmarkEnd') break;
    past++;
  }
  if (!end) return null;
  const children = body.children.slice(0, past);
  const section = body.children.at(-1);
  const last = body.children.at(section?.localName === 'sectPr' ? -2 : -1);
  if (last?.kind !== 'paragraph') return null;
  if (end < ids.length) children.push(last);
  if (section?.localName === 'sectPr') children.push(section);
  const leading = { ...body, children };
  const root = {
    ...part.root,
    children: part.root.children.map((n) => (n === body ? leading : n)),
  } as OoxmlElement;
  return { part: { ...part, root }, end, touchesLast: last.id === ids.at(-1) };
}

const SLICE_MS = 9;
const CHUNK = 128;

interface AppliedMarks {
  readonly range: SemanticSelection;
  readonly properties: readonly SurfaceProperty[];
}

interface Job extends AppliedMarks {
  readonly plan: RangeFormat;
  readonly prefix: OoxmlPart;
  readonly prefixIds: readonly string[];
  readonly pages: SemanticLayout['pages'];
  readonly mode: ReturnType<typeof currentFieldResultsMode>;
  work?: Generator<void, void>;
}

function* warmDocument(part: OoxmlPart, host: Host, numbering?: boolean) {
  const { session } = host;
  // The toolbar and the review pane read these immutable subtrees
  // synchronously on publication. Spread their first reads too.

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
  if (numbering) yield* prepareNumberingFonts(session, part);
  const styles = host.styleCascade();
  for (const block of blocks) {
    numberedParagraphsOfBlock(block, styles);
    yield;
  }
}

/** Prepare a long format in idle slices with one publication and one undo step. */
export function createFormatBatch(host: Host) {
  const { session } = host;
  const captures = createFormatCaptures(host.surface(), flush);
  const jobs: Job[] = [];
  const undone: Job[] = [];
  let revision = -1;
  let timer: ReturnType<HostTimers['setTimeout']> | undefined;
  let driving = false;
  let input: Input | undefined;
  const earlierInput: Input[] = [];
  const redoInputs: Input[] = [];
  let redoSelection: SemanticSelection | undefined;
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
    if (changed) host.undo();
    captures.capture(undo);
  }
  // A move changes the selection but preserves redo. An earlier, still
  // pending format may publish before redo. Follow its resulting package.
  let redoBase: OoxmlPackage | undefined;
  function clearRedo() {
    redoBase = redoSelection = undefined;
    redoInputs.length = undone.length = 0;
  }
  let replayTail: string | undefined;
  function replay(pending: Input) {
    replayTail = pending.tailStart;
    // The following press can arrive before pagination has produced the
    // preceding split's layout. Undo must move to that exact suffix.
    if (replayTail) remember(session.currentPackage(), host.layout());
    try {
      if (pending.action) pending.action.replay();
      else host.replace(pending.text);
      for (const move of pending.moves) move();
    } finally {
      replayTail = undefined;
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
  function properties() {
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
    return { ...layout, pages: [...pages, ...layout.pages.slice(pages.length)] };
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
      session.documentThemeFonts()
    );
    shown = { job, layout, result };
    return result;
  }

  function stopTimer() {
    if (timer !== undefined) host.timers.clearTimeout(timer);
    timer = undefined;
  }

  function cancel(error: unknown = new Error('format-canceled')) {
    captures.cancel(error);
    pendingUndo = undefined;
    stopTimer();
    shown = undefined;
    jobs.length = 0;
    input = undefined;
    earlierInput.length = 0;
    clearRedo();
    host.busy(false);
  }

  function schedule() {
    if (timer !== undefined || !jobs.length || host.opening()) return;
    timer = host.timers.setTimeout(() => {
      timer = undefined;
      drive(host.now() + SLICE_MS);
    }, 0);
  }

  function refresh() {
    captures.follow(pendingUndo ?? input ?? jobs.at(-1));
    host.busy(!!jobs.length);
    host.paint();
    schedule();
  }

  function* prepare(job: Job) {
    // Read the previous press's result. A second formatting command can
    // arrive before the first one has reached the end of the document.
    const { plan } = job;
    const before = session.part();
    const draft = createBodyFormatDraft(session.currentPackage(), before);
    while (!draft.index(() => true)) yield;
    let ok = true;
    for (let at = 0; ok && at < plan.ids.length; at += CHUNK) {
      const chunk = plan.ops(at, Math.min(plan.ids.length, at + CHUNK), before);
      if (chunk.length) {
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
    if (ok) yield* warmDocument(draft.part(), host, plan.numbering);
    jobs.shift();
    captures.follow(pendingUndo ?? input ?? jobs.at(-1));
    host.busy(!!jobs.length);
    if (ok) {
      remember(session.currentPackage(), host.layout());
      interim = {
        part: draft.part(),
        display: display(job),
        ids: job.prefixIds,
        marks: { range: job.range, properties: job.properties },
      };
      try {
        draft.publish(plan.commit);
      } finally {
        interim = undefined;
      }
      if (session.part() === draft.part())
        remember(session.currentPackage(), display(job), {
          ids: job.prefixIds,
          marks: { range: job.range, properties: job.properties },
        });
    } else plan.commit(plan.ops(0, plan.ids.length, before));
    finishCapture(job, session.part() !== before);
    revision = session.packageRevision();
    if (redoBase) redoBase = session.currentPackage();
    if (jobs.length || session.part() === before) refresh();
    if (!jobs.length) shown = undefined;
    if (!jobs.length && input) {
      const pending = [...earlierInput, input];
      input = undefined;
      earlierInput.length = 0;
      captures.follow(pendingUndo);
      for (const step of pending) {
        const before = session.packageRevision();
        replay(step);
        if (step === pending.at(-1)) finishCapture(step, session.packageRevision() !== before);
        else captures.capture(step);
      }
      if (redoInputs.length) {
        // A split or a paste mints real ids only in the live part.
        redoSelection = host.selection();
        redoBase = session.currentPackage();
      }
    }
  }

  function drive(deadline: number) {
    if (driving || !jobs.length) return;
    stopTimer();
    driving = true;
    try {
      do {
        if (session.packageRevision() !== revision) {
          cancel();
          host.paint();
          return;
        }
        const job = jobs[0]!;
        const work = (job.work ??= prepare(job));
        withFieldResultsMode(job.mode, () => {
          do {
            if (work.next().done) return;
          } while (host.now() < deadline);
        });
      } while (jobs.length && host.now() < deadline);
      schedule();
    } catch (error) {
      cancel(error);
      host.paint();
      throw error;
    } finally {
      driving = false;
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

  function start(plan: RangeFormat): boolean {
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
      !host.eligible() ||
      readDocumentProtection(session.settingsRoot()).enforced
    )
      return false;
    const before = session.part();
    const range = host.selection();
    const prior = jobs.at(-1);
    if (prior ? !sameSelection(prior) : !wholeBodyRemoval(before, range)) return false;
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
    if (!first.length) return false;
    const short = createBodyFormatDraft(session.currentPackage(), leading.part);
    if (!short.apply(first)) return false;
    const prefix = short.part();
    const pages = previewPages(prefix);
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
    if (action?.command === 'cut' && (input || !sameSelection(job))) return false;
    // Keep an intervening save or clipboard read at the preceding edit.
    // Other consecutive typing coalesces as it does in the type buffer.
    const merge =
      !!input && !input.action && !input.moves.length && !action && !captures.requested(input);
    if (merge) text = input!.text + text;
    const before = host.selection();
    const previous = merge ? earlierInput.at(-1) : input;
    const next = previewInput(session.currentPackage(), job, before, previous, text, action);
    if (!next) return false;
    const page = host.preview(next.part);
    const layout = next.tailStart
      ? withTrailingParagraphs(display(job), page, next.tailStart)
      : next.keepTail
        ? withLeadingPages(page.pages.slice(0, Math.max(1, page.pages.length - 1)))
        : page;
    if (!layout) return false;
    if (!merge && input) earlierInput.push(input);
    input = {
      ...next,
      moves: [],
      before,
      text,
      action,
      layout,
    };
    clearRedo();
    refresh();
    return true;
  }
  function flush() {
    if (!jobs.length || driving) return;
    if (host.opening()) host.completeOpening();
    drive(Infinity);
  }

  return {
    start,
    replace,
    follow(command: InputCommand, replay: () => void) {
      if (
        (command === 'deleteBackward' || command === 'deleteForward') &&
        gesture !== host.surface()
      )
        return false;
      return replace('', { command, replay });
    },
    paste(text: string, html: string | null, replay: () => void) {
      return gesture === host.surface() && replace('', { command: 'paste', text, html, replay });
    },
    pending: () => jobs.length > 0,
    canUndo: () => !!displayedJob(),
    canRedo: () => (pendingUndo || canRedo() ? true : jobs.length ? false : undefined),
    beforeCommit() {
      if (!driving) {
        flush();
        clearRedo();
      }
    },
    canCopy: () => !pendingUndo && !input && jobs.length > 0 && sameSelection(jobs.at(-1)!),
    selected: () => input?.before,
    pageCount: () => displayedInput()?.layout.pages.length,
    moveInput(
      move: (layout: SemanticLayout, caret: SemanticSelection) => SemanticSelection | null,
      replay: () => void
    ) {
      if (!input || pendingUndo || driving || session.packageRevision() !== revision) return false;
      const next = move(input.layout, input.caret);
      if (!next) return false;
      input.caret = next;
      input.moves.push(replay);
      host.paint();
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
    range(format?: 'run') {
      const job = jobs.at(-1);
      if (!job && selectingDuringOpen() && order()!.length >= 4096) {
        const { anchor, head } = host.selection();
        return { from: anchor, to: head };
      }
      if (input || pendingUndo || !job || gesture !== host.surface() || driving) return null;
      if (!sameSelection(job)) return format === 'run' ? localRange(job) : null;
      const { anchor, head } = job.range;
      return anchor.paragraphId === job.plan.ids[0]
        ? { from: anchor, to: head }
        : { from: head, to: anchor };
    },
    interim: firstScreen,
    restored(revision = session.packageRevision()) {
      if (history.length) restoring = revision;
    },
    flush,
    cancel,
    history(direction: 'undo' | 'redo') {
      if (driving) return false;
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
        if (captures.requested(input ?? jobs.at(-1)!)) {
          pendingUndo = {};
          refresh();
          return true;
        }
        redoBase = session.currentPackage();
        if (input) {
          redoInputs.push(input);
          input = earlierInput.pop();
        } else {
          undone.push(jobs.pop()!);
          if (!jobs.length) stopTimer();
        }
      } else if (direction === 'redo' && canRedo()) {
        revision = session.packageRevision();
        const job = undone.pop();
        if (job) {
          host.select(job.range);
          jobs.push(job);
        } else {
          const pending = redoInputs.pop()!;
          host.select(redoSelection ?? pending.before);
          if (!jobs.length) {
            driving = true;
            try {
              replay(pending);
              if (redoInputs.length) {
                redoSelection = host.selection();
                redoBase = session.currentPackage();
              } else clearRedo();
            } finally {
              driving = false;
            }
            return true;
          }
          if (input) earlierInput.push(input);
          input = pending;
        }
        if (!undone.length && !redoInputs.length) clearRedo();
      } else return direction === 'redo' && !!jobs.length;
      refresh();
      return true;
    },
  };
}
