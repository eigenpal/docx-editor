// Export sessions share one shaper for the life of the process. A finished session must not
// leave the font files it resolved for w:rFonts (CT_Fonts, ECMA-376 Part 1 §17.3.2.26) behind
// the runs of w:t (CT_Text, §17.3.3.31) that stay cached for the next document.
import { expect, test } from 'bun:test';
import {
  DEFAULT_RUN_STYLE,
  FontResolutionError,
  prepareLayoutFontConfiguration,
  sha256FontBytes,
} from '../../layout/index.ts';
import { snapshotAdmittedFontFace } from '../document-export-font-resolution.ts';
import { createSessionExportShaping } from '../shared-export-shaping.ts';

const request = { family: 'DejaVu Sans', weight: 400, style: 'normal' } as const;
const bytes = new Uint8Array(
  await Bun.file(
    new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url)
  ).arrayBuffer()
);
const hash = sha256FontBytes(bytes);

async function exportText(text: string) {
  const session = await createSessionExportShaping(
    prepareLayoutFontConfiguration({
      epoch: 1,
      maxFontBytes: 2_000_000,
      sources: [{ request, id: 'face', bytes, hash, faceIndex: 0 }],
      defaultFont: { family: request.family, sizeHalfPoints: 22 },
    })
  );
  const width = session
    .createMeasurer()
    .measure(text, { ...DEFAULT_RUN_STYLE, fontFamily: request.family });
  const font = session.resolveFont(request);
  if (font instanceof FontResolutionError) throw font;
  return { width, face: snapshotAdmittedFontFace(font) };
}

test('a finished session releases its font file and leaves its shaped text cached', async () => {
  const targets: WeakRef<Uint8Array>[] = [];
  const widths: number[] = [];
  for (let index = 0; index < 12; index += 1) {
    const { width, face } = await exportText(`Session ${String.fromCharCode(65 + index)}`);
    widths.push(width);
    targets.push(new WeakRef(face.bytes));
  }
  let alive = targets.length;
  for (let turn = 0; turn < 40 && alive > 0; turn += 1) {
    await new Promise((done) => setTimeout(done, 0));
    Bun.gc(true);
    await new Promise((done) => setTimeout(done, 0));
    alive = targets.filter((target) => target.deref() !== undefined).length;
  }
  // A conservative stack scan can hold the last session, never one file for each session.
  expect(alive).toBeLessThanOrEqual(2);
  // A later session measures the same text from the cache, with its own font file.
  const again = await exportText('Session A');
  expect(again.width).toBe(widths[0]!);
  expect(sha256FontBytes(again.face.bytes)).toBe(hash);
});
