// A content control's recorded state after a tracked change in it is accepted or rejected.
//
// A dropdown, combo box, date picker or checkbox records its value in its properties
// (`w:lastValue`, `w:fullDate`, `w14:checked`) as well as showing it as text. A suggested value
// moves the properties to the new value at once, because properties have no tracked form. A
// decision then re-derives them from the text it leaves, so a rejected checkbox is unchecked in
// its properties too, and a rejected dropdown choice records the item it shows again.

import { isPlaceholderStyleId } from '../package/placeholder-style.ts';
import {
  createNodeIdAllocator,
  findNode,
  parentNodeOf,
  replaceNode,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import {
  contentControlPropertiesOf as readControl,
  contentControlsIn,
} from '../package/content-control-nodes.ts';
import { decodeCheckboxGlyph } from './content-control-checkbox.ts';
import { holdsContent, isPromptText } from './content-control-prompt-restore.ts';
import { formatContentControlDate, parseIsoDate } from './content-control-dates.ts';
import { showsOnlyValues } from './placeholder-values.ts';
import { editedProperties } from './tree-op-content-controls.ts';
import {
  contentControlContentOf,
  contentControlPropertiesOf,
  formatSdtDateDisplay,
  hasPlaceholderFlag,
} from './tree-op-nodes.ts';

/** Controls with a recorded value, and the text controls whose prompt a decision restores. */
const STATEFUL_TYPES = new Set([
  'checkbox',
  'dropDownList',
  'comboBox',
  'date',
  'plainText',
  'richText',
  'untyped',
]);

/** The text a control shows: inserted text counts, struck text does not. */
function shownText(node: OoxmlNode): string {
  if (node.kind === 'textValue') return '';
  if (node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom') return '';
  if (node.kind === 'text') return node.children.map((child) => child.value).join('');
  if (node.localName === 'sym') {
    const hex = node.attributes.find((attribute) => attribute.localName === 'char')?.value;
    return decodeCheckboxGlyph(hex) ?? '';
  }
  if (node.localName === 'tab') return '\t';
  return node.children.map(shownText).join('');
}

/** Locate enclosing w:sdt before the edit transfers the parent index. CT_SdtBlock,
 * CT_SdtRow, CT_SdtRun, CT_SdtCell, ECMA-376 Part 1 §§17.5.2.29, 17.5.2.30, 17.5.2.31, 17.5.2.32. */
export function decidedControls(
  before: OoxmlPart,
  decidedIds: Iterable<string>
): readonly string[] {
  const ids = new Set<string>();
  for (const id of decidedIds) {
    for (let parent = parentNodeOf(before, id); parent; parent = parentNodeOf(before, parent.id))
      if (parent.kind === 'contentControl' && STATEFUL_TYPES.has(readControl(parent).type))
        ids.add(parent.id);
  }
  return [...ids];
}

/**
 * The controls that an acceptance gives a value while they still have `w:showingPlcHdr`
 * (17.5.2.39): a document can hold a pending change inside a prompt. Each change counts for its
 * nearest control, and for a control around it that holds nothing else. The value is an insertion
 * beside another run, or what stays when the prompt goes first. An insertion that is all the
 * content proposes the prompt itself.
 */
export function controlsFilledBy(
  before: OoxmlPart,
  decidedIds: Iterable<string>
): ReadonlySet<string> {
  const filled = new Set<string>();
  const seen = new Set<string>();
  for (const id of decidedIds) {
    const kind = findNode(before, id)?.kind;
    const inserted = kind !== undefined && isInsertion(kind);
    if (!inserted && kind !== 'revisionDelete' && kind !== 'revisionMoveFrom') continue;
    let parent = parentNodeOf(before, id);
    while (parent && parent.kind !== 'contentControl') parent = parentNodeOf(before, parent.id);
    // Each scan reads the whole control, so a control with many changes gets one for each kind.
    if (!parent || seen.has(`${parent.id}${inserted}`)) continue;
    seen.add(`${parent.id}${inserted}`);
    if (!isFilled(before, parent, inserted)) continue;
    for (let control: OoxmlNode | null = parent; control; control = soleHolderOf(before, control))
      if (hasPlaceholderFlag(control)) filled.add(control.id);
  }
  return filled;
}

function isFilled(part: OoxmlPart, control: OoxmlNode, inserted: boolean): boolean {
  const content = contentControlContentOf(control);
  if (!content) return false;
  return holdsRun(content, !inserted) || (!inserted && showsOnlyValues(control, part));
}

/** The control around `control` that holds no other run, so it showed the same prompt. */
function soleHolderOf(part: OoxmlPart, control: OoxmlNode): OoxmlNode | null {
  let parent = parentNodeOf(part, control.id);
  while (parent && parent.kind !== 'contentControl') parent = parentNodeOf(part, parent.id);
  const holdsOther = (node: OoxmlNode): boolean =>
    node.id !== control.id &&
    (node.kind === 'run' || (node.kind !== 'textValue' && node.children.some(holdsOther)));
  return parent && !holdsOther(parent) ? parent : null;
}

const isInsertion = (kind: OoxmlNode['kind']): boolean =>
  kind === 'revisionInsert' || kind === 'revisionMoveTo';

/** Whether `node` holds a live run in an insertion (`inserted`), or any run outside each one. */
function holdsRun(node: OoxmlNode, inserted: boolean, within = false): boolean {
  if (node.kind === 'textValue') return false;
  if (inserted && (node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom'))
    return false;
  if (node.kind === 'run') return within === inserted;
  const inside = within || isInsertion(node.kind);
  return node.children.some((child) => holdsRun(child, inserted, inside));
}

/** The live runs that show text, struck ones left out. */
function liveTextRuns(node: OoxmlNode, out: OoxmlElement[] = []): OoxmlElement[] {
  if (node.kind === 'textValue') return out;
  if (node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom') return out;
  if (node.kind === 'run') {
    if (shownText(node) !== '') out.push(node);
    return out;
  }
  for (const child of node.children) liveTextRuns(child, out);
  return out;
}

/** What a run shows beside text: a break, a picture, or an object (CT_R, 17.3.2.25). */
const SHOWN_OBJECTS = new Set(['br', 'drawing', 'pict', 'object', 'AlternateContent']);

/** The paragraphs under `node` that hold content: live text, or a live object without text. */
function paragraphContents(node: OoxmlNode): readonly ('text' | 'object')[] {
  if (node.kind === 'textValue') return [];
  if (node.kind !== 'paragraph') return node.children.flatMap(paragraphContents);
  if (shownText(node) !== '') return ['text'];
  return showsObject(node) ? ['object'] : [];
}

function showsObject(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  if (node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom') return false;
  return SHOWN_OBJECTS.has(node.localName) || node.children.some(showsObject);
}

const childNamed = (node: OoxmlNode | undefined, localName: string): OoxmlNode | undefined =>
  node && node.kind !== 'textValue'
    ? node.children.find((child) => child.kind !== 'textValue' && child.localName === localName)
    : undefined;

const runStyleOf = (run: OoxmlElement): string | undefined => {
  const style = childNamed(childNamed(run, 'rPr'), 'rStyle');
  if (!style || style.kind === 'textValue') return undefined;
  return style.attributes.find((attribute) => attribute.localName === 'val')?.value;
};

/**
 * Whether the text a rejection left is the control's prompt. A rejected choice brings back the
 * prompt it struck, which shows as the prompt only under `w:showingPlcHdr`. Three signs name a
 * prompt: the prompt character style on every run, a list item with no value, and the prompt
 * text the control shows when it is empty. An item whose value differs from its text is a
 * choice, also when its text reads as the prompt does. An item with one string for both says
 * nothing more than its text (`w:displayText` defaults to `w:value`, 17.5.2.21), so the prompt
 * text decides. The prompt of a control nested in this one is not this one's.
 */
function showsPrompt(
  properties: ReturnType<typeof readControl>,
  content: OoxmlNode,
  text: string,
  options: EditOptions | undefined
): boolean {
  if (properties.showingPlaceholder || text === '') return false;
  if (contentControlsIn(content).length > 0) return false;
  // A picture or a break alone in a paragraph is not part of the prompt text.
  if (paragraphContents(content).includes('object')) return false;
  const runs = liveTextRuns(content);
  const styleId = options?.placeholderStyle?.();
  if (runs.length > 0 && runs.every((run) => isPlaceholderStyleId(runStyleOf(run), styleId)))
    return true;
  const items = properties.listItems.filter((item) => item.displayText === text);
  if (items.some((item) => item.value !== '' && item.value !== text)) return false;
  if (items.some((item) => item.value === '')) return true;
  return isPromptText(properties, text, options);
}

/** `node` as a rejection leaves it: struck runs are back, and inserted ones are gone. */
function asRejected(node: OoxmlNode): readonly OoxmlNode[] {
  if (node.kind === 'textValue') return [node];
  if (node.kind === 'revisionInsert' || node.kind === 'revisionMoveTo') return [];
  const children = node.children.flatMap(asRejected);
  if (node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom') return children;
  // `w:delText` is `w:t` again (17.3.3.7 and 17.3.3.31).
  const text = node.kind === 'deletedText' ? { kind: 'text', localName: 't' } : {};
  return [{ ...node, ...text, children } as OoxmlNode];
}

/**
 * Whether a control can lose `w:showingPlcHdr` when a suggestion gives it a value: a rejection
 * finds the prompt again (`showsPrompt`). Otherwise the flag must stay, because no other record
 * says that the text is a prompt. A row control (CT_SdtRow, 17.5.2.30) with text in another cell
 * is such a control. The flag also stays when the prompt has more than one paragraph: the others
 * still show it, and the next direct edit there must replace it. An empty prompt has no text to
 * protect.
 */
export function canDropPromptFlag(control: OoxmlNode, options: EditOptions | undefined): boolean {
  const properties = { ...readControl(control), showingPlaceholder: false };
  const content = contentControlContentOf(control);
  if (!content || properties.type === 'checkbox' || !STATEFUL_TYPES.has(properties.type))
    return false;
  const rejected = { ...content, children: content.children.flatMap(asRejected) } as OoxmlNode;
  if (!holdsContent(rejected, 0)) return true;
  if (paragraphContents(rejected).length > 1) return false;
  return showsPrompt(properties, rejected, shownText(rejected), options);
}

/** The recorded state the shown text stands for, or null when it already agrees. */
function stateEdits(
  control: OoxmlNode,
  action: 'accept' | 'reject',
  options: EditOptions | undefined
): Parameters<typeof editedProperties>[1] | 'showPrompt' | 'dropDate' | null {
  const properties = readControl(control);
  const content = contentControlContentOf(control);
  if (!content) return null;
  const text = shownText(content);
  // Only a rejection brings a prompt back. Text an acceptance leaves is the value somebody gave,
  // so it stays a value even when it reads as the prompt does.
  if (
    action === 'reject' &&
    properties.type !== 'checkbox' &&
    showsPrompt(properties, content, text, options)
  )
    return 'showPrompt';
  switch (properties.type) {
    case 'checkbox': {
      const box = properties.checkbox;
      if (!box) return null;
      const checked =
        text === decodeCheckboxGlyph(box.checkedState?.value ?? '2612')
          ? true
          : text === decodeCheckboxGlyph(box.uncheckedState?.value ?? '2610')
            ? false
            : null;
      return checked === null || checked === box.checked ? null : { checked };
    }
    case 'dropDownList':
    case 'comboBox': {
      const item = properties.listItems.find((candidate) => candidate.displayText === text);
      const value = item?.value ?? (properties.type === 'comboBox' ? text : undefined);
      return value === undefined || value === properties.lastValue ? null : { lastValue: value };
    }
    case 'date': {
      const full = properties.date?.fullDate;
      const parsed = full ? parseIsoDate(full) : null;
      if (!full || !parsed) return null;
      // The date a rejection restores is not recorded anywhere, and a stale one would open
      // the picker on the rejected day: drop it, and let the shown text stand alone. Either
      // formatter the two value paths write with names the same day.
      const format = properties.date?.dateFormat;
      return formatContentControlDate(parsed, format) === text ||
        formatSdtDateDisplay(full, format) === text
        ? null
        : 'dropDate';
    }
    default:
      return null;
  }
}

/** Where each type records its value: `w:fullDate` and `w:lastValue` (17.5.2.7, .15 and .5). */
const RECORDED_VALUE: Readonly<Record<string, string>> = {
  date: 'fullDate',
  dropDownList: 'lastValue',
  comboBox: 'lastValue',
};

/** The properties without the value they record: a prompt stands for no value. */
function withoutRecordedValue(sdtPr: OoxmlElement): OoxmlElement {
  return {
    ...sdtPr,
    children: sdtPr.children.map((child) => {
      if (child.kind === 'textValue' || !Object.hasOwn(RECORDED_VALUE, child.localName))
        return child;
      const recorded = RECORDED_VALUE[child.localName];
      return {
        ...child,
        attributes: child.attributes.filter((attribute) => attribute.localName !== recorded),
      };
    }),
  } as OoxmlElement;
}

/**
 * Set each surviving control's w:sdtPr (CT_SdtPr, §17.5.2.38)
 * from the text the decision left.
 */
export function syncDecidedControlStates(
  controls: readonly string[],
  after: OoxmlPart,
  action: 'accept' | 'reject',
  filled: ReadonlySet<string>,
  options?: EditOptions
): OoxmlPart {
  let current = after;
  for (const controlId of new Set([...controls, ...(action === 'accept' ? filled : [])])) {
    const control = findNode(current, controlId);
    if (!control || control.kind !== 'contentControl') continue;
    const sdtPr = contentControlPropertiesOf(control);
    if (!sdtPr) continue;
    const value = action === 'accept' && filled.has(controlId) && hasPlaceholderFlag(control);
    const state = STATEFUL_TYPES.has(readControl(control).type)
      ? stateEdits(control, action, options)
      : null;
    const edits =
      value && typeof state !== 'string' ? { ...state, showingPlaceholder: false } : state;
    if (!edits) continue;
    const next =
      edits === 'dropDate'
        ? withoutRecordedValue(sdtPr)
        : edits === 'showPrompt'
          ? editedProperties(
              withoutRecordedValue(sdtPr),
              { showingPlaceholder: true },
              createNodeIdAllocator(current)
            )
          : editedProperties(sdtPr, edits, createNodeIdAllocator(current));
    const replaced = replaceNode(current, sdtPr.id, next, options);
    if (replaced.ok) current = replaced.part;
  }
  return current;
}
