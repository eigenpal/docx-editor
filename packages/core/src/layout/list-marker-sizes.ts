// The measured sizes of the markers that one numbering level draws.
//
// A list item that a user adds or removes gives every later item the label of its neighbor, and
// a bullet level gives every item the same label. The paragraphs of one level mostly draw their
// markers in equal faces, so they share one record: a label is shaped once, not once per item.

import type { NumberingLevel } from './numbering-index.ts';
import { runStylesEqual, type ResolvedRunStyle } from './run-style.ts';
import type { TextMeasurer } from './semantic-records.ts';

export interface MarkerSize {
  readonly width: number;
  readonly ascent: number;
  readonly descent: number;
}

/** The face of a marker, and the size of each label measured in it. */
export interface MarkerFace {
  readonly style: ResolvedRunStyle;
  /** The face of the marker's right-to-left characters, if they have their own. */
  readonly complexStyle: ResolvedRunStyle | undefined;
}

interface MeasuredFace extends MarkerFace {
  measurer: TextMeasurer | undefined;
  readonly sizes: Map<string, MarkerSize>;
}

/** The faces of one level (CT_Lvl, ECMA-376 Part 1, 17.9.6) that share their sizes. */
const MAX_FACES = 8;
/** The labels one face keeps. The labels of a longer list are measured at each pass. */
const MAX_LABELS = 32_768;

const facesByLevel = new WeakMap<NumberingLevel, MeasuredFace[]>();

function sameComplexStyle(
  a: ResolvedRunStyle | undefined,
  b: ResolvedRunStyle | undefined
): boolean {
  return a === b || (a !== undefined && b !== undefined && runStylesEqual(a, b));
}

/** The face `style` and `complexStyle` make at `level`: an equal one that is in use, or a new one. */
export function markerFaceOf(
  level: NumberingLevel,
  style: ResolvedRunStyle,
  complexStyle: ResolvedRunStyle | undefined
): MarkerFace {
  let faces = facesByLevel.get(level);
  if (!faces) facesByLevel.set(level, (faces = []));
  for (const face of faces)
    if (runStylesEqual(face.style, style) && sameComplexStyle(face.complexStyle, complexStyle))
      return face;
  const face: MeasuredFace = { style, complexStyle, measurer: undefined, sizes: new Map() };
  if (faces.length < MAX_FACES) faces.push(face);
  return face;
}

/** The size of the label `text` in `face`, from `measure` the first time `measurer` reads it. */
export function markerSizeOf(
  face: MarkerFace,
  text: string,
  measurer: TextMeasurer,
  measure: () => MarkerSize
): MarkerSize {
  const known = face as MeasuredFace;
  if (known.measurer !== measurer) {
    known.sizes.clear();
    known.measurer = measurer;
  }
  let size = known.sizes.get(text);
  if (size === undefined) {
    size = measure();
    if (known.sizes.size < MAX_LABELS) known.sizes.set(text, size);
  }
  return size;
}
