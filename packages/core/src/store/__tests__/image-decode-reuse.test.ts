// A picture decoded once on a port is known at once to the next package with the same bytes.
//
// A host that loads the same document again makes a new package and a new lookup each time.
// Without the port's memory every picture went pending and decoded again. With it, the next
// lookup answers synchronously, after the same size, signature, header, and pixel checks.

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import {
  createOwnedImageResourceLookup,
  peekImageResource,
  validateRasterHeader,
  type ImageDecodePort,
} from '../package/image-resources.ts';
import { readOoxmlPackage, type OoxmlPackage } from '../package/ooxml-package.ts';
import { projectDrawingsInPackage } from '../package/drawing-projection.ts';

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

describe('decoded pictures across packages', () => {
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
