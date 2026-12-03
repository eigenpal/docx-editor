/**
 * Section commands for the Editor facade: page setup and section breaks.
 *
 * Separated from `editor.ts` so the facade file stays under the max-lines gate. Re-exported from
 * `editor.ts`, so consumers keep importing `@docx-editor.dev/core/contracts/editor`.
 *
 * A section break is the `w:sectPr` on the mark of the paragraph that ends a section (`sectPr`,
 * ECMA-376 §17.6.18). Its kind is the next section's `w:type` (`type`, §17.6.22;
 * `ST_SectionMark`, §17.18.77).
 */
export interface EditorSectionCommands {
  // Page/section breaks go through the inherited `insertBreak`. The Office JS
  // API we intend to expose has a single insertBreak(breakType); the section
  // subtypes ride that open breakType — `section` and `sectionContinuous` are
  // there now, even / odd join them when layout skips their blank sheet.
  /**
   * Section-level page setup: the fields a page setup dialog and the rulers'
   * margin drags change. Twips throughout, matching OOXML. Every field is optional —
   * a margin drag sends one, the dialog sends several — and an omitted field is left
   * as it is rather than reset. `scope` is the dialog's "Apply to": `'document'` (the
   * default) writes every section; `'section'` writes only the section the selection
   * is in. An orientation change without explicit dimensions swaps each written
   * section's own dimensions, preserving distinct paper sizes.
   */
  setPageSetup: {
    pageWidth?: number;
    pageHeight?: number;
    marginTop?: number;
    marginRight?: number;
    marginBottom?: number;
    marginLeft?: number;
    orientation?: 'portrait' | 'landscape';
    scope?: 'document' | 'section';
  };

  /**
   * Remove the section break at the end of the paragraph that holds the selection, as Delete in
   * front of it does. The paragraph that ends the section joins the next one, and the joined content takes
   * the next section's page setup, columns, page numbering, and headers and footers. In
   * suggesting mode it proposes the deletion of that paragraph mark. One undo step. Refuses
   * with `notFound` when that paragraph ends no section, and with `unsupported` outside the
   * body, in locked content, or when no paragraph follows the break.
   */
  removeSectionBreak: Record<never, never>;
  /**
   * Change the section break at the end of the paragraph that holds the selection: the next
   * section starts on a new page or continues on the same page. `snapshot().sectionBreak`
   * reports the current kind. One undo step. Refuses with `notFound` when that paragraph ends no
   * section, and with `unsupported` outside the body, in locked content, and while suggesting.
   */
  setSectionBreakType: { breakType: 'nextPage' | 'continuous' };
}
