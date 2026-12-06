// Strict conformance packages (ECMA-376 Part 1, 2.1) open as their Transitional equivalents
// (Part 4, 2.1): namespaces, relationship types, and URI-valued attributes map at the read
// boundary, and a save writes consistent Transitional markup.
import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readOoxmlPackage, writeOoxmlPackage, type OoxmlPackage } from '../ooxml-package.ts';
import { setSteppedPartReadForTest } from '../ooxml-part-steps.ts';
import { projectDrawingsInPackage } from '../drawing-projection.ts';
import { parseDrawingPercentage } from '../drawing-shape-readers.ts';
import { canonicalOoxmlFingerprint } from '../ooxml-serialize.ts';
import {
  transitionalNamespaceUri,
  transitionalPrefixMappings,
  transitionalRelationshipType,
} from '../strict-identifiers.ts';
import type { OoxmlElement, OoxmlNode } from '../ooxml-tree.ts';

const S = 'http://purl.oclc.org/ooxml/';
const T = 'http://schemas.openxmlformats.org/';
const SW = `${S}wordprocessingml/main`;
const SR = `${S}officeDocument/relationships`;
const SA = `${S}drawingml/main`;
const SPIC = `${S}drawingml/picture`;
const SWP = `${S}drawingml/wordprocessingDrawing`;
const TW = `${T}wordprocessingml/2006/main`;
const TR = `${T}officeDocument/2006/relationships`;
const TA = `${T}drawingml/2006/main`;
const TPIC = `${T}drawingml/2006/picture`;
const REL = `${T}package/2006/relationships`;
const CT = `${T}package/2006/content-types`;
const WML = 'application/vnd.openxmlformats-officedocument';

// A 1x1 PNG, so the picture has bytes behind it.
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  ),
  (c) => c.charCodeAt(0)
);

const picture =
  `<w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="P"/>` +
  `<a:graphic><a:graphicData uri="${SPIC}"><pic:pic>` +
  `<pic:nvPicPr><pic:cNvPr id="1" name="P"/><pic:cNvPicPr/></pic:nvPicPr>` +
  `<pic:blipFill><a:blip r:embed="rImg"><a:alphaModFix amt="50%"/></a:blip>` +
  `<a:srcRect l="10%" t="12.5%"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm>` +
  `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
  `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

const documentXml =
  `<w:document xmlns:w="${SW}" xmlns:r="${SR}" xmlns:a="${SA}" xmlns:pic="${SPIC}" ` +
  `xmlns:wp="${SWP}" w:conformance="strict"><w:body>` +
  `<w:p><w:pPr><w:jc w:val="start"/><w:ind w:start="720" w:end="0.5in"/></w:pPr>` +
  `<w:r><w:rPr><w:b w:val="true"/><w:sz w:val="11pt"/></w:rPr><w:t>Strict text</w:t></w:r></w:p>` +
  `<w:p>${picture}</w:p>` +
  `<w:sdt><w:sdtPr><w:dataBinding w:prefixMappings="xmlns:ns0='${S}officeDocument/extendedProperties'" ` +
  `w:xpath="/ns0:Properties[1]/ns0:Company[1]"/></w:sdtPr>` +
  `<w:sdtContent><w:p><w:r><w:t>Bound</w:t></w:r></w:p></w:sdtContent></w:sdt>` +
  `<w:sectPr><w:pgSz w:w="612pt" w:h="792pt"/></w:sectPr></w:body></w:document>`;

function strictPackage(overrides: { rootRels?: string; documentXml?: string } = {}): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WML}.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/docProps/app.xml" ContentType="${WML}.extended-properties+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      overrides.rootRels ??
        `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rDoc" Type="${SR}/officeDocument" Target="word/document.xml"/>` +
          `<Relationship Id="rApp" Type="${SR}/extendedProperties" Target="docProps/app.xml"/>` +
          `</Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rImg" Type="${SR}/image" Target="media/image1.png"/></Relationships>`
    ),
    'word/document.xml': strToU8(overrides.documentXml ?? documentXml),
    'word/media/image1.png': PNG,
    'docProps/app.xml': strToU8(
      `<Properties xmlns="${S}officeDocument/extendedProperties"><Company>Example</Company></Properties>`
    ),
  });
}

function open(bytes: Uint8Array): OoxmlPackage {
  const result = readOoxmlPackage(bytes);
  if (!result.ok) throw new Error(`${result.reason} ${result.detail ?? ''}`);
  return result.package;
}

function elements(node: OoxmlNode, out: OoxmlElement[] = []): OoxmlElement[] {
  if (node.kind === 'textValue') return out;
  out.push(node);
  for (const child of node.children) elements(child, out);
  return out;
}

function attribute(element: OoxmlElement | undefined, localName: string): string | undefined {
  return element?.attributes.find((item) => item.localName === localName)?.value;
}

describe('Strict identifier tables', () => {
  test('map each Strict namespace to its Transitional equivalent', () => {
    expect(transitionalNamespaceUri(SW)).toBe(TW);
    expect(transitionalNamespaceUri(SR)).toBe(TR);
    expect(transitionalNamespaceUri(SA)).toBe(TA);
    expect(transitionalNamespaceUri(`${S}officeDocument/math`)).toBe(
      `${T}officeDocument/2006/math`
    );
    // Part 1, 15.2.12.2 and 15.2.12.3 against Part 4, 13.2.11 and 13.2.12: respelled.
    expect(transitionalNamespaceUri(`${S}officeDocument/extendedProperties`)).toBe(
      `${T}officeDocument/2006/extended-properties`
    );
    expect(transitionalNamespaceUri(`${S}officeDocument/customProperties`)).toBe(
      `${T}officeDocument/2006/custom-properties`
    );
  });

  test('map each Strict relationship type to its Transitional equivalent', () => {
    expect(transitionalRelationshipType(`${SR}/officeDocument`)).toBe(`${TR}/officeDocument`);
    expect(transitionalRelationshipType(`${SR}/hyperlink`)).toBe(`${TR}/hyperlink`);
    expect(transitionalRelationshipType(`${SR}/extendedProperties`)).toBe(
      `${TR}/extended-properties`
    );
    expect(transitionalRelationshipType(`${SR}/metadata/thumbnail`)).toBe(
      `${T}package/2006/relationships/metadata/thumbnail`
    );
  });

  test('keep every other identifier as it is authored', () => {
    for (const uri of [TW, `${S}unknown/main`, `${S}wordprocessingml/main/`, 'urn:example', '']) {
      expect(transitionalNamespaceUri(uri)).toBe(uri);
      expect(transitionalRelationshipType(uri)).toBe(uri);
    }
    // The Open Packaging Conventions identifiers are the same in both classes.
    expect(transitionalRelationshipType(`${REL}/metadata/core-properties`)).toBe(
      `${REL}/metadata/core-properties`
    );
  });

  test('map Strict namespaces inside data binding prefix mappings', () => {
    expect(
      transitionalPrefixMappings(`xmlns:a='${SW}' xmlns:b="urn:keep" xmlns:c='${S}nope'`)
    ).toBe(`xmlns:a='${TW}' xmlns:b="urn:keep" xmlns:c='${S}nope'`);
  });
});

describe('reading a Strict package', () => {
  test('finds the main document and reads one Transitional vocabulary', () => {
    const pkg = open(strictPackage());
    expect(pkg.mainDocumentPart).toBe('/word/document.xml');
    const root = pkg.parts.get('/word/document.xml')!.root;
    expect(root.kind).toBe('document');
    expect(root.namespaceUri).toBe(TW);
    expect(root.namespaceBindings.map((binding) => binding.namespaceUri)).not.toContain(SW);
    // The tree holds Transitional markup, so it claims no Strict conformance.
    expect(attribute(root, 'conformance')).toBeUndefined();
    const all = elements(root);
    expect(all.filter((node) => node.kind === 'paragraph').length).toBe(3);
    expect(all.filter((node) => node.kind === 'run').length).toBeGreaterThan(0);
    expect(all.some((node) => node.namespaceUri.startsWith(S))).toBe(false);

    const graphicData = all.find((node) => node.localName === 'graphicData');
    expect(attribute(graphicData, 'uri')).toBe(TPIC);
    const binding = all.find((node) => node.localName === 'dataBinding');
    expect(attribute(binding, 'prefixMappings')).toBe(
      `xmlns:ns0='${T}officeDocument/2006/extended-properties'`
    );
  });

  test('maps relationship types in the records and in the relationship part trees', () => {
    const pkg = open(strictPackage());
    expect(pkg.relationships.get('/')!.map((record) => record.type)).toEqual([
      `${TR}/officeDocument`,
      `${TR}/extended-properties`,
    ]);
    expect(pkg.relationships.get('/word/document.xml')![0]!.type).toBe(`${TR}/image`);
    const rootRels = elements(pkg.parts.get('/_rels/.rels')!.root);
    expect(rootRels.flatMap((node) => attribute(node, 'Type') ?? [])).toEqual([
      `${TR}/officeDocument`,
      `${TR}/extended-properties`,
    ]);
    expect(pkg.parts.get('/docProps/app.xml')!.root.namespaceUri).toBe(
      `${T}officeDocument/2006/extended-properties`
    );
  });

  test('projects a Strict picture with its percentage crop and opacity', () => {
    const [drawing] = projectDrawingsInPackage(open(strictPackage()));
    expect(drawing?.kind).toBe('inline');
    expect(drawing?.picture?.embeddedRelationshipId).toBe('rImg');
    expect(drawing?.picture?.crop.left).toBeCloseTo(0.1, 10);
    expect(drawing?.picture?.crop.top).toBeCloseTo(0.125, 10);
    expect(drawing?.effects.opacity).toBeCloseTo(0.5, 10);
  });

  test('reads a long part in steps with the same mapping', () => {
    const restore = setSteppedPartReadForTest(64, 128);
    try {
      const stepped = open(strictPackage());
      restore();
      const whole = open(strictPackage());
      const fingerprint = (pkg: OoxmlPackage) =>
        canonicalOoxmlFingerprint(pkg.parts.get('/word/document.xml')!);
      expect(fingerprint(stepped)).toBe(fingerprint(whole));
    } finally {
      restore();
    }
  });

  test('keeps refusing a package with no main document relationship', () => {
    const unknownType = readOoxmlPackage(
      strictPackage({
        rootRels: `<Relationships xmlns="${REL}"><Relationship Id="r" Type="${S}officeDocument/relationships/unknown" Target="word/document.xml"/></Relationships>`,
      })
    );
    expect(unknownType.ok ? 'ok' : unknownType.reason).toBe('no-main-document');
  });
});

describe('saving a Strict package', () => {
  test('writes consistent Transitional markup that reopens to the same tree', () => {
    const pkg = open(strictPackage());
    const saved = writeOoxmlPackage(pkg);
    const entries = unzipSync(saved);
    for (const [name, bytes] of Object.entries(entries)) {
      if (!/\.(xml|rels)$/.test(name)) continue;
      const xml = strFromU8(bytes);
      expect(xml).not.toContain('purl.oclc.org/ooxml');
      expect(xml).not.toContain('conformance');
    }
    const document = strFromU8(entries['word/document.xml']!);
    expect(document).toContain(`xmlns:w="${TW}"`);
    expect(strFromU8(entries['_rels/.rels']!)).toContain(`Type="${TR}/officeDocument"`);
    const reopened = open(saved);
    for (const [name, part] of pkg.parts) {
      expect(canonicalOoxmlFingerprint(reopened.parts.get(name)!)).toBe(
        canonicalOoxmlFingerprint(part)
      );
    }
  });
});

describe('DrawingML percentages', () => {
  test('read the integer and the percentage literal in 1000ths of a percent', () => {
    expect(parseDrawingPercentage('50000')).toBe(50_000);
    expect(parseDrawingPercentage('+50000')).toBe(50_000);
    expect(parseDrawingPercentage('50%')).toBe(50_000);
    expect(parseDrawingPercentage('12.5%')).toBe(12_500);
    expect(parseDrawingPercentage('-0.001%')).toBe(-1);
    for (const bad of ['', '%', '50 %', '5e4', '+50%', '1.%', '99999999999', undefined]) {
      expect(parseDrawingPercentage(bad)).toBeNull();
    }
  });
});
