import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
} from '../store/package/ooxml-tree.ts';
import { allowlistedPageField } from './field-instruction.ts';

const isElement = (node: OoxmlNode): node is OoxmlElement => node.kind !== 'textValue';
const isW = (node: OoxmlNode, name: string): boolean =>
  isElement(node) && node.namespaceUri === WML_NAMESPACE_URI && node.localName === name;
const elements = (node: OoxmlElement): OoxmlElement[] =>
  (node.children as readonly OoxmlNode[]).filter(isElement);
const attr = (node: OoxmlElement, name: string): string | undefined => {
  const matches = node.attributes.filter((item) => item.localName === name);
  return matches.length === 1 && matches[0]!.namespaceUri === WML_NAMESPACE_URI
    ? matches[0]!.value
    : undefined;
};

/**
 * The longest cached result a frame lane takes for a page number. A number in letters repeats
 * its letter (`zzzz`), and a roman number below 4000 has 15 letters at most. Longer text is not
 * a page number on one line, and without a page context it would lay out as several lines.
 */
const MAX_CACHED_RESULT_CHARS = 32;

/**
 * Recognize one supported PAGE field in an already bounded footer paragraph.
 * Both frame lanes use the live page-field allowlist and the same instruction parser.
 * Optional surrounding decoration is content, never a deduplication key.
 *
 * The cached result is any text. The section's `w:pgNumType/@w:fmt` (CT_PageNumber, ECMA-376
 * Part 1 §17.6.12) or a general formatting switch (§17.16.5.44 `PAGE`) decides the form of the
 * number, such as `iv`, `D` or `- 4 -`, and layout evaluates the field again for each page. So
 * the form of the cached text says nothing about whether the paragraph holds a page number.
 *
 * `decimalResult` is for a lane that tests the room beside the number again on each page and
 * keeps none for a longer number. A decimal number gains a character at pages 10, 100 and
 * 1000. A number in letters gains several within a few pages (`ii`, `iii`, `viii`), and the
 * story height would follow it. Such a lane takes a decimal result only; the story frame lane,
 * which decides once for every page, takes the other forms.
 */
export function readLegacyPageField(
  paragraph: OoxmlElement,
  {
    leadingTab = false,
    allowDecoration = false,
    decimalResult = false,
  }: {
    readonly leadingTab?: boolean;
    readonly allowDecoration?: boolean | 'text';
    readonly decimalResult?: boolean;
  } = {}
): string | undefined {
  let cached = '';
  const result = (value: string): boolean => {
    cached += value;
    return cached.length <= MAX_CACHED_RESULT_CHARS && (!decimalResult || /^\d*$/.test(value));
  };
  let state = 0,
    instruction = '',
    prefix = '',
    suffix = '',
    tabs = 0;
  for (const run of elements(paragraph)) {
    if (isW(run, 'pPr')) continue;
    if (allowDecoration === 'text' && isW(run, 'fldSimple') && state === 0) {
      if (
        allowlistedPageField(attr(run, 'instr') ?? '') !== 'PAGE' ||
        elements(run).some(
          (item) =>
            !isW(item, 'r') ||
            elements(item).some(
              (child) =>
                !isW(child, 'rPr') &&
                (!isW(child, 't') ||
                  child.children.some(
                    (value) => value.kind !== 'textValue' || !result(value.value)
                  ))
            )
        )
      )
        return undefined;
      instruction = attr(run, 'instr')!;
      state = 3;
      continue;
    }
    if (!isW(run, 'r')) return undefined;
    for (const node of elements(run)) {
      if (isW(node, 'rPr')) continue;
      if (
        isW(node, 'tab') &&
        state === 0 &&
        !prefix &&
        !tabs &&
        leadingTab &&
        !node.children.length
      ) {
        tabs++;
        continue;
      }
      if (isW(node, 'fldChar') && !node.children.length) {
        const type = attr(node, 'fldCharType');
        if (state === 0 && type === 'begin') state = 1;
        else if (state === 1 && type === 'separate' && allowlistedPageField(instruction) === 'PAGE')
          state = 2;
        else if (state === 2 && type === 'end') state = 3;
        else return undefined;
        continue;
      }
      if (node.children.some(isElement)) return undefined;
      const value = node.children
        .map((child) => (child.kind === 'textValue' ? child.value : ''))
        .join('');
      if (isW(node, 'instrText') && state === 1) instruction += value;
      else if (allowDecoration && isW(node, 't') && state === 0) prefix += value;
      else if (allowDecoration && isW(node, 't') && state === 3) suffix += value;
      else if (!(isW(node, 't') && state === 2 && result(value))) return undefined;
    }
  }
  return state === 3 &&
    allowlistedPageField(instruction) === 'PAGE' &&
    tabs === Number(leadingTab) &&
    (allowDecoration === 'text' || (!prefix && !suffix) || (prefix === '- ' && suffix === ' -'))
    ? prefix + suffix
    : undefined;
}
