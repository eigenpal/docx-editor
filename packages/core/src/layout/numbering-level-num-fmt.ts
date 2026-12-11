// The `w:numFmt` of one list level (CT_NumFmt; ECMA-376 Part 1, 17.9.17), with its `w:format`.
//
// DOCX files write a `custom` format inside `mc:AlternateContent`: the `mc:Choice` holds
// `w:numFmt w:val="custom" w:format="..."`, and the `mc:Fallback` holds a plain format for
// readers that do not support it. The branch is chosen by the markup compatibility rules the
// drawing readers use (`mc:AlternateContent`, ECMA-376 Part 3, 7.5 and 9.3): the first Choice
// whose required namespaces the engine supports, else the Fallback. When a level holds more
// than one `w:numFmt`, direct or in a wrapper, the last one is the level's format.

import type { OoxmlElement, OoxmlGenericElementNode } from '@docx-editor.dev/core/store';
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import { customNumberFormatOf } from '../store/package/custom-number-format.ts';
import { selectedRunLevelMcBranch } from '../store/package/drawing-projection.ts';
import { isMcAlternateContent } from '../store/package/drawing-projection-walk.ts';
import type { LevelNumberFormat } from './numbering-format.ts';

function numFmtChild(node: OoxmlElement): OoxmlElement | undefined {
  for (const child of node.children) {
    if (
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === 'numFmt'
    ) {
      return child;
    }
  }
  return undefined;
}

function attributeValue(element: OoxmlElement, localName: string): string | undefined {
  for (const attribute of element.attributes) {
    if (attribute.localName === localName) return attribute.value;
  }
  return undefined;
}

/**
 * The number format of one `w:lvl`, or `decimal` when the level has none (17.9.17).
 *
 * @param lvl - The `w:lvl` element.
 * @param namespaceScope - The prefixes in scope at `lvl`, including its own declarations. An
 *   `mc:Choice` names the namespaces it requires by prefix.
 */
export function readLevelNumberFormat(
  lvl: OoxmlElement,
  namespaceScope: ReadonlyMap<string, string>
): LevelNumberFormat {
  let element: OoxmlElement | undefined;
  for (const child of lvl.children) {
    if (child.kind === 'textValue') continue;
    if (child.namespaceUri === WML_NAMESPACE_URI && child.localName === 'numFmt') {
      element = child;
      continue;
    }
    if (!isMcAlternateContent(child)) continue;
    const { branch } = selectedRunLevelMcBranch(child as OoxmlGenericElementNode, namespaceScope);
    const chosen = branch && branch.kind !== 'textValue' ? numFmtChild(branch) : undefined;
    if (chosen) element = chosen;
  }
  const raw = element ? attributeValue(element, 'val') : undefined;
  // A value longer than any ST_NumberFormat name is not one.
  const numFmt = raw === undefined || raw.length > 64 ? 'decimal' : raw;
  const format = element
    ? customNumberFormatOf(numFmt, attributeValue(element, 'format'))
    : undefined;
  return format === undefined ? { numFmt } : { numFmt, format };
}
