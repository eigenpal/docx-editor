// A picture decoded once on a port is known at once to the next package with the same bytes.
//
// A host that loads the same document again makes a new package and a new lookup each time.
// Without the port's memory every picture went pending and decoded again. With it, the next
// lookup answers synchronously, after the same size, signature, header, and pixel checks.

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import {
  createOwnedImageResourceLookup,
  decodeRasterHeader,
  peekImageResource,
  validateRasterHeader,
  type ImageDecodePort,
} from '../package/image-resources.ts';
import { readOoxmlPackage, type OoxmlPackage } from '../package/ooxml-package.ts';
import { projectDrawingsInPackage } from '../package/drawing-projection.ts';
import { mintValidatedImageBytes } from '../package/validated-image-bytes.ts';
import { DEFAULT_IMAGE_RESOURCE_LIMITS } from '../runtime/limits.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);

function countingPort(): ImageDecodePort & { calls: number } {
  const port = {
    calls: 0,
    async decode(bytes: Uint8Array, mime: Parameters<ImageDecodePort['decode']>[1]) {
      port.calls += 1;
      const header = validateRasterHeader(bytes, mime);
      if (!header) throw new Error('header required');
      return { pixelWidth: header.pixelWidth, pixelHeight: header.pixelHeight, dpiX: 96, dpiY: 96 };
    },
  };
  return port;
}

function packageWith(image: Uint8Array, contentType = 'image/png'): OoxmlPackage {
  const drawing =
    `<w:p><w:r><w:drawing><wp:inline xmlns:wp="${WP}"><wp:extent cx="914400" cy="914400"/>` +
    `<wp:docPr id="1" name="pic"/><a:graphic xmlns:a="${A}">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="${PIC}"><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill><pic:spPr/></pic:pic>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const opened = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          `<Default Extension="png" ContentType="${contentType}"/>` +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${drawing}</w:body></w:document>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL_NS}"><Relationship Id="rId2" Type="${R}/image" Target="media/image1.png"/></Relationships>`
      ),
      'word/media/image1.png': image,
    })
  );
  if (!opened.ok) throw new Error(opened.reason);
  return opened.package;
}

function projectionOf(pkg: OoxmlPackage) {
  const projection = projectDrawingsInPackage(pkg)[0];
  if (!projection) throw new Error('no drawing');
  return projection;
}

test('a graphic without a picture needs no pending image or decoder', async () => {
  const pkg = packageWith(PNG_1X1);
  const decodePort = countingPort();
  const lookup = createOwnedImageResourceLookup(pkg, { decodePort });
  const shape = { ...projectionOf(pkg), picture: null };
  try {
    const state = peekImageResource(lookup, shape);
    expect(state).toEqual(await lookup.resolveForProjection(shape));
    expect(state).toMatchObject({ kind: 'unrenderable', reason: 'non-picture-graphic' });
    expect(decodePort.calls).toBe(0);
    // A host-supplied lookup still chooses its own answer.
    expect(peekImageResource({ ...lookup }, shape)).toBeUndefined();
  } finally {
    lookup.dispose();
  }
  expect(peekImageResource(lookup, shape)).toBeUndefined();
});

describe('decoded pictures across packages', () => {
  test('the header decoder settles a first raster only after size and MIME checks', () => {
    const pkg = packageWith(PNG_1X1);
    const decodePort = { decode: decodeRasterHeader };
    const lookup = createOwnedImageResourceLookup(pkg, { decodePort });
    const bounded = createOwnedImageResourceLookup(pkg, {
      decodePort,
      limits: { maxEncodedBytes: 1 },
    });
    const mismatch = packageWith(PNG_1X1, 'image/svg+xml');
    const invalid = createOwnedImageResourceLookup(mismatch, { decodePort });
    try {
      expect(peekImageResource(lookup, projectionOf(pkg))).toMatchObject({
        kind: 'ready',
        pixelWidth: 1,
        pixelHeight: 1,
        dpiX: 96,
        dpiY: 96,
      });
      expect(peekImageResource(bounded, projectionOf(pkg))).toBeUndefined();
      expect(peekImageResource(invalid, projectionOf(mismatch))).toBeUndefined();
    } finally {
      for (const resource of [lookup, bounded, invalid]) resource.dispose();
    }
  });

  test('a second package with the same bytes is ready at once, without a second decode', async () => {
    const port = countingPort();
    const first = packageWith(PNG_1X1);
    const firstLookup = createOwnedImageResourceLookup(first, { decodePort: port });
    expect(peekImageResource(firstLookup, projectionOf(first))).toBeUndefined();
    const settled = await firstLookup.resolveForProjection(projectionOf(first));
    expect(settled.kind).toBe('ready');
    expect(port.calls).toBe(1);

    const second = packageWith(new Uint8Array(PNG_1X1));
    const secondLookup = createOwnedImageResourceLookup(second, { decodePort: port });
    const known = peekImageResource(secondLookup, projectionOf(second));
    expect(known?.kind).toBe('ready');
    if (known?.kind !== 'ready' || settled.kind !== 'ready') throw new Error('not ready');
    expect(known.contentId).toBe(settled.contentId);
    expect([known.pixelWidth, known.pixelHeight]).toEqual([1, 1]);
    // The async path takes the same answer, still without a decode.
    expect((await secondLookup.resolveForProjection(projectionOf(second))).kind).toBe('ready');
    expect(port.calls).toBe(1);
    firstLookup.dispose();
    secondLookup.dispose();
  });

  test('another port, other bytes, or a disposed lookup knows nothing yet', async () => {
    const port = countingPort();
    const first = packageWith(PNG_1X1);
    const lookup = createOwnedImageResourceLookup(first, { decodePort: port });
    await lookup.resolveForProjection(projectionOf(first));

    const otherPort = createOwnedImageResourceLookup(packageWith(PNG_1X1), {
      decodePort: countingPort(),
    });
    expect(peekImageResource(otherPort, projectionOf(first))).toBeUndefined();

    const changed = new Uint8Array(PNG_1X1);
    changed[changed.length - 5] ^= 0xff;
    const otherBytes = packageWith(changed);
    const changedLookup = createOwnedImageResourceLookup(otherBytes, { decodePort: port });
    expect(peekImageResource(changedLookup, projectionOf(otherBytes))).toBeUndefined();

    const disposed = createOwnedImageResourceLookup(packageWith(PNG_1X1), { decodePort: port });
    disposed.dispose();
    expect(peekImageResource(disposed, projectionOf(first))).toBeUndefined();
    for (const each of [lookup, otherPort, changedLookup]) each.dispose();
  });

  test('a content type of another class than the bytes is not answered early', async () => {
    const port = countingPort();
    const first = packageWith(PNG_1X1);
    const lookup = createOwnedImageResourceLookup(first, { decodePort: port });
    await lookup.resolveForProjection(projectionOf(first));
    const mislabeled = packageWith(PNG_1X1, 'image/svg+xml');
    const mislabeledLookup = createOwnedImageResourceLookup(mislabeled, { decodePort: port });
    expect(peekImageResource(mislabeledLookup, projectionOf(mislabeled))).toBeUndefined();
    const resolved = await mislabeledLookup.resolveForProjection(projectionOf(mislabeled));
    expect(resolved.kind).toBe('unrenderable');
    lookup.dispose();
    mislabeledLookup.dispose();
  });
});

/** {@link PNG_1X1} with a `width` by `height` IHDR. Only the header is read. */
function pngOfSize(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(PNG_1X1);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe('the header decoder of the server', () => {
  const limits = (overrides: Partial<typeof DEFAULT_IMAGE_RESOURCE_LIMITS>) => ({
    ...DEFAULT_IMAGE_RESOURCE_LIMITS,
    ...overrides,
  });

  test('a decode refuses a picture past the dimension or pixel limit', async () => {
    const bytes = pngOfSize(4, 2);
    expect(await decodeRasterHeader(bytes, 'image/png', limits({}))).toEqual({
      pixelWidth: 4,
      pixelHeight: 2,
      dpiX: 96,
      dpiY: 96,
    });
    expect(await decodeRasterHeader(bytes, 'image/png', limits({ maxPixels: 8 }))).toMatchObject({
      pixelWidth: 4,
    });
    await expect(
      decodeRasterHeader(bytes, 'image/png', limits({ maxDimension: 3 }))
    ).rejects.toThrow('Image dimensions exceed resource limits');
    await expect(decodeRasterHeader(bytes, 'image/png', limits({ maxPixels: 7 }))).rejects.toThrow(
      'Image dimensions exceed resource limits'
    );
    await expect(
      decodeRasterHeader(new Uint8Array([1, 2, 3]), 'image/png', limits({}))
    ).rejects.toThrow('Unsupported or malformed image/png image');
  });

  test('a peek refuses a picture past the dimension or pixel limit, and so does the decode', async () => {
    const pkg = packageWith(pngOfSize(4, 2));
    const decodePort = { decode: decodeRasterHeader };
    for (const bound of [{ maxDimension: 3 }, { maxPixels: 7 }]) {
      const lookup = createOwnedImageResourceLookup(pkg, { decodePort, limits: bound });
      try {
        expect(peekImageResource(lookup, projectionOf(pkg))).toBeUndefined();
        expect(await lookup.resolveForProjection(projectionOf(pkg))).toMatchObject({
          kind: 'unrenderable',
          reason: 'resource-limit',
        });
      } finally {
        lookup.dispose();
      }
    }
    const fits = createOwnedImageResourceLookup(pkg, { decodePort, limits: { maxPixels: 8 } });
    try {
      expect(peekImageResource(fits, projectionOf(pkg))).toMatchObject({
        kind: 'ready',
        pixelWidth: 4,
        pixelHeight: 2,
      });
    } finally {
      fits.dispose();
    }
  });

  test('bytes changed after the peek do not change the settled picture', () => {
    const original = pngOfSize(4, 2);
    const pkg = packageWith(new Uint8Array(original));
    const lookup = createOwnedImageResourceLookup(pkg, {
      decodePort: { decode: decodeRasterHeader },
    });
    try {
      const peeked = peekImageResource(lookup, projectionOf(pkg));
      if (peeked?.kind !== 'ready') throw new Error('not ready');
      const { contentId } = peeked;
      // The package's own bytes change in place: another width, and other pixel data.
      const live = pkg.partBytes.get('/word/media/image1.png')!;
      new DataView(live.buffer, live.byteOffset).setUint32(16, 9);
      live[live.length - 20] ^= 0xff;
      // The picture keeps the bytes, size, and content id it was validated with.
      expect(mintValidatedImageBytes(peeked.validatedHandle, contentId)).toEqual(original);
      expect(peeked).toMatchObject({ kind: 'ready', contentId, pixelWidth: 4, pixelHeight: 2 });
    } finally {
      lookup.dispose();
    }
  });

  test('a custom port with the same answers still waits for its first decode', async () => {
    let calls = 0;
    // Not the header decoder itself, so the lookup cannot know that it reads only the header.
    const port: ImageDecodePort = {
      decode(...args) {
        calls += 1;
        return decodeRasterHeader(...args);
      },
    };
    const first = packageWith(pngOfSize(3, 3));
    const firstLookup = createOwnedImageResourceLookup(first, { decodePort: port });
    const secondPackage = packageWith(pngOfSize(3, 3));
    const secondLookup = createOwnedImageResourceLookup(secondPackage, { decodePort: port });
    try {
      expect(peekImageResource(firstLookup, projectionOf(first))).toBeUndefined();
      expect((await firstLookup.resolveForProjection(projectionOf(first))).kind).toBe('ready');
      expect(calls).toBe(1);
      // The remembered decode answers the same bytes at once.
      expect(peekImageResource(secondLookup, projectionOf(secondPackage))).toMatchObject({
        kind: 'ready',
        pixelWidth: 3,
      });
      expect(calls).toBe(1);
    } finally {
      firstLookup.dispose();
      secondLookup.dispose();
    }
  });
});
