// STYLEREF (ECMA-376 Part 1, §17.16.5.59) uses the current page in a running header
// and the position of the field in document text. Preserve unknown switches.
import type { RefSpecModifiers } from './field-ref-parse.ts';
import { fldSimpleInstr, isInstrText } from '../store/package/field-nodes.ts';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import {
  MAX_FIELD_INSTRUCTION_CHARS,
  MAX_STORY_FIELD_SCAN_DEPTH,
  MAX_STORY_FIELD_SCAN_NODES,
} from './field-instruction.ts';
import type { FieldPageContext } from './field-page-furniture.ts';

export interface CharacterStyleField {
  readonly name: string;
  readonly last: boolean;
  /** `\n` reads the selected paragraph's number at its own level, `\w` in full context. */
  readonly numberSwitch: 'n' | 'r' | 'w' | null;
  readonly suppress?: boolean;
  readonly position?: boolean;
  readonly textCase?: RefSpecModifiers['textCase'];
  readonly key: string;
}

export function parseCharacterStyleField(raw: string, body = false): CharacterStyleField | null {
  if (raw.length > MAX_FIELD_INSTRUCTION_CHARS) return null;
  const match =
    /^\s*STYLEREF\s+(?:"([^"\\]+)"|([^\s"\\]+))((?:\s+(?:\\[lnprstw]|\\\*\s*(?:MERGEFORMAT|Upper|Lower|Caps|FirstCap)))*)\s*$/i.exec(
      raw
    );
  if (!match) return null;
  const name = (match[1] ?? match[2]!).trim().toLowerCase();
  if (!name || name.length > 128 || /[\u0000-\u001f\u007f]/.test(name)) return null;
  let last = false;
  let numberSwitch: CharacterStyleField['numberSwitch'] = null;
  // Number switches and general string formats (§17.16.5.59 and §17.16.4.3.2)
  // form part of the key. Two fields on one page may request different forms.
  let suppress = false;
  let position = false;
  let textCase: CharacterStyleField['textCase'];
  for (const [, letter, format] of match[3]!.matchAll(/\\(?:([lnprstw])|\*\s*([a-z]+))/gi)) {
    if (format) {
      if (format.toUpperCase() === 'MERGEFORMAT') continue;
      if (textCase) return null;
      textCase = format.toUpperCase() as CharacterStyleField['textCase'];
      continue;
    }
    const value = letter!.toLowerCase();
    if (value === 'p') {
      if (!body) return null;
      position = true;
      continue;
    }
    // A legacy chapter prefix uses \s for the numeric level without its literal
    // label. Treat it as \n \t, the number switches defined in §17.16.5.59.
    if (value === 's') {
      if (numberSwitch && numberSwitch !== 'n') return null;
      numberSwitch = 'n';
      suppress = true;
      continue;
    }
    if (value === 't') {
      suppress = true;
      continue;
    }
    if (value === 'l') last = true;
    // A field cannot ask for two number forms at once.
    else if (numberSwitch !== null && numberSwitch !== value) return null;
    else numberSwitch = value as 'n' | 'r' | 'w';
  }
  // A plain key starts with its search direction, so a style name cannot collide with a number key.
  if ((suppress && !numberSwitch) || (position && numberSwitch)) return null;
  const key = [
    textCase,
    position ? 'p' : '',
    suppress ? 't' : '',
    numberSwitch,
    last ? 'last' : 'first',
    name,
  ]
    .filter(Boolean)
    .join(':');
  return {
    name,
    last,
    numberSwitch,
    key,
    ...(position ? { position } : {}),
    ...(suppress ? { suppress } : {}),
    ...(textCase ? { textCase } : {}),
  };
}

export function characterStyleFieldValue(
  field: CharacterStyleField | null | undefined,
  context: FieldPageContext | undefined
): string | undefined {
  return field ? context?.characterStyleValues?.get(field.key) : undefined;
}

/** A bounded detector; the normal field parser still decides which fields can project. */
export function characterStyleFields(root: OoxmlNode): readonly CharacterStyleField[] {
  const found = new Map<string, CharacterStyleField>();
  let count = 0;
  let instruction = '';
  const add = (raw: string) => {
    const field = parseCharacterStyleField(raw);
    if (field && found.size < 128) found.set(field.key, field);
  };
  const visit = (node: OoxmlNode, depth: number): void => {
    if (++count > MAX_STORY_FIELD_SCAN_NODES || depth > MAX_STORY_FIELD_SCAN_DEPTH) return;
    if (node.kind === 'textValue') return;
    if (node.localName === 'fldSimple') {
      add(node.attributes.find((a) => a.localName === 'instr')?.value ?? '');
    }
    if (node.localName === 'fldChar') {
      const kind = node.attributes.find((a) => a.localName === 'fldCharType')?.value;
      if (kind === 'begin') instruction = '';
      else if (kind === 'separate' || kind === 'end') {
        add(instruction);
        instruction = '';
      }
    }
    if (node.localName === 'instrText') {
      for (const child of node.children) {
        if (child.kind === 'textValue' && instruction.length <= MAX_FIELD_INSTRUCTION_CHARS) {
          instruction =
            instruction.length + child.value.length <= MAX_FIELD_INSTRUCTION_CHARS
              ? instruction + child.value
              : 'x'.repeat(MAX_FIELD_INSTRUCTION_CHARS + 1);
        }
      }
    }
    for (const child of node.children) {
      if (count >= MAX_STORY_FIELD_SCAN_NODES) break;
      visit(child, depth + 1);
    }
  };
  visit(root, 0);
  return [...found.values()];
}

/** Nested result fields keep their existing projection semantics. */
export function hasNestedCharacterResult(node: OoxmlNode): boolean {
  let count = 0;
  const visit = (entry: OoxmlNode, depth: number): boolean => {
    if (++count > MAX_STORY_FIELD_SCAN_NODES || depth > MAX_STORY_FIELD_SCAN_DEPTH) return true;
    if (entry.kind === 'textValue') return false;
    if (depth > 0 && (entry.localName === 'fldSimple' || entry.localName === 'fldChar'))
      return true;
    for (const child of entry.children) if (visit(child, depth + 1)) return true;
    return false;
  };
  return visit(node, 0);
}

// A STYLEREF (ECMA-376 Part 1 §17.16.5.59) names its style literally.
// If even one letter is absent from all instructions in a w:hdr
// (CT_HdrFtr, §17.10.4), that style cannot change its height. Include
// deleted and nested codes and every run of a split instruction. This
// negative test does not depend on the field detector finding every key.
const instructionCharacters = new WeakMap<OoxmlNode, ReadonlySet<string> | null>();

function characters(root: OoxmlNode): ReadonlySet<string> | null {
  const seen = new Set<string>();
  let nodes = MAX_STORY_FIELD_SCAN_NODES;
  let room = MAX_FIELD_INSTRUCTION_CHARS;
  const add = (text: string) => {
    // Only fold ASCII. A Unicode mapping can depend on the surrounding text.
    room -= text.length;
    if (room < 0 || /[^\x00-\x7f]/.test(text)) return false;
    for (const c of text.toLowerCase()) seen.add(c);
    return true;
  };
  const visit = (node: OoxmlNode, depth: number, inCode: boolean): boolean => {
    if (--nodes < 0 || depth > MAX_STORY_FIELD_SCAN_DEPTH) return false;
    if (node.kind === 'textValue') return !inCode || add(node.value);
    // w:fldSimple (CT_SimpleField, §17.16.19) carries its own instruction.
    const simple = fldSimpleInstr(node);
    if (simple && !add(simple)) return false;
    // w:instrText and w:delInstrText (CT_Text, §§17.16.23, 17.16.13).
    const code = inCode || isInstrText(node);
    for (const child of node.children) if (!visit(child, depth + 1, code)) return false;
    return true;
  };
  return visit(root, 0, false) ? seen : null;
}

export function mayReferenceStyle(root: OoxmlNode, lowercaseName: string): boolean {
  let chars = instructionCharacters.get(root);
  if (chars === undefined) {
    chars = characters(root);
    instructionCharacters.set(root, chars);
  }
  if (!chars) return true;
  for (const c of lowercaseName) if (!chars.has(c)) return false;
  return true;
}
