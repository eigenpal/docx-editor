// The room that a lone picture bullet definition takes on the first body line.
//
// When a numbering part holds one inline `w:numPicBullet` (`CT_NumPicBullet`, ECMA-376 Part 1
// §17.9.20), the first body paragraph reserves an inline box the size of its picture, also when
// no level names the picture with `w:lvlPicBulletId` (`CT_DecimalNumber`, §17.9.9). The standard
// does not ask for this: it is an application behavior of compatibility modes 14 and 15.
//
// The box is geometry only. It has no marker, picture, character, or range, and nothing here
// reads the image: only its relationship must be an internal image relationship.
// `opening-line-box.ts` chooses the paragraph.
//
// Every value is file-derived. A definition outside the narrow form below reserves nothing.

import type { OoxmlElement, OoxmlNode } from '@docx-editor.dev/core/store';
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import {
  OFFICE,
  VML,
  WORD_VML,
  attribute,
  boundedVml,
  children,
  element,
  named,
  numeric,
  off,
  points,
  styleOf,
} from '../store/package/legacy-vml-values.ts';
import type { NumberingIndex } from './numbering-index.ts';

const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** Largest picture side in points (22"), the bound that picture bullets take. */
const MAX_SIDE_PT = 1584;
/** Largest edge width in eighths of a point. */
const MAX_EDGE_EIGHTHS = 255;
/** Longest relationship id. */
const MAX_ID_LENGTH = 64;

/** The picture shape type, `v:shapetype` with `o:spt="75"`. */
const PICTURE_TYPE = '_x0000_t75';

const EDGES = ['bordertop', 'borderleft', 'borderbottom', 'borderright'] as const;

/** The reserved box in whole points. */
export interface PictureDefinitionBox {
  readonly width: number;
  readonly height: number;
}

/**
 * Whether each `style` declaration keeps the picture inline and visible. Any other declaration
 * can hide, move, turn, or float the shape, so it refuses the definition.
 */
function inlineStyle(style: ReadonlyMap<string, string>): boolean {
  for (const [name, value] of style) {
    if (name === 'width' || name === 'height') continue;
    if (name === 'visibility' && value.toLowerCase() === 'visible') continue;
    if (name === 'mso-wrap-style' && value.toLowerCase() === 'square') continue;
    if (name === 'mso-wrap-edited' && off(value)) continue;
    if ((name === 'mso-width-percent' || name === 'mso-height-percent') && value === '0') continue;
    return false;
  }
  return true;
}

/** An edge width in whole points, or null for an edge that is not a plain single line. */
function edgePoints(edge: OoxmlElement): number | null {
  const width = attribute(edge, 'width');
  if (attribute(edge, 'type') !== 'single' || !/^\d{1,3}$/.test(width ?? '')) return null;
  const eighths = numeric(width);
  return eighths > 0 && eighths <= MAX_EDGE_EIGHTHS ? Math.round(eighths / 8) : null;
}

function isPictureType(type: OoxmlElement): boolean {
  return attribute(type, 'id') === PICTURE_TYPE && attribute(type, 'spt', OFFICE) === '75';
}

/**
 * The box of one `v:shape` (`CT_Shape`, ECMA-376 Part 4 §19.1.2.19). Its sides are the authored
 * ones, each rounded to the nearest whole point. The `w10:bordertop`, `w10:borderleft`,
 * `w10:borderbottom`, and `w10:borderright` edges (`CT_Border`, §§19.3.2.2–19.3.2.5) add their
 * rounded widths only when the shape has all four.
 */
function shapeBox(
  shape: OoxmlElement,
  isInternalImage: (relationshipId: string) => boolean
): PictureDefinitionBox | null {
  if (attribute(shape, 'type') !== `#${PICTURE_TYPE}`) return null;
  if (attribute(shape, 'href') !== undefined) return null;
  const stroked = attribute(shape, 'stroked');
  if (stroked !== undefined && !off(stroked)) return null;
  const style = styleOf(shape);
  if (!style || !inlineStyle(style)) return null;
  const width = points(style.get('width'));
  const height = points(style.get('height'));
  if (!(width > 0 && width <= MAX_SIDE_PT && height > 0 && height <= MAX_SIDE_PT)) return null;

  let image: OoxmlElement | undefined;
  const edges = new Map<string, number>();
  for (const child of children(shape)) {
    if (named(child, VML, 'imagedata')) {
      if (image) return null;
      image = child;
    } else if (child.namespaceUri === WORD_VML && EDGES.some((name) => name === child.localName)) {
      const edge = edgePoints(child);
      if (edge === null || edges.has(child.localName)) return null;
      edges.set(child.localName, edge);
    } else if (!named(child, OFFICE, 'lock')) {
      return null;
    }
  }
  if (!image || !embedsImage(image, isInternalImage)) return null;
  const [top, left, bottom, right] =
    edges.size === EDGES.length ? EDGES.map((name) => edges.get(name)!) : [0, 0, 0, 0];
  const box = {
    width: Math.round(width) + left! + right!,
    height: Math.round(height) + top! + bottom!,
  };
  return box.width > 0 && box.height > 0 ? box : null;
}

/** Whether `v:imagedata` (`CT_ImageData`, §19.1.2.11) names only an image inside the package. */
function embedsImage(
  image: OoxmlElement,
  isInternalImage: (relationshipId: string) => boolean
): boolean {
  if (attribute(image, 'src') !== undefined) return false;
  for (const { namespaceUri, localName } of image.attributes) {
    if (
      (namespaceUri === RELATIONSHIPS || namespaceUri === OFFICE) &&
      /^(href|link)$/.test(localName)
    )
      return false;
  }
  const id = attribute(image, 'id', RELATIONSHIPS);
  return id !== undefined && id.length > 0 && id.length <= MAX_ID_LENGTH && isInternalImage(id);
}

/**
 * The box of the only `w:numPicBullet` under a `w:numbering` root (`CT_Numbering`, ECMA-376
 * Part 1 §17.9.16), or undefined. A second definition of any form leaves no box.
 */
export function readPictureDefinitionBox(
  root: OoxmlElement,
  isInternalImage: ((relationshipId: string) => boolean) | undefined
): PictureDefinitionBox | undefined {
  if (!isInternalImage) return undefined;
  let definition: OoxmlNode | undefined;
  for (const child of root.children) {
    if (!named(child, WML_NAMESPACE_URI, 'numPicBullet')) continue;
    if (definition) return undefined;
    definition = child;
  }
  if (!definition || !element(definition) || !boundedVml(definition)) return undefined;
  if (!/^\d{1,10}$/.test(attribute(definition, 'numPicBulletId', WML_NAMESPACE_URI) ?? ''))
    return undefined;
  // `w:pict` (`CT_Picture`, ECMA-376 Part 4 §14.6.1) is the whole legacy form.
  const [pict, ...others] = children(definition);
  if (!pict || others.length > 0 || !named(pict, WML_NAMESPACE_URI, 'pict')) return undefined;
  let shape: OoxmlElement | undefined;
  for (const child of children(pict)) {
    if (named(child, VML, 'shapetype')) {
      if (!isPictureType(child)) return undefined;
    } else if (shape || !named(child, VML, 'shape')) {
      return undefined;
    } else {
      shape = child;
    }
  }
  return (shape && shapeBox(shape, isInternalImage)) ?? undefined;
}

// A symbol key, so the public index type stays as it is; a spread copy keeps it.
const definitionBoxKey = Symbol('picture-definition-box');

/** `index` with the box of its lone picture definition. */
export function withPictureDefinitionBox(
  index: NumberingIndex,
  box: PictureDefinitionBox | undefined
): NumberingIndex {
  if (!box) return index;
  const boxed = { ...index, [definitionBoxKey]: box };
  return boxed;
}

/** The box of the lone picture definition in `index`, if it has one. */
export function pictureDefinitionBoxOf(
  index: NumberingIndex | undefined
): PictureDefinitionBox | undefined {
  return (index as { readonly [definitionBoxKey]?: PictureDefinitionBox } | undefined)?.[
    definitionBoxKey
  ];
}
