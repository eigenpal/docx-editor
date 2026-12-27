// Which copies can build their whole clipboard fragment after the copy event.
//
// A long copy of plain text runs in later tasks. A copy with drawings, embedded objects or note
// references resolves the parts they name first, in the copy event itself.

import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';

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
  // Cut must identify w:del (CT_RunTrackChange, §17.13.5.14) in
  // fully covered tables too, even when the table itself goes away.
  'del',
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
    if (node.kind === 'noteReference' || isClipboardDrawing(node)) {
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

// A w:drawing or w:object (CT_Drawing and CT_Object, ECMA-376 Part 1
// §§17.3.3.9, 17.3.3.19) needs its relationships before the event ends.
export function isClipboardDrawing(node: OoxmlElement): boolean {
  return (
    node.kind === 'drawing' ||
    node.localName === 'drawing' ||
    node.localName === 'AlternateContent' ||
    node.localName === 'object' ||
    node.localName === 'pict'
  );
}
