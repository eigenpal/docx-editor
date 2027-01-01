import type { DocRange } from './types';

/**
 * The hyperlink under a position: where it points, how far it reaches, and what shows on
 * hover.
 *
 * `href` has already been through `sanitizeHref` — it comes from a file, so a `javascript:` or
 * `data:` target is dropped at the parse boundary rather than here.
 */
export interface HyperlinkInfo {
  readonly href: string;
  readonly range: DocRange;
  /**
   * `w:tooltip` on the `w:hyperlink` — the text shown on hover, and what the
   * hyperlink dialog seeds its tooltip field with when editing an existing link.
   */
  readonly tooltip?: string;
  /** Optional location in a linked document. Treat it as untrusted text, separate from the URL. */
  readonly docLocation?: string;
}

/**
 * How a section starts relative to the one before it: the `w:type` values (`type`, ECMA-376
 * §17.6.22; `ST_SectionMark`, §17.18.77). A section break is named by the section it starts.
 */
export type SectionBreakKind = 'nextPage' | 'continuous' | 'evenPage' | 'oddPage' | 'nextColumn';

/**
 * Section page setup — size, orientation and margins, in twips — as `getPageSetup()`
 * and `snapshot().pageSetup` report it and the `setPageSetup` command writes it. In a
 * multi-section document this is the setup of the section the SELECTION is in, which
 * is what a ruler or a dialog reflects.
 */
export interface PageSetup {
  readonly pageWidthTwips: number;
  readonly pageHeightTwips: number;
  readonly orientation: 'portrait' | 'landscape';
  readonly marginsTwips: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  /** Binding gutter (`w:gutter`), folded into the left margin by layout. */
  readonly gutterTwips?: number;
  /**
   * The section's page number format (`w:pgNumType/@w:fmt`, ECMA-376 §17.6.12), as authored:
   * an `ST_NumberFormat` value. Absent means decimal.
   */
  readonly pageNumberFormat?: string;
  /**
   * The number of the section's first page (`w:pgNumType/@w:start`). Absent means the section
   * continues the page numbers of the section before it.
   */
  readonly pageNumberStart?: number;
}

/** Validated run properties for a one-line style preview. @public */
export interface DocumentStylePreview {
  readonly fontFamily: string | null;
  /** Points, already halved from `w:sz`. Null when the style states no size. */
  readonly fontSizePt: number | null;
  readonly bold: boolean;
  readonly italic: boolean;
  /** RRGGBB, or null for inherited/automatic — theme colours are not resolved here. */
  readonly color: string | null;
}

/** A style definition from the document. Its primary name and ID remain independent of picker preferences. @public */
export interface DocumentStyleEntry {
  readonly styleId: string;
  readonly name: string;
  readonly type: string;
  readonly preview: DocumentStylePreview;
  /** `w:qFormat` (§17.7.4.14): a primary style of this document, for a quick style list. */
  readonly quickStyle?: boolean;
  /** `w:uiPriority` (§17.7.4.19), the sort order of a style list. Absent sorts last. */
  readonly uiPriority?: number;
  /** `w:semiHidden` (§17.7.4.16): hidden from the main style list. */
  readonly semiHidden?: boolean;
  /** `w:hidden` (§17.7.4.4): hidden from every style list. */
  readonly hidden?: boolean;
  /** First usable alternate display name, independent of the picker preference. */
  readonly alternateName?: string;
  /** A user-defined style. */
  readonly customStyle?: boolean;
  /** The default style of its type. */
  readonly defaultStyle?: boolean;
  /** The declared parent style ID. */
  readonly basedOn?: string;
  /** The declared linked style ID. */
  readonly linkedStyle?: string;
}
