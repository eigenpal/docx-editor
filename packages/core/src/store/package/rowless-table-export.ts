// Tables with no cells leave the saved file.
//
// `w:tbl` (`CT_Tbl`, ECMA-376 Part 1, 17.4.37) is `w:tblPr` and `w:tblGrid` followed by row
// content (`EG_ContentRowContent`) with `minOccurs="0"`, so a table with no `w:tr` (`CT_Row`,
// 17.4.78) is valid, but it shows nothing and holds nothing to edit. Two collaborators who
// delete the last rows of a table at the same time leave such a shell in the shared state,
// because neither of them deleted the table. When they delete the last columns, the table keeps
// rows with no `w:tc` (`CT_Tc`, 17.4.65), which show nothing either. The save leaves the shell
// out. The document state keeps the shell: removing it there would be a write that nobody made.

import { blockScanSummary } from './block-scan-summary.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { withPart, type OoxmlPackage } from './ooxml-package.ts';
import { WML_NAMESPACE_URI } from './ooxml-shared.ts';

const W = WML_NAMESPACE_URI;

/** Children a table holds before its rows; a table with only these has no rows. */
const TABLE_HEAD: ReadonlySet<string> = new Set(['tblPr', 'tblGrid']);
/** Children a row holds before its cells; a row with only these has no cells. */
const ROW_HEAD: ReadonlySet<string> = new Set(['tblPrEx', 'trPr']);

const isNamed = (node: OoxmlElement, localName: string): boolean =>
  node.namespaceUri === W && node.localName === localName;

/** Whether `node` is a `w:tbl` that holds no cell: only its properties, grid, and empty rows. */
function isRowlessTable(node: OoxmlElement): boolean {
  if (!isNamed(node, 'tbl')) return false;
  return node.children.every(
    (child) => isHead(child, TABLE_HEAD) || (child.kind !== 'textValue' && isCellless(child))
  );
}

function isCellless(node: OoxmlElement): boolean {
  return isNamed(node, 'tr') && node.children.every((child) => isHead(child, ROW_HEAD));
}

function isHead(node: OoxmlNode, names: ReadonlySet<string>): boolean {
  return node.kind === 'textValue' || (node.namespaceUri === W && names.has(node.localName));
}

/**
 * Cache immutable blocks, not each property and run. A later save skips
 * unchanged w:p (CT_P, ECMA-376 Part 1 §17.3.1.22), w:tr (CT_Row, §17.4.78)
 * and w:tbl (CT_Tbl, §17.4.37) subtrees, including nested tables.
 */
const holdsRowless = new WeakMap<OoxmlNode, boolean>();
function holdsRowlessTable(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  const known = holdsRowless.get(node);
  if (known !== undefined) return known;
  const inside = node.kind === 'paragraph' || node.kind === 'tableRow';
  if (inside && blockScanSummary(node).plainElements !== null) return false;
  const found =
    isRowlessTable(node) || node.children.some(inside ? scanInsideBlock : holdsRowlessTable);
  holdsRowless.set(node, found);
  return found;
}

// Resume caching at nested blocks. Keep the root and wrappers outside blocks
// cached too, so another save of an unchanged part costs one lookup.
function scanInsideBlock(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  if (node.kind === 'paragraph' || node.kind === 'tableRow' || node.kind === 'table')
    return holdsRowlessTable(node);
  return isRowlessTable(node) || node.children.some(scanInsideBlock);
}

/** `node` without its rowless tables, copying only the ancestors of what it drops. */
function withoutRowless(node: OoxmlElement): OoxmlElement {
  if (!holdsRowlessTable(node)) return node;
  const children: OoxmlNode[] = [];
  for (const child of node.children) {
    if (child.kind === 'textValue') children.push(child);
    else if (!isRowlessTable(child)) children.push(withoutRowless(child));
  }
  return { ...node, children } as OoxmlElement;
}

/**
 * The package with every `w:tbl` that holds no cell left out of every XML part. Returns `pkg` itself
 * when no part holds one. Save runs it on the package it exports; the document state does
 * not change.
 */
export function withoutRowlessTables(pkg: OoxmlPackage): OoxmlPackage {
  let next = pkg;
  for (const part of pkg.parts.values()) {
    if (!holdsRowlessTable(part.root)) continue;
    next = withPart(next, { ...part, root: withoutRowless(part.root) });
  }
  return next;
}
