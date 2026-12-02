// The markup of an embedded object: read what a run holds, and rewrite it for a replacement.
// DOM-free. Only attributes are read. The object's binary part is never parsed or run here.
//
// Three forms carry an object:
// - `w:object` (`CT_Object`, ECMA-376 Part 1, 17.3.3.19) with a VML preview shape and an
//   `o:OLEObject` (`CT_OLEObject`, Part 4, 19.2.2.20). The shape shows the preview picture
//   through `v:imagedata` (Part 4, 19.1.2.11).
// - `w:object` with a `w:drawing` preview and a `w:objectEmbed` (`CT_ObjectEmbed`, Part 1,
//   17.3.3.20) or a `w:objectLink` (`CT_ObjectLink`, Part 1, 17.3.3.21).
// - `w:pict` with a VML preview shape and an `o:OLEObject`.
// A run-level `mc:AlternateContent` (Part 3, 7.5) that holds one of these in a branch is one
// object too: a rewrite points every branch at the new parts, whatever relationships each
// branch named, so each one keeps showing the same object.

import { readTwipsMeasure } from '../units.ts';
import {
  ACTOR_ID_STRIPE,
  actorStripe,
  MAX_DECIMAL_ID,
  resolveAllocationActor,
} from './actor-scoped-ids.ts';
import { attribute, children, named, OFFICE, points, styleOf, VML } from './legacy-vml-values.ts';
import {
  MC_NAMESPACE_URI,
  RELATIONSHIPS_NAMESPACE_URI,
  WML_NAMESPACE_URI,
} from './ooxml-shared.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI,
  WP_NAMESPACE_URI,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
} from './ooxml-tree.ts';

/** Which markup carries the object. @public */
export type EmbeddedObjectForm = 'vml' | 'drawingml';

/** What a run's embedded object markup says, read from its attributes only. */
export interface EmbeddedObjectMarkup {
  /** The node that holds the object: `w:object`, `w:pict`, or `mc:AlternateContent`. */
  readonly node: OoxmlElement;
  readonly form: EmbeddedObjectForm;
  readonly progId: string | null;
  readonly type: 'embed' | 'link';
  readonly drawAspect: 'content' | 'icon' | null;
  readonly previewRelationshipId: string | null;
  readonly dataRelationshipId: string | null;
  /** Every preview and data relationship id the markup names, across `mc:AlternateContent` branches. */
  readonly previewRelationshipIds: readonly string[];
  readonly dataRelationshipIds: readonly string[];
  readonly title: string;
  readonly description: string;
  readonly widthPoints: number | null;
  readonly heightPoints: number | null;
  readonly originalWidthPoints: number | null;
  readonly originalHeightPoints: number | null;
}

/** Bounds on the walk over one object's markup. A file cannot make a read unbounded. */
const MAX_NODES = 4096;
const MAX_DEPTH = 32;
const MAX_TEXT = 256;
const EMU_PER_POINT = 12_700;

const short = (value: string | undefined): string | null =>
  value !== undefined && value.length <= MAX_TEXT ? value : null;

/** Display text cut to `MAX_TEXT` UTF-16 units, without splitting a surrogate pair. */
function clipped(value: string | undefined): string {
  if (value === undefined || value.length <= MAX_TEXT) return value ?? '';
  const end = /[\uD800-\uDBFF]/.test(value[MAX_TEXT - 1]!) ? MAX_TEXT - 1 : MAX_TEXT;
  return value.slice(0, end);
}

function rid(node: OoxmlElement, name: string): string | undefined {
  return attribute(node, name, RELATIONSHIPS_NAMESPACE_URI);
}

/** Depth-first walk over the element subtree of `root`, bounded. False when truncated. */
function walk(root: OoxmlElement, visit: (node: OoxmlElement) => void): boolean {
  const stack: { node: OoxmlElement; depth: number }[] = [{ node: root, depth: 0 }];
  let seen = 0;
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    if (++seen > MAX_NODES || depth > MAX_DEPTH) return false;
    visit(node);
    const list = children(node);
    for (let i = list.length - 1; i >= 0; i -= 1) stack.push({ node: list[i]!, depth: depth + 1 });
  }
  return true;
}

/** The first element named `name` under `root`, in namespace `ns` or, with `anyNs`, any. */
function first(root: OoxmlElement, ns: string, name: string, anyNs = false): OoxmlElement | null {
  let found: OoxmlElement | null = null;
  walk(root, (node) => {
    if (!found && (anyNs ? node.localName === name : named(node, ns, name))) found = node;
  });
  return found;
}

function twipsPoints(node: OoxmlElement, name: string): number | null {
  const twips = readTwipsMeasure(attribute(node, name, WML_NAMESPACE_URI));
  return twips !== null && twips > 0 && twips <= 31_680 * 20 ? twips / 20 : null;
}

function positivePoints(value: number): number | null {
  return Number.isFinite(value) && value > 0 && value <= 31_680 ? value : null;
}

function emuPoints(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d{1,12}$/.test(raw)) return null;
  return positivePoints(Number(raw) / EMU_PER_POINT);
}

function aspect(raw: string | undefined): 'content' | 'icon' | null {
  const value = raw?.toLowerCase();
  return value === 'content' || value === 'icon' ? value : null;
}

/** The VML form: a preview shape and an `o:OLEObject`, in a `w:object` or a `w:pict`. */
type DirectMarkup = Omit<EmbeddedObjectMarkup, 'previewRelationshipIds' | 'dataRelationshipIds'>;

function vmlObject(node: OoxmlElement, holder: OoxmlElement): DirectMarkup | null {
  const list = children(node);
  const ole = list.find((child) => named(child, OFFICE, 'OLEObject'));
  if (!ole) return null;
  const shapeId = attribute(ole, 'ShapeID');
  const shapes = list.filter(
    (child) => child.namespaceUri === VML && child.localName !== 'shapetype'
  );
  const shape =
    shapes.find((candidate) => shapeId !== undefined && attribute(candidate, 'id') === shapeId) ??
    (shapes.length === 1 ? shapes[0]! : null);
  const image = shape ? children(shape).find((child) => named(child, VML, 'imagedata')) : undefined;
  const style = shape ? styleOf(shape) : null;
  const preview = image ? (rid(image, 'id') ?? attribute(image, 'relid', OFFICE)) : undefined;
  return {
    node: holder,
    form: 'vml',
    progId: short(attribute(ole, 'ProgID')),
    type: attribute(ole, 'Type') === 'Link' ? 'link' : 'embed',
    drawAspect: aspect(attribute(ole, 'DrawAspect')),
    previewRelationshipId: short(preview),
    dataRelationshipId: short(rid(ole, 'id')),
    title: image ? clipped(attribute(image, 'title', OFFICE)) : '',
    description: shape ? clipped(attribute(shape, 'alt')) : '',
    widthPoints: style ? positivePoints(points(style.get('width'))) : null,
    heightPoints: style ? positivePoints(points(style.get('height'))) : null,
    originalWidthPoints: named(node, WML_NAMESPACE_URI, 'object')
      ? twipsPoints(node, 'dxaOrig')
      : null,
    originalHeightPoints: named(node, WML_NAMESPACE_URI, 'object')
      ? twipsPoints(node, 'dyaOrig')
      : null,
  };
}

/** The DrawingML form: a `w:drawing` preview and a `w:objectEmbed` or `w:objectLink`. */
function drawingObject(node: OoxmlElement, holder: OoxmlElement): DirectMarkup | null {
  const list = children(node);
  const drawing = list.find((child) => named(child, WML_NAMESPACE_URI, 'drawing'));
  const embed = list.find(
    (child) =>
      named(child, WML_NAMESPACE_URI, 'objectEmbed') ||
      named(child, WML_NAMESPACE_URI, 'objectLink')
  );
  if (!drawing || !embed) return null;
  const blip = first(drawing, DRAWINGML_MAIN_NAMESPACE_URI, 'blip');
  const extent = first(drawing, WP_NAMESPACE_URI, 'extent');
  const docPr = first(drawing, WP_NAMESPACE_URI, 'docPr');
  return {
    node: holder,
    form: 'drawingml',
    progId: short(attribute(embed, 'progId', WML_NAMESPACE_URI)),
    type: embed.localName === 'objectLink' ? 'link' : 'embed',
    drawAspect: aspect(attribute(embed, 'drawAspect', WML_NAMESPACE_URI)),
    previewRelationshipId: blip ? short(rid(blip, 'embed')) : null,
    dataRelationshipId: short(rid(embed, 'id')),
    title: docPr ? clipped(attribute(docPr, 'title')) : '',
    description: docPr ? clipped(attribute(docPr, 'descr')) : '',
    widthPoints: extent ? emuPoints(attribute(extent, 'cx')) : null,
    heightPoints: extent ? emuPoints(attribute(extent, 'cy')) : null,
    originalWidthPoints: twipsPoints(node, 'dxaOrig'),
    originalHeightPoints: twipsPoints(node, 'dyaOrig'),
  };
}

/**
 * Whether `node` holds a `w:object` (`CT_Object`, Part 1, 17.3.3.19), the only element with an
 * original size (`w:dxaOrig`, `w:dyaOrig`). An object in a `w:pict` (Part 4, 14.3.2.2) has none.
 */
export function holdsOriginalSize(node: OoxmlNode, depth = 0): boolean {
  if (node.kind === 'textValue' || depth > 4) return false;
  if (named(node, WML_NAMESPACE_URI, 'object')) return true;
  return node.children.some((child) => holdsOriginalSize(child, depth + 1));
}

function directObject(node: OoxmlElement, holder: OoxmlElement): DirectMarkup | null {
  if (named(node, WML_NAMESPACE_URI, 'object'))
    return vmlObject(node, holder) ?? drawingObject(node, holder);
  if (named(node, WML_NAMESPACE_URI, 'pict')) return vmlObject(node, holder);
  return null;
}

/**
 * The embedded object `node` holds, or null. `node` is a run child: `w:object`, `w:pict`, or a
 * run-level `mc:AlternateContent` whose first branch with an object names it.
 */
export function readEmbeddedObjectMarkup(node: OoxmlNode): EmbeddedObjectMarkup | null {
  if (node.kind === 'textValue') return null;
  if (!named(node, MC_NAMESPACE_URI, 'AlternateContent')) {
    const found = directObject(node, node);
    return found && withIds(found, [found.previewRelationshipId], [found.dataRelationshipId]);
  }
  let found: DirectMarkup | null = null;
  const previews: (string | null)[] = [];
  const data: (string | null)[] = [];
  for (const branch of children(node)) {
    if (!named(branch, MC_NAMESPACE_URI, 'Choice') && !named(branch, MC_NAMESPACE_URI, 'Fallback'))
      continue;
    for (const child of children(branch)) {
      const object = directObject(child, node);
      if (object) {
        found ??= object;
        previews.push(object.previewRelationshipId);
        data.push(object.dataRelationshipId);
      } else if (named(child, WML_NAMESPACE_URI, 'drawing')) {
        // A branch that shows only the preview picture names the preview relationship.
        const blip = first(child, DRAWINGML_MAIN_NAMESPACE_URI, 'blip');
        previews.push(blip ? short(rid(blip, 'embed')) : null);
      }
    }
  }
  return found && withIds(found, previews, data);
}

function withIds(
  markup: DirectMarkup,
  previews: readonly (string | null)[],
  data: readonly (string | null)[]
): EmbeddedObjectMarkup {
  const ids = (list: readonly (string | null)[]) => [
    ...new Set(list.filter((id): id is string => id !== null)),
  ];
  return { ...markup, previewRelationshipIds: ids(previews), dataRelationshipIds: ids(data) };
}

/** What a replacement writes into the object's markup. */
export interface EmbeddedObjectRewrite {
  readonly previewRelationshipId: string;
  readonly dataRelationshipId: string;
  readonly progId?: string;
  readonly widthPoints: number;
  readonly heightPoints: number;
  /** A new original size (`w:dxaOrig`, `w:dyaOrig`) in points; omitted keeps the old one. */
  readonly original?: { readonly width: number; readonly height: number };
  /** A copy for a tracked insertion: the shape number, object id, and `wp:docPr` id it takes. */
  readonly fresh?: {
    readonly shapeNumber: number;
    readonly objectId: string;
    readonly docPrId: number;
  };
}

function setAttribute(
  node: OoxmlElement,
  ns: string,
  localName: string,
  value: string,
  prefix?: string
): OoxmlElement {
  const at = node.attributes.findIndex(
    (a) => (a.namespaceUri ?? '') === ns && a.localName === localName
  );
  if (at >= 0 && node.attributes[at]!.value === value) return node;
  const next = [...node.attributes];
  if (at >= 0) next[at] = { ...next[at]!, value } as OoxmlAttribute;
  else
    next.push({
      kind: 'genericExtension',
      namespaceUri: ns,
      localName,
      ...(prefix ? { prefix } : {}),
      value,
    } as OoxmlAttribute);
  return { ...node, attributes: next } as OoxmlElement;
}

const formatPoints = (value: number) => `${Math.round(value * 100) / 100}pt`;

/** `style` with its `width` and `height` replaced; other declarations keep their order. */
function sizedStyle(raw: string | undefined, width: number, height: number): string {
  const kept = (raw ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !/^(width|height)\s*:/i.test(part));
  return [`width:${formatPoints(width)}`, `height:${formatPoints(height)}`, ...kept].join(';');
}

/** `_x0000_i1025` with its number replaced; an id in another form becomes `_x0000_i<n>`. */
function renumbered(id: string, shapeNumber: number): string {
  const match = id.match(/^(_x0000_[a-z])\d{1,10}$/i);
  return `${match ? match[1] : '_x0000_i'}${shapeNumber}`;
}

const SHAPE_NUMBER = /^_x0000_[a-z](\d{1,10})$/i;
const OBJECT_NUMBER = /^_(\d{1,10})$/;
/** The most nodes `freshEmbeddedObjectIds` reads. */
const MAX_ID_SCAN = 1_000_000;

/**
 * A VML shape number and an `ObjectID` (`CT_OLEObject`, Part 4, 19.2.2.20) that no node in
 * `roots` uses. VML shape ids are numbered across the document, so callers pass every part.
 *
 * With no collaboration actor, each is one above the largest in use, and a shape number is at
 * least 1025. With an actor (the open transaction's), each comes from that actor's residue
 * class (`actor-scoped-ids.ts`), so two participants that propose a replacement from one
 * snapshot mint different ids, and each `o:OLEObject/@ShapeID` keeps naming its own shape.
 */
export function freshEmbeddedObjectIds(roots: Iterable<OoxmlNode>): {
  readonly shapeNumber: number;
  readonly objectId: string;
} {
  const shapes = new Set<number>();
  const objects = new Set<number>();
  const stack: OoxmlNode[] = [...roots];
  for (let read = 0; stack.length > 0 && read < MAX_ID_SCAN; read++) {
    const node = stack.pop()!;
    if (node.kind === 'textValue') continue;
    for (const a of node.attributes) {
      if (a.namespaceUri && !(a.namespaceUri === OFFICE && a.localName === 'spid')) continue;
      if (a.localName === 'id' || a.localName === 'ShapeID' || a.localName === 'spid') {
        const match = SHAPE_NUMBER.exec(a.value);
        if (match) shapes.add(Number(match[1]));
      } else if (a.localName === 'ObjectID') {
        const match = OBJECT_NUMBER.exec(a.value);
        if (match) objects.add(Number(match[1]));
      }
    }
    for (const child of node.children) stack.push(child);
  }
  const actor = resolveAllocationActor();
  const fresh = (used: ReadonlySet<number>, floor: number): number => {
    if (actor !== undefined) {
      for (let n = floor + actorStripe(actor); n <= MAX_DECIMAL_ID; n += ACTOR_ID_STRIPE)
        if (!used.has(n)) return n;
    }
    let highest = floor - 1;
    for (const n of used) highest = Math.max(highest, n);
    return highest + 1;
  };
  return { shapeNumber: fresh(shapes, 1025), objectId: `_${fresh(objects, 1)}` };
}

/**
 * `markup.node` rewritten for a replacement: the preview and data relationship ids, the ProgID,
 * and the displayed size, in every branch. The original size (`w:dxaOrig`, `w:dyaOrig`) stays
 * unless the rewrite gives a new one. Node ids stay, so the edit is an
 * attribute change of the same nodes. Null when the markup is too large to rewrite.
 */
export function rewriteEmbeddedObjectMarkup(
  markup: EmbeddedObjectMarkup,
  rewrite: EmbeddedObjectRewrite
): OoxmlElement | null {
  const oldPreviews = new Set(markup.previewRelationshipIds);
  const oldData = new Set(markup.dataRelationshipIds);
  const cx = String(Math.round(rewrite.widthPoints * EMU_PER_POINT));
  const cy = String(Math.round(rewrite.heightPoints * EMU_PER_POINT));
  const fresh = rewrite.fresh;
  let budget = MAX_NODES;
  const visit = (node: OoxmlNode, depth: number, parent: OoxmlElement | null): OoxmlNode | null => {
    if (node.kind === 'textValue') return node;
    if (--budget < 0 || depth > MAX_DEPTH) return null;
    let next: OoxmlElement = node;
    for (const a of node.attributes) {
      const relational =
        a.namespaceUri === RELATIONSHIPS_NAMESPACE_URI ||
        (a.namespaceUri === OFFICE && a.localName === 'relid');
      if (!relational) continue;
      const value = oldPreviews.has(a.value)
        ? rewrite.previewRelationshipId
        : oldData.has(a.value)
          ? rewrite.dataRelationshipId
          : null;
      if (value !== null) next = setAttribute(next, a.namespaceUri, a.localName, value, a.prefix);
    }
    if (named(node, OFFICE, 'OLEObject')) {
      if (rewrite.progId !== undefined) next = setAttribute(next, '', 'ProgID', rewrite.progId);
      const shapeId = attribute(node, 'ShapeID');
      if (fresh && shapeId !== undefined)
        next = setAttribute(next, '', 'ShapeID', renumbered(shapeId, fresh.shapeNumber));
      if (fresh && attribute(node, 'ObjectID') !== undefined)
        next = setAttribute(next, '', 'ObjectID', fresh.objectId);
    } else if (
      named(node, WML_NAMESPACE_URI, 'objectEmbed') ||
      named(node, WML_NAMESPACE_URI, 'objectLink')
    ) {
      if (rewrite.progId !== undefined)
        next = setAttribute(next, WML_NAMESPACE_URI, 'progId', rewrite.progId, 'w');
      if (fresh && attribute(node, 'shapeId', WML_NAMESPACE_URI) !== undefined)
        next = setAttribute(next, WML_NAMESPACE_URI, 'shapeId', String(fresh.docPrId), 'w');
    } else if (
      node.namespaceUri === VML &&
      node.localName !== 'shapetype' &&
      parent !== null &&
      (named(parent, WML_NAMESPACE_URI, 'object') || named(parent, WML_NAMESPACE_URI, 'pict'))
    ) {
      next = setAttribute(
        next,
        '',
        'style',
        sizedStyle(attribute(node, 'style'), rewrite.widthPoints, rewrite.heightPoints)
      );
      const id = attribute(node, 'id');
      if (fresh && id !== undefined)
        next = setAttribute(next, '', 'id', renumbered(id, fresh.shapeNumber));
      const spid = attribute(node, 'spid', OFFICE);
      if (fresh && spid !== undefined)
        next = setAttribute(next, OFFICE, 'spid', renumbered(spid, fresh.shapeNumber), 'o');
    } else if (named(node, WP_NAMESPACE_URI, 'extent')) {
      next = setAttribute(setAttribute(next, '', 'cx', cx), '', 'cy', cy);
    } else if (
      named(node, DRAWINGML_MAIN_NAMESPACE_URI, 'ext') &&
      parent !== null &&
      named(parent, DRAWINGML_MAIN_NAMESPACE_URI, 'xfrm')
    ) {
      next = setAttribute(setAttribute(next, '', 'cx', cx), '', 'cy', cy);
    } else if (named(node, WP_NAMESPACE_URI, 'docPr') && fresh) {
      next = setAttribute(next, '', 'id', String(fresh.docPrId));
    } else if (named(node, WML_NAMESPACE_URI, 'object')) {
      const twips = (value: number) => String(Math.round(value * 20));
      const original = rewrite.original;
      if (original) {
        next = setAttribute(next, WML_NAMESPACE_URI, 'dxaOrig', twips(original.width), 'w');
        next = setAttribute(next, WML_NAMESPACE_URI, 'dyaOrig', twips(original.height), 'w');
      }
    }
    let changed = next !== node;
    const kids: OoxmlNode[] = [];
    // A blip extension with an SVG version of the old preview is left out, so the new one shows.
    const extensions = named(node, DRAWINGML_MAIN_NAMESPACE_URI, 'extLst');
    for (const child of node.children) {
      if (extensions && child.kind !== 'textValue' && first(child, '', 'svgBlip', true)) {
        changed = true;
        continue;
      }
      const rewritten = visit(child, depth + 1, node);
      if (rewritten === null) return null;
      if (rewritten !== child) changed = true;
      kids.push(rewritten);
    }
    return changed ? ({ ...next, children: kids } as OoxmlElement) : node;
  };
  return visit(markup.node, 0, null) as OoxmlElement | null;
}
