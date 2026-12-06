// Test helpers that add synthetic tables to a real face, so a test needs no extra font file.

/** `face` (a standalone sfnt) with `extra` tables added or replaced. Checksums are left zero. */
export function withTables(
  face: Uint8Array,
  extra: Readonly<Record<string, Uint8Array>>
): Uint8Array {
  const view = new DataView(face.buffer, face.byteOffset, face.byteLength);
  const tables = new Map<string, Uint8Array>();
  const count = view.getUint16(4);
  for (let index = 0; index < count; index += 1) {
    const record = 12 + index * 16;
    const tag = String.fromCharCode(...face.subarray(record, record + 4));
    const offset = view.getUint32(record + 8);
    const length = view.getUint32(record + 12);
    tables.set(tag, face.subarray(offset, offset + length));
  }
  for (const [tag, bytes] of Object.entries(extra)) tables.set(tag, bytes);
  const tags = [...tables.keys()].sort();
  const padded = (length: number) => (length + 3) & ~3;
  const directory = 12 + tags.length * 16;
  const total = tags.reduce((sum, tag) => sum + padded(tables.get(tag)!.length), directory);
  const out = new Uint8Array(total);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, view.getUint32(0));
  outView.setUint16(4, tags.length);
  let power = 1;
  while (power * 2 <= tags.length) power *= 2;
  outView.setUint16(6, power * 16);
  outView.setUint16(8, Math.log2(power));
  outView.setUint16(10, tags.length * 16 - power * 16);
  let offset = directory;
  tags.forEach((tag, index) => {
    const bytes = tables.get(tag)!;
    const record = 12 + index * 16;
    for (let i = 0; i < 4; i += 1) out[record + i] = tag.charCodeAt(i);
    outView.setUint32(record + 8, offset);
    outView.setUint32(record + 12, bytes.length);
    out.set(bytes, offset);
    offset += padded(bytes.length);
  });
  return out;
}

/** An `fvar` table, version 1.0, with no named instances. */
export function fvarTable(
  axes: readonly { tag: string; min: number; default: number; max: number }[]
): Uint8Array {
  const out = new Uint8Array(16 + axes.length * 20);
  const view = new DataView(out.buffer);
  view.setUint16(0, 1);
  view.setUint16(4, 16);
  view.setUint16(6, 2);
  view.setUint16(8, axes.length);
  view.setUint16(10, 20);
  view.setUint16(14, 4 + axes.length * 4);
  axes.forEach((axis, index) => {
    const record = 16 + index * 20;
    for (let i = 0; i < 4; i += 1) out[record + i] = axis.tag.charCodeAt(i);
    view.setInt32(record + 4, Math.round(axis.min * 65536));
    view.setInt32(record + 8, Math.round(axis.default * 65536));
    view.setInt32(record + 12, Math.round(axis.max * 65536));
    view.setUint16(record + 18, 256 + index);
  });
  return out;
}
