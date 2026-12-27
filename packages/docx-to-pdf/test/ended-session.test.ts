/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A session that ends during an export answers null for each later picture, the same answer as
// for a picture without usable bytes. An export that still needs a picture must refuse. It must
// never return a PDF without the picture, or blame the document for it.
import { afterEach, describe, expect, test } from 'bun:test';
import { crc32, deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import {
  ExportResourceError,
  PdfFidelityError,
  exportPdf,
  exportPdfFrom,
  openDocumentForExport,
  type PdfExportSession,
} from '../src/index.ts';
import { docx, paragraph } from './fixture.ts';

const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const PICTURES = 6;

/** A one-pixel RGB picture. Each `shade` is another picture. */
function png(shade: number): Uint8Array {
  const chunk = (tag: string, data: Uint8Array): Buffer => {
    const tagged = Buffer.concat([Buffer.from(tag), data]);
    const framed = Buffer.alloc(tagged.length + 8);
    framed.writeUInt32BE(data.length, 0);
    tagged.copy(framed, 4);
    framed.writeUInt32BE(crc32(tagged), tagged.length + 4);
    return framed;
  };
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
      chunk('IDAT', deflateSync(Buffer.from([0, shade, 0x80, 0xc0]))),
      chunk('IEND', Buffer.alloc(0)),
    ])
  );
}
const relationships = (items: string): string =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
const media = Object.fromEntries(
  Array.from({ length: PICTURES }, (_, i) => [`word/media/p${i}.png`, png(i * 16)])
);

const relationsTo = (target: (index: number) => string): string =>
  Array.from(
    { length: PICTURES },
    (_, i) => `<Relationship Id="p${i}" Type="${RELS}/image" Target="media/${target(i)}"/>`
  ).join('');
const pictureRels = relationships(relationsTo((i) => `p${i}.png`));
const NAMESPACES =
  `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${RELS}" ` +
  `xmlns:wp="${DML}/wordprocessingDrawing" xmlns:a="${DML}/main" xmlns:pic="${DML}/picture" ` +
  'xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"';
const times = (item: (index: number) => string): string =>
  Array.from({ length: PICTURES }, (_, i) => item(i)).join('');

/** One picture (a:blip, CT_Blip, ECMA-376 Part 1 §20.1.8.13), 360000 EMU square. */
const member = (index: number, y = 0): string =>
  `<pic:pic><pic:nvPicPr><pic:cNvPr id="${index + 1}" name="p${index}"/><pic:cNvPicPr/></pic:nvPicPr>` +
  `<pic:blipFill><a:blip r:embed="p${index}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  `<pic:spPr><a:xfrm><a:off x="0" y="${y}"/><a:ext cx="360000" cy="360000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`;
const graphic = (uri: string, content: string, height = 360000): string =>
  `<w:p><w:r><w:drawing ${NAMESPACES}><wp:inline><wp:extent cx="360000" cy="${height}"/><wp:docPr id="1" name="d"/>` +
  `<a:graphic><a:graphicData uri="${uri}">${content}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
const picture = (index: number): string => graphic(`${DML}/picture`, member(index));
const PAGE_BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

const pictures = docx(paragraph('Pictures') + times(picture), {
  'word/_rels/document.xml.rels': pictureRels,
  ...media,
});

/** The header picture paints once on each page. */
const headers = docx(
  times((i) => (i ? PAGE_BREAK : '') + paragraph(`Page ${i}`)) +
    '<w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr>',
  {
    'word/_rels/document.xml.rels': relationships(
      `<Relationship Id="h" Type="${RELS}/header" Target="header1.xml"/>`
    ),
    'word/header1.xml': `<w:hdr ${NAMESPACES}>${picture(0)}</w:hdr>`,
    'word/_rels/header1.xml.rels': pictureRels,
    ...media,
  }
);

const HEIGHT = PICTURES * 360000;
const groupFrame = `<a:off x="0" y="0"/><a:ext cx="360000" cy="${HEIGHT}"/><a:chOff x="0" y="0"/><a:chExt cx="360000" cy="${HEIGHT}"/>`;
/** One group whose members all use the same picture. */
const group = docx(
  graphic(
    'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup',
    `<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm>${groupFrame}</a:xfrm></wpg:grpSpPr>${times((i) => member(i, i * 360000))}</wpg:wgp>`,
    HEIGHT
  ),
  { 'word/_rels/document.xml.rels': relationships(relationsTo(() => 'p0.png')), ...media }
);

/** A placeable WMF that draws one line to (`to`, `to`). */
function wmf(to: number): Uint8Array {
  // The placeable header with its checksum, the metafile header, then the records.
  const placeable = [0xcdd7, 0x9ac6, 0, 0, 0, 96, 96, 96, 0, 0];
  const checksum = placeable.reduce((sum, word) => sum ^ word, 0);
  const records = [5, 0, 0x020b, 0, 0, 5, 0, 0x020c, 96, 96, 5, 0, 0x0213, to, to, 3, 0, 0];
  const header = [1, 9, 0x0300, 9 + records.length, 0, 0, 5, 0, 0];
  return new Uint8Array(Uint16Array.from([...placeable, checksum, ...header, ...records]).buffer);
}
/** An EMF that draws one line to (`to`, `to`). */
function emf(to: number): Uint8Array {
  // A move, the line, and the end. Each record starts with its type and its length in bytes.
  const records = [27, 16, 5, 5, 54, 16, to, to, 14, 20, 0, 16, 20];
  // The bounds and the frame, the signature and the version, the size and the counts, the device.
  const header = [1, 88, 0, 0, 100, 100, 0, 0, 2600, 2600, 0x464d4520, 0x10000];
  header.push(88 + records.length * 4, 4, 1, 0, 0, 0, 1000, 1000, 260, 260);
  return new Uint8Array(Uint32Array.from([...header, ...records]).buffer);
}
const METAFILES = { wmf, emf };
type MetafileType = keyof typeof METAFILES;
/** Metafile pictures. The parts with an index in `broken` have no valid signature. */
const metafileDocument = (type: MetafileType, broken: readonly number[] = []): Uint8Array =>
  docx(times(picture), {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="${type}" ContentType="image/x-${type}"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    'word/_rels/document.xml.rels': relationships(relationsTo((i) => `p${i}.${type}`)),
    ...Object.fromEntries(
      Array.from({ length: PICTURES }, (_, i) => [
        `word/media/p${i}.${type}`,
        broken.includes(i) ? new Uint8Array(64) : METAFILES[type](30 + i),
      ])
    ),
  });
const metafiles = metafileDocument('wmf');
const enhancedMetafiles = metafileDocument('emf');

/**
 * Paragraphs with only a tab and a picture bullet (w:lvlPicBulletId, CT_DecimalNumber, ECMA-376
 * Part 1 §17.9.9). The picture replaces each character of w:lvlText (CT_LevelText, §17.9.11).
 * This exporter also draws one picture for an empty level text. No text then stands in for a lost
 * picture, so the loss leaves no trace in the file or its diagnostics.
 */
const bullets = (levelText: string): Uint8Array =>
  docx(
    times(
      (i) =>
        `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${i + 1}"/></w:numPr></w:pPr><w:r><w:tab/></w:r></w:p>`
    ),
    {
      'word/_rels/document.xml.rels': relationships(
        `<Relationship Id="n" Type="${RELS}/numbering" Target="numbering.xml"/>`
      ),
      'word/numbering.xml':
        `<w:numbering ${NAMESPACES} xmlns:v="urn:schemas-microsoft-com:vml">` +
        times(
          (i) =>
            `<w:numPicBullet w:numPicBulletId="${i}"><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="p${i}"/></v:shape></w:pict></w:numPicBullet>`
        ) +
        times(
          (i) =>
            `<w:abstractNum w:abstractNumId="${i}"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${levelText}"/><w:lvlPicBulletId w:val="${i}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>`
        ) +
        times((i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i}"/></w:num>`) +
        '</w:numbering>',
      'word/_rels/numbering.xml.rels': pictureRels,
      ...media,
    }
  );

/** The second picture part is damaged. The open session refuses it, and that is about the file. */
const damaged = docx(paragraph('Pictures') + picture(0) + picture(1), {
  'word/_rels/document.xml.rels': pictureRels,
  ...media,
  'word/media/p1.png': new Uint8Array([1, 2, 3, 4]),
});

const LOST_PICTURE = expect.objectContaining({
  code: 'drawing',
  severity: 'unsupported',
  message: 'Image has no validated raster bytes',
});

const sessions: PdfExportSession[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
});
async function open(
  source: Uint8Array,
  signal?: AbortSignal,
  options: Parameters<typeof openDocumentForExport>[1] = {}
): Promise<PdfExportSession> {
  const opened = await openDocumentForExport(source, { ...options, useSystemFonts: false, signal });
  if (!opened.ok) throw new Error(opened.reason);
  sessions.push(opened.session);
  return opened.session;
}
type PictureSource = Parameters<PdfExportSession['validatedImageBytes']>[0];
type MetafileSource = Parameters<NonNullable<PdfExportSession['metafileBytes']>>[0];
type FontRequest = Parameters<PdfExportSession['admittedFontFace']>[0];

/**
 * A host's own session class. It keeps the open session in a private field, so each call must
 * have the host object as its receiver.
 */
class HostSession implements PdfExportSession {
  readonly #session: PdfExportSession;
  readonly fontRequests: FontRequest[] = [];
  /** Why each picture of a metafile read has no raster. */
  readonly metafileReads: string[] = [];
  constructor(session: PdfExportSession) {
    this.#session = session;
  }
  get fontResolution() {
    return this.#session.fontResolution;
  }
  layout() {
    return this.#session.layout();
  }
  layoutFor(mode: Parameters<PdfExportSession['layoutFor']>[0]) {
    return this.#session.layoutFor(mode);
  }
  validatedImageBytes(source: PictureSource) {
    return this.#session.validatedImageBytes(source);
  }
  metafileBytes(source: MetafileSource) {
    const { resource } = source;
    this.metafileReads.push(resource.kind === 'unrenderable' ? resource.reason : resource.kind);
    return this.#session.metafileBytes?.(source) ?? null;
  }
  admittedFontFace(request: FontRequest) {
    this.fontRequests.push(request);
    return this.#session.admittedFontFace(request);
  }
  shapeLaidOutText(span: Parameters<PdfExportSession['shapeLaidOutText']>[0]) {
    return this.#session.shapeLaidOutText(span);
  }
  dispose() {
    this.#session.dispose();
  }
}

/** Runs `end` just after it supplies picture number `after`. */
class EndingSession extends HostSession {
  supplied = 0;
  readonly #after: number;
  readonly #end: () => void;
  constructor(session: PdfExportSession, after: number, end: () => void) {
    super(session);
    this.#after = after;
    this.#end = end;
  }
  #supply<T>(picture: T): T {
    if (picture && ++this.supplied === this.#after) this.#end();
    return picture;
  }
  override validatedImageBytes(source: PictureSource) {
    return this.#supply(super.validatedImageBytes(source));
  }
  override metafileBytes(source: MetafileSource) {
    return this.#supply(super.metafileBytes(source));
  }
}
async function refusal(pending: Promise<unknown>) {
  const error = await pending.then(
    () => new Error('The export returned a PDF'),
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(ExportResourceError);
  const { code, cause } = error as ExportResourceError;
  return { code, cause };
}

/** The number of vector forms that draw a line. */
function drawnLines(doc: PDFDocument): number {
  return doc.context.enumerateIndirectObjects().filter(([, object]) => {
    if (!(object instanceof PDFRawStream)) return false;
    if (object.dict.get(PDFName.of('Subtype')) !== PDFName.of('Form')) return false;
    return /\sl\s/.test(Buffer.from(decodePDFRawStream(object).decode()).toString('latin1'));
  }).length;
}

describe('a session that ends while an export needs its pictures', () => {
  for (const [name, source] of Object.entries({
    pictures,
    headers,
    group,
    metafiles,
    'enhanced metafiles': enhancedMetafiles,
    'picture bullets': bullets('-'),
    'picture bullets without level text': bullets(''),
  })) {
    for (const fidelityPolicy of ['best-effort', 'strict'] as const) {
      test(`${name}, ${fidelityPolicy}: the export refuses with the session's own code`, async () => {
        const complete = await exportPdfFrom(await open(source), { fidelityPolicy });
        expect(complete.diagnostics).toEqual([]);
        for (const after of [1, PICTURES - 1]) {
          const controller = new AbortController();
          const aborted = await open(source, controller.signal);
          const first = new EndingSession(aborted, after, () => controller.abort());
          expect((await refusal(exportPdfFrom(first, { fidelityPolicy }))).code).toBe('aborted');
          expect(first.supplied).toBe(after);
          const disposed = await open(source);
          const second = new EndingSession(disposed, after, () => disposed.dispose());
          expect((await refusal(exportPdfFrom(second, { fidelityPolicy }))).code).toBe('disposed');
        }
        // No picture is left to read, so the file is complete.
        const controller = new AbortController();
        const last = new EndingSession(await open(source, controller.signal), PICTURES, () =>
          controller.abort()
        );
        const result = await exportPdfFrom(last, { fidelityPolicy });
        expect(last.supplied).toBe(PICTURES);
        expect(controller.signal.aborted).toBe(true);
        expect(result.bytes).toEqual(complete.bytes);
        expect(result.diagnostics).toEqual([]);
      });
    }
  }

  for (const type of ['wmf', 'emf'] as const) {
    test(`${type}: each picture is drawn, so each one after the end is lost`, async () => {
      const { bytes } = await exportPdfFrom(await open(metafileDocument(type)));
      expect(drawnLines(await PDFDocument.load(bytes))).toBe(PICTURES);
    });

    test(`${type}: a picture that did not convert is drawn from its own bytes too`, async () => {
      const convert = {
        convertPreservedImage: () => Promise.reject(new Error('No conversion')),
      };
      const complete = new HostSession(await open(metafileDocument(type), undefined, convert));
      expect((await exportPdfFrom(complete)).diagnostics).toEqual([]);
      expect(complete.metafileReads).toEqual(Array(PICTURES).fill('decode-failed'));
      const controller = new AbortController();
      const session = await open(metafileDocument(type), controller.signal, convert);
      const ending = new EndingSession(session, 1, () => controller.abort());
      expect((await refusal(exportPdfFrom(ending))).code).toBe('aborted');
    });

    test(`${type}: a damaged picture does not hide the loss of the next one`, async () => {
      const source = metafileDocument(type, [1]);
      const controller = new AbortController();
      const aborted = await open(source, controller.signal);
      const first = new EndingSession(aborted, 1, () => controller.abort());
      expect((await refusal(exportPdfFrom(first))).code).toBe('aborted');
      const disposed = await open(source);
      const second = new EndingSession(disposed, 1, () => disposed.dispose());
      expect((await refusal(exportPdfFrom(second))).code).toBe('disposed');
      for (const { metafileReads } of [first, second])
        expect(metafileReads).toEqual([
          'unsupported-format',
          'signature-mismatch',
          'unsupported-format',
        ]);
    });
  }

  test('each active export of the session refuses', async () => {
    const controller = new AbortController();
    const session = await open(pictures, controller.signal);
    const watched = new EndingSession(session, 1, () => controller.abort());
    const pending = [exportPdfFrom(watched), exportPdfFrom(session), exportPdfFrom(session)];
    for (const { code } of await Promise.all(pending.map(refusal))) expect(code).toBe('aborted');
  });

  test('a cancelled export keeps its own code and cause when its session also ends', async () => {
    const controller = new AbortController();
    const session = await open(group);
    const watched = new EndingSession(session, 2, () => {
      controller.abort('stop');
      session.dispose();
    });
    expect(await refusal(exportPdfFrom(watched, { signal: controller.signal }))).toEqual({
      code: 'aborted',
      cause: 'stop',
    });
  });
});

describe('a session that stays open', () => {
  test('one cancelled export leaves the other exports of the session complete', async () => {
    const expected = (await exportPdf(pictures, { useSystemFonts: false })).bytes;
    const controller = new AbortController();
    const session = await open(pictures);
    const watched = new EndingSession(session, 1, () => controller.abort('stop'));
    const others = [exportPdfFrom(session), exportPdfFrom(session)];
    expect(await refusal(exportPdfFrom(watched, { signal: controller.signal }))).toEqual({
      code: 'aborted',
      cause: 'stop',
    });
    for (const { bytes, diagnostics } of await Promise.all(others)) {
      expect(bytes).toEqual(expected);
      expect(diagnostics).toEqual([]);
    }
    expect((await exportPdfFrom(session)).bytes).toEqual(expected);
  });

  test('a host session with private state gives the same files', async () => {
    for (const source of [
      pictures,
      headers,
      group,
      metafiles,
      enhancedMetafiles,
      bullets('-'),
      damaged,
      metafileDocument('wmf', [1]),
      metafileDocument('emf', [1]),
    ]) {
      const session = await open(source);
      const host = await exportPdfFrom(new HostSession(session));
      const expected = await exportPdfFrom(session);
      expect(host.bytes).toEqual(expected.bytes);
      expect(host.diagnostics).toEqual(expected.diagnostics);
      session.dispose();
    }
  });

  test('a damaged picture is reported, with no other request to the session', async () => {
    const session = await open(damaged);
    const intact = new HostSession(await open(pictures));
    await exportPdfFrom(intact);
    const host = new HostSession(session);
    const { diagnostics } = await exportPdfFrom(host);
    expect(diagnostics).toEqual([LOST_PICTURE]);
    expect(host.fontRequests).toEqual(intact.fontRequests);
    await expect(exportPdfFrom(host, { fidelityPolicy: 'strict' })).rejects.toBeInstanceOf(
      PdfFidelityError
    );
  });

  for (const type of ['wmf', 'emf'] as const) {
    test(`${type}: a damaged metafile is read once, with no other request to the session`, async () => {
      const intact = new HostSession(await open(metafileDocument(type)));
      await exportPdfFrom(intact);
      expect(intact.metafileReads).toEqual(Array(PICTURES).fill('unsupported-format'));
      const host = new HostSession(await open(metafileDocument(type, [1])));
      const { diagnostics } = await exportPdfFrom(host);
      expect(diagnostics).toEqual([LOST_PICTURE]);
      const reads = [...intact.metafileReads];
      reads[1] = 'signature-mismatch';
      expect(host.metafileReads).toEqual(reads);
      expect(host.fontRequests).toEqual(intact.fontRequests);
      await expect(exportPdfFrom(host, { fidelityPolicy: 'strict' })).rejects.toBeInstanceOf(
        PdfFidelityError
      );
    });

    test(`${type}: a host session without the metafile read gets no other request`, async () => {
      const session = await open(metafileDocument(type));
      const intact = new HostSession(session);
      await exportPdfFrom(intact);
      const host = new HostSession(session);
      Object.defineProperty(host, 'metafileBytes', { value: undefined });
      expect((await exportPdfFrom(host)).diagnostics).toEqual([LOST_PICTURE]);
      expect(host.fontRequests).toEqual(intact.fontRequests);
    });
  }

  test('a host session that withholds a picture keeps its report', async () => {
    /** Supplies the first picture only, and refuses a face that the document did not ask for. */
    class SelectiveSession extends HostSession {
      #supplied = 0;
      readonly #refuse: boolean;
      constructor(session: PdfExportSession, refuse: boolean) {
        super(session);
        this.#refuse = refuse;
      }
      override validatedImageBytes(source: PictureSource) {
        const bytes = super.validatedImageBytes(source);
        return this.#supplied++ === 0 ? bytes : null;
      }
      override admittedFontFace(request: FontRequest) {
        if (this.#refuse && this.#supplied > 1) throw new Error('This face is not available');
        return super.admittedFontFace(request);
      }
    }
    const session = await open(pictures);
    for (const refuse of [false, true]) {
      const result = await exportPdfFrom(new SelectiveSession(session, refuse));
      expect(result.diagnostics).toEqual([LOST_PICTURE]);
    }
  });
});

describe('a session that ends when only a damaged picture is left', () => {
  const last = PICTURES - 1;
  for (const [name, source, intact] of [
    ['png', damaged, 1],
    ['wmf', metafileDocument('wmf', [last]), last],
    ['emf', metafileDocument('emf', [last]), last],
  ] as const) {
    test(`${name}: the export completes with the same report`, async () => {
      const complete = await exportPdfFrom(await open(source));
      const controller = new AbortController();
      const aborted = await open(source, controller.signal);
      const disposed = await open(source);
      for (const ending of [
        new EndingSession(aborted, intact, () => controller.abort()),
        new EndingSession(disposed, intact, () => disposed.dispose()),
      ]) {
        const result = await exportPdfFrom(ending);
        expect(ending.supplied).toBe(intact);
        expect(result.bytes).toEqual(complete.bytes);
        expect(result.diagnostics).toEqual([LOST_PICTURE]);
      }
      expect(controller.signal.aborted).toBe(true);
    });
  }
});
