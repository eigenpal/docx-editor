import { HEAD_TAG, OS2_TAG, tableDirectoryBase, tableOffset } from './sfnt-tables.ts';

/** Vertical dimensions from one face, relative to its units per em. */
interface ScriptMetrics {
  readonly sizeEm: number;
  readonly offsetEm: number;
}

export interface FontScriptMetrics {
  readonly superscript?: ScriptMetrics;
  readonly subscript?: ScriptMetrics;
}

/**
 * The OS/2 table stores ySize and yOffset for each direction independently.
 * Treat a missing or invalid pair as absent. The other direction can still work.
 */
export function sfntScriptMetrics(bytes: Uint8Array, faceIndex: number): FontScriptMetrics | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const base = tableDirectoryBase(view, view.byteLength, faceIndex);
  if (base === null) return null;
  const head = tableOffset(view, view.byteLength, base, HEAD_TAG, 54);
  const os2 = tableOffset(view, view.byteLength, base, OS2_TAG, 26);
  if (head === null || os2 === null) return null;
  const units = view.getUint16(head + 18);
  if (units < 16 || units > 16384) return null;
  const pair = (start: number): ScriptMetrics | undefined => {
    const sizeEm = view.getInt16(start) / units;
    const offsetEm = view.getInt16(start + 4) / units;
    if (sizeEm <= 0 || sizeEm >= 1 || offsetEm <= 0 || offsetEm > 1) return undefined;
    return { sizeEm, offsetEm };
  };
  return { subscript: pair(os2 + 12), superscript: pair(os2 + 20) };
}
