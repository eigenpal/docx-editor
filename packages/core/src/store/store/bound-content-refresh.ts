import { designPrompts } from './design-prompts.ts';
import { readOmitsElements } from '../package/ooxml-read-metadata.ts';
// Bound content controls open showing the value of the node they are bound to.
//
// `w:sdtContent` of a control with `w:dataBinding` is a cached rendering of a store node. A
// process that edits the store without re-rendering the body leaves the cache stale, and the
// open has to read the binding again so the control shows what the store holds. The content is
// rebuilt the way a value write builds it (`planValue`), so a refreshed control has the same
// shape as one set through the API: the first run's formatting kept, placeholder state,
// `w:lastValue`, `w:fullDate` and the checkbox state updated with it.
//
// Only the kinds whose value is plain text refresh: plain text controls, combo boxes, dropdowns,
// dates and checkboxes. A rich text control, which a file writes as a control with no type
// element, holds formatted paragraphs that a store string cannot stand for. A value this pass
// cannot place (an unknown dropdown item, a date it cannot read, a text with characters a run
// cannot hold) leaves the cached content as the file wrote it. An empty value shows the
// placeholder the control names, or an empty run when it names none. A date whose stored day
// matches `w:fullDate` keeps the text the file wrote, which follows the control's own language
// and calendar.

import {
  contentControlPropertiesOf as contentControlSummaryOf,
  contentControlTextOf,
  type ContentControlProperties,
} from '../package/content-control-nodes.ts';
import {
  bindingStores,
  boundValueOf,
  MAX_BOUND_VALUE_LENGTH,
} from '../package/custom-xml-binding.ts';
import { createNodeIdAllocator, replaceNode } from '../package/ooxml-edit.ts';
import { storedDateDay } from './bound-date-time.ts';
import { placeholderTextOf } from '../package/building-blocks.ts';
import { withPart, type OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { resolveInternalTarget } from '../package/opc-names.ts';
import { checkboxContent, isInlineControl, isWhitespaceText } from './content-control-checkbox.ts';
import { valueContent } from './content-control-value-content.ts';
import { placeholderRunProperties } from './placeholder-materialize.ts';
import {
  contentWithText,
  editedProperties,
  planValue,
  promptFor,
  textRun,
  type ContentControlValueInput,
  type PlannedValue,
} from './tree-op-content-controls.ts';
import { LINE_BREAK_TEXT } from './tree-op-inline-elements.ts';
import {
  contentControlContentOf,
  contentControlPropertiesOf,
  isContentControlNode,
} from './tree-op-nodes.ts';

/** Bounded like the other open passes: no walk deeper than the tree reader allows. */
const MAX_DEPTH = 96;

const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STORY_RELS = new Set([
  `${OFFICE_REL}/header`,
  `${OFFICE_REL}/footer`,
  `${OFFICE_REL}/footnotes`,
  `${OFFICE_REL}/endnotes`,
]);

function boundControls(
  part: OoxmlPart,
  prompts?: ReturnType<typeof designPrompts>
): OoxmlElement[] {
  // Without w:dataBinding (CT_DataBinding, ECMA-376 Part 1 §17.5.2.6)
  // no content control can read a value from a store.
  const needed = prompts ? ['dataBinding', 'showingPlcHdr'] : ['dataBinding'];
  const root = part.root;
  if (readOmitsElements(root, needed)) return [];
  const found: OoxmlElement[] = [];
  const stack: {
    readonly node: OoxmlNode;
    readonly depth: number;
  }[] = [{ node: root, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    if (node.kind === 'textValue' || depth > MAX_DEPTH) continue;
    // A bound control's content is rebuilt whole, so nothing inside it is visited.
    if (isContentControlNode(node)) {
      const properties = contentControlSummaryOf(node);
      if (prompts && properties.showingPlaceholder && properties.placeholderDocPart)
        prompts.collect(part, node, properties.placeholderDocPart);
      if (properties.dataBinding) {
        found.push(node);
        continue;
      }
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1)
      stack.push({ node: node.children[i]!, depth: depth + 1 });
  }
  return found;
}

/** The value write a store value stands for, or null when the kind does not refresh. */
function inputFor(
  properties: ContentControlProperties,
  raw: string
): ContentControlValueInput | null {
  const text = raw.replace(/\r\n?/g, '\n');
  switch (properties.type) {
    case 'plainText':
      return {
        kind: 'text',
        // A single-line control drops a stored line break; it does not stand in a space.
        text: text.replaceAll('\n', properties.multiLine ? LINE_BREAK_TEXT : ''),
      };
    case 'comboBox': {
      const item = properties.listItems.find((candidate) => candidate.value === text);
      return item ? { kind: 'listItem', value: item.value } : { kind: 'text', text };
    }
    case 'dropDownList':
      return text === '' ? { kind: 'text', text } : { kind: 'listItem', value: text };
    case 'checkbox':
      return text.trim() === '' ? null : { kind: 'text', text };
    case 'date': {
      if (text.trim() === '') return { kind: 'text', text: '' };
      // A dateTime that is the local midnight of the `w:fullDate` day shows that day.
      const day = storedDateDay(text, properties.date?.fullDate);
      return day ? { kind: 'date', iso: day } : null;
    }
    default:
      return null;
  }
}

/** The planned content, or null when the value cannot be placed in this control. */
function planFor(properties: ContentControlProperties, raw: string): PlannedValue | null {
  if (raw.length > MAX_BOUND_VALUE_LENGTH) return null;
  const input = inputFor(properties, raw);
  if (!input) return null;
  // An empty value shows the document's own placeholder when the control names one or
  // already shows one (`w:showingPlcHdr`, ECMA-376 Part 1, §17.5.2.39), and otherwise an empty
  // control: no prompt text stands in for a value the store holds.
  if (input.kind === 'text' && input.text === '')
    return properties.placeholderDocPart !== undefined || properties.showingPlaceholder
      ? { text: promptFor(properties.type), showingPlaceholder: true }
      : { text: '', showingPlaceholder: false };
  if (properties.type === 'checkbox') {
    const checked = parseCheckbox(input.kind === 'text' ? input.text : '');
    if (checked === null) return null;
    const planned = planValue(properties, { kind: 'checkbox', checked });
    return typeof planned === 'string' ? null : planned;
  }
  const planned = planValue(properties, input);
  return typeof planned === 'string' ? null : planned;
}

function parseCheckbox(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return null;
}

function alreadyShows(
  control: OoxmlElement,
  properties: ContentControlProperties,
  planned: PlannedValue
): boolean {
  if (planned.showingPlaceholder) return properties.showingPlaceholder;
  if (properties.showingPlaceholder) return false;
  // The cached date text is in the control's own format, language and calendar.
  if (planned.fullDate !== undefined)
    return properties.date?.fullDate?.slice(0, 10) === planned.fullDate.slice(0, 10);
  if (planned.checked !== undefined && properties.checkbox?.checked !== planned.checked)
    return false;
  // Many files leave `w:lastValue` out; the text then says what the control shows.
  if (
    planned.lastValue !== undefined &&
    properties.lastValue !== undefined &&
    properties.lastValue !== planned.lastValue
  )
    return false;
  return contentControlTextOf(control, LINE_BREAK_TEXT) === planned.text;
}

/**
 * Whether the control already shows the store value `value`. Null when the value cannot be
 * placed in this control, so the two cannot be compared.
 */
export function controlShowsBoundValue(control: OoxmlElement, value: string): boolean | null {
  const properties = contentControlSummaryOf(control);
  const planned = planFor(properties, value);
  return planned ? alreadyShows(control, properties, planned) : null;
}

/** A control that does not show its store value yet, with what the rebuild needs. */
interface PendingRefresh {
  readonly control: OoxmlElement;
  readonly planned: PlannedValue;
  /** Whether the control sits in run content, as {@link isInlineControl} reads it. */
  readonly inline: boolean;
}

/** What `control` needs to show `value`, or null when it shows it or cannot place it. */
function pendingRefresh(
  part: OoxmlPart,
  control: OoxmlElement,
  properties: ContentControlProperties,
  value: string
): PendingRefresh | null {
  const planned = planFor(properties, value);
  if (!planned || alreadyShows(control, properties, planned)) return null;
  return { control, planned, inline: isInlineControl(part, control.id) };
}

/** The prompt text of the glossary block that `w:placeholder/w:docPart` names, if it has one. */
type PlaceholderText = (docPart: string) => string | undefined;

/**
 * The content with its text replaced by the prompt: the text of the block that `w:placeholder`
 * names (ECMA-376 Part 1, §17.5.2.25), else `prompt`. The prompt goes where a value goes, so
 * the paragraph, cell or row that the control holds stays, and so does the run formatting that
 * the next value takes. Null when the content has no place for a value, such as a paragraph
 * beside a table: the control then keeps its content, as it does for any other value. Content
 * that is already empty stays empty. In the main document, the open's placeholder pass fills it.
 */
function placeholderContent(
  control: OoxmlElement,
  content: OoxmlElement | undefined,
  prompt: string,
  nextId: () => string,
  inline: boolean,
  placeholderText?: PlaceholderText
): readonly OoxmlNode[] | null {
  if (!content || content.children.every(isWhitespaceText)) return [];
  const docPart = contentControlSummaryOf(control).placeholderDocPart;
  const text = (docPart === undefined ? undefined : placeholderText?.(docPart)) ?? prompt;
  return valueContent(
    content,
    (face) => textRun(nextId, text, placeholderRunProperties(nextId, face)),
    nextId,
    inline
  );
}

/**
 * `part` with the control rebuilt. Returns `part` itself when the control has no place for the
 * content, or when the rebuilt part is not valid. `nextId` is one allocator for the whole part.
 */
function applyRefresh(
  part: OoxmlPart,
  { control, planned, inline }: PendingRefresh,
  nextId: () => string,
  placeholderText?: PlaceholderText
): OoxmlPart {
  const content = contentControlContentOf(control);
  const children = planned.showingPlaceholder
    ? placeholderContent(control, content, planned.text, nextId, inline, placeholderText)
    : planned.symbol
      ? checkboxContent(content, planned.symbol, planned.text, nextId, inline)
      : contentWithText(content, planned.text, nextId, inline);
  if (!children || !content) return part;
  const sdtPr = contentControlPropertiesOf(control);
  const nextProperties = editedProperties(
    sdtPr,
    {
      showingPlaceholder: planned.showingPlaceholder,
      ...(planned.lastValue === undefined ? {} : { lastValue: planned.lastValue }),
      ...(planned.fullDate === undefined ? {} : { fullDate: planned.fullDate }),
      ...(planned.checked === undefined ? {} : { checked: planned.checked }),
    },
    nextId
  );
  const rebuilt = {
    ...control,
    children: control.children.map((child) =>
      child.id === content.id
        ? ({ ...content, children } as OoxmlNode)
        : child.id === sdtPr?.id
          ? nextProperties
          : child
    ),
  } as OoxmlNode;
  const written = replaceNode(part, control.id, rebuilt);
  return written.ok ? written.part : part;
}

/**
 * Refresh every bound control in one story part. Returns `part` itself when nothing changes.
 * Without `placeholderText`, an empty control shows the prompt of its type.
 */
export function refreshBoundContentControls(
  part: OoxmlPart,
  stores: ReadonlyMap<string, OoxmlElement>,
  controls: readonly OoxmlElement[] = boundControls(part),
  placeholderText?: PlaceholderText
): OoxmlPart {
  if (stores.size === 0 || controls.length === 0) return part;
  let nextId: (() => string) | null = null;
  // Read where every control sits before the first replacement. A control in run content holds
  // CT_SdtContentRun (ECMA-376 Part 1, §17.5.2.36), and one at block level CT_SdtContentBlock
  // (§17.5.2.34). A replacement moves the node index to the new root, so a later read of
  // `part` would walk the whole part again.
  const pending: PendingRefresh[] = [];
  for (const control of controls) {
    const properties = contentControlSummaryOf(control);
    const value = boundValueOf(stores, properties.dataBinding!);
    if (value === null) continue;
    // The allocator and the placement reads share the index of `part`.
    nextId ??= createNodeIdAllocator(part, 'paste');
    const refresh = pendingRefresh(part, control, properties, value);
    if (refresh) pending.push(refresh);
  }
  let current = part;
  for (const refresh of pending) current = applyRefresh(current, refresh, nextId!, placeholderText);
  return current;
}

/** The main document, its headers, footers and notes: the parts a bound control can sit in. */
export function boundStoryPartNames(pkg: OoxmlPackage): string[] {
  const names = [pkg.mainDocumentPart];
  for (const rel of pkg.relationships.get(pkg.mainDocumentPart) ?? []) {
    if (!STORY_RELS.has(rel.type) || rel.targetMode === 'External') continue;
    const target = resolveInternalTarget(pkg.mainDocumentPart, rel.rawTarget);
    if (target.ok && !names.includes(target.partName)) names.push(target.partName);
  }
  return names;
}

/**
 * The package with every data-bound content control in the main document, its headers,
 * footers and notes showing its store's current value.
 *
 * Every open path runs this before the store is built, so a refreshed control is part of the
 * opened document, not an edit: it adds no undo step and leaves the document clean.
 * With formsDesign enabled, this also saves edited plain-text prompts into the glossary. Run it
 * before `materializeGlossaryPlaceholders`, which fills a control saved with no content. A
 * control whose value cannot be placed keeps the content the file saved.
 *
 * @param pkg - The package as read.
 * @returns `pkg` itself when no control changes, otherwise a new package.
 * @public
 */
export function refreshBoundContent(pkg: OoxmlPackage): OoxmlPackage {
  const names = boundStoryPartNames(pkg);
  const prompts = designPrompts(pkg);
  // Most documents bind nothing, and then no store part is read.
  const found: { readonly part: OoxmlPart; readonly controls: OoxmlElement[] }[] = [];
  for (const name of names) {
    const part = pkg.parts.get(name);
    const controls = part ? boundControls(part, prompts) : [];
    if (part && controls.length > 0) found.push({ part, controls });
  }
  pkg = prompts?.finish() ?? pkg;
  if (found.length === 0) return pkg;
  const stores = bindingStores(pkg);
  if (stores.size === 0) return pkg;
  let next = pkg;
  for (const { part, controls } of found) {
    const refreshed = refreshBoundContentControls(part, stores, controls, (docPart) =>
      placeholderTextOf(pkg, docPart)
    );
    if (refreshed !== part) next = withPart(next, refreshed);
  }
  return next;
}
