// What the editor needs to know about an installed font file before it offers the file to
// admission: which face of the file `queryLocalFonts()` named, its weight and slant, and
// whether the shaper can use it at all.
//
// `FontData.style` is a display string ("Bold Italic", "Semibold", "Négrita") and says nothing
// reliable, so weight and slant come from the font's own tables: `OS/2` `usWeightClass` and
// `fsSelection`, or `head` `macStyle` when a file has no `OS/2` table. A collection (`ttcf`)
// holds several faces in one file; the face is the one whose PostScript name (`name` ID 6)
// equals `FontData.postscriptName`.
//
// The bytes come from the reader's own computer, but they are still untrusted input: every
// offset is checked against the file length, and every loop is bounded by the file's own
// header counts, which are themselves capped.

/** The face of an installed font file that admission can take. */
export interface LocalFaceTables {
  readonly faceIndex: number;
  /** `usWeightClass`, 1 to 1000. */
  readonly weight: number;
  readonly italic: boolean;
}

const MAX_TABLES = 256;
const MAX_COLLECTION_FACES = 64;
const MAX_NAME_RECORDS = 1024;
const SFNT_VERSIONS = new Set([0x00010000, 0x4f54544f, 0x74727565]);

type Tables = ReadonlyMap<string, { readonly offset: number; readonly length: number }>;

function tablesAt(view: DataView, base: number): Tables | null {
  if (base + 12 > view.byteLength || !SFNT_VERSIONS.has(view.getUint32(base))) return null;
  const count = view.getUint16(base + 4);
  if (count === 0 || count > MAX_TABLES || base + 12 + count * 16 > view.byteLength) return null;
  const tables = new Map<string, { offset: number; length: number }>();
  for (let index = 0; index < count; index += 1) {
    const record = base + 12 + index * 16;
    const tag = String.fromCharCode(
      view.getUint8(record),
      view.getUint8(record + 1),
      view.getUint8(record + 2),
      view.getUint8(record + 3)
    );
    const offset = view.getUint32(record + 8);
    const length = view.getUint32(record + 12);
    if (offset + length > view.byteLength) return null;
    tables.set(tag, { offset, length });
  }
  return tables;
}

/** `name` ID 6 in a Windows (UTF-16BE) or Macintosh (single-byte) record, if any. */
function postscriptNameOf(view: DataView, tables: Tables): string | null {
  const name = tables.get('name');
  if (!name || name.length < 6) return null;
  const count = Math.min(view.getUint16(name.offset + 2), MAX_NAME_RECORDS);
  const strings = name.offset + view.getUint16(name.offset + 4);
  for (let index = 0; index < count; index += 1) {
    const record = name.offset + 6 + index * 12;
    if (record + 12 > name.offset + name.length) return null;
    if (view.getUint16(record + 6) !== 6) continue;
    const platform = view.getUint16(record);
    const length = view.getUint16(record + 8);
    const start = strings + view.getUint16(record + 10);
    if (start + length > view.byteLength) return null;
    let text = '';
    if (platform === 3 || platform === 0) {
      for (let at = start; at + 1 < start + length; at += 2) {
        text += String.fromCharCode(view.getUint16(at));
      }
    } else if (platform === 1) {
      for (let at = start; at < start + length; at += 1)
        text += String.fromCharCode(view.getUint8(at));
    } else continue;
    return text;
  }
  return null;
}

function faceOf(view: DataView, tables: Tables, faceIndex: number): LocalFaceTables | null {
  // A variable font stays on canvas measurement: the browser picks the instance that it paints.
  if (tables.has('fvar')) return null;
  // The shaper does not apply `morx`, `mort`, `kerx`, or `trak`. A face that keeps its
  // substitutions there with no `GSUB`, or its positioning there with no `GPOS`, paints with
  // rules that the shaper does not see. It stays on canvas measurement, with no notice and no
  // font error, as in `'detect'`.
  if ((tables.has('morx') || tables.has('mort')) && !tables.has('GSUB')) return null;
  if ((tables.has('kerx') || tables.has('trak')) && !tables.has('GPOS')) return null;
  const os2 = tables.get('OS/2');
  if (os2 && os2.length >= 64) {
    const weight = view.getUint16(os2.offset + 4);
    const italic = (view.getUint16(os2.offset + 62) & 0x0001) !== 0;
    return weight >= 1 && weight <= 1000 ? { faceIndex, weight, italic } : null;
  }
  const head = tables.get('head');
  if (!head || head.length < 46) return null;
  const macStyle = view.getUint16(head.offset + 44);
  return { faceIndex, weight: macStyle & 0x0001 ? 700 : 400, italic: (macStyle & 0x0002) !== 0 };
}

/**
 * The face of `bytes` that `postscriptName` names, or null when the file is malformed, is a
 * variable font, keeps its shaping rules only in `morx`, `mort`, `kerx`, or `trak`, or is a
 * collection with no face of that name.
 */
export function inspectLocalFace(
  bytes: Uint8Array,
  postscriptName: string
): LocalFaceTables | null {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.byteLength < 12) return null;
    if (view.getUint32(0) !== 0x74746366 /* ttcf */) {
      const tables = tablesAt(view, 0);
      return tables ? faceOf(view, tables, 0) : null;
    }
    const count = view.getUint32(8);
    if (count === 0 || count > MAX_COLLECTION_FACES || 12 + count * 4 > view.byteLength) {
      return null;
    }
    for (let faceIndex = 0; faceIndex < count; faceIndex += 1) {
      const tables = tablesAt(view, view.getUint32(12 + faceIndex * 4));
      if (tables && postscriptNameOf(view, tables) === postscriptName) {
        return faceOf(view, tables, faceIndex);
      }
    }
    return null;
  } catch {
    // A read past the end of a malformed table: the file stays on canvas measurement.
    return null;
  }
}
