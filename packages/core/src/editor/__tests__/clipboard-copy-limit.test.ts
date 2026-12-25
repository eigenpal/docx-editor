// The clipboard size limit counts the fragment's archive, so its compression decides whether a
// picture travels. The fragment therefore uses the archive writer of a saved document, slice size
// included: a picture that fits the limit in one of them fits it in the other. The limit is
// scaled down here with `maxFragmentBytes`.

import { expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import {
  loadPackage,
  fullBodyCoverage,
} from '../../store/__tests__/clipboard-fragment-fixtures.ts';
import { forgetOwnCopies, fragmentToPaste } from '../../store/store/clipboard-own-fragment.ts';
import { readZip, writeZip } from '../../store/package/zip.ts';
import { ZIP_WRITE_SLICE_BYTES } from '../../store/package/zip-write.ts';
import {
  buildCopyFlavours,
  DEFERRED_COPY_PARAGRAPHS,
  type CopyFlavourInput,
} from '../clipboard-copy-payload.ts';
import { fragmentFromHtml } from '../clipboard-fragment-codec.ts';
import { clipboardBase64Of, clipboardBase64Steps } from '../clipboard-html-base64.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const MEDIA = 'word/media/image1.png';

/** Noise longer than two slices: it stays long when compressed, and its size depends on them. */
const IMAGE = new Uint8Array(ZIP_WRITE_SLICE_BYTES * 2 + 40_000);
for (let index = 0, state = 88_172_645; index < IMAGE.length; index += 1) {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  IMAGE[index] = state >>> 11;
}

const line = '<w:p><w:r><w:t>Line of the draft</w:t></w:r></w:p>';
const picture =
  '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><wp:docPr id="1" name="p"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/>` +
  '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rImage"/></pic:blipFill><pic:spPr/>' +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';

function input(lines: number, image = IMAGE): CopyFlavourInput {
  const pkg = loadPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="png" ContentType="image/png"/>' +
          `<Override PartName="/word/document.xml" ContentType="${MAIN}"/></Types>`
      ),
      '_rels/.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rImage" Type="${R}/image" Target="media/image1.png"/></Relationships>`
      ),
      [MEDIA]: image,
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}">` +
          `<w:body>${line.repeat(lines)}${picture}${line}</w:body></w:document>`
      ),
    })
  );
  return { text: 'text', cellRectangle: false, pkg, coverage: fullBodyCoverage(pkg) };
}

/** The media bytes of the fragment in `html`, or null when they stayed behind. */
function copiedImage(html: string | null | undefined): Uint8Array | null {
  const fragment = html ? fragmentFromHtml(html) : null;
  if (!fragment) throw new Error('the copy has no fragment');
  return unzipSync(fragment.bytes)[MEDIA] ?? null;
}

/** The archive size of the whole fragment, which must be the size a save gives its parts. */
function archiveSize(copy: CopyFlavourInput): number {
  const { fragment } = buildCopyFlavours({ ...copy, fragmentOnly: true });
  const parts = readZip(fragment!.bytes);
  if (!parts.ok) throw new Error(parts.reason);
  expect(fragment!.bytes).toEqual(writeZip(parts.entries));
  return fragment!.bytes.byteLength;
}

test('a picture travels at the size limit and stays behind one byte under it', () => {
  const copy = input(2);
  const size = archiveSize(copy);
  const at = { ...copy, maxFragmentBytes: size };
  const under = { ...copy, maxFragmentBytes: size - 1 };

  // A range keeps its text without the picture.
  expect(copiedImage(buildCopyFlavours(at).html)).toEqual(IMAGE);
  expect(copiedImage(buildCopyFlavours(under).html)).toBeNull();
  expect(buildCopyFlavours(under).html).toContain('<img ');

  // One selected object refuses instead.
  const object = { requireFullFragment: true } as const;
  expect(copiedImage(buildCopyFlavours({ ...at, ...object }).html)).toEqual(IMAGE);
  expect(buildCopyFlavours({ ...under, ...object })).toMatchObject({ html: null, oversized: true });

  // A drag takes the fragment alone, and refuses too.
  const drag = { ...object, fragmentOnly: true } as const;
  const dragged = buildCopyFlavours({ ...at, ...drag }).fragment!;
  expect(unzipSync(dragged.bytes)[MEDIA]).toEqual(IMAGE);
  const refused = buildCopyFlavours({ ...under, ...drag });
  expect(refused).toMatchObject({ html: null, oversized: true });
  expect(refused.fragment).toBeUndefined();
});

test('a large picture selection applies the same limit before the copy event ends', () => {
  const copy = input(DEFERRED_COPY_PARAGRAPHS);
  const size = archiveSize(copy);
  for (const [maxFragmentBytes, image] of [
    [size, IMAGE],
    [size - 1, null],
  ] as const) {
    const now = buildCopyFlavours({ ...copy, maxFragmentBytes });
    const later = buildCopyFlavours({ ...copy, maxFragmentBytes, deferHtml: async () => {} });
    expect(later.pendingHtml).toBeUndefined();
    const html = later.html;
    if (image) expect(html).toBe(now.html);
    else {
      const read = (source: string) =>
        unzipSync(fragmentFromHtml(source)!.bytes)['word/document.xml'];
      expect(read(html!)).toEqual(read(now.html!));
      expect(html).not.toBe(now.html);
    }
    expect(copiedImage(html)).toEqual(image);
  }
});

test('replaying a reduced copy restores its own picture even when the text matches', () => {
  const secondImage = IMAGE.slice();
  secondImage[0] ^= 1;
  const budget = 4000;
  const reduced = (image: Uint8Array) => {
    const copy = buildCopyFlavours({ ...input(2, image), maxFragmentBytes: budget });
    const { bytes } = fragmentFromHtml(copy.html!)!;
    expect(bytes.length).toBeLessThanOrEqual(budget);
    expect(unzipSync(bytes)[MEDIA]).toBeUndefined();
    return bytes;
  };
  const first = reduced(IMAGE);
  const second = reduced(secondImage);
  expect(first).not.toEqual(second);
  expect(unzipSync(fragmentToPaste(first))[MEDIA]).toEqual(IMAGE);
  expect(unzipSync(fragmentToPaste(second))[MEDIA]).toEqual(secondImage);
  forgetOwnCopies();
  expect(unzipSync(fragmentToPaste(first))[MEDIA]).toBeUndefined();
});

test('a long fragment encodes in short steps, to the same base64', () => {
  const steps = clipboardBase64Steps(IMAGE);
  let count = 1;
  let next = steps.next();
  for (; !next.done; next = steps.next()) count += 1;
  expect(next.value).toBe(Buffer.from(IMAGE).toString('base64'));
  // One step encodes at most 32 KiB of text, which is 24 KiB of the bytes.
  expect(count).toBeGreaterThanOrEqual(IMAGE.length / (24 * 1024));
  for (const length of [0, 1, 2, 3, 24_575, 24_576, 24_577]) {
    const bytes = IMAGE.subarray(0, length);
    expect(clipboardBase64Of(bytes)).toBe(Buffer.from(bytes).toString('base64'));
  }
});
