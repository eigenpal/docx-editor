// Several `a:blip` elements (CT_Blip, ECMA-376 Part 1, 20.1.8.13) can embed one image part.
// Their pictures settle to one validated byte handle, which the drawing bundle keeps once
// with a count of its owners. The bytes stay available until the last owner leaves.

import { afterAll, expect, mock, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import * as pictureBullets from '../numbering-picture-bullet-resources.ts';
import type { ValidatedImageBytesHandle } from '../../store/package/validated-image-bytes.ts';

// The bundle hands its handle owner to the picture bullet resolver. Keep it, so the test can
// add an owner as a picture bullet does. Captured before mocking: the namespace binding is
// live and would point at the wrapper.
const original = { ...pictureBullets };
let addOwner: ((handle: ValidatedImageBytesHandle) => void) | undefined;
// The mock stays for later files of a single-process run; it keeps no bundle after this file.
afterAll(() => {
  addOwner = undefined;
});
mock.module('../numbering-picture-bullet-resources.ts', () => ({
  ...original,
  createPictureBulletResourceResolver: (
    options: Parameters<typeof original.createPictureBulletResourceResolver>[0]
  ) => {
    addOwner = options.rememberReadyHandle;
    return original.createPictureBulletResourceResolver(options);
  },
}));

const { readOoxmlPackage } = await import('../../store/package/ooxml-package.ts');
const { createInlineDrawingLayoutBundle } = await import('../inline-drawing-source.ts');
const { createFixedMeasurer, layoutSemanticDocument } = await import('../semantic-layout.ts');
const { linesOf } = await import('../semantic-records.ts');
const { mintValidatedImageBytes } = await import('../../store/package/validated-image-bytes.ts');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const HEADER = '/word/header1.xml';
const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  ),
  (char) => char.charCodeAt(0)
);

const picture = (id: number, relationshipId: string) =>
  `<w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="381000"/>` +
  `<wp:docPr id="${id}" name="Picture ${id}"/><a:graphic>` +
  `<a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/>` +
  `<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relationshipId}"/>` +
  '<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/>' +
  '<a:ext cx="381000" cy="381000"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic>' +
  '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

/** A header with two pictures whose relationships target one image part. */
function setup() {
  const loaded = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="png" ContentType="image/png"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          `<Override PartName="${HEADER}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rHeader" Type="${R}/header" Target="header1.xml"/></Relationships>`
      ),
      'word/_rels/header1.xml.rels': strToU8(
        `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rA" Type="${R}/image" Target="media/image1.png"/>` +
          `<Relationship Id="rB" Type="${R}/image" Target="media/image1.png"/></Relationships>`
      ),
      'word/media/image1.png': PNG_1X1,
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>`
      ),
      'word/header1.xml': strToU8(
        `<w:hdr xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}">` +
          `<w:p>${picture(1, 'rA')}${picture(2, 'rB')}</w:p></w:hdr>`
      ),
    })
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  let pkg = loaded.package;
  let revision = 0;
  const reader = {
    currentPackage: () => pkg,
    packageRevision: () => revision,
    part: () => pkg.parts.get(pkg.mainDocumentPart)!,
  };
  const bundle = createInlineDrawingLayoutBundle({
    session: reader,
    decodePort: {
      async decode() {
        return { pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 };
      },
    },
    onResourcesChanged: () => {},
  });
  return {
    bundle,
    /** The resources of the header's pictures, in order. */
    resources() {
      const header = pkg.parts.get(HEADER);
      if (!header) throw new Error('missing header');
      const layout = layoutSemanticDocument(header, revision, {
        measurer: createFixedMeasurer(6, 14),
        inlineDrawingLayout: bundle.contextForPart(HEADER),
      });
      return linesOf(layout).flatMap((line) => (line.drawings ?? []).map((d) => d.resource));
    },
    /** Remove the header part. Image bytes and relationships stay, so its slot leaves alone. */
    removeHeader() {
      const parts = new Map(pkg.parts);
      parts.delete(HEADER);
      pkg = Object.freeze({ ...pkg, parts });
      revision += 1;
      bundle.sync(reader);
    },
  };
}

async function settle(bundle: { pendingResourceCount(): number }): Promise<void> {
  for (let turn = 0; turn < 50 && bundle.pendingResourceCount() > 0; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(bundle.pendingResourceCount()).toBe(0);
}

async function readyHandle(context: ReturnType<typeof setup>) {
  expect(context.resources().map((resource) => resource.kind)).toEqual(['pending', 'pending']);
  await settle(context.bundle);
  const [first, second] = context.resources();
  if (first?.kind !== 'ready' || second?.kind !== 'ready') throw new Error('pictures not ready');
  // One image part, one validated handle for both pictures.
  expect(second.validatedHandle).toBe(first.validatedHandle);
  expect(second.contentId).toBe(first.contentId);
  return { handle: first.validatedHandle, contentId: first.contentId };
}

test('two pictures of one image part share a handle until both leave', async () => {
  const context = setup();
  try {
    const { handle, contentId } = await readyHandle(context);
    expect(context.bundle.mintValidatedBytes(handle, contentId)).toEqual(PNG_1X1);
    context.removeHeader();
    // Both pictures left with their slot, so the bundle no longer owns the handle.
    expect(context.bundle.mintValidatedBytes(handle, contentId)).toBeNull();
    // The lookup still holds the bytes for another owner of the registry.
    expect(mintValidatedImageBytes(handle, contentId)).toEqual(PNG_1X1);
  } finally {
    context.bundle.dispose();
  }
});

test('an owner that leaves keeps the bytes available for the other owner', async () => {
  const context = setup();
  try {
    const { handle, contentId } = await readyHandle(context);
    if (!addOwner) throw new Error('the bundle made no picture bullet resolver');
    // Another owner of the same handle, as a picture bullet that shows it.
    addOwner(handle);
    context.removeHeader();
    expect(context.bundle.mintValidatedBytes(handle, contentId)).toEqual(PNG_1X1);
    context.bundle.dispose();
    expect(context.bundle.mintValidatedBytes(handle, contentId)).toBeNull();
  } finally {
    context.bundle.dispose();
  }
});
