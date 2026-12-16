// A table inside a text frame floats where the frame puts it.
//
// Paragraphs with identical `w:framePr` attributes belong to one text frame (CT_FramePr,
// ECMA-376 Part 1 §17.3.1.11). When every paragraph of a top-level table's cells carries the same
// frame and the table has no `w:tblpPr` of its own, the table is the frame's content: it sits at
// the frame's position and text wraps around it. Layout reads that table as a floating table
// (`w:tblpPr`, CT_TblPPr, §17.4.57) with the frame's anchors, offsets, and text distances.
import { WML_NAMESPACE_URI, type OoxmlElement } from '@docx-editor.dev/core/store';
import type { OoxmlGenericExtensionAttribute } from '../store/package/ooxml-tree.ts';
import { readParagraphFrame, type ParagraphFrame } from './paragraph-frame.ts';

/** Bounds the cell scan; a larger table keeps its authored flow. */
const MAX_FRAMED_CELL_PARAGRAPHS = 2000;

const floated = new WeakMap<OoxmlElement, OoxmlElement>();
const frames = new WeakMap<OoxmlElement, ParagraphFrame>();

/** Only a position derived from the cell paragraphs can share their surrounding frame. */
export function tableTextFrame(table: OoxmlElement): ParagraphFrame | undefined {
  return frames.get(table);
}

const isW = (node: OoxmlElement, localName: string): boolean =>
  node.namespaceUri === WML_NAMESPACE_URI && node.localName === localName;

function childElement(node: OoxmlElement, localName: string): OoxmlElement | undefined {
  for (const child of node.children)
    if (child.kind !== 'textValue' && isW(child, localName)) return child;
  return undefined;
}

/** The `w:framePr` attributes of a paragraph, keyed by local name; undefined without a frame. */
function directFrame(paragraph: OoxmlElement): Map<string, string> | undefined {
  const properties = childElement(paragraph, 'pPr');
  const frame = properties && childElement(properties, 'framePr');
  if (!frame) return undefined;
  const attributes = new Map<string, string>();
  for (const attribute of frame.attributes)
    if (attribute.namespaceUri === WML_NAMESPACE_URI)
      attributes.set(attribute.localName, attribute.value);
  return attributes;
}

/** The one frame all cell paragraphs share, or undefined when any differs or lacks one. */
function sharedCellFrame(table: OoxmlElement): Map<string, string> | undefined {
  let shared: Map<string, string> | undefined;
  let token: string | undefined;
  let count = 0;
  for (const row of table.children) {
    if (row.kind === 'textValue' || !isW(row, 'tr')) continue;
    for (const cell of row.children) {
      if (cell.kind === 'textValue' || !isW(cell, 'tc')) continue;
      for (const paragraph of cell.children) {
        if (paragraph.kind === 'textValue' || !isW(paragraph, 'p')) continue;
        if (++count > MAX_FRAMED_CELL_PARAGRAPHS) return undefined;
        const frame = directFrame(paragraph);
        if (!frame) return undefined;
        const own = JSON.stringify([...frame].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
        if (token !== undefined && own !== token) return undefined;
        token = own;
        shared = frame;
      }
    }
  }
  return shared;
}

const SIGNED_TWIPS = /^-?\d{1,6}$/;
const ANCHORS = new Set(['page', 'margin', 'text']);
const X_ALIGNS = new Set(['left', 'center', 'right', 'inside', 'outside']);
const Y_ALIGNS = new Set(['inline', 'top', 'center', 'bottom', 'inside', 'outside']);

/** The `w:tblpPr` attributes that place a table where `frame` places a frame, if it can. */
function floatAttributes(frame: Map<string, string>): [string, string][] | undefined {
  const wrap = frame.get('wrap') ?? 'around';
  // A frame that keeps text off its sides is not a floating table.
  if (!['around', 'auto', 'tight', 'through'].includes(wrap)) return undefined;
  if (frame.has('dropCap') && frame.get('dropCap') !== 'none') return undefined;
  // Both frame anchors default to the text (see `readParagraphFrame`).
  const horzAnchor = frame.get('hAnchor') ?? 'text';
  const vertAnchor = frame.get('vAnchor') ?? 'text';
  if (!ANCHORS.has(horzAnchor) || !ANCHORS.has(vertAnchor)) return undefined;
  const result: [string, string][] = [
    ['horzAnchor', horzAnchor],
    ['vertAnchor', vertAnchor],
  ];
  const xAlign = frame.get('xAlign');
  const yAlign = frame.get('yAlign');
  if (yAlign === 'inline') return undefined;
  // A text-relative Y offset has the same origin in w:framePr (CT_FramePr,
  // ECMA-376 Part 1 §17.3.1.11) and w:tblpPr (CT_TblPPr, §17.4.57).
  const offset = (name: 'tblpX' | 'tblpY', raw: string | undefined): boolean => {
    if (raw === undefined) return true;
    if (!SIGNED_TWIPS.test(raw)) return false;
    const origin = name === 'tblpY' && vertAnchor === 'text' ? 0 : 1;
    result.push([name, String(Number(raw) + origin)]);
    return true;
  };
  if (xAlign !== undefined) {
    if (!X_ALIGNS.has(xAlign)) return undefined;
    result.push(['tblpXSpec', xAlign]);
  } else if (!offset('tblpX', frame.get('x'))) return undefined;
  if (yAlign !== undefined && vertAnchor !== 'text') {
    if (!Y_ALIGNS.has(yAlign)) return undefined;
    result.push(['tblpYSpec', yAlign]);
  } else if (!offset('tblpY', frame.get('y'))) return undefined;
  const space = (raw: string | undefined): string | undefined =>
    raw !== undefined && /^\d{1,6}$/.test(raw) ? raw : undefined;
  const hSpace = wrap === 'around' || wrap === 'auto' ? space(frame.get('hSpace')) : undefined;
  const vSpace = space(frame.get('vSpace'));
  if (hSpace) result.push(['leftFromText', hSpace], ['rightFromText', hSpace]);
  if (vSpace) result.push(['topFromText', vSpace], ['bottomFromText', vSpace]);
  return result;
}

/**
 * `table` as layout reads it: with a `w:tblpPr` from its cells' shared text frame when it has
 * none of its own, else `table` itself. One copy per table node, so caches keyed on it hold.
 */
export function framedTableAsFloat(table: OoxmlElement): OoxmlElement {
  if (table.kind !== 'table') return table;
  const cached = floated.get(table);
  if (cached) return cached;
  let result: OoxmlElement = table;
  const properties = childElement(table, 'tblPr');
  if (properties && !childElement(properties, 'tblpPr')) {
    const frame = sharedCellFrame(table);
    const attributes = frame && floatAttributes(frame);
    if (frame && attributes) {
      const position: OoxmlElement = {
        kind: 'generic',
        id: `${properties.id}#framed-tblpPr`,
        namespaceUri: WML_NAMESPACE_URI,
        localName: 'tblpPr',
        prefix: 'w',
        namespaceBindings: [],
        attributes: attributes.map(([localName, value]): OoxmlGenericExtensionAttribute => ({
          kind: 'genericExtension',
          namespaceUri: WML_NAMESPACE_URI,
          localName,
          prefix: 'w',
          value,
        })),
        children: [],
      };
      result = {
        ...table,
        children: table.children.map((child) =>
          child === properties
            ? ({ ...properties, children: [...properties.children, position] } as typeof child)
            : child
        ),
      } as OoxmlElement;
      const shared = readParagraphFrame([
        { localName: 'framePr', attributes: Object.fromEntries(frame) },
      ]);
      if (shared) frames.set(result, shared);
    }
  }
  floated.set(table, result);
  return result;
}
