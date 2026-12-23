// A picture names its media through a relationship: `a:blip/@r:embed` holds the id.
// CT_Blip: ECMA-376 Part 1, 20.1.8.13. ST_RelationshipId: ECMA-376 Part 1, 22.8.2.1.
// Deleting or replacing the picture drops that `Relationship` (ECMA-376 Part 2, 6.5.3.4) once
// nothing else in the part refers to it. Only a read of the whole part can tell, so these tests
// count those reads.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  cleanupOrphanImageMedia,
  removeExternalImageTargetIfUnused,
} from '../package/drawing-package-edit.ts';
import type { ImageDecodePort } from '../package/image-resources.ts';
import { readOoxmlPackage, type OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlElement, OoxmlNode } from '../package/ooxml-tree.ts';
import { TreePackageStore } from '../store/tree-package-store.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAIN = '/word/document.xml';
const MEDIA = '/word/media/image1.png';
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

const paragraph = (content: string) => `<w:p><w:r>${content}</w:r></w:p>`;
const picture = (blip: string) =>
  '<w:drawing><wp:inline><wp:extent cx="12700" cy="12700"/><wp:docPr id="1" name="photo"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/>` +
  `<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip ${blip}/></pic:blipFill><pic:spPr/>` +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
const imageRelationship = (id: string, target = 'media/image1.png', mode = 'Internal') =>
  `<Relationship Id="${id}" Type="${R}/image" Target="${target}" TargetMode="${mode}"/>`;

/** A picture near the start of 100 paragraphs. The last paragraph holds an unrelated reference. */
function packageWith(
  options: { blip?: string; relationships?: string; extra?: string } = {}
): OoxmlPackage {
  const text = paragraph('<w:t>Text</w:t>');
  const loaded = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          '<Default Extension="png" ContentType="image/png"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}" xmlns:x="urn:test"><w:body>` +
          text +
          paragraph(picture(options.blip ?? 'r:embed="rId2"')) +
          (options.extra ?? '') +
          text.repeat(97) +
          paragraph('<x:mark r:id="rIdMark"/>') +
          '</w:body></w:document>'
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL}">${options.relationships ?? imageRelationship('rId2')}</Relationships>`
      ),
      'word/media/image1.png': PNG,
    })
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.package;
}

/** The same package, with a count of the reads that reach the reference in the last paragraph. */
function countingReads(pkg: OoxmlPackage) {
  const work = { reads: 0 };
  const withCount = (node: OoxmlNode): OoxmlNode => {
    const element = node as OoxmlElement;
    if (element.localName === 'mark') {
      const attributes = element.attributes.map((attribute) =>
        Object.defineProperty({ ...attribute }, 'value', {
          enumerable: true,
          get() {
            work.reads += 1;
            return attribute.value;
          },
        })
      );
      return { ...element, attributes } as OoxmlNode;
    }
    return {
      ...element,
      children: [...element.children.slice(0, -1), withCount(element.children.at(-1)!)],
    } as OoxmlNode;
  };
  const part = pkg.parts.get(MAIN)!;
  const root = withCount(part.root) as typeof part.root;
  return { work, pkg: { ...pkg, parts: new Map([...pkg.parts, [MAIN, { ...part, root }]]) } };
}

function drawingIds(pkg: OoxmlPackage): string[] {
  const ids: string[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'drawing') ids.push(node.id);
    if (node.kind !== 'textValue') for (const child of node.children) walk(child);
  };
  walk(pkg.parts.get(MAIN)!.root);
  return ids;
}

const imageIds = (pkg: OoxmlPackage) =>
  (pkg.relationships.get(MAIN) ?? []).map((relationship) => relationship.id);

describe('one image cleanup reads its owner part once', () => {
  for (const action of ['delete', 'replace'] as const) {
    test(`${action} the only picture that uses the media`, async () => {
      const { pkg, work } = countingReads(packageWith());
      const store = new TreePackageStore(pkg, pkg.parts.get(MAIN)!);
      const [id] = drawingIds(pkg);
      work.reads = 0;
      const result =
        action === 'delete'
          ? store.deleteImage(BODY, id!)
          : await store.replaceImage(BODY, id!, PNG, 'image/png', decodePort, {
              expectedPackageRevision: store.packageRevision,
            });
      expect(result.ok).toBe(true);
      expect(work.reads).toBe(1);
      expect(imageIds(store.currentPackage())).not.toContain('rId2');
      expect(store.currentPackage().partBytes.has(MEDIA)).toBe(false);
      const media = [...store.currentPackage().partBytes.keys()].filter((name) =>
        name.startsWith('/word/media/')
      );
      expect(media).toHaveLength(action === 'replace' ? 1 : 0);
    });
  }

  test('a relationship that another picture shares stays', () => {
    const shared = paragraph(picture('r:embed="rId2"'));
    const { pkg, work } = countingReads(packageWith({ extra: shared }));
    const store = new TreePackageStore(pkg, pkg.parts.get(MAIN)!);
    work.reads = 0;
    expect(store.deleteImage(BODY, drawingIds(pkg)[0]!).ok).toBe(true);
    // One read asks about the relationship. The other asks about every relationship to the media.
    expect(work.reads).toBe(2);
    expect(imageIds(store.currentPackage())).toContain('rId2');
    expect(store.currentPackage().partBytes.get(MEDIA)).toEqual(PNG);
  });

  test('a linked picture drops its external target after one read', () => {
    const { pkg, work } = countingReads(
      packageWith({
        blip: 'r:link="rId2"',
        relationships: imageRelationship('rId2', 'https://example.com/picture.png', 'External'),
      })
    );
    expect(pkg.externalTargets.map((entry) => entry.id)).toEqual(['rId2']);
    const store = new TreePackageStore(pkg, pkg.parts.get(MAIN)!);
    work.reads = 0;
    expect(store.deleteImage(BODY, drawingIds(pkg)[0]!).ok).toBe(true);
    expect(work.reads).toBe(1);
    expect(store.currentPackage().externalTargets).toEqual([]);
  });

  test('two linked pictures that share a relationship keep its external target', () => {
    // `a:blip/@r:link` names a picture outside the package.
    const blip = 'r:link="rId2"';
    const { pkg, work } = countingReads(
      packageWith({
        blip,
        relationships: imageRelationship('rId2', 'https://example.com/picture.png', 'External'),
        extra: paragraph(picture(blip)),
      })
    );
    expect(pkg.externalTargets.map((entry) => entry.id)).toEqual(['rId2']);
    const store = new TreePackageStore(pkg, pkg.parts.get(MAIN)!);
    work.reads = 0;
    expect(store.deleteImage(BODY, drawingIds(pkg)[0]!).ok).toBe(true);
    expect(work.reads).toBe(1);
    expect(imageIds(store.currentPackage())).toContain('rId2');
    expect(store.currentPackage().externalTargets).toEqual(pkg.externalTargets);
  });
});

describe('the final target check', () => {
  const target = {
    ownerPart: MAIN,
    id: 'rId3',
    type: `${R}/image`,
    rawTarget: 'https://example.com/picture.png',
    sinkSafe: true,
  };

  test('reads the owner itself when called alone', () => {
    const { pkg, work } = countingReads(packageWith());
    const next = removeExternalImageTargetIfUnused(
      { ...pkg, externalTargets: [target] },
      MAIN,
      'rId3'
    );
    expect(work.reads).toBe(1);
    expect(next.externalTargets).toEqual([]);
  });

  test('keeps the target when the cleanup removes the owner part', () => {
    // A malformed package can give the picture's media part as the owner of the relationship.
    const base = packageWith({ relationships: '' });
    const owner = { ...base.parts.get(MAIN)!, name: MEDIA };
    const pkg: OoxmlPackage = {
      ...base,
      parts: new Map([...base.parts, [MEDIA, owner]]),
      externalTargets: [{ ...target, ownerPart: MEDIA }],
    };
    const next = cleanupOrphanImageMedia(pkg, MEDIA, MEDIA, 'rId3');
    expect(next.parts.has(MEDIA)).toBe(false);
    expect(next.externalTargets).toEqual(pkg.externalTargets);
  });
});
