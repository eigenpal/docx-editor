// Which installed faces `inspectLocalFace` offers to the shaper. The files here are synthetic
// table directories: an `OS/2` table for the weight, plus the tags under test with empty bodies.

import { describe, expect, test } from 'bun:test';
import { inspectLocalFace } from '../local-font-tables.ts';

/** A single-face sfnt with an `OS/2` table (weight 400, upright) and empty `tags` tables. */
function faceWith(...tags: string[]): Uint8Array {
  const all = ['OS/2', ...tags];
  const directory = 12 + all.length * 16;
  const os2Length = 96;
  const bytes = new Uint8Array(directory + os2Length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, all.length);
  all.forEach((tag, index) => {
    const record = 12 + index * 16;
    bytes.set(
      [...tag].map((char) => char.charCodeAt(0)),
      record
    );
    view.setUint32(record + 8, index === 0 ? directory : directory + os2Length);
    view.setUint32(record + 12, index === 0 ? os2Length : 0);
  });
  view.setUint16(directory + 4, 400);
  return bytes;
}

describe('inspectLocalFace', () => {
  test('a face with OpenType layout tables is offered', () => {
    expect(inspectLocalFace(faceWith('GSUB', 'GPOS'), 'Face')).toEqual({
      faceIndex: 0,
      weight: 400,
      italic: false,
    });
    expect(inspectLocalFace(faceWith(), 'Face')?.weight).toBe(400);
  });

  test('a face with only AAT shaping rules stays on canvas measurement', () => {
    for (const tags of [
      ['morx'],
      ['mort'],
      ['morx', 'GPOS'],
      ['kerx'],
      ['trak'],
      ['kerx', 'GSUB'],
    ]) {
      expect({ tags, face: inspectLocalFace(faceWith(...tags), 'Face') }).toEqual({
        tags,
        face: null,
      });
    }
  });

  test('a face with AAT tables and their OpenType twins is offered', () => {
    expect(inspectLocalFace(faceWith('morx', 'GSUB'), 'Face')).not.toBeNull();
    expect(inspectLocalFace(faceWith('kerx', 'trak', 'GPOS'), 'Face')).not.toBeNull();
    expect(inspectLocalFace(faceWith('morx', 'kerx', 'GSUB', 'GPOS'), 'Face')).not.toBeNull();
  });

  test('a variable face stays on canvas measurement', () => {
    expect(inspectLocalFace(faceWith('fvar', 'GSUB', 'GPOS'), 'Face')).toBeNull();
  });
});
