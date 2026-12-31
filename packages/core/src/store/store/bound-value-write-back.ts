// A two-way bound content control writes its value back to the store node it is bound to.
//
// `w:dataBinding` (ECMA-376 Part 1, §17.5.2.6; `CT_DataBinding`) maps a control to one node of a
// custom XML data part or a document-property part. The node holds the control's value, and
// the control's content is its rendering. The open pass (`bound-content-refresh.ts`) renders
// the node into the control. This pass is the other direction: after a transaction edits a
// bound plain text (`w:text`, §17.5.2.44), check box, date (§17.5.2.7), combo box (§17.5.2.5)
// or drop-down list (§17.5.2.15) control, it writes the control's value into the node, and then
// renders the node into every other control bound to the same node.
//
// The pass runs inside the transaction, so the store write, the body edit and the sibling
// refresh are one revision and one undo step, and collaboration carries them together.
//
// A binding that does not resolve is not connected (§17.5.2.6): the store has no such part, the
// XPath is outside the supported shape, or no node matches. The edit then changes the control
// only, and the binding stays as the file wrote it. A node with element children cannot hold
// one string, so it is not written either.
//
// The stored value: the control's text for plain text, with each line break as U+000A; `true`
// or `false` for a check box; the list item's `w:value` for a list control when the text is one
// of its items, else the text; an empty string while the control shows its placeholder. A date
// control follows `w:storeMappedDataAs` (§17.5.2.40; `ST_SdtDateMappingType`, §17.18.76): `text`
// (the default) stores the displayed text, `date` an `xsd:date`, `dateTime` an `xsd:dateTime`:
// the local midnight of the day, at the zone offset the store already used (`bound-date-time.ts`).

import {
  controlAccessProperties,
  contentControlsIn,
  contentControlTextOf,
  isValueBoundKind,
  type ContentControlProperties,
} from '../package/content-control-nodes.ts';
import { placeholderTextOf } from '../package/building-blocks.ts';
import {
  bindingStoreParts,
  bindingStores,
  bindingTargetValue,
  boundTargetOf,
  elementWithBoundValue,
  MAX_BOUND_VALUE_LENGTH,
} from '../package/custom-xml-binding.ts';
import {
  cachedUniqueNode,
  createNodeIdAllocator,
  findNode,
  replaceNode,
} from '../package/ooxml-edit.ts';
import { mintStates, partIndexes } from '../package/ooxml-index-storage.ts';
import { forgetChangedParts } from './split-cut-tracker.ts';
import { withPart, type OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import {
  boundStoryPartNames,
  controlShowsBoundValue,
  refreshBoundContentControls,
} from './bound-content-refresh.ts';
import { parseIsoDate } from './content-control-dates.ts';
import { dateTimeForDay } from './bound-date-time.ts';

/** A date control's store value and `w:fullDate` before the edit, for its zone offset. */
interface PreviousDateValue {
  readonly stored: string | null;
  readonly fullDate?: string;
}

/** The value a two-way control stores, or null when it has none this pass can state. */
export function storedValueOfControl(
  control: OoxmlNode,
  properties: ContentControlProperties,
  previous?: PreviousDateValue
): string | null {
  if (properties.showingPlaceholder) return '';
  const text = contentControlTextOf(control, '\n');
  switch (properties.type) {
    case 'plainText':
      return text;
    case 'checkbox':
      return properties.checkbox ? String(properties.checkbox.checked) : null;
    case 'comboBox':
    case 'dropDownList': {
      const item = properties.listItems.find((candidate) => candidate.displayText === text);
      return item ? item.value : text;
    }
    case 'date': {
      const mode = properties.date?.storeMappedDataAs ?? 'text';
      if (mode !== 'date' && mode !== 'dateTime') return text;
      const full = properties.date?.fullDate;
      const day = full && parseIsoDate(full) ? full.slice(0, 10) : null;
      // A date the control cannot state keeps the text, so the store never loses the value.
      if (!day) return text;
      return mode === 'date' ? day : dateTimeForDay(day, previous);
    }
    default:
      return null;
  }
}

interface TwoWayControl {
  readonly node: OoxmlElement;
  readonly properties: ContentControlProperties;
  /** `w:fullDate` of the control before the transaction, for a date control. */
  readonly previousFullDate?: string;
}

/** The two-way bound controls in a story part. */
function twoWayControlsIn(root: OoxmlNode): TwoWayControl[] {
  const found: TwoWayControl[] = [];
  for (const entry of contentControlsIn(root)) {
    const properties = controlAccessProperties(entry.node);
    if (!properties.dataBinding || !isValueBoundKind(properties.type)) continue;
    found.push({ node: entry.node as OoxmlElement, properties });
  }
  return found;
}

/**
 * Whether the ids of `previous` can be read as unique, from the index the edit moved to `part`.
 *
 * This infers the move. It does not record it: `previous` has no index left, both roots share
 * one edit lineage, and the index of `part` shows no repeated id. A moved index keeps its mark
 * of repeated ids. Published trees have unique ids: reading a file assigns them, an edit mints
 * new ones against the whole part, and a package from another participant is checked. So the
 * inference only has to reject roots from outside an edit. A move between table cells can also
 * mark unique ids as repeated, which is a safe answer.
 */
function movedUniqueIndex(previous: OoxmlPart, part: OoxmlPart): boolean {
  const lineage = mintStates.get(previous.root);
  return (
    !partIndexes.has(previous.root) &&
    lineage !== undefined &&
    lineage === mintStates.get(part.root) &&
    cachedUniqueNode(part.root, part.root.id) !== undefined
  );
}

/**
 * Reads the node each of `controls` had in the part before the transaction, by id.
 *
 * The edit moved the node index to the new root, so `findNode` on the old root walks the whole
 * part to build another. With unique ids, the old root's control list holds the same nodes and
 * is already in memory. Only the ids of `controls` are kept from it. `findNode` still answers
 * when the ids are not known to be unique, and for a control that is not in the list: one the
 * transaction created, or one past the list's depth or count limit.
 */
function previousControlReader(
  previous: OoxmlPart | undefined,
  part: OoxmlPart,
  controls: readonly TwoWayControl[]
): (id: string) => OoxmlNode | null {
  if (!previous) return () => null;
  if (!movedUniqueIndex(previous, part)) return (id) => findNode(previous, id);
  const earlier = new Map<string, OoxmlNode | null>();
  for (const { node } of controls) earlier.set(node.id, null);
  for (const { node } of contentControlsIn(previous.root)) {
    // The first node with an id answers, as `findNode` does.
    if (earlier.get(node.id) === null) earlier.set(node.id, node);
  }
  return (id) => earlier.get(id) ?? findNode(previous, id);
}

/** The two-way bound controls this transaction created or changed. */
function editedControls(
  before: OoxmlPackage,
  after: OoxmlPackage,
  touched: ReadonlySet<string>
): TwoWayControl[] {
  const edited: TwoWayControl[] = [];
  for (const name of touched) {
    const part = after.parts.get(name);
    const previous = before.parts.get(name);
    if (!part || part === previous) continue;
    const controls = twoWayControlsIn(part.root);
    if (controls.length === 0) continue;
    // A text edit or a split outside every control hands the old root's list to the new root.
    if (previous && contentControlsIn(previous.root) === contentControlsIn(part.root)) continue;
    const previousControl = previousControlReader(previous, part, controls);
    for (const control of controls) {
      // Structural sharing: a control the ops did not reach is the same object as before.
      const earlier = previousControl(control.node.id);
      if (earlier === control.node) continue;
      const fullDate =
        earlier && earlier.kind === 'contentControl'
          ? controlAccessProperties(earlier).date?.fullDate
          : undefined;
      edited.push(fullDate === undefined ? control : { ...control, previousFullDate: fullDate });
    }
  }
  return edited;
}

/** The store value a bound dateTime control held before the edit, with its old `w:fullDate`. */
function previousDateValue(
  pkg: OoxmlPackage,
  properties: ContentControlProperties,
  fullDate: string | undefined
): PreviousDateValue | undefined {
  if (properties.type !== 'date' || properties.date?.storeMappedDataAs !== 'dateTime') return;
  if (fullDate === undefined) return;
  const target = boundTargetOf(bindingStores(pkg), properties.dataBinding!);
  return { stored: target ? bindingTargetValue(target) : null, fullDate };
}

/** Write `value` to the node `binding` resolves to. Returns the key written, or null. */
function writeStoreValue(
  pkg: OoxmlPackage,
  storeParts: ReadonlyMap<string, string>,
  binding: NonNullable<ContentControlProperties['dataBinding']>,
  value: string
): { readonly pkg: OoxmlPackage; readonly key: string } | null {
  if (value.length > MAX_BOUND_VALUE_LENGTH) return null;
  // Read the stores again for each write: an earlier write replaced its store root.
  const target = boundTargetOf(bindingStores(pkg), binding);
  if (!target) return null;
  const id = binding.storeItemID!.trim().toUpperCase();
  const storePart = pkg.parts.get(storeParts.get(id) ?? '');
  if (!storePart) return null;
  const key = `${id}#${target.element.id}`;
  if (bindingTargetValue(target) === value) return { pkg, key };
  const element = elementWithBoundValue(target, value, createNodeIdAllocator(storePart)());
  if (!element) return null;
  const replaced = replaceNode(storePart, target.element.id, element);
  return replaced.ok ? { pkg: withPart(pkg, replaced.part), key } : null;
}

/** Every other control bound to a written node renders the new value. */
function refreshSiblings(
  pkg: OoxmlPackage,
  written: ReadonlySet<string>,
  skip: ReadonlySet<string>
): OoxmlPackage {
  let next = pkg;
  const stores = bindingStores(next);
  for (const name of boundStoryPartNames(next)) {
    const part = next.parts.get(name);
    if (!part) continue;
    const siblings = twoWayControlsIn(part.root).filter((control) => {
      if (skip.has(control.node.id)) return false;
      const binding = control.properties.dataBinding!;
      const target = boundTargetOf(stores, binding);
      const id = binding.storeItemID?.trim().toUpperCase();
      return target !== null && written.has(`${id}#${target.element.id}`);
    });
    if (siblings.length === 0) continue;
    const refreshed = refreshBoundContentControls(
      part,
      stores,
      siblings.map((control) => control.node),
      (docPart) => placeholderTextOf(pkg, docPart)
    );
    if (refreshed !== part) next = withPart(next, refreshed);
  }
  return next;
}

/**
 * The package with every two-way bound control's store node holding the value the control
 * shows, for a control whose content no longer shows its store value.
 *
 * Collaboration merges a control's text and its store node as separate shared values, so
 * concurrent edits to one control can merge the text one way and the store another. Each
 * participant runs this on the package it materializes, so all of them derive the same store
 * from the same merged text. The first control in document order wins when two controls bound
 * to one node disagree, and the others then show its value. A value the control cannot place
 * or show is left as it is.
 *
 * @returns `pkg` itself when every control already shows its store value.
 */
export function reconcileBoundStores(pkg: OoxmlPackage): OoxmlPackage {
  const storeParts = bindingStoreParts(pkg);
  if (storeParts.size === 0) return pkg;
  let next = pkg;
  const written = new Set<string>();
  const writers = new Set<string>();
  const seen = new Set<string>();
  for (const name of boundStoryPartNames(pkg)) {
    const part = pkg.parts.get(name);
    if (!part) continue;
    for (const { node, properties } of twoWayControlsIn(part.root)) {
      const binding = properties.dataBinding!;
      const target = boundTargetOf(bindingStores(next), binding);
      if (!target) continue;
      const key = `${binding.storeItemID!.trim().toUpperCase()}#${target.element.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const current = bindingTargetValue(target);
      if (current === null || controlShowsBoundValue(node, current) !== false) continue;
      const value = storedValueOfControl(node, properties);
      if (value === null) continue;
      const result = writeStoreValue(next, storeParts, binding, value);
      if (!result) continue;
      next = result.pkg;
      written.add(result.key);
      writers.add(node.id);
    }
  }
  return written.size === 0 ? pkg : refreshSiblings(next, written, writers);
}

/**
 * `after` with each two-way bound control the transaction edited written back to its store
 * node, and every other control bound to a written node showing the new value.
 *
 * @param before - The package the transaction started from.
 * @param after - The package after the transaction's ops.
 * @param touched - The parts the ops changed.
 * @returns `after` itself when nothing is written.
 */
export function writeBackBoundValues(
  before: OoxmlPackage,
  after: OoxmlPackage,
  touched: ReadonlySet<string>
): OoxmlPackage {
  const edited = editedControls(before, after, touched);
  if (edited.length === 0) return after;
  const storeParts = bindingStoreParts(after);
  if (storeParts.size === 0) return after;
  let next = after;
  const written = new Set<string>();
  for (const { node, properties, previousFullDate } of edited) {
    const value = storedValueOfControl(
      node,
      properties,
      previousDateValue(next, properties, previousFullDate)
    );
    if (value === null) continue;
    const result = writeStoreValue(next, storeParts, properties.dataBinding!, value);
    if (!result) continue;
    next = result.pkg;
    written.add(result.key);
  }
  if (written.size === 0) return next;
  return refreshSiblings(next, written, new Set(edited.map((control) => control.node.id)));
}

/** What the write-back pass changed in one transaction. */
export interface BoundWriteBack {
  readonly pkg: OoxmlPackage;
  /** Every part the pass changed. */
  readonly changed: readonly string[];
  /** The pass changed story content: a sibling control no op reported as dirty. */
  readonly storyChanged: boolean;
  /** The pass changed a part other than the transaction's story part. */
  readonly shellWritten: boolean;
}

/** Run {@link writeBackBoundValues} for a transaction, or null when it changes nothing. */
export function boundWriteBack(
  before: OoxmlPackage,
  working: OoxmlPackage,
  touched: ReadonlySet<string>,
  storyPartName: string
): BoundWriteBack | null {
  const pkg = writeBackBoundValues(before, working, touched);
  if (pkg === working) return null;
  const changed = forgetChangedParts(working, pkg);
  const stories = boundStoryPartNames(pkg);
  return {
    pkg,
    changed,
    storyChanged: changed.some((name) => stories.includes(name)),
    shellWritten: changed.some((name) => name !== storyPartName),
  };
}

/**
 * The stores whose last committed transaction wrote a part beyond their story: the store node
 * of a two-way bound control. A package coordinator that copies only the story part back reads
 * this and adopts the whole working package instead.
 */
const boundStoreWrites = new WeakSet<object>();

/** Record whether the store's committing transaction wrote a bound store node. */
export function noteBoundStoreWrite(store: object, written: boolean): void {
  if (written) boundStoreWrites.add(store);
  else boundStoreWrites.delete(store);
}

/** Whether the store's last committed transaction wrote a bound store node. */
export function lastTransactionWroteBoundStore(store: object): boolean {
  return boundStoreWrites.has(store);
}
