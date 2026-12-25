import { isMcAlternateContent } from '../package/drawing-projection-walk.ts';
import { choiceChartDrawing, holdsChartGraphic } from '../package/mc-fallback-projection.ts';
import { WML_NAMESPACE_URI, type OoxmlElement, type OoxmlNode } from '../package/ooxml-tree.ts';

const OFFICE = 'urn:schemas-microsoft-com:office:office';

/** An embedded object: a `w:object`, or a `w:pict` whose picture is an `o:OLEObject` preview. */
function isEmbeddedObject(node: OoxmlElement): boolean {
  if (node.namespaceUri !== WML_NAMESPACE_URI) return false;
  if (node.localName === 'object') return true;
  return (
    node.localName === 'pict' &&
    node.children.some(
      (child) =>
        child.kind !== 'textValue' &&
        child.namespaceUri === OFFICE &&
        child.localName === 'OLEObject'
    )
  );
}

/**
 * A chart: a bare `w:drawing` that holds a chart graphic (classic or chartex), or a run-level
 * `mc:AlternateContent` whose Choice holds one. A chart's parts cannot travel in a clipboard
 * fragment, and its fallback alone is not the chart, so the whole transfer refuses.
 */
export function isClipboardChart(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  if (isMcAlternateContent(node)) return choiceChartDrawing(node) !== null;
  // Widened again: the guard above narrows away every generic node, but a `w:drawing` inside
  // generic content (such as an `mc:Choice`) can itself be generic.
  const element = node as OoxmlElement;
  const drawing =
    element.kind === 'drawing' ||
    (element.namespaceUri === WML_NAMESPACE_URI && element.localName === 'drawing');
  return drawing && holdsChartGraphic(element);
}

/** Content whose parts cannot travel in a clipboard fragment: an embedded object or a chart. */
export function isClipboardObject(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  return isEmbeddedObject(node) || isClipboardChart(node);
}

function containsMatching(
  nodes: readonly OoxmlNode[],
  matches: (node: OoxmlNode) => boolean
): boolean {
  const pending = [...nodes];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === 'textValue') continue;
    if (matches(node)) return true;
    for (const child of node.children) pending.push(child);
  }
  return false;
}

/** Embedded object and chart payloads cannot travel in clipboard fragments. Refuse the whole transfer. */
export function containsClipboardObject(nodes: readonly OoxmlNode[]): boolean {
  return containsMatching(nodes, isClipboardObject);
}

/** Whether `nodes` hold a chart, for the chart's own refusal reason. */
export function containsClipboardChart(nodes: readonly OoxmlNode[]): boolean {
  return containsMatching(nodes, isClipboardChart);
}

// A w:object (CT_Object, ECMA-376 Part 1 §17.3.3.19) or a chart in a
// w:drawing (CT_Drawing, §17.3.3.9) must refuse before cut deletes anything.
// A w:footnoteReference or w:endnoteReference (CT_FtnEdnRef, §§17.11.14,
// 17.11.7) can reach one in another part. Keep the full preflight for these.
const simpleRoots = new WeakMap<OoxmlElement, boolean>();
const noRemovedMarks = new WeakSet<OoxmlElement>();

// w:del and w:moveFrom in the paragraph mark (CT_TrackChange, ECMA-376
// Part 1 §§17.13.5.15, 17.13.5.21) can suppress a line break in plain
// text. Reuse a completed object scan to rule both out for a large copy.
export function mayHaveRemovedMarks(root: OoxmlElement): boolean {
  return !noRemovedMarks.has(root);
}

export function canDeferFragmentPreparation(root: OoxmlElement): boolean {
  const known = simpleRoots.get(root);
  if (known !== undefined) return known;
  const scan = clipboardPolicySteps(root);
  for (;;) {
    const next = scan.next();
    if (next.done) return next.value;
  }
}

// A fully inspected w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) with no
// objects, notes or markers needs no stripping or balancing. Keep only
// the table identity. Trimming a cell or changing a row invalidates it.
const markerFreeTables = new WeakSet<OoxmlElement>();
export function needsClipboardScan(node: OoxmlNode): boolean {
  return node.kind !== 'table' || !markerFreeTables.has(node);
}

// w:sectPr (CT_SectPr, §17.6.18), comment anchors (CT_MarkupRange,
// §§17.13.4.3, 17.13.4.4 and CT_Markup, §17.13.4.5), bookmark pairs
// (CT_Bookmark, §17.13.6.2 and CT_MarkupRange, §17.13.6.1) and field
// codes (CT_FldChar, §17.16.18 and CT_Text, §17.16.23) need the normal
// range checks. The existing object check also rejects note references.
const markers = new Set([
  'sectPr',
  'commentRangeStart',
  'commentRangeEnd',
  'commentReference',
  'bookmarkStart',
  'bookmarkEnd',
  'fldChar',
  'instrText',
]);

// Only cache a complete answer. A Cut arriving during this scan runs
// its own synchronous check before it is allowed to remove any text.
export function* clipboardPolicySteps(root: OoxmlElement): Generator<void, boolean> {
  const known = simpleRoots.get(root);
  if (known !== undefined) return known;
  const pending: OoxmlNode[] = [root];
  let revisions = false;
  let table: OoxmlElement | undefined;
  let boundary = 0;
  let visited = 0;
  while (pending.length) {
    if (++visited === 16384) {
      yield;
      visited = 0;
      const completed = simpleRoots.get(root);
      if (completed !== undefined) return completed;
    }
    if (table && pending.length === boundary) {
      markerFreeTables.add(table);
      table = undefined;
    }
    const node = pending.pop()!;
    if (node.kind === 'textValue') continue;
    if (!table && node.kind === 'table') {
      table = node;
      boundary = pending.length;
    } else if (table && markers.has(node.localName)) table = undefined;
    if (node.localName === 'del' || node.localName === 'moveFrom') revisions = true;
    if (
      node.kind === 'noteReference' ||
      node.kind === 'drawing' ||
      node.localName === 'drawing' ||
      node.localName === 'AlternateContent' ||
      node.localName === 'object' ||
      node.localName === 'pict'
    ) {
      simpleRoots.set(root, false);
      return false;
    }
    for (const child of node.children) pending.push(child);
  }
  if (table) markerFreeTables.add(table);
  if (!revisions) noRemovedMarks.add(root);
  simpleRoots.set(root, true);
  return true;
}
