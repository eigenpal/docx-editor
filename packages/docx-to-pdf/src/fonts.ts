/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { createHash } from 'node:crypto';
import type { FontkitFont } from 'fontkit';
import { PDFDocument, PDFName, PDFString, type PDFRef } from 'pdf-lib';
import type { ExportAdmittedFontFace } from '@docx-editor.dev/core/export';
import {
  type FallbackLineBox,
  mapSymbolPuaText,
  standInCheckboxMetrics,
  substituteGlyphBox,
} from '@docx-editor.dev/core/layout';
import { fontEmbeddingDecision, type OpenFont } from './pdf-font-embedding.ts';
import { strikeMetrics } from './font-metrics.ts';
import { outlineFace } from './color-glyphs.ts';
import { instanceWeight, staticFontInstance } from './variable-font-instance.ts';
import { flateStream, hex, unicodeHex, Work } from './context.ts';

/**
 * A CMap program. `name` must be unique to the face: a printer that converts the PDF to
 * PostScript registers each CMap as a named resource, and a later font whose CMap repeats
 * the name decodes its text through the first font's CMap instead.
 */
function unicodeCmap(body: string, name: string): string {
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> def\n/CMapName /${name} def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n${body}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
}
function groups(rows: readonly string[]): string {
  const out: string[] = [];
  for (let i = 0; i < rows.length; i += 100) {
    const slice = rows.slice(i, i + 100);
    out.push(`${slice.length} beginbfchar\n${slice.join('\n')}\nendbfchar`);
  }
  return out.join('\n');
}
/**
 * The six-letter subset tag. It comes from the subset's own bytes, so fonts in PDFs that are
 * later merged or printed in one job are unlikely to share a font or CMap name. `used` holds
 * the tags already in this file: a repeat takes the next 6-byte window of the digest, then a
 * counter, so tags in one file never repeat.
 */
function subsetTag(bytes: Uint8Array, name: string, used: Set<string>): string {
  const digest = createHash('sha256').update(name).update(bytes).digest();
  for (let attempt = 0; ; attempt += 1) {
    const source =
      attempt * 6 + 6 <= digest.length
        ? digest.subarray(attempt * 6, attempt * 6 + 6)
        : createHash('sha256').update(digest).update(String(attempt)).digest();
    let tag = '';
    for (let i = 0; i < 6; i += 1) tag += String.fromCharCode(65 + (source[i]! % 26));
    if (!used.has(tag)) {
      used.add(tag);
      return tag;
    }
  }
}
/**
 * ECMA-376 Part 1 §17.3.2.26 w:rFonts (CT_Fonts) selects the face for
 * w:t (CT_Text, §17.3.3.31). If a substitute preserves its line box, use
 * that box for text selection in the exported subset and its descriptor.
 * This changes the vertical metrics alone. The source bytes stay intact.
 */
function subsetLineBox(unitsPerEm: number, box: FallbackLineBox) {
  const ascent = Math.round(box.baselineEm * unitsPerEm);
  const descent = -Math.round((box.heightEm - box.baselineEm) * unitsPerEm);
  // The horizontal header stores both dimensions in signed 16-bit fields.
  if (!(ascent >= 0 && ascent <= 32767 && descent <= 0 && descent >= -32768 && ascent > descent))
    return undefined;
  return { ascent, descent, lineGap: 0 };
}

/**
 * Read the same w:t advances as layout (CT_Text, ECMA-376 Part 1
 * §17.3.3.31). Both the PDF widths and the subset's horizontal metrics
 * use this view. Never modify the original glyphs or their outlines.
 */
function withCheckboxWidths(
  face: EmbeddedFace['font'],
  substitution: ExportAdmittedFontFace['substitution']
): EmbeddedFace['font'] {
  const boxes = standInCheckboxMetrics(substitution);
  if (!boxes || face.unitsPerEm !== boxes.unitsPerEm) return face;
  const ids = new Set<number>();
  for (const code of boxes.codePoints) {
    const glyph = face.glyphForCodePoint(code);
    if (glyph?.id > 0 && glyph.advanceWidth === boxes.nativeAdvance) ids.add(glyph.id);
  }
  if (!ids.size) return face;
  return Object.create(face, {
    getGlyph: {
      value(id: number) {
        const glyph = face.getGlyph(id);
        return ids.has(id)
          ? Object.create(glyph, { advanceWidth: { value: boxes.advance } })
          : glyph;
      },
    },
  });
}

/** One admitted face. Two-byte character codes are CIDs. Each CID selects one subset glyph. */
export class EmbeddedFace {
  readonly ref: PDFRef;
  readonly name: string;
  readonly font: FontkitFont;
  readonly strike: ReturnType<typeof strikeMetrics>;
  /**
   * A COLR/CPAL face. Its color glyphs are painted as filled palette layers by the text
   * writer and never written as text; the page carries their characters in the line's
   * `ActualText` and on an invisible glyph. Its monochrome glyphs, such as letters and
   * digits, are written as text. The subset reads the face through its outline view (see
   * {@link outlineFace}), and the face is embedded only when the page writes a glyph of it.
   */
  readonly colorLayers: boolean;
  /** Whether the face has a space glyph to carry characters painted some other way. */
  readonly hasSpace: boolean;
  /**
   * Whether the face's own outlines are bold or slanted. A bold or italic run drawn in a
   * face that is not (a single-weight face, or a substituted regular) gets the synthetic
   * style at paint; a real bold or italic face draws as it is.
   */
  readonly bold: boolean;
  readonly slanted: boolean;
  /**
   * Whether the admitted face is variable. The face is then one static instance, for its
   * request weight, and another request weight needs its own embedded face.
   */
  readonly variable: boolean;
  /** The family this face was admitted under, for legacy symbol-encoding extraction. */
  private readonly family: string;
  private readonly lineBox: { readonly ascent: number; readonly descent: number };
  private readonly subset: ReturnType<FontkitFont['createSubset']>;
  /** A `glyf` face, whose subset has a `loca` table; see {@link encodeSubset}. */
  private readonly trueType: boolean;
  private readonly glyphCount: number;
  // Most glyphs in Latin text repeat the same single character. Check both the
  // character and glyph id because contextual forms can share their source text.
  private readonly asciiCodes: { glyph: number; code: string }[] = [];
  private readonly codes = new Map<string, string>();
  private readonly rows: { gid: number; text: string; width: number }[] = [];
  private readonly declaredWidths = new Map<string, number>();
  constructor(
    openFont: OpenFont,
    readonly doc: PDFDocument,
    admitted: ExportAdmittedFontFace,
    index: number,
    substitution = admitted.substitution
  ) {
    const gate = fontEmbeddingDecision(openFont, admitted);
    if (gate.kind === 'refuse') throw new Error(gate.reason);
    // The admitted w:rFonts bytes (CT_Fonts, ECMA-376 Part 1 §17.3.2.26) live
    // through finish(). Fontkit reads the view and copies composite glyphs
    // before replacing their component IDs in a subset.
    let font = gate.collectionSelector
      ? openFont(admitted.bytes, gate.collectionSelector)
      : openFont(admitted.bytes);
    if (!font || !('createSubset' in font))
      throw new Error('The selected resource is not a font face');
    // A variable face embeds the static instance that layout shaped (see
    // `variable-font-instance.ts`): a PDF font program has no variation data.
    const axes = font.variationAxes ?? {};
    let weight: number | undefined;
    if (Object.keys(axes).length) {
      weight = instanceWeight(axes, admitted.request.weight);
      const instance = openFont(staticFontInstance(admitted.bytes, admitted.faceIndex, weight));
      if (
        !instance ||
        !('createSubset' in instance) ||
        Object.keys(instance.variationAxes ?? {}).length ||
        instance.numGlyphs !== font.numGlyphs
      )
        throw new Error('The variable font could not be instanced');
      font = instance;
      this.variable = true;
    } else this.variable = false;
    const box = substituteGlyphBox(substitution);
    font = withCheckboxWidths(font, substitution);
    this.font = font;
    this.glyphCount = font.numGlyphs;
    this.colorLayers = Boolean(font.COLR && font.CPAL);
    // fontkit parses both tables but does not type them.
    const tables = font as unknown as {
      readonly 'OS/2'?: {
        readonly usWeightClass?: number;
        readonly fsSelection?: { bold?: boolean; italic?: boolean; oblique?: boolean };
      };
      readonly head?: { readonly macStyle?: { bold?: boolean; italic?: boolean } };
    };
    const os2 = tables['OS/2'];
    const macStyle = tables.head?.macStyle;
    // An instance is bold from a `wght` of 600, as layout decides synthetic bold for it.
    this.bold =
      weight !== undefined
        ? weight >= 600
        : (os2?.usWeightClass ?? 400) >= 600 || Boolean(os2?.fsSelection?.bold || macStyle?.bold);
    this.slanted =
      Boolean(os2?.fsSelection?.italic || os2?.fsSelection?.oblique || macStyle?.italic) ||
      (Number.isFinite(font.italicAngle) && font.italicAngle !== 0);
    this.family = admitted.request.family;
    this.strike = strikeMetrics(admitted);
    // fontkit's subsetter reads each glyph through `getGlyph`, which wraps a glyph of a face
    // with COLR and CPAL in its table directory so that it has no outline. That holds even
    // when a damaged table fails to decode and `colorLayers` is false. The outline view
    // returns the outline glyph, and is the face itself when there are no color tables.
    const outlines = outlineFace(font);
    const space = font.glyphForCodePoint(0x20)?.id;
    this.hasSpace = typeof space === 'number' && Number.isInteger(space) && space > 0;
    this.trueType = Boolean(
      (font as unknown as { directory?: { tables?: Record<string, unknown> } }).directory?.tables
        ?.glyf
    );
    const metrics = this.trueType && box ? subsetLineBox(font.unitsPerEm, box) : undefined;
    this.lineBox = metrics ?? font;
    const view: typeof outlines = metrics
      ? Object.create(outlines, {
          hhea: { value: { ...(outlines as unknown as { hhea: object }).hhea, ...metrics } },
        })
      : outlines;
    this.subset = view.createSubset();
    this.ref = doc.context.nextRef();
    this.name = `F${index}`;
  }
  /**
   * One drawn glyph, and the text it should EXTRACT as.
   *
   * A legacy symbol face draws the document's own private-use codepoint (U+F0B7 is Symbol's
   * bullet), which is the right glyph and the wrong character: copied out of the page it is a
   * private character that means nothing outside that font. `ToUnicode` therefore carries the
   * Unicode twin, so copied text reads correctly. Drawing and extraction stay separate — the
   * glyph id is untouched — and a codepoint with no exact twin keeps what the file had rather
   * than gaining an approximate character.
   */
  encode(glyph: number, text: string): string {
    if (!Number.isInteger(glyph) || glyph <= 0 || glyph >= this.glyphCount)
      throw new Error('Core produced a missing or invalid glyph');
    const ascii = text.length === 1 ? text.charCodeAt(0) : 128;
    if (ascii < 128) {
      const known = this.asciiCodes[ascii];
      if (known?.glyph === glyph) return known.code;
    }
    text = mapSymbolPuaText(text, this.family);
    const key = `${glyph}:${text}`;
    let code = this.codes.get(key);
    if (code === undefined) {
      if (this.rows.length >= 65534) throw new Error('Font character code limit exceeded');
      // Preserve w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) with one CID per
      // glyph and text pair. Identity-H maps each code to that CID (ISO 32000-1
      // §9.7.5). Reserve CID 0 for .notdef, as fontkit does for subset glyph 0.
      const cid = this.rows.length + 1;
      const gid = this.subsetGlyphFor(glyph);
      if (!Number.isInteger(gid) || gid <= 0 || gid > 65535 || (!this.trueType && gid !== cid))
        throw new Error('Invalid subset glyph identifier');
      code = hex(cid);
      const width = (this.font.getGlyph(glyph).advanceWidth * 1000) / this.font.unitsPerEm;
      this.rows.push({ gid, text, width });
      this.codes.set(key, code);
      this.declaredWidths.set(code, Math.round(width * 1e5) / 1e5);
    }
    if (ascii < 128) this.asciiCodes[ascii] = { glyph, code };
    return code;
  }
  /**
   * Arabic letters can share a dotless base glyph. Give each text its own
   * subset entry so readers that use the glyph index keep the texts distinct.
   * CFF writes one charstring per entry, bounded by the character code limit.
   * TrueType can add composite components later. If a copy could overflow its
   * glyph count, reuse the outline through CIDToGIDMap instead.
   */
  private subsetGlyphFor(glyph: number): number {
    const subset = this.subset as unknown as { mapping: Record<number, number>; glyphs: number[] };
    const known = subset.mapping[glyph];
    if (known === undefined) return this.subset.includeGlyph(glyph);
    // encode() already handled repeated (glyph, text) pairs.
    if (this.trueType && subset.glyphs.length + this.glyphCount >= 65535) return known;
    this.copies += 1;
    return subset.glyphs.push(glyph) - 1;
  }
  /** TrueType maps CIDs to big-endian glyph indices (ISO 32000-1 §9.7.4.2). */
  private cidToGidMap(): PDFRef | PDFName {
    if (this.rows.every(({ gid }, i) => gid === i + 1)) return PDFName.of('Identity');
    const bytes = new Uint8Array((this.rows.length + 1) * 2);
    const view = new DataView(bytes.buffer);
    this.rows.forEach(({ gid }, i) => view.setUint16((i + 1) * 2, gid));
    const ctx = this.doc.context;
    return ctx.register(flateStream(ctx, bytes));
  }
  /** Glyphs the subset lists more than once; see {@link subsetGlyphFor}. */
  private copies = 0;
  /**
   * Encode the subset. A TrueType face with short `loca` offsets can address 131070 bytes of
   * `glyf`, and fontkit copies the face's format into the subset; copies can pass that, and
   * the offsets then wrap and later glyphs draw other glyphs' outlines. fontkit reads the
   * format from the face's parsed `loca` (whose offsets are already decoded, so the format
   * no longer affects reads), so it says long while the subset encodes.
   */
  private encodeSubset(): Uint8Array {
    const loca = (this.font as unknown as { loca?: { version?: number } }).loca;
    if (!this.trueType || this.copies === 0 || !loca || loca.version !== 0) {
      return this.subset.encode();
    }
    loca.version = 1;
    try {
      return this.subset.encode();
    } finally {
      loca.version = 0;
    }
  }
  /**
   * PDFium discards a space with an empty outline even in invisible text
   * mode (ISO 32000-1 §9.3.6). Prefer a glyph with an ink box, scaled by
   * the writer to the original advance. ToUnicode carries the w:t text
   * (CT_Text, ECMA-376 Part 1 §17.3.3.31). A subset may only have a space.
   */
  carrier(text: string): string | null {
    if (!this.hasSpace) return null;
    const glyph =
      this.font.glyphForCodePoint(0x4d)?.id ||
      this.font.glyphForCodePoint(0x30)?.id ||
      this.font.glyphForCodePoint(0x20).id;
    return this.encode(glyph, text);
  }
  /**
   * The advance this PDF declares for a character code, in 1/1000 em.
   *
   * What a viewer moves the pen by after drawing the glyph, so it is what a `TJ` adjustment
   * has to be measured against. Returns 0 for a code that was never encoded, which cannot
   * happen on the paint path because `encode` always runs first.
   */
  declaredWidth(code: string): number {
    // As SERIALIZED, to five decimals. A caller predicting the viewer's pen has to advance
    // by the number this file actually carries; modelling the unrounded float instead lets a
    // tiny per-glyph difference accumulate across a run with no adjustment to absorb it.
    return this.declaredWidths.get(code) ?? 0;
  }
  /** `subsetTags` holds the subset tags already used in this PDF; see {@link subsetTag}. */
  async finish(work: Work, subsetTags: Set<string> = new Set()): Promise<void> {
    // A color face that wrote no glyph is named by no page.
    if (this.colorLayers && this.rows.length === 0) return;
    await work.yield();
    const bytes = this.encodeSubset();
    work.check();
    const cff = bytes[0] === 1 && bytes[1] === 0;
    const ctx = this.doc.context;
    const prefix = subsetTag(bytes, this.name, subsetTags);
    const base = PDFName.of(`${prefix}+DocxFont`);
    const cidSystemInfo = {
      Registry: PDFString.of('Adobe'),
      Ordering: PDFString.of('Identity'),
      Supplement: 0,
    };
    const file = ctx.register(
      flateStream(ctx, bytes, cff ? { Subtype: 'CIDFontType0C' } : { Length1: bytes.length })
    );
    const factor = 1000 / this.font.unitsPerEm;
    const bbox = this.font.bbox;
    const descriptor = ctx.register(
      ctx.obj({
        Type: 'FontDescriptor',
        FontName: base,
        Flags: 4,
        FontBBox: [bbox.minX, bbox.minY, bbox.maxX, bbox.maxY].map((v) => v * factor),
        ItalicAngle: this.font.italicAngle || 0,
        Ascent: this.lineBox.ascent * factor,
        Descent: this.lineBox.descent * factor,
        CapHeight: (this.font.capHeight || this.font.ascent) * factor,
        StemV: 80,
        [cff ? 'FontFile3' : 'FontFile2']: file,
      })
    );
    // Widths and ToUnicode use the same consecutive CIDs, including aliases.
    const widths = this.rows.length ? [1, this.rows.map((row) => row.width)] : [];
    const descendant = ctx.register(
      ctx.obj({
        Type: 'Font',
        Subtype: cff ? 'CIDFontType0' : 'CIDFontType2',
        BaseFont: base,
        // Registry and Ordering are PDF byte strings, `(Adobe)` and `(Identity)`, not text
        // strings. `PDFHexString.fromText` writes UTF-16BE behind a BOM, and a consumer that
        // compares these as bytes, which Acrobat and PDF/A checkers do, cannot match the
        // CIDFont to its CMap and drops it.
        CIDSystemInfo: cidSystemInfo,
        FontDescriptor: descriptor,
        DW: 0,
        W: widths,
        ...(cff ? {} : { CIDToGIDMap: this.cidToGidMap() }),
      })
    );
    // Only glyphs with text are written as text; glyphs without are filled as outlines by the
    // text writer, so no code needs a placeholder character.
    const mappings = this.rows.flatMap((row, i) =>
      row.text ? [`<${hex(i + 1)}> <${unicodeHex(row.text)}>`] : []
    );
    const unicode = ctx.register(
      flateStream(ctx, unicodeCmap(groups(mappings), `${prefix}-DocxUnicode`))
    );
    ctx.assign(
      this.ref,
      ctx.obj({
        Type: 'Font',
        Subtype: 'Type0',
        BaseFont: base,
        Encoding: PDFName.of('Identity-H'),
        DescendantFonts: [descendant],
        ToUnicode: unicode,
      })
    );
  }
}
