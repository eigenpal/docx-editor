/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The values of content controls (`w:sdt`, ECMA-376 Part 1 §17.5.2.29 to §17.5.2.32) in a
 * paragraph's shared text.
 *
 * A control in run content (`CT_SdtContentRun`, §17.5.2.36) is a wrapper on each character of
 * its value, so every copy of the value carries its own `w:sdtPr`. A control around the paragraph
 * (`CT_SdtContentBlock`, §17.5.2.34) has one `w:sdtPr` on a shared node for all copies.
 */
import { WML_NAMESPACE_URI, type OoxmlNode, type OoxmlTextNode } from '@docx-editor.dev/core/store';
import type * as Y from 'yjs';
import { asLogicalId, type LogicalId } from './identity.ts';
import { decodeAttributes } from './paragraph-text.ts';
import { tokensOfText, type Token } from './paragraph-text-diff.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { attributeMapKey, isElementRecord, isNodeMap, namespaceIdOf } from './schema.ts';
import { mapEntry } from './yjs-items.ts';

/** One stretch of a control's content that one `w:t` or one embedded node holds. */
export interface ControlText {
  readonly control: string;
  /** The ID of the `w:t`, or of the embedded node, such as the `w:sym` of a checkbox. */
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** Text with no characters: what clearing a control without placeholder text leaves. */
  readonly empty: boolean;
  /** A tracked change holds it: a suggestion, which the control can hold beside its value. */
  readonly revision: 'inserted' | 'deleted' | null;
  /** A tracked deletion holds the control with its text, so a rejection shows both again. */
  readonly struck: boolean;
  readonly properties: ControlProperties;
  /** The `w:sdt` with its `w:sdtPr`, for a control in run content. */
  readonly shell?: object;
}

export interface ControlProperties {
  /** The content is one choice: a dropdown item, a combo box entry, a date, a checkbox state. */
  readonly choice: boolean;
  /** A checkbox: its value can be a `w:sym` (§17.3.3.30) instead of text. */
  readonly symbol: boolean;
  /** `w:dataBinding` (§17.5.2.6): other controls can repeat the value. */
  readonly bound: boolean;
  /** Whether the copy `client` wrote is placeholder text (`w:showingPlcHdr`, §17.5.2.39). */
  readonly prompt: (client: number) => boolean;
  /** For a control around the paragraph: the nodes in its `w:sdtPr`. */
  readonly shared?: SharedProperties;
}

export interface SharedProperties {
  /** The `w:showingPlcHdr` flags, and those that somebody deleted. */
  readonly prompts: readonly LogicalId[];
  readonly deletedPrompts: readonly LogicalId[];
  /** The keys of the attributes that repeat the value (`control-value-attributes.ts`). */
  readonly valueKeys: readonly string[];
}

// §17.5.2.15, §17.5.2.5, §17.5.2.7, and the `w14:checkbox` extension. A picture, a group and
// text hold content that two people can both add to, so they are not here.
const CHECKBOX = 'checkbox';
const CHOICES: ReadonlySet<string> = new Set(['dropDownList', 'comboBox', 'date', CHECKBOX]);
/** The attribute of each element that repeats the value of its control. */
const VALUE_ATTRIBUTES: ReadonlyMap<string, string> = new Map([
  ['dropDownList', 'lastValue'],
  ['comboBox', 'lastValue'],
  ['date', 'fullDate'],
  ['checked', 'val'],
]);

type Element = Exclude<OoxmlNode, OoxmlTextNode>;
const isElement = (node: OoxmlNode): node is Element => node.kind !== 'textValue';
const elementsOf = (nodes: readonly OoxmlNode[] = []): Element[] => nodes.filter(isElement);
const isWmlName = (node: Element, name: string): boolean =>
  node.namespaceUri === WML_NAMESPACE_URI && node.localName === name;

const inlineProperties = new WeakMap<object, ControlProperties>();

export function propertiesOfShell(
  shell: object & { children?: readonly OoxmlNode[] }
): ControlProperties {
  let read = inlineProperties.get(shell);
  if (read) return read;
  const sdtPr = elementsOf(shell.children).find((child) => isWmlName(child, 'sdtPr'));
  const children = elementsOf(sdtPr?.children);
  const prompt = children.some((child) => isWmlName(child, 'showingPlcHdr'));
  read = {
    choice: children.some((child) => CHOICES.has(child.localName)),
    symbol: children.some((child) => child.localName === CHECKBOX),
    bound: children.some((child) => isWmlName(child, 'dataBinding')),
    prompt: () => prompt,
  };
  inlineProperties.set(shell, read);
  return read;
}

/** The control whose content the paragraph is, also through the table cell and row that hold it. */
function controlAround(
  registry: DocumentRegistry,
  paragraph: LogicalId
): { readonly id: LogicalId; readonly properties: ControlProperties } | null {
  let content = registry.parentOf(paragraph);
  for (const holder of ['tableCell', 'tableRow'])
    if (content && registry.kindOf(content) === holder) content = registry.parentOf(content);
  if (!content || registry.kindOf(content) !== 'contentControlContent') return null;
  const id = registry.parentOf(content);
  const properties = id && propertiesOfControl(registry, id);
  return id && properties ? { id, properties } : null;
}

/** What the `w:sdtPr` of a control around a paragraph, a cell or a row says. */
export function propertiesOfControl(
  registry: DocumentRegistry,
  id: LogicalId
): (ControlProperties & { readonly shared: SharedProperties }) | null {
  const control = registry.record(id);
  if (!control || !isElementRecord(control)) return null;
  const prompts: LogicalId[] = [];
  const deletedPrompts: LogicalId[] = [];
  const valueKeys: string[] = [];
  let choice = false;
  let symbol = false;
  let bound = false;
  for (const sdtPr of control.childIds) {
    if (registry.kindOf(sdtPr) !== 'contentControlProperties') continue;
    const properties = registry.record(sdtPr);
    if (!properties || !isElementRecord(properties)) continue;
    for (const childId of properties.childIds) {
      const child = registry.record(childId);
      if (!child || !isElementRecord(child)) continue;
      if (registry.isTombstoned(childId)) {
        if (child.localName === 'showingPlcHdr') deletedPrompts.push(childId);
        continue;
      }
      if (child.localName === 'showingPlcHdr') prompts.push(childId);
      if (child.localName === 'dataBinding') bound = true;
      if (!CHOICES.has(child.localName)) continue;
      choice = true;
      if (child.localName === CHECKBOX) symbol = true;
      for (const id of [childId, ...child.childIds]) {
        const holder = registry.record(id);
        if (!holder || !isElementRecord(holder)) continue;
        const name = VALUE_ATTRIBUTES.get(holder.localName);
        if (name) valueKeys.push(attributeMapKey(id, namespaceIdOf(holder.namespaceUri), name));
      }
    }
  }
  return {
    choice,
    symbol,
    bound,
    prompt: (client) =>
      prompts.some((flag) => mapEntry(registry.schema.nodes, flag)?.id.client === client),
    shared: { prompts, deletedPrompts, valueKeys },
  };
}

// `w:ins` (§17.13.5.18), `w:del` (§17.13.5.14), `w:moveTo` (§17.13.5.25), `w:moveFrom` (§17.13.5.22).
const REVISIONS: ReadonlyMap<string, ControlText['revision']> = new Map([
  ['ins', 'inserted'],
  ['moveTo', 'inserted'],
  ['del', 'deleted'],
  ['moveFrom', 'deleted'],
]);

/** The tracked change inside the control that `wrap[control]` is, or null. */
export function revisionInside(wrap: readonly Element[], control: number): ControlText['revision'] {
  let revision: ControlText['revision'] = null;
  for (const { localName, namespaceUri } of wrap.slice(control + 1)) {
    const found = namespaceUri === WML_NAMESPACE_URI ? REVISIONS.get(localName) : undefined;
    // Inserted text that is then deleted is deleted text.
    if (found && revision !== 'deleted') revision = found;
  }
  return revision;
}

/** Whether the embedded node is a `w:sym` that no participant deleted. */
export function isSymbol(registry: DocumentRegistry, id: LogicalId): boolean {
  const record = registry.record(id);
  if (!record || !isElementRecord(record) || record.localName !== 'sym') return false;
  return !registry.isTombstoned(id);
}

function innermostControl(wrap: readonly Element[]): number {
  let within = wrap.length - 1;
  while (within >= 0 && !isWmlName(wrap[within]!, 'sdt')) within -= 1;
  return within;
}

/**
 * The pieces of content control values in a paragraph's tokens, in text order. A comment
 * anchor, a bookmark, a footnote reference or a picture inside a control is no value.
 */
export function controlTexts(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  tokens: readonly Token[]
): ControlText[] {
  const around = controlAround(registry, paragraph);
  const found: ControlText[] = [];
  for (let at = 0; at < tokens.length;) {
    const start = at;
    const { insert, attributes } = tokens[at++]!;
    if (typeof insert === 'string') {
      while (
        at < tokens.length &&
        tokens[at]!.attributes === attributes &&
        typeof tokens[at]!.insert === 'string'
      )
        at += 1;
    }
    if (!around && !attributes.w?.includes('"sdt"')) continue;
    const { wrap, run, text } = decodeAttributes(attributes, registry.limits, paragraph);
    const within = innermostControl(wrap);
    const shell = wrap[within];
    const embedded = typeof insert !== 'string' && 'n' in insert;
    const id = embedded ? insert.n : (text?.id ?? run?.id);
    const properties = shell ? propertiesOfShell(shell) : around?.properties;
    if (!id || !properties) continue;
    if (embedded && !(properties.symbol && isSymbol(registry, asLogicalId(id)))) continue;
    found.push({
      control: shell?.id ?? around!.id,
      text: id,
      start,
      end: at,
      empty: typeof insert !== 'string' && !embedded,
      revision: revisionInside(wrap, within),
      struck: revisionInside(wrap.slice(0, Math.max(within, 0)), -1) === 'deleted',
      properties,
      ...(shell ? { shell } : {}),
    });
  }
  return found;
}

/** Whether a control holds a comment anchor or a bookmark, which splits its value. */
export function isSplit(
  registry: DocumentRegistry,
  paragraph: LogicalId,
  tokens: readonly Token[],
  control: string
): boolean {
  const around = controlAround(registry, paragraph)?.id;
  return tokens.some(({ insert, attributes }) => {
    if (typeof insert === 'string' || !('n' in insert)) return false;
    // A checkbox mark that lost against another one is still in the text.
    if (registry.isTombstoned(asLogicalId(insert.n))) return false;
    if (around !== control && !attributes.w?.includes('"sdt"')) return false;
    const { wrap } = decodeAttributes(attributes, registry.limits, paragraph);
    if ((wrap[innermostControl(wrap)]?.id ?? around) !== control) return false;
    return !isSymbol(registry, asLogicalId(insert.n));
  });
}

/** What a paragraph shows of its own text, in the order the text has. */
export interface OwnText {
  readonly tokens: readonly Token[];
  /** The positions that show nowhere in the paragraph. */
  readonly hidden: ReadonlySet<number>;
  readonly identities: TextIdentities;
}

/**
 * The text of its own that `paragraph` shows. Text behind a repeated character shows behind the
 * other copy of that character: the view hides its old place, but the paragraph still shows it.
 */
export function ownTextOf(registry: DocumentRegistry, paragraph: LogicalId, text: Y.Text): OwnText {
  const shown = registry.inline.viewOf(paragraph).shown(text);
  let { hidden } = shown;
  const moved = shown.incoming.filter(({ source }) => source === paragraph);
  if (moved.length > 0) {
    const still = new Set(hidden);
    for (const { positions } of moved) for (const position of positions) still.delete(position);
    hidden = still;
  }
  return { tokens: tokensOfText(text, hidden), hidden, identities: shown.identities };
}

/** The paragraph whose inline text `type` is, or null. */
export function paragraphOfText(registry: DocumentRegistry, type: Y.Text): LogicalId | null {
  const record = type._item?.parent as unknown;
  const id = isNodeMap(record) ? record._item?.parentSub : null;
  if (!id) return null;
  const paragraph = asLogicalId(id);
  return registry.inline.textOf(paragraph) === type ? paragraph : null;
}
