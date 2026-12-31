/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * One element for one content control in run content (`w:sdt`, CT_SdtRun, ECMA-376 Part 1
 * §17.5.2.31).
 *
 * Each character of such a control holds its own copy of the control's properties (`w:sdtPr`,
 * CT_SdtPr, §17.5.2.38). Setting a value also writes the properties that repeat it, such as
 * `w:lastValue` (§17.5.2.15). Two participants who suggest a value at the same time therefore
 * leave characters of one control with different properties. Read apart, they are several
 * controls with one `w:id`, which must be unique (§17.5.2.18).
 *
 * So the characters that stand together in one control show one copy of the properties: the copy
 * of the last text that no tracked change deletes, because that text is the value shown last. A
 * copy that calls its text placeholder text (`w:showingPlcHdr`, §17.5.2.39) is taken only when
 * no other one is there: typing replaces placeholder text whole, and would delete a value.
 *
 * The rule reads shared state only, so every replica takes the same copy. A local edit does not
 * write it to the characters that hold another one (`keepStoredWrappers`), so an undo of one
 * suggestion leaves the other one with its own properties.
 *
 * A comment around one of two values can keep a mark inside the control and a mark in front of
 * it. When somebody then replaces both values, the inner mark stands apart from the new value,
 * as a second control that holds no content. Such marks show outside the control. Marks that
 * stand between two parts of one control show inside it, so the parts stay one control.
 */
import { WML_NAMESPACE_URI, type OoxmlElement } from '@docx-editor.dev/core/store';
import type { LogicalId } from './identity.ts';
import { embedPlaceholder } from './node-shapes.ts';
import type { ElementShell, LinearAttributes, LinearItem } from './paragraph-linear.ts';
import type { DocumentRegistry } from './registry.ts';

const DELETIONS: ReadonlySet<string> = new Set(['del', 'moveFrom']);

const isWml = (shell: ElementShell, name: string): boolean =>
  shell.namespaceUri === WML_NAMESPACE_URI && shell.localName === name;

const isStruck = (wrap: readonly ElementShell[]): boolean =>
  wrap.some((shell) => shell.namespaceUri === WML_NAMESPACE_URI && DELETIONS.has(shell.localName));

/** Whether a control's properties say that its content is placeholder text. */
function isPrompt(control: ElementShell): boolean {
  return control.children.some(
    (child) =>
      child.kind !== 'textValue' &&
      isWml(child, 'sdtPr') &&
      child.children.some((flag) => flag.kind !== 'textValue' && isWml(flag, 'showingPlcHdr'))
  );
}

/** A wrapper element, and the stored value that it was read from. */
interface StoredShell {
  readonly shell: ElementShell;
  readonly signature: string;
}

/** One copy of a control's properties, and how well it stands for the control. */
interface Copy extends StoredShell {
  /**
   * The copy's content element (`w:sdtContent`, §17.5.2.36). A control has one at most, and two
   * copies can store its ID in two ways after somebody split the paragraph.
   */
  readonly content: StoredShell | null;
  readonly rank: number;
}

/** A shown value ranks over deleted text, marks and empty elements, and over a placeholder. */
function rankOf(wrap: readonly ElementShell[], isValue: boolean, shell: ElementShell): number {
  return (isValue && !isStruck(wrap) ? 2 : 0) + (isPrompt(shell) ? 0 : 1);
}

/** Text or a checkbox symbol (`w:sym`, §17.3.3.30). A comment mark in a control is no value. */
const isValue = (item: LinearItem): boolean =>
  item.kind === 'char' ||
  (item.kind === 'embed' && item.node.kind !== 'textValue' && isWml(item.node, 'sym'));

const controlAt = (wrap: readonly ElementShell[], id: string): number =>
  wrap.findIndex((shell) => shell.id === id && isWml(shell, 'sdt'));

/** The content element of a control at `index` of a wrapper list, if it stands there. */
function contentAt({ wrap, wrapSignatures }: LinearAttributes, index: number): StoredShell | null {
  const shell = wrap[index];
  const signature = wrapSignatures?.[index];
  return shell && signature !== undefined && isWml(shell, 'sdtContent')
    ? { shell, signature }
    : null;
}

/** Characters that stand together in one control and hold different copies of its properties. */
export interface DividedControl {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  /** The copy that every one of them shows. */
  readonly shown: StoredShell & { readonly content: StoredShell | null };
}

/** The controls whose characters hold different copies of the properties, outer ones first. */
export function dividedControls<Item>(
  items: readonly Item[],
  attributesOf: (item: Item) => LinearAttributes,
  holdsValue: (item: Item) => boolean
): readonly DividedControl[] {
  const found: DividedControl[] = [];
  const open = new Map<string, { start: number; best: Copy; divided: boolean }>();
  const close = (id: string, end: number): void => {
    const { start, best, divided } = open.get(id)!;
    open.delete(id);
    if (divided) found.push({ id, start, end, shown: best });
  };
  let previous: LinearAttributes | null = null;
  let previousValue = false;
  items.forEach((item, at) => {
    const attributes = attributesOf(item);
    const { wrap, wrapSignatures } = attributes;
    // The characters of one run share their attributes, so each run is read once.
    const same = attributes === previous;
    if (same && (previousValue || wrap.length === 0)) return;
    const value = holdsValue(item);
    if (same && !value) return;
    previous = attributes;
    previousValue = value;
    for (const id of [...open.keys()]) if (controlAt(wrap, id) < 0) close(id, at);
    wrap.forEach((shell, index) => {
      const signature = wrapSignatures?.[index];
      if (signature === undefined || !isWml(shell, 'sdt')) return;
      const rank = rankOf(wrap, value, shell);
      const copy: Copy = { shell, signature, content: contentAt(attributes, index + 1), rank };
      const span = open.get(shell.id);
      if (!span) open.set(shell.id, { start: at, best: copy, divided: false });
      else {
        span.divided ||= signature !== span.best.signature;
        if (copy.rank >= span.best.rank) span.best = copy;
      }
    });
  });
  for (const id of [...open.keys()]) close(id, items.length);
  return found;
}

// The marks of comments (§17.13.4.3 to §17.13.4.5) and bookmarks (§17.13.6.1, §17.13.6.2).
const MARKS: ReadonlySet<string> = new Set([
  'commentRangeStart',
  'commentRangeEnd',
  'commentReference',
  'bookmarkStart',
  'bookmarkEnd',
]);
const isMark = (item: LinearItem): boolean =>
  item.kind === 'embed' &&
  item.node.kind !== 'textValue' &&
  item.node.namespaceUri === WML_NAMESPACE_URI &&
  MARKS.has(item.node.localName);

/**
 * The stand-in for an embedded node, with the name of a node that the rules here read. A reader
 * that needs only positions and IDs then sees the same elements as the editor.
 */
export function embedStandIn(registry: DocumentRegistry, id: LogicalId): OoxmlElement {
  const standIn = embedPlaceholder(id);
  const record = registry.record(id);
  if (!record || !('localName' in record) || record.namespaceUri !== WML_NAMESPACE_URI)
    return standIn;
  const { namespaceUri, localName } = record;
  if (localName !== 'sym' && !MARKS.has(localName)) return standIn;
  return Object.freeze({ ...standIn, namespaceUri, localName }) as OoxmlElement;
}

/** One stretch of characters that stand together in a control. */
interface Span {
  readonly id: string;
  readonly start: number;
  end: number;
  marksOnly: boolean;
}

/** `items`, with marks that stand between two parts of one control inside of it. */
function encloseMarks(items: readonly LinearItem[]): readonly LinearItem[] {
  let next: LinearItem[] | null = null;
  // The last character of each control that only marks have followed since.
  const ended = new Map<string, number>();
  items.forEach((item, at) => {
    const { wrap } = item.attributes;
    if (wrap.length === 0 && ended.size === 0) return;
    for (const shell of wrap) {
      if (!isWml(shell, 'sdt')) continue;
      const last = ended.get(shell.id);
      if (last !== undefined && last < at - 1) {
        const around = (next ??= items.slice())[last]!.attributes;
        const inside = next
          .slice(last + 1, at)
          .map((mark) => withControl(mark, around, wrap, shell.id));
        if (inside.every((mark) => mark !== null)) next.splice(last + 1, inside.length, ...inside);
      }
      ended.set(shell.id, at);
    }
    if (!isMark(item)) for (const [id, last] of ended) if (last < at) ended.delete(id);
  });
  return next ?? items;
}

/**
 * `item` in the control `id` that both `around` and `after` stand in, or null when another
 * element holds it. An element that holds the whole control, such as a link (`w:hyperlink`,
 * CT_Hyperlink, §17.16.22), holds the mark too.
 */
function withControl(
  item: LinearItem,
  around: LinearAttributes,
  after: readonly ElementShell[],
  id: string
): LinearItem | null {
  const { attributes } = item;
  const { wrap, wrapSignatures } = attributes;
  if (!wrapSignatures || !around.wrapSignatures) return null;
  const index = controlAt(around.wrap, id);
  const count = contentAt(around, index + 1) ? 2 : 1;
  let shared = 0;
  while (shared < index && wrap[shared]?.id === around.wrap[shared]!.id) shared += 1;
  if (shared < index) {
    if (wrap.length > shared) return null;
    if (around.wrap.slice(0, index).some((shell, at) => shell.id !== after[at]?.id)) return null;
  }
  const put = <T>(own: readonly T[], from: readonly T[]): readonly T[] =>
    Object.freeze([
      ...own.slice(0, shared),
      ...from.slice(shared, index + count),
      ...own.slice(shared),
    ]);
  return {
    ...item,
    attributes: Object.freeze({
      ...attributes,
      wrap: put(wrap, around.wrap),
      wrapSignatures: put(wrapSignatures, around.wrapSignatures),
    }),
  } as LinearItem;
}

/** `items`, with marks that stand apart from the content of their control outside of it. */
function releaseMarks(items: readonly LinearItem[]): readonly LinearItem[] {
  const spans: Span[] = [];
  const open = new Map<string, Span>();
  const holding = new Set<string>();
  items.forEach((item, at) => {
    const { wrap } = item.attributes;
    if (wrap.length === 0 && open.size === 0) return;
    for (const id of [...open.keys()]) if (controlAt(wrap, id) < 0) open.delete(id);
    const mark = isMark(item);
    for (const shell of wrap) {
      if (!isWml(shell, 'sdt')) continue;
      let span = open.get(shell.id);
      if (!span) {
        span = { id: shell.id, start: at, end: at, marksOnly: true };
        open.set(shell.id, span);
        spans.push(span);
      }
      span.end = at + 1;
      span.marksOnly &&= mark;
      if (!mark) holding.add(shell.id);
    }
  });
  const apart = spans.filter(({ id, marksOnly }) => marksOnly && holding.has(id));
  if (apart.length === 0) return items;
  const next = items.slice();
  for (const { id, start, end } of apart)
    for (let at = start; at < end; at += 1) {
      const item = next[at]!;
      next[at] = { ...item, attributes: withoutControl(item.attributes, id) } as LinearItem;
    }
  return next;
}

function withoutControl(attributes: LinearAttributes, id: string): LinearAttributes {
  const index = controlAt(attributes.wrap, id);
  const count = contentAt(attributes, index + 1) ? 2 : 1;
  const outside = (_: unknown, at: number): boolean => at < index || at >= index + count;
  const { wrapSignatures } = attributes;
  return Object.freeze({
    ...attributes,
    wrap: Object.freeze(attributes.wrap.filter(outside)),
    ...(wrapSignatures && { wrapSignatures: Object.freeze(wrapSignatures.filter(outside)) }),
  });
}

/** The items with one copy of the properties per control. Answers `items` itself when they agree. */
export function agreeControlProperties(shown: readonly LinearItem[]): readonly LinearItem[] {
  const items = releaseMarks(encloseMarks(shown));
  const divided = dividedControls(items, ({ attributes }) => attributes, isValue);
  if (divided.length === 0) return items;
  const next = items.slice();
  for (const { id, start, end, shown } of divided) {
    const agreed = new Map<LinearAttributes, LinearAttributes>();
    for (let at = start; at < end; at += 1) {
      const item = next[at]!;
      let attributes = agreed.get(item.attributes);
      if (!attributes) {
        attributes = withCopy(item.attributes, id, shown);
        agreed.set(item.attributes, attributes);
      }
      if (attributes !== item.attributes) next[at] = { ...item, attributes } as LinearItem;
    }
  }
  return next;
}

function withCopy(
  attributes: LinearAttributes,
  id: string,
  shown: DividedControl['shown']
): LinearAttributes {
  const index = controlAt(attributes.wrap, id);
  const signatures = attributes.wrapSignatures;
  if (index < 0 || !signatures || signatures[index] === shown.signature) return attributes;
  const content = contentAt(attributes, index + 1) && shown.content;
  const copyAt = (at: number): StoredShell | null =>
    at === index ? shown : at === index + 1 ? content : null;
  return Object.freeze({
    ...attributes,
    wrap: Object.freeze(attributes.wrap.map((own, at) => copyAt(at)?.shell ?? own)),
    wrapSignatures: Object.freeze(signatures.map((own, at) => copyAt(at)?.signature ?? own)),
  });
}
