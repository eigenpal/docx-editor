// A content control's value, and text at an edge of its content, as TRACKED changes.
//
// A dropdown, combo box, date picker or checkbox shows its value as text and records it in its
// properties (`w:lastValue`, `w:fullDate`, `w14:checked`). Suggesting a new value strikes the
// shown text and inserts the new text inside the control, the same pair typing over a selection
// writes, and moves the recorded state to the new value. Properties have no tracked form, so a
// decision on the pair re-derives the state (`content-control-decision-state.ts`).

import { runWithoutJournalCapture } from '../package/canonical-primitive-capture.ts';
import {
  createNodeIdAllocator,
  findNode,
  parentNodeOf,
  replaceChildren,
  replaceNode,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlParagraphNode,
  OoxmlPart,
} from '../package/ooxml-tree.ts';
import { contentControlPropertiesOf as readControl } from '../package/content-control-nodes.ts';
import {
  decodeCheckboxGlyph,
  isInlineControl,
  isWml,
  withoutPlaceholderStyle,
} from './content-control-checkbox.ts';
import { resolveRevisions } from './tree-op-revisions.ts';
import {
  applySetContentControlValue as applyStructuredValue,
  contentControlEffect,
  textRun,
} from './tree-op-content-controls.ts';
import { soleParagraphOf } from './content-control-value-content.ts';
import { contentControlContentOf, contentControlPropertiesOf, fromEdit } from './tree-op-nodes.ts';
import { namedPlaceholderControl } from './named-placeholder-control.ts';
import { nextRevisionId } from './tree-op-revision-ids.ts';
import { paragraphLength, paragraphOffsetIndex } from './tree-op-segments.ts';
import { isCommentAnchorRun, markerKey } from './retained-range-markers.ts';
import { isRangeMarker } from './tree-op-control-strike.ts';
import { applyDeleteTracked } from './tree-op-tracked-delete.ts';
import { build, copy, insertedRunProperties, revisionAttributes } from './tree-op-tracked.ts';
import { sameEditingMoment } from './tree-op-tracked-adjacency.ts';
import type { RevisionAttributionInput, TreeDocOp, TreeOpResult } from './tree-op-types.ts';

type ValueOp = Extract<TreeDocOp, { op: 'setContentControlValue' }>;
type StringValueWrite = (
  part: OoxmlPart,
  controlId: string,
  value: string,
  options?: EditOptions
) => TreeOpResult;

/**
 * Apply a `setContentControlValue`: written directly, or proposed when it carries a revision.
 * `writeString` is the editor-facing string path; structured values take the automation path.
 */
export function applyContentControlValueOp(
  part: OoxmlPart,
  op: ValueOp,
  options: EditOptions | undefined,
  writeString: StringValueWrite
): TreeOpResult {
  const write = (target: OoxmlPart): TreeOpResult =>
    typeof op.value === 'string'
      ? writeString(target, op.controlId, op.value, options)
      : applyStructuredValue(target, op, options);
  return op.revision
    ? applyTrackedValue(part, op.controlId, op.revision, write, options)
    : write(part);
}

const isElement = (node: OoxmlNode | undefined): node is OoxmlElement =>
  !!node && node.kind !== 'textValue';

/**
 * Where the control's content is edited as text: the paragraph inside a block control with one
 * paragraph, or the control's own content for an inline one. Null for any other shape, which
 * has no single run sequence a strike and an insertion can stand in.
 */
function contentSite(
  part: OoxmlPart,
  control: OoxmlNode
): { container: OoxmlElement; paragraphId: string; start: number; end: number } | null {
  const content = contentControlContentOf(control);
  if (!content) return null;
  if (isInlineControl(part, control.id)) {
    let paragraph = parentNodeOf(part, control.id);
    for (let depth = 0; paragraph && paragraph.kind !== 'paragraph' && depth < 64; depth++)
      paragraph = parentNodeOf(part, paragraph.id);
    if (!paragraph || paragraph.kind !== 'paragraph') return null;
    const span = paragraphOffsetIndex(paragraph).spanOf(control);
    if (!span) return null;
    return { container: content, paragraphId: paragraph.id, start: span.start, end: span.end };
  }
  const only = soleParagraphOf(content);
  if (!only) return null;
  return { container: only, paragraphId: only.id, start: 0, end: paragraphLength(only) };
}

/**
 * The runs a written value put in the control: what the tracked insertion carries. A direct
 * write keeps struck text it found, which the strike already holds, so only live runs count.
 * It also keeps range markers and the run that anchors a comment, and those stay where they are:
 * a second `w:bookmarkStart` (ECMA-376 Part 1, 17.13.6.2) in the insertion would name the same
 * bookmark twice, and a second `w:commentReference` (17.13.4.5) the same comment.
 */
function writtenRuns(part: OoxmlPart, control: OoxmlNode): readonly OoxmlNode[] | null {
  const site = contentSite(part, control);
  if (!site) return null;
  const live = (nodes: readonly OoxmlNode[]): OoxmlNode[] =>
    nodes.flatMap((child) => {
      if (child.kind === 'paragraphProperties' || child.kind === 'textValue') return [];
      if (isRangeMarker(child) || isCommentAnchorRun(child)) return [];
      if (child.kind === 'revisionDelete' || child.kind === 'revisionMoveFrom') return [];
      if (child.kind === 'revisionInsert' || child.kind === 'revisionMoveTo')
        return live(child.children);
      return [child];
    });
  return live(site.container.children);
}

function idsUnder(node: OoxmlNode, into = new Set<string>()): Set<string> {
  into.add(node.id);
  if (node.kind !== 'textValue') for (const child of node.children) idsUnder(child, into);
  return into;
}

/**
 * The written properties, with every node the old properties already held keeping its id.
 * Collaboration addresses a control's properties by those ids, and a fresh id on an unchanged
 * list item reads there as a node it never saw. Only nodes the write added take a new one.
 */
function keepingIds(node: OoxmlNode, known: ReadonlySet<string>, mint: () => string): OoxmlNode {
  const id = known.has(node.id) ? node.id : mint();
  if (node.kind === 'textValue') return { ...node, id };
  return {
    ...node,
    id,
    children: node.children.map((child) => keepingIds(child, known, mint)),
  } as OoxmlNode;
}

/** The text under `nodes`: as it reads before its changes when `original`, else as proposed. */
function textOf(nodes: readonly OoxmlNode[], original: boolean): string {
  let text = '';
  for (const node of nodes) {
    if (node.kind === 'textValue') continue;
    if (node.kind === (original ? 'revisionInsert' : 'revisionDelete')) continue;
    if (node.localName === 't' || node.localName === 'delText')
      text += node.children
        .map((child) => (child.kind === 'textValue' ? child.value : ''))
        .join('');
    else if (node.localName === 'sym') text += decodeCheckboxGlyph(attributeOf(node, 'char')) ?? '';
    else if (node.localName === 'tab') text += '\t';
    else text += textOf(node.children, original);
  }
  return text;
}

/**
 * Choosing again the value the control showed before the author's own pending choice takes
 * that choice back rather than proposing the same value over itself. Toggling a checkbox twice
 * otherwise left a struck box and an inserted box that change nothing. Null when the control
 * holds anyone else's change, or the value differs.
 */
function withdrawnProposal(
  part: OoxmlPart,
  control: OoxmlNode,
  runs: readonly OoxmlNode[],
  revision: RevisionAttributionInput,
  options: EditOptions | undefined
): TreeOpResult | null {
  const site = contentSite(part, control);
  if (!site) return null;
  const wrappers: OoxmlElement[] = [];
  const collect = (node: OoxmlNode, depth: number): void => {
    if (node.kind === 'textValue' || depth > 64) return;
    if (node.kind === 'revisionInsert' || node.kind === 'revisionDelete') wrappers.push(node);
    for (const child of node.children) collect(child, depth + 1);
  };
  collect(site.container, 0);
  if (wrappers.length === 0) return null;
  if (wrappers.some((wrapper) => attributeOf(wrapper, 'author') !== revision.author)) return null;
  if (textOf(site.container.children, true) !== textOf(runs, false)) return null;
  const resolved = resolveRevisions(part, 'reject', undefined, {
    ...options,
    siteNodeIds: wrappers.map((wrapper) => wrapper.id),
  });
  if (!resolved.ok || !resolved.part) return null;
  return {
    ok: true,
    part: resolved.part,
    effect: contentControlEffect(control.id, 'flow-structural'),
  };
}

/**
 * The control without `w:showingPlcHdr` (ECMA-376 Part 1, 17.5.2.39). A deletion over a control
 * that shows its prompt strikes the control whole, and the new value would then sit inside the
 * deletion that removes it. The proposal gives the control a value, so its prompt is struck as
 * content is: from inside. A control around it that holds nothing else shows the same prompt, so
 * it has a value now too.
 */
function withoutPromptFlag(
  part: OoxmlPart,
  control: OoxmlNode,
  options: EditOptions | undefined
): OoxmlPart | null {
  const site = contentSite(part, control);
  let current = part;
  for (let node: OoxmlNode | null = control; node; node = parentNodeOf(part, node.id)) {
    if (node.kind !== 'contentControl') continue;
    const own = node === control ? site : contentSite(part, node);
    // A control around this one holds more, and so does each control around that one.
    if (!sameSite(own, site)) break;
    const properties = contentControlPropertiesOf(node);
    if (!properties || !readControl(node).showingPlaceholder) continue;
    const kept = properties.children.filter(
      (child) => child.kind === 'textValue' || child.localName !== 'showingPlcHdr'
    );
    const cleared = replaceChildren(current, properties.id, kept, options);
    if (!cleared.ok) return null;
    current = cleared.part;
  }
  return current;
}

const sameSite = (a: ReturnType<typeof contentSite>, b: ReturnType<typeof contentSite>): boolean =>
  a?.paragraphId === b?.paragraphId && a?.start === b?.start && a?.end === b?.end;

/** Whether the node holds no content: properties, or a proofing mark (`w:proofErr`, 17.13.8.1). */
const isContentless = (node: OoxmlNode): boolean =>
  node.kind === 'paragraphProperties' || node.kind === 'textValue' || isWml(node, 'proofErr');

/** One end of a range, or the anchor of a comment, as a key that a strike does not change. */
const markerName = (marker: { key: string; end: string }) => `${marker.key}/${marker.end}`;

/**
 * The markers in `children` whose range covers content there, by `markerName`. A range that
 * starts before the children covers them from the first one, and a range that ends after them
 * covers them to the last one.
 */
function coveringMarkers(children: readonly OoxmlNode[]): ReadonlySet<string> {
  const covering = new Set<string>();
  const open = new Map<string, number>();
  let content = 0;
  for (const child of children) {
    const marker = markerKey(child);
    if (!marker) {
      if (!isContentless(child)) content += 1;
    } else if (marker.end === 'start') open.set(marker.key, content);
    else {
      const covers = content > (open.get(marker.key) ?? 0);
      if (covers) covering.add(markerName(marker));
      if (marker.end === 'anchor') continue;
      if (covers) covering.add(markerName({ ...marker, end: 'start' }));
      open.delete(marker.key);
    }
  }
  for (const [key, from] of open)
    if (content > from) covering.add(markerName({ key, end: 'start' }));
  return covering;
}

/** Whether the node holds only struck text: a deletion, or an insertion that is struck whole. */
const isStruck = (node: OoxmlNode): boolean =>
  node.kind === 'revisionDelete' ||
  (node.kind === 'revisionInsert' && node.children.length > 0 && node.children.every(isStruck));

/**
 * `children` with `node` last, but before the range ends and comment anchors that nothing except
 * struck text follows. A direct write puts the value in the same place. The range then still
 * holds the value when the struck text goes, so its comment stays. Only the markers in
 * `covering`, which covered content before the strike, take the value: a range without content
 * would go with the value that a rejection removes.
 */
function beforeTrailingRangeEnds(
  children: readonly OoxmlNode[],
  node: OoxmlNode,
  covering: ReadonlySet<string>
): readonly OoxmlNode[] {
  let at = children.length;
  /** Where each range that covers nothing ends. One that ends outside the children has no entry. */
  const emptyEnds = new Map<string, number>();
  const emptyStarts: { key: string; index: number }[] = [];
  let trailing = true;
  for (let index = children.length - 1; index >= 0; index--) {
    const child = children[index]!;
    const marker = markerKey(child);
    if (!marker) {
      if (!isStruck(child) && !isContentless(child)) trailing = false;
    } else if (covering.has(markerName(marker))) {
      if (marker.end === 'start') trailing = false;
      else if (trailing) at = index;
    } else if (marker.end === 'start') emptyStarts.push({ key: marker.key, index });
    else if (marker.end === 'end') emptyEnds.set(marker.key, index);
  }
  // The place found can still sit inside a range that covered nothing. Last start first.
  for (const { key, index } of emptyStarts)
    if (index < at && (emptyEnds.get(key) ?? at) >= at) at = index;
  return [...children.slice(0, at), node, ...children.slice(at)];
}

/**
 * The control's content with the range markers and comment anchors of its pending insertions
 * beside those insertions. A comment on part of a pending value puts them inside its `w:ins`
 * (CT_RunTrackChange, ECMA-376 Part 1, 17.13.5.18), where the strike leaves them behind the new
 * value. The insertion splits at each marker, and its parts keep one attribution. They are
 * still one change unless the new value lands between them, where a comment on the first part
 * ends.
 */
function withMarkersBesideInsertions(
  part: OoxmlPart,
  container: OoxmlElement,
  options: EditOptions | undefined
): OoxmlPart | null {
  const isMarker = (node: OoxmlNode) => isRangeMarker(node) || isCommentAnchorRun(node);
  const holdsMarker = (node: OoxmlNode): node is OoxmlElement =>
    node.kind === 'revisionInsert' && node.children.some(isMarker);
  if (!container.children.some(holdsMarker)) return part;
  const mint = createNodeIdAllocator(part);
  const split = (insertion: OoxmlElement): OoxmlNode[] => {
    const pieces: OoxmlNode[] = [];
    let held: OoxmlNode[] = [];
    let id: string | null = insertion.id;
    const close = () => {
      if (held.length === 0) return;
      pieces.push({ ...insertion, id: id ?? mint(), children: held } as OoxmlNode);
      id = null;
      held = [];
    };
    for (const child of insertion.children) {
      if (!isMarker(child)) held.push(child);
      else {
        close();
        pieces.push(child);
      }
    }
    close();
    return pieces;
  };
  const next = container.children.flatMap((child) => (holdsMarker(child) ? split(child) : [child]));
  const moved = replaceChildren(part, container.id, next, options);
  return moved.ok ? moved.part : null;
}

function applyTrackedValue(
  part: OoxmlPart,
  controlId: string,
  revision: RevisionAttributionInput,
  write: (target: OoxmlPart) => TreeOpResult,
  options: EditOptions | undefined
): TreeOpResult {
  const control = findNode(part, controlId);
  if (!control || control.kind !== 'contentControl')
    return { ok: false, reason: 'unknown-content-control' };
  const before = readControl(control);
  // A temporary control removes itself once written, so there is no control left to hold
  // the proposal.
  if (before.temporary) return { ok: false, reason: 'unsupported' };
  // The direct write is the single source of the new value and its validation: the proposal
  // takes its runs and its properties, and refuses whatever it refuses. Its tree is dropped, so
  // a shared document must not receive it.
  const written = runWithoutJournalCapture(() => write(part));
  if (!written.ok) return written;
  const target = findNode(written.part, controlId);
  const runs = target && writtenRuns(written.part, target);
  const nextProperties = target && contentControlPropertiesOf(target);
  if (!target || !runs || !nextProperties || !contentSite(part, control))
    return { ok: false, reason: 'unsupported' };
  const withdrawn = withdrawnProposal(part, control, runs, revision, options);
  if (withdrawn) return withdrawn;

  // Strike what the control shows, a prompt included. Dropping the prompt left a rejection
  // nothing to restore, so the control came back empty; struck, it comes back exactly as it
  // was, and the decision shows it as the prompt again (`content-control-decision-state.ts`).
  const heldIds = idsUnder(contentControlPropertiesOf(control)!);
  const unflagged = withoutPromptFlag(part, control, options);
  let current =
    unflagged &&
    withMarkersBesideInsertions(unflagged, contentSite(part, control)!.container, options);
  const shown = current && findNode(current, controlId);
  const site = current && shown && contentSite(current, shown);
  if (!current || !site) return { ok: false, reason: 'unsupported' };
  // Read before the strike, which removes the author's own pending value completely.
  const covering = coveringMarkers(site.container.children);
  if (site.end > site.start) {
    const paragraph = findNode(current, site.paragraphId);
    if (!paragraph || paragraph.kind !== 'paragraph') return { ok: false, reason: 'unsupported' };
    const struck = applyDeleteTracked(current, paragraph, site.start, site.end, revision, options);
    if (!struck.ok) return struck;
    current = struck.part;
  }
  const struckControl = findNode(current, controlId);
  const after = struckControl && contentSite(current, struckControl);
  if (!struckControl || !after) return { ok: false, reason: 'unsupported' };

  const mint = createNodeIdAllocator(current);
  const id = options?.trackedRevisionIds?.mint() ?? nextRevisionId(current)();
  const insertion = build(
    mint(),
    'revisionInsert',
    'ins',
    revisionAttributes(id, revision),
    runs.map((run) => copy(mint, run))
  );
  const inserted = replaceChildren(
    current,
    after.container.id,
    beforeTrailingRangeEnds(after.container.children, insertion, covering),
    options
  );
  if (!inserted.ok) return fromEdit(inserted, contentControlEffect(controlId, 'flow-structural'));
  const oldProperties = contentControlPropertiesOf(findNode(inserted.part, controlId)!);
  if (!oldProperties) return { ok: false, reason: 'unsupported' };
  return fromEdit(
    replaceNode(
      inserted.part,
      oldProperties.id,
      keepingIds(nextProperties, heldIds, mint),
      options
    ),
    contentControlEffect(controlId, 'flow-structural')
  );
}

/**
 * Whether the content is a prompt and nothing else. A control can keep `w:showingPlcHdr` beside
 * a pending change: struck text (`w:del`, ECMA-376 Part 1, 17.5.2.39 and 17.13.5.14), or an
 * insertion next to other text. That content is not only a prompt, and a direct write over it
 * would drop the pending text.
 */
function isWholePrompt(container: OoxmlElement): boolean {
  let inserted = false;
  let plain = false;
  const walk = (node: OoxmlNode, inInsertion: boolean, depth: number): boolean => {
    if (node.kind === 'textValue') return true;
    if (node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom' || depth > 64)
      return false;
    if (node.kind === 'run') {
      if (inInsertion) inserted = true;
      else plain = true;
      return true;
    }
    const within = inInsertion || node.kind === 'revisionInsert' || node.kind === 'revisionMoveTo';
    return node.children.every((child) => walk(child, within, depth + 1));
  };
  return container.children.every((child) => walk(child, false, 0)) && !(inserted && plain);
}

/**
 * The prompt of `controlId` in `paragraphId`, which text typed in suggesting mode strikes and
 * then follows. Null when the control shows no prompt there, removes itself once written
 * (`w:temporary`, ECMA-376 Part 1, 17.5.2.43), or has no single run sequence that can hold the
 * pair.
 */
export function trackedPromptSpan(
  part: OoxmlPart,
  paragraphId: string,
  controlId: string
): { readonly start: number; readonly end: number } | null {
  const prompt = namedPlaceholderControl(part, paragraphId, controlId);
  if (!prompt || readControl(prompt.control).temporary) return null;
  const site = contentSite(part, prompt.control);
  if (site?.paragraphId !== paragraphId || !isWholePrompt(site.container)) return null;
  return { start: site.start, end: site.end };
}

/**
 * Tracked text typed into the control that `op.inside` names while it shows its prompt
 * (`w:showingPlcHdr`, ECMA-376 Part 1, 17.5.2.39). The text is the control's new value, so it is
 * proposed as one: `typed` writes it directly, and the prompt is struck inside the control.
 * Null for any other insertion.
 */
export function trackedTextOverPrompt(
  part: OoxmlPart,
  op: Extract<TreeDocOp, { op: 'insertText' }>,
  options: EditOptions | undefined,
  typed: (target: OoxmlPart, op: TreeDocOp, options?: EditOptions) => TreeOpResult
): TreeOpResult | null {
  const { revision, ...direct } = op;
  if (!revision || op.inside === undefined) return null;
  if (!trackedPromptSpan(part, op.paragraphId, op.inside)) return null;
  const write = (target: OoxmlPart) => typed(target, direct, options);
  return applyTrackedValue(part, op.inside, revision, write, options);
}

/** The first or last run under `nodes`, looking through wrappers, for the face text takes. */
function edgeRun(nodes: readonly OoxmlNode[], last: boolean): OoxmlNode | null {
  for (const node of last ? [...nodes].reverse() : nodes) {
    if (node.kind === 'textValue' || node.kind === 'paragraphProperties') continue;
    if (node.kind === 'run') return node;
    const found = edgeRun(node.children, last);
    if (found) return found;
  }
  return null;
}

const attributeOf = (node: OoxmlElement, localName: string) =>
  node.attributes.find((attribute) => attribute.localName === localName)?.value;

/**
 * Tracked text at the start or end of a control's content, placed INSIDE the control. The
 * general placement gives a boundary offset to the run beside the control, so text meant for
 * the field landed next to it. Null for any other offset, which that placement already puts in
 * the control.
 */
export function trackedTextAtControlEdge(
  part: OoxmlPart,
  paragraph: OoxmlParagraphNode,
  op: Extract<TreeDocOp, { op: 'insertText' }>,
  options: EditOptions | undefined
): TreeOpResult | null {
  const control = op.inside === undefined ? null : findNode(part, op.inside);
  if (!control || control.kind !== 'contentControl' || !op.revision) return null;
  if (readControl(control).showingPlaceholder) return null;
  const site = contentSite(part, control);
  if (!site || site.paragraphId !== paragraph.id) return null;
  const atEnd = op.offset === site.end;
  if (!atEnd && op.offset !== site.start) return null;
  const children = site.container.children;
  const mint = createNodeIdAllocator(part);
  const neighbour = atEnd
    ? children[children.length - 1]
    : children.find((child) => child.kind !== 'paragraphProperties');
  const face = edgeRun(children, atEnd);
  const copied = face ? insertedRunProperties(mint, face)[0] : undefined;
  // Beside a struck prompt the text is a value: it does not take the prompt's character style.
  const properties =
    copied && neighbour?.kind === 'revisionDelete' ? withoutPlaceholderStyle(copied) : copied;
  const run = textRun(mint, op.text, properties);
  // Typing on at the edge of your own insertion from a moment ago extends it.
  const extend =
    isElement(neighbour) &&
    neighbour.kind === 'revisionInsert' &&
    attributeOf(neighbour, 'author') === op.revision.author &&
    sameEditingMoment(attributeOf(neighbour, 'date'), op.revision.date);
  const placed: OoxmlNode = extend
    ? ({
        ...neighbour,
        children: atEnd ? [...neighbour.children, run] : [run, ...neighbour.children],
      } as OoxmlNode)
    : build(
        mint(),
        'revisionInsert',
        'ins',
        revisionAttributes(
          options?.trackedRevisionIds?.mint() ?? nextRevisionId(part)(),
          op.revision
        ),
        [run]
      );
  const next = extend
    ? children.map((child) => (child === neighbour ? placed : child))
    : atEnd
      ? [...children, placed]
      : [
          ...children.filter((child) => child.kind === 'paragraphProperties'),
          placed,
          ...children.filter((child) => child.kind !== 'paragraphProperties'),
        ];
  return fromEdit(
    replaceChildren(part, site.container.id, next, options),
    contentControlEffect(paragraph.id, 'text-local')
  );
}
