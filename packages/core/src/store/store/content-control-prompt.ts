// The prompt of a content control that holds no value: its text and its formatting.

import {
  contentControlPropertiesContainerOf,
  contentControlPropertiesOf,
  type ContentControlKind,
  type ContentControlProperties,
} from '../package/content-control-nodes.ts';
import type { EditOptions } from '../package/ooxml-edit.ts';
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import { cloneWithFreshIds, isWml } from './content-control-checkbox.ts';
import { valueContent } from './content-control-value-content.ts';
import { placeholderRunProperties } from './placeholder-materialize.ts';
import { textRun } from './tree-op-content-controls.ts';

/** The prompt of a type, for a control whose own placeholder is absent or cannot be read. */
const DEFAULT_PROMPTS: Readonly<Record<string, string>> = {
  date: 'Click here to enter a date.',
  dropDownList: 'Choose an item.',
  comboBox: 'Choose an item.',
  docPartList: 'Choose a building block.',
};
const DEFAULT_TEXT_PROMPT = 'Click here to enter text.';

export function promptFor(type: ContentControlKind): string {
  return DEFAULT_PROMPTS[type] ?? DEFAULT_TEXT_PROMPT;
}

/** The document reads a prompt needs, as an edit or an open supplies them. */
export type PromptSource = Pick<
  EditOptions,
  'placeholderText' | 'placeholderFace' | 'placeholderStyle'
>;

/** A cleared control's content, and the formatting its next value takes. */
interface PromptContent {
  readonly children: readonly OoxmlNode[];
  readonly valueFace?: OoxmlNode;
}

/**
 * `content` showing the prompt of an emptied control. The text and the run formatting are those
 * of the glossary entry that `w:placeholder` names (CT_Placeholder, ECMA-376 Part 1, §17.5.2.25),
 * and never the formatting of the removed value. Without an entry, the prompt of the type shows
 * in the placeholder style. The formatting of the removed value comes back as `valueFace`, for
 * {@link enteredValueFace} to give to the next value. Null when the content has no place for a prompt.
 */
export function promptContent(
  content: Parameters<typeof valueContent>[0],
  { type, placeholderDocPart: docPart, showingPlaceholder }: ContentControlProperties,
  nextId: () => string,
  inline: boolean,
  source?: PromptSource
): PromptContent | null {
  const defined = docPart === undefined ? undefined : source?.placeholderText?.(docPart);
  const named =
    defined === undefined || docPart === undefined ? undefined : source?.placeholderFace?.(docPart);
  const face = named && cloneWithFreshIds(named, nextId);
  let valueFace: OoxmlNode | undefined;
  const children = valueContent(
    content,
    (removed) => {
      valueFace = removed;
      const properties = placeholderRunProperties(nextId, source?.placeholderStyle?.(), face);
      return textRun(nextId, defined ?? promptFor(type), properties);
    },
    nextId,
    inline
  );
  if (!children) return null;
  // The formatting of a prompt is not the formatting of a value.
  return valueFace && !showingPlaceholder ? { children, valueFace } : { children };
}

/**
 * The formatting for the value that replaces the prompt of `control`: `w:rPr` of `w:sdtPr`
 * (CT_RPr, ECMA-376 Part 1, §17.5.2.27). Null when the control names none: the value then has no
 * formatting and does not take that of the prompt. Undefined when the control shows no prompt.
 */
export function enteredValueFace(
  control: OoxmlNode,
  nextId: () => string
): OoxmlNode | null | undefined {
  if (!contentControlPropertiesOf(control).showingPlaceholder) return undefined;
  const named = contentControlPropertiesContainerOf(control)?.children.find((child) =>
    isWml(child, 'rPr')
  );
  if (!named || named.kind === 'textValue' || named.children.length === 0) return null;
  return cloneWithFreshIds({ ...named, kind: 'runProperties' } as OoxmlNode, nextId);
}
