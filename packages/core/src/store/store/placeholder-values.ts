// Which paragraphs of a control with `w:showingPlcHdr` hold a value, and not the prompt.
//
// The flag (CT_SdtPr, ECMA-376 Part 1, §17.5.2.39) belongs to the whole control. A block, row or
// cell control (§§17.5.2.29, 17.5.2.30 and 17.5.2.32) can have it while one of its paragraphs holds
// a value. Two records name such a paragraph: a pending insertion (`w:ins`, §17.13.5.18), and text
// without the character style that the prompt has.

import { isPlaceholderStyleId } from '../package/placeholder-style.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import { paragraphMarkRevisionOf } from './tree-op-tracked-marks.ts';

/**
 * The part that holds a control, which knows the id of the document's placeholder style. An inline
 * control does not need it, because its own runs decide: `null` is correct only for such a control.
 */
export type PlaceholderStyleScope = Pick<OoxmlPart, 'placeholderStyleId'>;

/** Whether a run child is content: not the run properties, and not empty text. */
export function isRunContent(child: OoxmlNode): boolean {
  if (child.kind === 'textValue' || child.kind === 'runProperties') return false;
  return (
    child.kind !== 'text' ||
    child.children.some((text) => text.kind === 'textValue' && text.value.length > 0)
  );
}

/** The live content of one paragraph, or of an inline control. */
interface Shown {
  /** The character style of each run. */
  readonly styles: Set<string | undefined>;
  inserted: boolean;
}

/** The paragraphs of a control by what they show. */
interface ShownParagraphs {
  readonly values: ReadonlySet<string>;
  readonly prompts: ReadonlySet<string>;
  /** Whether a paragraph shows live content. An empty paragraph does not. */
  readonly live: boolean;
}

/** What each control shows, with the style id it was read for. Each id gives an inline one the same. */
const shownByControl = new WeakMap<
  OoxmlNode,
  {
    readonly styleId: string | undefined;
    readonly inline: boolean;
    readonly shown: ShownParagraphs;
  }
>();

/**
 * The ids of the paragraphs in `control` that hold a value while the control has the flag. The id of
 * an inline control (§17.5.2.31) stands for its own content. A paragraph holds a value when:
 *
 * - it has a pending insertion, and the control has other content, which is the prompt. An
 *   insertion that is all the content proposes the prompt itself.
 * - none of its text has the placeholder character style, and other text in the control has it. In
 *   an inline control, the other text is struck, and the style is one that only the struck text has.
 * - it is empty beside such text, or beside a prompt that is all struck (`w:del`, §17.13.5.14).
 *   What someone types there is a value.
 * - it shows nothing, and the control has a pending paragraph mark (`w:ins`, §17.13.5.20). A
 *   suggested Enter struck the prompt there.
 */
export function valueParagraphsOf(
  control: OoxmlNode,
  scope: PlaceholderStyleScope | null
): ReadonlySet<string> {
  return shownParagraphsOf(control, scope).values;
}

/**
 * Whether `paragraphId` is the one paragraph of `control` that shows the prompt beside a value. The
 * value keeps no other sign that it is one, so the flag must go with this paragraph.
 */
export function isLastPromptBesideValue(
  control: OoxmlNode,
  paragraphId: string,
  scope: PlaceholderStyleScope
): boolean {
  const { values, prompts } = shownParagraphsOf(control, scope);
  return values.size > 0 && prompts.size === 1 && prompts.has(paragraphId);
}

/** Whether the prompt of `control` is struck or absent, and each paragraph with content is a value. */
export function showsOnlyValues(control: OoxmlNode, scope: PlaceholderStyleScope): boolean {
  const { live, prompts } = shownParagraphsOf(control, scope);
  return live && prompts.size === 0;
}

function shownParagraphsOf(
  control: OoxmlNode,
  scope: PlaceholderStyleScope | null
): ShownParagraphs {
  const styleId = scope?.placeholderStyleId;
  const known = shownByControl.get(control);
  if (known && (known.inline || known.styleId === styleId)) return known.shown;
  const units = new Map<string, Shown>();
  let original = false;
  const struckStyles = new Set<string>();
  const styles = new Set<string | undefined>();
  let suggestedMark = false;
  const empty: string[] = [];
  const paragraphIds: string[] = [];
  const pending = [{ node: control, unit: control.id, inserted: false, struck: false }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { node } = next;
    if (node.kind === 'textValue') continue;
    if (node.kind === 'run') {
      if (!node.children.some(isRunContent) || (next.inserted && next.struck)) continue;
      const style = characterStyleOf(node);
      original ||= !next.inserted;
      styles.add(style);
      if (next.struck && style !== undefined) struckStyles.add(style);
      if (next.struck) continue;
      const shown = units.get(next.unit) ?? { styles: new Set(), inserted: false };
      shown.styles.add(style);
      shown.inserted ||= next.inserted;
      units.set(next.unit, shown);
      continue;
    }
    const unit = node.kind === 'paragraph' ? node.id : next.unit;
    if (node.kind === 'paragraph') {
      paragraphIds.push(node.id);
      if (paragraphOffsetIndex(node).segments.length === 0) empty.push(node.id);
      suggestedMark ||= paragraphMarkRevisionOf(node, 'ins') !== undefined;
    }
    const inserted =
      next.inserted || node.kind === 'revisionInsert' || node.kind === 'revisionMoveTo';
    const struck =
      next.struck || node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom';
    for (const child of node.children) pending.push({ node: child, unit, inserted, struck });
  }
  const values = new Set<string>();
  const prompts = new Set<string>();
  let holdsPlainValue = false;
  const inline = paragraphIds.length === 0;
  const isPrompt = (id: string | undefined): boolean =>
    isPlaceholderStyleId(id, inline ? undefined : styleId) ||
    (inline && id !== undefined && struckStyles.has(id));
  const styledPrompt = [...styles].some(isPrompt);
  for (const [id, shown] of units) {
    const plainValue = styledPrompt && ![...shown.styles].some(isPrompt);
    holdsPlainValue ||= plainValue;
    ((shown.inserted && original) || plainValue ? values : prompts).add(id);
  }
  const allStruck = original && units.size === 0;
  if (holdsPlainValue || allStruck) for (const id of empty) if (!units.has(id)) values.add(id);
  if (suggestedMark && original) for (const id of paragraphIds) if (!units.has(id)) values.add(id);
  const shown = { values, prompts, live: units.size > 0 };
  shownByControl.set(control, { styleId, inline, shown });
  return shown;
}

/** The character style of a run (`w:rStyle`, §17.3.2.29). */
function characterStyleOf(run: OoxmlNode): string | undefined {
  if (run.kind === 'textValue') return undefined;
  const properties = run.children.find((child) => child.kind === 'runProperties');
  if (!properties || properties.kind === 'textValue') return undefined;
  for (const child of properties.children as readonly OoxmlNode[])
    if (child.kind !== 'textValue' && child.localName === 'rStyle')
      return child.attributes.find(({ localName }) => localName === 'val')?.value;
  return undefined;
}
