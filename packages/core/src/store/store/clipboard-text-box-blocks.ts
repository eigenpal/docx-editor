// A text box (w:txbxContent, CT_TxbxContent, ECMA-376 Part 1 §20.4.2.38) admits rich
// content but excludes VML, nested text boxes, and references to other stories.
// The resource merge already excludes comments and notes outside the main story.
// Float positions refer to the source page. Use wp:inline (CT_Inline, §20.4.2.8)
// instead of wp:anchor (CT_Anchor, §20.4.2.3) to place pictures on the box's lines.

import { VML } from '../package/legacy-vml-values.ts';
import { WML_NAMESPACE_URI, WP_NAMESPACE_URI, type OoxmlNode } from '../package/ooxml-tree.ts';
import { buildInlineRoot } from './tree-op-drawings.ts';
import { isClipboardDrawing } from './clipboard-deferral-policy.ts';
import { completeClipboardSteps, rewriteBlocksSteps } from './clipboard-fragment-walk.ts';

/** Called only on a bounded fragment. A refusal leaves the target selection intact. */
export function textBoxBlocks(blocks: readonly OoxmlNode[]): OoxmlNode[] | 'plain' | null {
  let invalid = false;
  let table = false;
  let drawing = false;
  const result = completeClipboardSteps(
    rewriteBlocksSteps(blocks, (node) => {
      table ||= node.kind === 'table';
      // A w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) can remain generic
      // inside a compatibility branch. Keep it out of the plain text fallback.
      drawing ||= isClipboardDrawing(node);
      if (
        node.namespaceUri === VML ||
        ((node.namespaceUri === WML_NAMESPACE_URI || node.namespaceUri === WP_NAMESPACE_URI) &&
          node.localName === 'txbxContent')
      ) {
        invalid = true;
        return null;
      }
      if (node.namespaceUri === WP_NAMESPACE_URI && node.localName === 'anchor') {
        return {
          ...buildInlineRoot(node, () => node.id),
          namespaceBindings: node.namespaceBindings,
        };
      }
      return node;
    })
  );
  // The editor cannot edit a table inside a box (w:tbl, CT_Tbl, ECMA-376 Part 1 §17.4.37).
  // Keep its text through the plain clipboard format. Never discard a drawing to do so.
  if (invalid || (table && drawing)) return null;
  return table ? 'plain' : [...result];
}
