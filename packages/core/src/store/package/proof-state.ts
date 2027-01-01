// A text edit invalidates completed proofing in the same undo unit. Do not
// change the proofing state for a formatting edit or a rejected transaction.
import { documentStoryPartNames } from './document-story-parts.ts';
import { settingsPartOf } from './note-properties.ts';
import type { OoxmlPackage } from './ooxml-package.ts';
import { replaceNode } from './ooxml-edit.ts';
import { WML_NAMESPACE_URI as W } from './ooxml-shared.ts';
import type { OoxmlAttribute, OoxmlElement, OoxmlNode, OoxmlPart } from './ooxml-tree.ts';
import { settingsChildNamed } from './settings-onoff.ts';
import { inlineCharacterTextOf } from './hyphen-text.ts';

const stories = new Set(['document', 'hdr', 'ftr', 'footnotes', 'endnotes']);

export function holdsDocumentText(part: OoxmlPart): boolean {
  return part.root.namespaceUri === W && stories.has(part.root.localName);
}

// w:proofState (CT_Proof, ECMA-376 Part 1 §17.15.1.65) has independent
// optional spelling and grammar attributes (ST_Proof, §17.18.69).
function completed(attribute: OoxmlAttribute): boolean {
  return (
    attribute.namespaceUri === W &&
    (attribute.localName === 'spelling' || attribute.localName === 'grammar') &&
    attribute.value === 'clean'
  );
}

// Even an ordinary keystroke can reach this check. Read the setting once
// for each immutable settings root, including the common absent case.
const checks = new WeakMap<OoxmlElement, OoxmlElement | null>();

function checkedSettings(pkg: OoxmlPackage) {
  const part = settingsPartOf(pkg);
  if (!part || part.root.namespaceUri !== W || part.root.localName !== 'settings') return null;
  let state = checks.get(part.root);
  if (state === undefined) {
    const child = settingsChildNamed(part.root, 'proofState');
    state = child?.attributes.some(completed) ? child : null;
    checks.set(part.root, state);
  }
  return state ? { part, state } : null;
}

// Read only current text. Ignore w:del and w:moveFrom (CT_RunTrackChange,
// §17.13.5.14 and §17.13.5.22). Run boundaries do not split words. Paragraphs
// (w:p, CT_P, §17.3.1.22), w:br (CT_Br, §17.3.3.1), w:cr and w:tab
// (CT_Empty, §17.3.3.4 and §17.3.3.32) separate text (w:t, CT_Text, §17.3.3.31).
function proofText(node: OoxmlNode): string {
  if (node.kind === 'textValue') return '';
  if (node.kind === 'paragraphProperties' || node.kind === 'runProperties') return '';
  if (node.namespaceUri === W) {
    if (node.localName === 'del' || node.localName === 'moveFrom') return '';
    if (node.localName === 't') {
      let text = '';
      for (const child of node.children) if (child.kind === 'textValue') text += child.value;
      return text;
    }
    if (node.kind === 'tab') return '\t';
    if (node.kind === 'hardBreak' || node.localName === 'cr') return '\n';
    const character = inlineCharacterTextOf(node);
    if (character !== null) return character;
  }
  let text = '';
  for (const child of node.children) text += proofText(child);
  return node.kind === 'paragraph' ? text + '\r' : text;
}

function textBetween(children: readonly OoxmlNode[], start: number, end: number) {
  let text = '';
  for (let i = start; i < end; i++) text += proofText(children[i]!);
  return text;
}

function textChanged(before: OoxmlNode, after: OoxmlNode): boolean {
  if (before === after) return false;
  if (
    before.kind === 'textValue' ||
    after.kind === 'textValue' ||
    before.kind === 'paragraph' ||
    before.kind !== after.kind ||
    before.localName !== after.localName ||
    before.namespaceUri !== after.namespaceUri
  )
    return proofText(before) !== proofText(after);
  const a = before.children,
    b = after.children;
  if (a.length === b.length) return a.some((node, i) => textChanged(node, b[i]!));
  // A paragraph break changes the child count of the whole body. Exclude
  // shared siblings before reading the text of the changed interval.
  let start = 0,
    left = a.length,
    right = b.length;
  while (start < left && start < right && a[start] === b[start]) start++;
  while (left > start && right > start && a[left - 1] === b[right - 1]) {
    left--;
    right--;
  }
  return textBetween(a, start, left) !== textBetween(b, start, right);
}

// Only compare the stories the transaction touched. Identical immutable
// subtrees need no work. Once both flags are dirty, skip all text reads.
export function changedProofState(
  before: OoxmlPackage,
  working: OoxmlPackage,
  touched: ReadonlySet<string>
): OoxmlPart | null {
  const settings = checkedSettings(working);
  if (!settings) return null;
  let stories: ReadonlySet<string> | undefined;
  for (const name of touched) {
    const left = before.parts.get(name);
    const right = working.parts.get(name);
    if (
      left === right ||
      !((left && holdsDocumentText(left)) || (right && holdsDocumentText(right)))
    )
      continue;
    if (name !== working.mainDocumentPart) {
      stories ??= new Set([...documentStoryPartNames(before), ...documentStoryPartNames(working)]);
      if (!stories.has(name)) continue;
    }
    if (left && right && !textChanged(left.root, right.root)) continue;
    const { part, state } = settings;
    const attributes = state.attributes.map((attribute) =>
      completed(attribute) ? { ...attribute, value: 'dirty' } : attribute
    );
    const edited = replaceNode(part, state.id, { ...state, attributes } as OoxmlElement);
    return edited.ok ? edited.part : null;
  }
  return null;
}
