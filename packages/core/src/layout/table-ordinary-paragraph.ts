import { WML_NAMESPACE_URI, type OoxmlNode } from '../store/package/ooxml-tree.ts';
import { MAX_XML_DEPTH } from '../store/package/xml-reader.ts';
import { MAX_PART_SCAN_ELEMENTS } from '../store/package/drawing-projection.ts';

const allowedElements = new Set([
  'adjustRightInd',
  'bCs',
  'cnfStyle',
  'p',
  'pPr',
  'r',
  'rPr',
  't',
  'tab',
  'br',
  'b',
  'i',
  'u',
  'sz',
  'szCs',
  'rFonts',
  'color',
  'lang',
  'spacing',
  'jc',
  'ind',
  'keepNext',
  'keepLines',
  'widowControl',
  'contextualSpacing',
  'pStyle',
  'rStyle',
  'noProof',
  'proofErr',
  'kern',
  'position',
  'vertAlign',
  'caps',
  'smallCaps',
  'strike',
  'dstrike',
  'shd',
  'highlight',
]);
const ordinaryParagraphs = new WeakMap<OoxmlNode, boolean>();
const drawingParagraphs = new WeakMap<OoxmlNode, boolean>();
const revisionParagraphs = new WeakMap<OoxmlNode, boolean>();
const numberedRevisions = new WeakMap<OoxmlNode, boolean>();
const numberingElements = new Set(['numPr', 'numId', 'ilvl']);

// These properties affect text appearance or paragraph edges. They
// enter the exact comparison for line breaking, never the independent
// tests for row reuse. w:iCs (CT_OnOff, ECMA-376 Part 1 §17.3.2.17),
// w:pBdr (CT_PBdr, §17.3.1.24) and its w:top, w:left, w:bottom and
// w:right (CT_Border, §§17.3.1.42, 17.3.1.17, 17.3.1.7, 17.3.1.28).
const breakProperties = new Set(['iCs', 'pBdr', 'top', 'left', 'bottom', 'right']);
const breakParagraphs = new WeakMap<OoxmlNode, boolean>();

function ordinaryParagraph(
  root: OoxmlNode,
  numbering: boolean,
  revisions = false,
  breaking = false
): boolean {
  const cache = breaking
    ? breakParagraphs
    : revisions
      ? numbering
        ? numberedRevisions
        : revisionParagraphs
      : numbering
        ? drawingParagraphs
        : ordinaryParagraphs;
  const known = cache.get(root);
  if (known !== undefined) return known;
  // Every other variant allows more elements than the table variant, so its yes holds for all.
  if (cache !== ordinaryParagraphs && ordinaryParagraphs.get(root)) return true;
  let visited = 0;
  const visit = (node: OoxmlNode, depth: number, parent = ''): boolean => {
    if (++visited > MAX_PART_SCAN_ELEMENTS || depth > MAX_XML_DEPTH) return false;
    if (node.kind === 'textValue') return true;
    if (node.namespaceUri !== WML_NAMESPACE_URI) return false;
    // A saved pagination marker carries no content or break instruction.
    if (node.localName === 'lastRenderedPageBreak') return node.children.length === 0;
    if (
      !allowedElements.has(node.localName) &&
      !(breaking && breakProperties.has(node.localName)) &&
      !(numbering && numberingElements.has(node.localName)) &&
      !(
        revisions &&
        ((['ins', 'del'].includes(node.localName) && ['p', 'ins', 'del'].includes(parent)) ||
          node.localName === 'delText')
      )
    )
      return false;
    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index]!;
      if (!visit(child, depth + 1, node.localName)) return false;
    }
    return true;
  };
  const result = visit(root, 0);
  cache.set(root, result);
  return result;
}

/** Numbering is safe for breaks only when the marker inputs also match. */
export function ordinaryBreakParagraph(root: OoxmlNode): boolean {
  return ordinaryParagraph(root, true, false, true);
}

export function ordinaryTableParagraph(root: OoxmlNode): boolean {
  return ordinaryParagraph(root, false);
}

/** Numbering affects paragraph flow, but does not introduce projected drawing atoms. */
export function ordinaryDrawingParagraph(root: OoxmlNode): boolean {
  return ordinaryParagraph(root, true);
}

/** Ordinary cell content with inline insertion and deletion wrappers. */
export function editableTableParagraph(root: OoxmlNode, allowNumbering = false): boolean {
  return ordinaryParagraph(root, allowNumbering, true);
}
