/**
 * What a fit mode fits the page to.
 *
 * One member today. It is a union rather than a boolean because the other two — the whole
 * sheet including its height, and the text column inside the margins — are the same
 * computation with a different numerator, and a later change adds one without breaking the
 * shape a host already stores.
 */
export type ZoomFitTarget = 'pageWidth';

/**
 * Where the display scale comes from.
 *
 * The editor keeps a fixed zoom until you change it. A fit mode follows the available page width.
 * The editor applies `minZoom` and `maxZoom` before `baseScale`.
 * The default `'auto'` mode fits the page between 50% and 100%.
 */
export type ZoomMode =
  | { readonly type: 'fixed' }
  | {
      readonly type: 'fit';
      readonly fit: ZoomFitTarget;
      /** Positive multiplier for the bounded fit. Defaults to 1. Values above 1 can cause horizontal scrolling. */
      readonly baseScale?: number;
      /** Lower fit limit before scaling. Defaults to 0.1. */
      readonly minZoom?: number;
      /** Upper fit limit before scaling. Use 1 to shrink only. Defaults to 5. */
      readonly maxZoom?: number;
    };
