// A blip can hold more versions of its image in `a:extLst` (CT_OfficeArtExtensionList, ECMA-376
// Part 1, 20.1.2.2.15), such as an SVG. A new image drops them, and every image part that a
// replaced or deleted picture used goes when nothing else uses it.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { ImageDecodePort } from '../package/image-resources.ts';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlPackage,
} from '../package/ooxml-package.ts';
import { serializeOoxmlPart, type OoxmlNode } from '../package/ooxml-tree.ts';
import { TreePackageStore } from '../store/tree-package-store.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const SVG = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main';
const A14 = 'http://schemas.microsoft.com/office/drawing/2010/main';
const PHOTO = 'http://schemas.microsoft.com/office/2007/relationships/hdphoto';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const BODY = { kind: 'body' } as const;
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (character) => character.charCodeAt(0)
);
const decodePort: ImageDecodePort = {
  decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
};

const extension = (uri: string, content: string) => `<a:ext uri="{${uri}}">${content}</a:ext>`;
const svg = extension(
  '96DAC541-7B7A-43D3-8B79-37D633B846F1',
  `<asvg:svgBlip xmlns:asvg="${SVG}" r:embed="rSvg"/>`
);
const effect = extension(
  'BEBA8EAE-BF5A-486C-A8C5-ECC9F3942E4B',
  `<a14:imgProps xmlns:a14="${A14}"><a14:imgLayer r:embed="rPhoto"><a14:imgEffect>` +
    '<a14:artisticBlur/></a14:imgEffect></a14:imgLayer></a14:imgProps>'
);
const dpi = extension(
  '28A0092B-C50C-407E-A947-70E740481C1C',
  `<a14:useLocalDpi xmlns:a14="${A14}" val="0"/>`
);
const picture = (extensions: string, id = 'rPng') =>
  '<w:drawing><wp:inline><wp:extent cx="12700" cy="12700"/><wp:docPr id="1" name="photo"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/>` +
  `<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}">${extensions}</a:blip>` +
  '</pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
const list = (...extensions: string[]) => `<a:extLst>${extensions.join('')}</a:extLst>`;
const paragraph = (content: string) => `<w:p><w:r>${content}</w:r></w:p>`;

const alternate = (choice: string, fallback: string) =>
  `<mc:AlternateContent><mc:Choice Requires="wps">${choice}</mc:Choice>` +
  `<mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;

const FILES = {
  'word/media/image1.png': PNG,
  'word/media/image2.svg': strToU8('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  'word/media/hdphoto1.wdp': strToU8('photo'),
  'word/media/image3.png': PNG,
};

function open(body: string) {
  const relationship = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="${type}" Target="media/${target}"/>`;
  const loaded = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          '<Default Extension="png" ContentType="image/png"/><Default Extension="svg" ContentType="image/svg+xml"/>' +
          '<Default Extension="wdp" ContentType="image/vnd.ms-photo"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"` +
          ` xmlns:mc="${MC}" xmlns:wps="${WPS}"><w:body>${body}</w:body></w:document>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}">${relationship('rPng', `${R}/image`, 'image1.png')}` +
          relationship('rSvg', `${R}/image`, 'image2.svg') +
          relationship('rPhoto', PHOTO, 'hdphoto1.wdp') +
          `${relationship('rCopy', `${R}/image`, 'image3.png')}</Relationships>`
      ),
      ...FILES,
    })
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.mainDocumentPart;
  return new TreePackageStore(loaded.package, loaded.package.parts.get(main)!);
}

/** What a reopened copy of the document holds. */
function savedOf(store: TreePackageStore) {
  const reopened = readOoxmlPackage(writeOoxmlPackage(store.currentPackage()));
  if (!reopened.ok) throw new Error(reopened.reason);
  const pkg = reopened.package;
  return {
    xml: serializeOoxmlPart(pkg.parts.get(pkg.mainDocumentPart)!),
    media: [...pkg.partBytes.keys()].filter((name) => name.includes('/media/')).sort(),
    ids: (pkg.relationships.get(pkg.mainDocumentPart) ?? []).map((entry) => entry.id),
  };
}

/** The first picture atom: a drawing, or the alternate content around it. */
function atomIn(pkg: OoxmlPackage): string {
  const find = (node: OoxmlNode): string | null => {
    if (node.kind === 'textValue') return null;
    if (node.localName === 'drawing' || node.localName === 'AlternateContent') return node.id;
    for (const child of node.children) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  return find(pkg.parts.get(pkg.mainDocumentPart)!.root)!;
}
const atomOf = (store: TreePackageStore) => atomIn(store.currentPackage());

async function replaceFirst(store: TreePackageStore) {
  const result = await store.replaceImage(BODY, atomOf(store), PNG, 'image/png', decodePort, {
    expectedPackageRevision: store.packageRevision,
  });
  expect(result.ok).toBe(true);
}

describe('a new image', () => {
  test('drops the SVG and photo versions of the old one, and undo brings them back', async () => {
    const store = open(paragraph(picture(list(svg, effect))));
    const before = savedOf(store);
    await replaceFirst(store);
    const after = savedOf(store);
    expect(after.xml).toMatch(/<a:blip r:embed="[^"]+"\/>/);
    expect(after.media).toHaveLength(2);
    expect(after.media).toContain('/word/media/image3.png');
    expect(after.media).not.toContain('/word/media/image1.png');
    expect(after.ids.filter((id) => ['rPng', 'rSvg', 'rPhoto'].includes(id))).toEqual([]);
    expect(store.undo()).not.toBeNull();
    expect(savedOf(store)).toEqual(before);
    expect(store.redo()).not.toBeNull();
    expect(savedOf(store)).toEqual(after);
  });

  test('keeps an extension that holds no version of the image', async () => {
    const store = open(paragraph(picture(list(svg, dpi))));
    await replaceFirst(store);
    const { xml } = savedOf(store);
    expect(xml).not.toContain('svgBlip');
    expect(xml).toMatch(
      /<a:extLst><a:ext uri="\{28A0092B[^>]*><a14:useLocalDpi[^>]*\/><\/a:ext><\/a:extLst>/
    );
  });

  test('keeps an SVG that another picture shows', async () => {
    const store = open(paragraph(picture(list(svg))) + paragraph(picture(list(svg))));
    await replaceFirst(store);
    const { xml, ids, media } = savedOf(store);
    expect(xml.match(/svgBlip/g)).toHaveLength(1);
    expect(ids).toEqual(expect.arrayContaining(['rPng', 'rSvg']));
    expect(media).toContain('/word/media/image2.svg');
  });

  test('takes the image of the copy in mc:Fallback away', async () => {
    const store = open(paragraph(alternate(picture(list(svg)), picture('', 'rCopy'))));
    const before = savedOf(store);
    await replaceFirst(store);
    const after = savedOf(store);
    expect(after.xml).not.toContain('svgBlip');
    const embeds = [...after.xml.matchAll(/r:embed="([^"]+)"/g)].map((match) => match[1]!);
    expect(embeds).toHaveLength(2);
    expect(new Set(embeds).size).toBe(1);
    expect(after.ids).toContain(embeds[0]!);
    for (const id of ['rPng', 'rSvg', 'rCopy']) expect(after.ids).not.toContain(id);
    expect(after.media).not.toContain('/word/media/image3.png');
    expect(store.undo()).not.toBeNull();
    expect(savedOf(store)).toEqual(before);
  });

  test('keeps the image of another picture in mc:Fallback', async () => {
    const cropped = picture('', 'rCopy').replace('</a:blip>', '</a:blip><a:srcRect l="5000"/>');
    const store = open(paragraph(alternate(picture(list(svg)), cropped)));
    await replaceFirst(store);
    const { xml, ids, media } = savedOf(store);
    expect(xml).toContain('r:embed="rCopy"');
    expect(ids).toContain('rCopy');
    expect(ids).not.toContain('rSvg');
    expect(media).toContain('/word/media/image3.png');
  });
});

describe('a deleted picture', () => {
  test('takes every version of its image with it', () => {
    const store = open(paragraph(picture(list(svg, effect))));
    expect(store.deleteImage(BODY, atomOf(store)).ok).toBe(true);
    expect(savedOf(store)).toMatchObject({ media: ['/word/media/image3.png'], ids: ['rCopy'] });
  });

  test('takes the image of the copy in mc:Fallback with it', () => {
    const store = open(paragraph(alternate(picture(list(svg)), picture('', 'rCopy'))));
    const before = savedOf(store);
    expect(store.deleteImage(BODY, atomOf(store)).ok).toBe(true);
    const { ids, media, xml } = savedOf(store);
    expect({ ids, media }).toEqual({ ids: ['rPhoto'], media: ['/word/media/hdphoto1.wdp'] });
    expect(xml).not.toContain('AlternateContent');
    expect(store.undo()).not.toBeNull();
    expect(savedOf(store)).toEqual(before);
  });

  test('keeps an SVG that another picture shows', () => {
    const store = open(paragraph(picture(list(svg))) + paragraph(picture(list(svg))));
    expect(store.deleteImage(BODY, atomOf(store)).ok).toBe(true);
    expect(savedOf(store).ids).toEqual(expect.arrayContaining(['rPng', 'rSvg']));
  });
});

test('a picture inserted over another one takes the versions of the old one away', async () => {
  const store = open(paragraph(picture(list(svg, effect))));
  const pkg = store.currentPackage();
  const [first] = pkg.parts.get(pkg.mainDocumentPart)!.root.children;
  const paragraphId = (first as Extract<OoxmlNode, { children: readonly OoxmlNode[] }>).children[0]!
    .id;
  const result = await store.insertImage(BODY, {
    paragraphId,
    offset: 0,
    replaceDrawingNodeId: atomOf(store),
    bytes: PNG,
    mime: 'image/png',
    widthPoints: 12,
    heightPoints: 12,
    decodePort,
    expectedPackageRevision: store.packageRevision,
  });
  expect(result.ok).toBe(true);
  const { xml, ids } = savedOf(store);
  expect(xml).not.toContain('extLst');
  expect(ids.filter((id) => ['rPng', 'rSvg', 'rPhoto'].includes(id))).toEqual([]);
});
