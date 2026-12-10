// What Enter does in a plain text content control (`w:text`, ECMA-376 Part 1, §17.5.2.44).
//
// A plain text control holds one paragraph. In a multi-line control (`w:multiLine`) Enter inserts
// a line break (`w:br`). In a single-line control Enter inserts nothing, and Shift+Enter still
// inserts a line break. A new paragraph would split the control's one paragraph,
// and the line breaks are what a bound control's value carries (`w:dataBinding`, §17.5.2.6).

import {
  contentControlPropertiesOf,
  contentControlsIn,
} from '../store/package/content-control-nodes.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { enclosingContentControls } from '../store/store/tree-op-content-controls.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';

/** The break a key asks for inside a plain text control, or null outside one. */
export type PlainTextControlBreak = 'lineBreak' | 'none';

/**
 * The innermost plain text control the caret types into: a block or cell control around the
 * paragraph, or an inline control that holds the caret. A caret at an inline control's end
 * types into it, as typing there does; a caret at its start types before it.
 */
function plainTextControlAt(
  part: OoxmlPart,
  paragraphId: string,
  offset: number
): OoxmlNode | null {
  const paragraph = findNode(part, paragraphId);
  if (paragraph && paragraph.kind === 'paragraph') {
    const offsets = paragraphOffsetIndex(paragraph);
    const inline = contentControlsIn(paragraph).filter((entry) => {
      const span = offsets.spanOf(entry.node);
      return span !== null && span.start < offset && offset <= span.end;
    });
    // `contentControlsIn` lists outer controls first, so the last one is innermost.
    const innermost = inline.at(-1)?.node;
    if (innermost)
      return contentControlPropertiesOf(innermost).type === 'plainText' ? innermost : null;
  }
  const enclosing = enclosingContentControls(part, paragraphId).at(-1);
  return enclosing && contentControlPropertiesOf(enclosing).type === 'plainText' ? enclosing : null;
}

/**
 * What Enter (`paragraph`) or Shift+Enter (`lineBreak`) does at the caret in a plain text
 * control: a multi-line control takes a line break from either key, and a single-line control
 * takes one from Shift+Enter only. Null outside a plain text control.
 */
export function plainTextControlBreak(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  key: 'paragraph' | 'lineBreak'
): PlainTextControlBreak | null {
  const control = plainTextControlAt(part, paragraphId, offset);
  if (!control) return null;
  const multiLine = contentControlPropertiesOf(control).multiLine === true;
  return multiLine || key === 'lineBreak' ? 'lineBreak' : 'none';
}
