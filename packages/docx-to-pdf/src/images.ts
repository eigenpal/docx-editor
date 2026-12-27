/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { PDFDocument, PDFName, PDFString, type PDFImage, type PDFPage } from 'pdf-lib';
import {
  ExportResourceError,
  type FontBackedExportCapabilities,
} from '@docx-editor.dev/core/export';
import {
  groupPictureLayerDrawing,
  groupPictureInkReach,
  groupPicturePaintsPastExtent,
  regionCutClipBox,
  vectorPictureBand,
  type LayoutBox,
  type ListMarkerPictureRecord,
  type SemanticDrawingVisit,
} from '@docx-editor.dev/core/layout';
import { color, number as n, pageHeight, pdfLiteralUri, rect, Commands, Work } from './context.ts';
import { pathWriter } from './vector-path.ts';
import { paintVectorShape } from './vector-shapes.ts';
import { paintTextArt } from './text-art.ts';
import { outlinePath, turnAbout } from './textbox-shape.ts';
import { lumTransfer, type LumTransfer } from '@docx-editor.dev/core/output';
import { MetafileForms } from './metafile-pdf.ts';
import { decodeThroughTransfer } from './lum-decode.ts';
import { gifToPng } from './gif-png.ts';
import { embedPng, PngDataError } from './png-alpha.ts';
import { reflectionMask, softEdgeMask } from './picture-effects.ts';

const EMU_PER_POINT = 12_700;

/**
 * The raster formats this writer embeds directly.
 *
 * PDF has no GIF, BMP or WebP image filter, and its `LZWDecode` is the TIFF flavour
 * (MSB-first, with EarlyChange) rather than GIF's LSB-first stream, so a GIF cannot be
 * re-wrapped without decoding it. Core hands exporters validated ENCODED bytes and header
 * metadata — `ImageDecodePort.decode` answers dimensions and density, never pixels — so
 * widening this set means writing new decoders over attacker-controlled bytes, not reading
 * a buffer core already has.
 */
// A GIF embeds as the PNG of its first frame.
const EMBEDDABLE_MIMES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif']);

/**
 * The key of one embedded image object: the bytes of the picture, not the part that uses it.
 * A resource key names the owner part too, so the same picture in six header parts has six
 * keys. One object for each would repeat the image data for each header.
 */
function pdfImageKey(resource: Readonly<{ contentId: string; mime: string }>): string {
  return `${resource.mime}\0${resource.contentId}`;
}

/**
 * A GIF with no readable first frame. The writer does not keep it as refused, because a
 * conversion can also stop on a failed allocation.
 */
class GifDataError extends Error {}

/**
 * Embed a picture of one of the embeddable formats. A GIF converts here, once for each image
 * object: the image part (ECMA-376 Part 1, 15.2.14) of an `a:blip` (CT_Blip, 20.1.8.13), or of
 * the picture that `w:lvlPicBulletId` (CT_DecimalNumber, 17.9.9) selects. Throws `GifDataError`
 * or `PngDataError` when its data is not sound.
 */
async function embedRaster(
  doc: PDFDocument,
  mime: string,
  bytes: Uint8Array,
  pause: () => Promise<void>
): Promise<PDFImage> {
  if (mime === 'image/jpeg') return doc.embedJpg(bytes);
  const png = mime === 'image/gif' ? gifToPng(bytes) : bytes;
  if (!png) throw new GifDataError('GIF picture could not be decoded');
  return embedPng(doc, png, pause);
}

/**
 * Why a picture bullet cannot be drawn into the PDF, or null when it can.
 *
 * Every value folded into the reason is a CLOSED union minted by core — `ImageResourceState`
 * kinds, its `reason`, and a `mime` that came from signature sniffing or the content-type
 * map — so no attacker-controlled string reaches a diagnostic message.
 */
function unpaintableBulletReason(picture: ListMarkerPictureRecord, box: LayoutBox): string | null {
  const resource = picture.resource;
  if (resource.kind === 'unrenderable') return `image refused: ${resource.reason}`;
  if (resource.kind !== 'ready') return `image ${resource.kind}`;
  if (!EMBEDDABLE_MIMES.has(resource.mime)) return `format not embeddable: ${resource.mime}`;
  if (!(box.width > 0 && box.height > 0)) return 'no visible area';
  return null;
}

/**
 * The picture reads of one export. A session answers null for a picture that it does not have.
 * After its end it answers null for every picture, but its text and font reads throw `aborted` or
 * `disposed`. Paint leaves a null picture out: a drawing (a:blip, CT_Blip, ECMA-376 Part 1
 * §20.1.8.13) or a picture bullet (w:lvlPicBulletId, CT_DecimalNumber, §17.9.9). So a null that
 * can come from the end of the session must end the export instead.
 *
 * Every call goes to the session itself. A host session can be a class with private state.
 */
class PictureReads {
  constructor(private readonly session: FontBackedExportCapabilities) {}

  validatedImageBytes(
    source: Parameters<FontBackedExportCapabilities['validatedImageBytes']>[0]
  ): Uint8Array | null {
    const bytes = this.session.validatedImageBytes(source);
    // Any other resource answers null in an open session too.
    if (!bytes && source.resource.kind === 'ready') this.refuseEndedSession();
    return bytes;
  }

  metafileBytes(source: SemanticDrawingVisit['drawing']) {
    // Undefined when the session does not have this optional read.
    const metafile = this.session.metafileBytes?.(source);
    const { resource } = source;
    if (
      metafile === null &&
      resource.kind === 'unrenderable' &&
      // The session always answers null for this reason, so the null does not show its end.
      resource.reason !== 'signature-mismatch' &&
      (resource.mime === 'image/x-emf' || resource.mime === 'image/x-wmf')
    )
      this.refuseEndedSession();
    return metafile;
  }

  /** Ends the export with the session's own error when the session ended. */
  private refuseEndedSession(): void {
    try {
      const family = this.session.fontResolution.defaultFamily;
      this.session.admittedFontFace({ family, weight: 400, style: 'normal' });
    } catch (error) {
      // An open host session can refuse this face, which the document did not ask for. Only the
      // end of the session explains the null. Any other picture is reported as usual.
      if (
        error instanceof ExportResourceError &&
        (error.code === 'aborted' || error.code === 'disposed')
      )
        throw error;
    }
  }
}

export class ImageWriter {
  private readonly images = new Map<string, PDFImage>();
  /** Image keys whose PNG data is not sound. Each picture is checked once per export. */
  private readonly refused = new Set<string>();
  private readonly metafiles: MetafileForms;
  private readonly session: PictureReads;
  constructor(
    readonly doc: PDFDocument,
    session: FontBackedExportCapabilities,
    readonly work: Work
  ) {
    this.session = new PictureReads(session);
    this.metafiles = new MetafileForms(doc, session, work);
  }
  /**
   * Draw a list marker's picture bullet in the box layout published for it.
   *
   * Returns '' for anything not drawable — missing, external, still decoding, refused, or a
   * format this writer cannot embed — and the caller then paints the level's `w:lvlText`.
   *
   * That fall back is FOLLOWING the document, not approximating it: the same `w:lvl` authors
   * `w:lvlText` as this level's marker and `w:lvlPicBulletId` as a picture to use in its
   * place (ECMA-376 §17.9.9), so the text is the document's own alternative rather than
   * something this writer invented. It is reported all the same, at `information`: nothing
   * the document authors is lost from the page, so a strict export is still faithful, while
   * the reader is still told which of the two markers was drawn. An inline `w:drawing` whose
   * format cannot be embedded keeps reporting `unsupported`, because there the document
   * offers no alternative and the page really does lose content.
   *
   * No scaling decision is taken here: the box is the extent layout already placed on the
   * baseline, after the marker font scale.
   */
  async paintListMarkerPicture(
    picture: ListMarkerPictureRecord,
    box: LayoutBox,
    page: PDFPage,
    pageIndex: number
  ): Promise<string> {
    await this.work.yield();
    const unpaintable = unpaintableBulletReason(picture, box);
    if (unpaintable !== null) {
      this.work.report(
        'list-picture-bullet',
        `Picture bullet drawn as its level text (${unpaintable})`,
        pageIndex,
        'information'
      );
      return '';
    }
    if (picture.resource.kind !== 'ready') return '';
    const mime = picture.resource.mime;
    const bytes = this.session.validatedImageBytes(picture);
    if (!bytes) return '';
    const imageKey = pdfImageKey(picture.resource);
    let image = this.images.get(imageKey);
    if (!image) {
      try {
        image = await this.embedChecked(imageKey, mime, bytes);
      } catch (error) {
        if (error instanceof GifDataError) return '';
        if (!(error instanceof PngDataError)) throw error;
        this.work.report(
          'list-picture-bullet',
          'Picture bullet drawn as its level text (PNG picture could not be decoded)',
          pageIndex,
          'information'
        );
        return '';
      }
      this.images.set(imageKey, image);
    }
    const key = `Im${image.ref.objectNumber}`;
    page.node.setXObject(PDFName.of(key), image.ref);
    const x = box.x;
    const y = pageHeight(page) - box.y - box.height;
    return `q ${n(box.width)} 0 0 ${n(box.height)} ${n(x)} ${n(y)} cm /${key} Do Q`;
  }

  /**
   * Embed a raster picture; `imageKey` is its `pdfImageKey`. A picture whose PNG data is not
   * sound throws `PngDataError` at each use, but its data is checked only at the first.
   */
  private async embedChecked(imageKey: string, mime: string, bytes: Uint8Array): Promise<PDFImage> {
    if (this.refused.has(imageKey)) throw new PngDataError('the picture was refused before');
    try {
      return await embedRaster(this.doc, mime, bytes, () => this.work.yield());
    } catch (error) {
      if (error instanceof PngDataError) this.refused.add(imageKey);
      throw error;
    }
  }

  /** Shadow opacity resources: one object per opacity in the document, named once per page. */
  private readonly alphaStates = new Map<
    number,
    { readonly name: string; readonly ref: ReturnType<PDFDocument['context']['register']> }
  >();
  private readonly pageAlphaStates = new WeakMap<PDFPage, Set<string>>();

  /** An `ExtGState` resource on `page` with fill and stroke opacity `alpha`. */
  private alphaState(page: PDFPage, alpha: number): string {
    let state = this.alphaStates.get(alpha);
    if (!state) {
      const ref = this.doc.context.register(
        this.doc.context.obj({ Type: 'ExtGState', ca: alpha, CA: alpha })
      );
      state = { name: `TextboxShadow${ref.objectNumber}`, ref };
      this.alphaStates.set(alpha, state);
    }
    const named = this.pageAlphaStates.get(page) ?? new Set<string>();
    if (!named.has(state.name)) {
      page.node.setExtGState(PDFName.of(state.name), state.ref);
      named.add(state.name);
      this.pageAlphaStates.set(page, named);
    }
    return state.name;
  }

  /**
   * A textbox: its shadow, its fill and outline at the extent, then `body` (the story's
   * decorations and the text its owner collected) clipped to the content box, all clipped to
   * the published paint bounds — the same boxes the screen painter draws, in the same order.
   *
   * The outline is stroked inside the extent, as a CSS border inside a `border-box` is, unless
   * the story centres it on the edge (`strokeCentered`), as a legacy shape does. Overflowing
   * content clips to the box, so a height clip is information.
   */
  paintTextbox(visit: SemanticDrawingVisit, page: PDFPage, body: readonly string[]): string {
    const d = visit.drawing;
    if (!d.textboxStory) return '';
    const story = d.textboxStory;
    const bounds = visit.absolutePaintBounds;
    if (bounds.width <= 0 || bounds.height <= 0 || d.accessibility.hidden) return '';
    if (story.fallbackReason === 'textbox-height-clip')
      this.work.report(
        'textbox-clip',
        'Textbox content taller than its box is clipped',
        visit.page.index,
        'information'
      );
    else if (story.fallbackReason) {
      this.work.report(
        'textbox',
        `Textbox story not laid out: ${story.fallbackReason}`,
        visit.page.index
      );
      return '';
    }
    const height = pageHeight(page);
    const x = visit.drawingOrigin.x - visit.page.box.x;
    const y = visit.drawingOrigin.y - visit.page.box.y;
    const extent = { x, y, width: d.width, height: d.height };
    const out = new Commands(this.work);
    out.push(`q ${rect(bounds, -visit.page.box.x, -visit.page.box.y, height)} W n`);
    const content = {
      x: x + story.contentOffset.x,
      y: y + story.contentOffset.y,
      width: story.contentWidth,
      height: Math.max(0, story.contentHeight),
    };
    // Turned text lays out upright and turns about its frame's pivot when painted.
    const turn = story.contentRotation;
    const contentTurn = turn
      ? [turnAbout(x + turn.pivot.x, y + turn.pivot.y, turn.degrees, height)]
      : [];
    const chrome = (fill: string | null, stroke: string | null): string[] => {
      const commands: string[] = [];
      // A turned shape turns its fill and outline about the box centre.
      const chromeTurn = story.chromeRotationDegrees;
      if (chromeTurn)
        commands.push('q', turnAbout(x + d.width / 2, y + d.height / 2, chromeTurn, height));
      const outline = story.outline;
      if (fill !== null)
        commands.push(
          `${color(fill)} rg ${outline ? outlinePath(outline, extent, 0, height) : rect(extent, 0, 0, height)} f`
        );
      if (stroke !== null) {
        const width = Math.max(0.5, story.strokeWidthPt);
        // A centred outline runs on the edge itself; otherwise it stays inside the box.
        const inset = story.strokeCentered ? 0 : width / 2;
        const inner = {
          x: x + inset,
          y: y + inset,
          width: Math.max(0, d.width - 2 * inset),
          height: Math.max(0, d.height - 2 * inset),
        };
        // A dashed rectangle runs from its top-left corner, where its pattern starts.
        const square = { kind: 'roundRect' as const, arc: 0 };
        const path = outline
          ? outlinePath(outline, extent, inset, height)
          : story.strokeDashPt
            ? outlinePath(square, extent, inset, height)
            : rect(inner, 0, 0, height);
        const dash = story.strokeDashPt ? `[${story.strokeDashPt.map(n).join(' ')}] 0 d ` : '';
        const cap =
          story.strokeCap === 'round' ? '1 J ' : story.strokeCap === 'square' ? '2 J ' : '';
        commands.push(`q ${dash}${cap}${color(stroke)} RG ${n(width)} w ${path} S Q`);
      }
      if (chromeTurn) commands.push('Q');
      return commands;
    };
    // A box whose shape paints as vector components: that shape first, under its own ink
    // clip, then only the text in the box.
    const vector =
      story.chromeByVector && d.vectorShape
        ? paintVectorShape(this.doc, page, visit, this.work)
        : null;
    if (vector !== null) out.unshift(vector);
    const shadow = vector === null ? story.shadow : undefined;
    if (shadow) {
      // The shape again, under itself in the shadow colour, at its page offset. A plain shadow
      // copies the outline, and the text of an unfilled shape; an obscured one is the solid
      // silhouette, cut out where the shape itself stands.
      out.push('q');
      if (shadow.alpha < 1) out.push(`/${this.alphaState(page, shadow.alpha)} gs`);
      const offset = `1 0 0 1 ${n(shadow.dx)} ${n(-shadow.dy)} cm`;
      if (shadow.obscured) {
        const edge = outlinePath(
          story.outline ?? { kind: 'roundRect', arc: 0 },
          extent,
          0,
          height,
          story.chromeRotationDegrees ?? 0
        );
        out.push(
          'q',
          `${rect(bounds, -visit.page.box.x, -visit.page.box.y, height)} ${edge} W* n`,
          offset,
          ...chrome(shadow.hex, story.strokeHex !== null ? shadow.hex : null),
          'Q'
        );
      } else {
        out.push(
          'q',
          offset,
          ...chrome(
            story.fillHex !== null ? shadow.hex : null,
            story.strokeHex !== null ? shadow.hex : null
          ),
          'Q'
        );
      }
      out.push(offset);
      if (!shadow.obscured && story.fillHex === null) {
        // The shadow is ink, not text: the copy sits in an empty actual-text span, so the story
        // extracts once, right-to-left lines included. Pictures cast no tinted copy.
        const tinted = body.map((line) =>
          line
            .replace(
              /-?[\d.]+ -?[\d.]+ -?[\d.]+ (rg|RG)\b/g,
              (_, op: string) => `${color(shadow.hex)} ${op}`
            )
            .replace(/\/ActualText <FEFF[0-9A-Fa-f]*>/g, '/ActualText <FEFF>')
            .replace(/\/[\w.-]+ Do\b/g, '')
        );
        out.push(
          'q',
          ...contentTurn,
          `${rect(content, 0, 0, height)} W n`,
          '/Span << /ActualText <FEFF> >> BDC',
          ...tinted,
          'EMC',
          'Q'
        );
      }
      out.push('Q');
    }
    if (vector === null) out.push(...chrome(story.fillHex, story.strokeHex));
    out.push('q', ...contentTurn, `${rect(content, 0, 0, height)} W n`, ...body, 'Q', 'Q');
    return out.join('\n');
  }

  async paint(visit: SemanticDrawingVisit, page: PDFPage): Promise<string> {
    await this.work.yield();
    const d = visit.drawing;
    // A hidden record (an MC wrap footprint) reserves layout space and draws nothing.
    if (d.accessibility.hidden) return '';
    const report = (message: string): string => {
      this.work.report('drawing', message, visit.page.index);
      return '';
    };
    // A group that paints without some members loses content: strict export refuses it.
    if (d.groupMembersNotShown && (d.groupPicture || d.vectorShape)) {
      report(`Shape group paints without ${d.groupMembersNotShown} of its members`);
    }
    if (d.groupPicture) return this.paintGroupPicture(visit, page, report);
    // A picture's own frame: shadow and fill under the picture, the outline over it.
    if (d.vectorShape && d.placeholderGraphicKind === null) {
      const under = paintVectorShape(this.doc, page, visit, this.work, (c) => !!c.belowPicture);
      const picture = await this.paintPicture(visit, page, report);
      const over = paintVectorShape(this.doc, page, visit, this.work, (c) => !c.belowPicture);
      return [under, picture, over].filter((commands) => commands !== '').join('\n');
    }
    if (d.vectorShape) return paintVectorShape(this.doc, page, visit, this.work);
    if (d.textboxStory) return report('Textbox story not routed through paintTextbox');
    if (d.textArt) return paintTextArt(this.doc, page, visit, this.work);
    if (d.placeholderGraphicKind) return report(`Unsupported drawing: ${d.placeholderGraphicKind}`);
    return this.paintPicture(visit, page, report);
  }

  /**
   * A shape group with picture members: the pictures and the vector members in document
   * order, the vector members in bands between the pictures.
   *
   * A picture that cannot paint is left out and reported, as it is left out on screen; the
   * other members still paint. A ready picture in a format this writer cannot embed is left
   * out too. In a group in alternative content that report is `information`, because the
   * editor draws the picture and only this output cannot.
   */
  private async paintGroupPicture(
    visit: SemanticDrawingVisit,
    page: PDFPage,
    report: (message: string) => string
  ): Promise<string> {
    const d = visit.drawing;
    // The first picture is the record's own image; each later one paints above it, in order.
    const pictures = [
      visit,
      ...(d.groupPictureLayers ?? []).map((layer) => ({
        ...visit,
        drawing: groupPictureLayerDrawing(d, layer),
      })),
    ];
    // One entry for each picture, empty for a picture that is left out, so bands keep their place.
    const painted: string[] = [];
    for (const picture of pictures) {
      const { resource } = picture.drawing;
      if (
        d.groupPicture?.alternateContent &&
        resource.kind === 'ready' &&
        !EMBEDDABLE_MIMES.has(resource.mime)
      ) {
        this.work.report(
          'drawing',
          `Group picture left out: picture format not embeddable: ${resource.mime}`,
          visit.page.index,
          'information'
        );
        painted.push('');
        continue;
      }
      painted.push(await this.paintPicture(picture, page, report));
    }
    // Members paint in document order, in bands between the pictures.
    const out: string[] = [];
    for (let band = 0; band <= painted.length; band += 1) {
      if (d.vectorShape) {
        out.push(
          paintVectorShape(
            this.doc,
            page,
            visit,
            this.work,
            (c) => vectorPictureBand(c, painted.length) === band
          )
        );
      }
      if (band < painted.length) out.push(painted[band]!);
    }
    return out.filter((commands) => commands !== '').join('\n');
  }

  /**
   * One image object per picture content and brightness/contrast transfer.
   *
   * The transfer is linear per channel, so it is the image's `Decode` array: sample 0 maps to
   * the intercept and sample 1 to slope + intercept, and the colour space clamps the result to
   * [0, 1] — the same clamped line the screen applies as a CSS filter. Only `DeviceRGB` and
   * `DeviceGray` samples are sRGB-like channels; a CMYK image keeps its samples and reports.
   */
  private async embedPicture(
    resourceKey: string,
    mime: string,
    bytes: Uint8Array,
    transfer: LumTransfer | null
  ): Promise<{ image: PDFImage; lum: boolean }> {
    const plain = async () => {
      let image = this.images.get(resourceKey);
      if (!image) {
        image = await this.embedChecked(resourceKey, mime, bytes);
        this.images.set(resourceKey, image);
      }
      return image;
    };
    if (!transfer) return { image: await plain(), lum: false };
    const key = `${resourceKey}\0lum:${transfer.slope}:${transfer.intercept}`;
    const cached = this.images.get(key);
    if (cached) return { image: cached, lum: true };
    const image = await this.embedChecked(resourceKey, mime, bytes);
    await image.embed();
    if (!decodeThroughTransfer(this.doc, image.ref, transfer)) {
      this.doc.context.delete(image.ref);
      return { image: await plain(), lum: false };
    }
    this.images.set(key, image);
    return { image, lum: true };
  }

  private async paintPicture(
    visit: SemanticDrawingVisit,
    page: PDFPage,
    report: (message: string) => string
  ): Promise<string> {
    const d = visit.drawing;
    // An EMF or WMF picture with no raster draws from its own vector commands.
    if (d.resource.kind === 'unrenderable' && d.resource.partName !== null) {
      const metafile = this.session.metafileBytes?.(d);
      if (metafile) {
        // Brightness and contrast, such as a washed-out watermark, apply to the drawn colours.
        const transfer = lumTransfer(d.effects.brightness, d.effects.contrast);
        const form = await this.metafiles.form(
          d.resource.partName,
          metafile,
          visit.page.index,
          transfer
        );
        if (!form) return report('Metafile picture could not be drawn');
        if (d.effects.grayscale || d.effects.bilevel !== undefined)
          this.work.report(
            'image-effects',
            'Image color adjustments are not encoded',
            visit.page.index
          );
        const opacity = this.opacityCommand(visit, page);
        if (opacity === null) return report('Invalid image opacity');
        const key = `Fm${form.objectNumber}`;
        page.node.setXObject(PDFName.of(key), form);
        return this.placePicture(visit, page, key, opacity, report);
      }
    }
    const bytes = this.session.validatedImageBytes(d);
    if (!bytes || d.resource.kind !== 'ready') return report('Image has no validated raster bytes');
    const mime = d.resource.mime;
    // An inline drawing has no authored alternative, so an unembeddable format is a real
    // refusal here — unlike a picture bullet, whose level authors `w:lvlText` beside it.
    if (!EMBEDDABLE_MIMES.has(mime)) return report(`Unsupported PDF image format: ${mime}`);
    const transfer = lumTransfer(d.effects.brightness, d.effects.contrast);
    let embedded: { image: PDFImage; lum: boolean };
    try {
      embedded = await this.embedPicture(pdfImageKey(d.resource), mime, bytes, transfer);
    } catch (error) {
      // Image data that does not decode leaves the picture out.
      if (error instanceof GifDataError) return report('GIF picture could not be decoded');
      if (error instanceof PngDataError) return report('PNG picture could not be decoded');
      throw error;
    }
    if (d.effects.grayscale || d.effects.bilevel !== undefined || (transfer && !embedded.lum))
      this.work.report(
        'image-effects',
        'Image color adjustments are not encoded',
        visit.page.index
      );
    const image = embedded.image;
    const opacityCommand = this.opacityCommand(visit, page);
    if (opacityCommand === null) return report('Invalid image opacity');
    const key = `Im${image.ref.objectNumber}`;
    page.node.setXObject(PDFName.of(key), image.ref);
    return this.placePicture(visit, page, key, opacityCommand, report);
  }

  /** The graphics state command for the picture's opacity; null for an invalid opacity. */
  private opacityCommand(visit: SemanticDrawingVisit, page: PDFPage): string | null {
    const opacity = visit.drawing.effects.opacity;
    if (opacity === undefined || opacity === 1) return '';
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) return null;
    const name = `Alpha${Math.round(opacity * 100000)}`;
    const ref = this.doc.context.register(
      this.doc.context.obj({ Type: 'ExtGState', ca: opacity, CA: opacity })
    );
    page.node.setExtGState(PDFName.of(name), ref);
    return `/${name} gs `;
  }

  /**
   * Draw the XObject `key`, which fills the unit square, as the picture: placed by its
   * transform and crop, clipped by its geometry, with its link.
   */
  private placePicture(
    visit: SemanticDrawingVisit,
    page: PDFPage,
    key: string,
    opacityCommand: string,
    report: (message: string) => string
  ): string {
    const d = visit.drawing;
    const points = d.geometry.imageTransformCorners ?? d.geometry.transformedCorners;
    if (points.length !== 4) return report('Image has no affine rectangle geometry');
    if (d.geometry.clipFallback !== 'none')
      this.work.report('image-clip', 'Image clipping uses a Core fallback', visit.page.index);
    const offsetX = visit.drawingOrigin.x - d.x - visit.page.box.x;
    const offsetY = visit.drawingOrigin.y - d.y - visit.page.box.y;
    const p = points.map((v) => ({ x: v.x + offsetX, y: pageHeight(page) - v.y - offsetY }));
    const topLeft = p[0]!,
      topRight = p[1]!,
      bottomLeft = p[3]!;
    const ax = topRight.x - topLeft.x,
      ay = topRight.y - topLeft.y;
    const bx = topLeft.x - bottomLeft.x,
      by = topLeft.y - bottomLeft.y;
    const crop = d.crop;
    const width = 1 - crop.left - crop.right,
      height = 1 - crop.top - crop.bottom;
    if (!(width > 0 && height > 0)) return report('Image crop has no visible area');
    if (d.geometry.clipPolygon && d.geometry.clipPolygon.length === 0) return '';
    // A group picture that reaches past the extent paints whole, as a shape member does.
    const turnedMember = groupPicturePaintsPastExtent(d);
    // A region that cut the drawing, such as a table cell, still cuts such a picture there.
    const reach = turnedMember ? groupPictureInkReach(d, d.paintBounds) : null;
    const regionBox = reach && regionCutClipBox(d, d.paintBounds, reach);
    const regionClip = regionBox
      ? `${n(regionBox.x + offsetX)} ${n(pageHeight(page) - regionBox.y - offsetY - regionBox.height)} ${n(regionBox.width)} ${n(regionBox.height)} re W n `
      : '';
    // The link of a group covers the drawing, not one picture that paints past it.
    const linkArea = d.geometry.clipPolygon?.length
      ? d.geometry.clipPolygon.map((v) => ({
          x: v.x + offsetX,
          y: pageHeight(page) - v.y - offsetY,
        }))
      : null;
    const clip =
      d.geometry.clipPolygon?.length && !turnedMember
        ? d.geometry.clipPolygon.map((v) => ({
            x: v.x + offsetX,
            y: pageHeight(page) - v.y - offsetY,
          }))
        : p;
    // A byte string, escaped: `PDFString.of` writes its value verbatim, and a `)` in the href
    // would end the string and leave raw PDF inside the action dictionary.
    const uri =
      d.hyperlinkHref && /^(https?:|mailto:|tel:|ftp:)/i.test(d.hyperlinkHref)
        ? pdfLiteralUri(d.hyperlinkHref)
        : null;
    if (uri !== null) {
      // A loop, not `Math.min(...xs)`: the clip polygon is file-derived, and spreading a long
      // one into a call is the one place a large but otherwise valid shape could blow the stack.
      const bounds = [Infinity, Infinity, -Infinity, -Infinity];
      for (const point of turnedMember && linkArea ? linkArea : clip) {
        bounds[0] = Math.min(bounds[0]!, point.x);
        bounds[1] = Math.min(bounds[1]!, point.y);
        bounds[2] = Math.max(bounds[2]!, point.x);
        bounds[3] = Math.max(bounds[3]!, point.y);
      }
      page.node.addAnnot(
        this.doc.context.register(
          this.doc.context.obj({
            Type: 'Annot',
            Subtype: 'Link',
            Rect: bounds,
            Border: [0, 0, 0],
            A: { S: 'URI', URI: PDFString.of(uri) },
          })
        )
      );
    }
    // ECMA-376 Part 1, a:blipFill (20.1.8.14, CT_BlipFillProperties). The group
    // and its member have separate frames. Map every control through its own frame.
    const point = (x: number, y: number) => [x, y] as const;
    const path = pathWriter(point, this.work);
    const member = d.groupPicture?.clipUnit;
    const memberPath = pathWriter(
      (x, y) => point(topLeft.x + ax * x - bx * y, topLeft.y + ay * x - by * y),
      this.work
    );
    const ringPath =
      (member && member.length >= 3 ? `${memberPath(member, true)} W n ` : '') +
      (d.groupPicture ? `${path(p, true)} W n ` : '');
    const curve = !turnedMember && d.geometry.curveClipUnit;
    const clipPath = (mapY: (y: number) => number) => {
      if (!curve)
        return { frameClip: '', edge: pathWriter((x, y) => [x, mapY(y)], this.work)(clip, true) };
      const frame = d.groupPicture ? d.geometry.contentBounds : null;
      const write = pathWriter(
        (x, y) =>
          frame
            ? point(
                frame.x + offsetX + frame.width * x,
                mapY(pageHeight(page) - frame.y - offsetY - frame.height * y)
              )
            : point(topLeft.x + ax * x - bx * y, mapY(topLeft.y + ay * x - by * y)),
        this.work
      );
      // The sampled clip may have been cut by a cell or page. Apply the cut frame
      // separately so that it cannot turn the curved edge back into chords.
      const framePath = pathWriter(
        (x, y) => point(x + offsetX, mapY(pageHeight(page) - y - offsetY)),
        this.work
      );
      return {
        frameClip: `${framePath(d.geometry.transformedCorners, true)} W n `,
        edge: write(curve, true),
      };
    };
    const matrix = [
      ax / width,
      ay / width,
      bx / height,
      by / height,
      bottomLeft.x - (ax * crop.left) / width - (bx * crop.bottom) / height,
      bottomLeft.y - (ay * crop.left) / width - (by * crop.bottom) / height,
    ];
    const effects = d.frameEffects;
    const { frameClip, edge } = clipPath((y) => y);
    const soft = effects?.softEdgeEmu
      ? softEdgeMask(this.doc, page, edge, effects.softEdgeEmu / EMU_PER_POINT)
      : '';
    const picture = `q ${opacityCommand}${soft}${regionClip}${frameClip}${edge} W n ${ringPath}${matrix.map(n).join(' ')} cm /${key} Do Q`;
    const reflection = effects?.reflection;
    if (!reflection) return picture;
    // The mirror image of an upright picture, below its bottom edge and fading downward.
    const bottom = Math.min(...p.map((v) => v.y));
    const top = Math.max(...p.map((v) => v.y));
    const gap = reflection.distanceEmu / EMU_PER_POINT;
    const mirror = (y: number) => 2 * bottom - y - gap;
    const [a, b, c, dd, e, f] = matrix as [number, number, number, number, number, number];
    const fade = reflectionMask(
      this.doc,
      page,
      bottom - gap,
      bottom - gap - (top - bottom) * reflection.endPosition,
      reflection.startAlpha,
      reflection.endAlpha
    );
    const mirrored = clipPath(mirror);
    return [
      picture,
      `q ${opacityCommand}${fade}${mirrored.frameClip}${mirrored.edge} W n ${[a, -b, c, -dd, e, mirror(f)].map(n).join(' ')} cm /${key} Do Q`,
    ].join('\n');
  }
}
