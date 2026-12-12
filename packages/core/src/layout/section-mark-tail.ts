// The empty line that holds only a section mark after a closing text-wrapping break.
import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-tree.ts';
import type { PendingLine } from './pending-line.ts';

/**
 * Flags the empty last line that a closing text-wrapping break (`w:br`, CT_Br, ECMA-376 Part 1,
 * 17.3.3.1) leaves in a paragraph that carries a section mark (`w:sectPr`, CT_SectPr, 17.6.18).
 * That line holds only the mark, so at a page bottom it may cross the bottom text margin and
 * does not take its paragraph to the next page. Mid-page it keeps its height. The last
 * paragraph of the document carries no such mark: its empty last line fits as any other line.
 */
export function withSectionMarkTail(
  paragraph: OoxmlNode,
  lines: readonly PendingLine[]
): readonly PendingLine[] {
  const last = lines[lines.length - 1];
  const before = lines[lines.length - 2];
  if (!last || !before || !carriesSectionMark(paragraph)) return lines;
  if (last.pageBreakAfter || last.columnBreakAfter || last.drawings.length > 0) return lines;
  if (last.spans.some((span) => span.text.length > 0)) return lines;
  if (!before.spans[before.spans.length - 1]?.text.endsWith('\n')) return lines;
  return [...lines.slice(0, -1), { ...last, sectionMarkOnly: true }];
}

function carriesSectionMark(paragraph: OoxmlNode): boolean {
  const properties = wmlChild(paragraph, 'pPr');
  return properties !== undefined && wmlChild(properties, 'sectPr') !== undefined;
}

function wmlChild(node: OoxmlNode, localName: string): OoxmlElement | undefined {
  if (node.kind === 'textValue') return undefined;
  for (const child of node.children) {
    if (child.kind === 'textValue') continue;
    if (child.namespaceUri === WML_NAMESPACE_URI && child.localName === localName) return child;
  }
  return undefined;
}
