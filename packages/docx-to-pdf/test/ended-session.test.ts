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
const metafiles = docx(times(picture), {
  '[Content_Types].xml':
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="wmf" ContentType="image/x-wmf"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  'word/_rels/document.xml.rels': relationships(relationsTo((i) => `p${i}.wmf`)),
  ...Object.fromEntries(
    Array.from({ length: PICTURES }, (_, i) => [`word/media/p${i}.wmf`, wmf(30 + i)])
  ),
});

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
async function open(source: Uint8Array, signal?: AbortSignal): Promise<PdfExportSession> {
  const opened = await openDocumentForExport(source, { useSystemFonts: false, signal });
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

describe('a session that ends while an export needs its pictures', () => {
  for (const [name, source] of Object.entries({
    pictures,
    headers,
    group,
    metafiles,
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
    for (const source of [pictures, headers, group, metafiles, bullets('-'), damaged]) {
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
  test('the export completes with the same report', async () => {
    const complete = await exportPdfFrom(await open(damaged));
    const controller = new AbortController();
    const session = await open(damaged, controller.signal);
    const ending = new EndingSession(session, 1, () => controller.abort());
    const result = await exportPdfFrom(ending);
    expect(controller.signal.aborted).toBe(true);
    expect(result.bytes).toEqual(complete.bytes);
    expect(result.diagnostics).toEqual([LOST_PICTURE]);
  });
});
