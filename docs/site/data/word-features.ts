/**
 * DOCX feature support matrix: single source of truth.
 *
 * Rendered on docx-editor.dev at /docs/2.x/docx-fidelity via the site's
 * <FeatureMatrix> / <FeatureBadge> components (the site syncs this file at
 * build time, same pipeline as docs/site/content). The `tier` field exists
 * so the same data can drive feature access and pricing pages.
 *
 * Status axes:
 * - editing:   can the user (or code driving the editor) change it in the editor?
 * - rendering: does it display as the OOXML specification and the document settings define?
 * - roundTrip: does it survive open -> edit -> save -> reopen without loss?
 *
 * Honesty rule: when in doubt, downgrade. A "partial" that turns out to be
 * full delights; a "full" that turns out to be partial burns trust.
 *
 * Notes rule: notes render inside a table cell. Use at most three short sentences. Write
 * Simplified Technical English: active voice, one idea per sentence, 20 words
 * or fewer per sentence. Name the observable behavior, not the internal lane,
 * change proposal, or code path.
 */

export type FeatureStatus =
  | 'full'
  | 'partial'
  | 'render-only'
  | 'preserved' // round-trips losslessly as inert content; editing/rendering may be absent
  | 'planned'
  | 'none';

/**
 * The tiers, as values rather than a bare union, so the test beside this file can check every
 * row at runtime. An invalid tier shipped once because nothing typechecked this file; one source
 * of truth means the suite catches it even where a type gate does not reach.
 */
export const FEATURE_TIERS = ['community', 'premium'] as const;

export type FeatureTier = (typeof FEATURE_TIERS)[number];

export type FeatureCategory =
  | 'text'
  | 'paragraphs'
  | 'lists'
  | 'tables'
  | 'images'
  | 'layout'
  | 'review'
  | 'fields'
  | 'structure'
  | 'collaboration'
  | 'export';

export interface WordFeature {
  /** Stable key, e.g. 'images.wmf'. Never rename; gating may reference it. */
  id: string;
  name: string;
  category: FeatureCategory;
  editing: FeatureStatus;
  rendering: FeatureStatus;
  roundTrip: FeatureStatus;
  tier: FeatureTier;
  notes?: string;
  /** Docs page that covers the feature, e.g. '/docs/2.x/pro/tracked-changes'. */
  docsLink?: string;
}

export const FEATURE_CATEGORY_LABELS: Record<FeatureCategory, string> = {
  export: 'Export',
  text: 'Text & formatting',
  paragraphs: 'Paragraphs & styles',
  lists: 'Lists & numbering',
  tables: 'Tables',
  images: 'Images & drawings',
  layout: 'Page layout, headers & footers',
  review: 'Review: tracked changes, comments, notes',
  fields: 'Fields, links & TOC',
  structure: 'Document structure & content controls',
  collaboration: 'Collaboration, i18n & editing UX',
};

export const wordFeatures: WordFeature[] = [
  {
    id: 'export.markdown',
    name: 'Markdown export',
    category: 'export',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'none',
    tier: 'community',
    notes:
      'Use menu.exporters.markdown to export plain HTTP and HTTPS addresses with consistent formatting as links. Missing handlers show a setup error. Standalone conversion uses packaged fonts and can change page breaks.',
    docsLink: '/docs/2.x/guides/export',
  },
  {
    id: 'export.pdf',
    name: 'PDF export',
    category: 'export',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'none',
    tier: 'premium',
    notes:
      'PDF export requires a menu.exporters.pdf handler and the EigenPal Pro License. Missing handlers show a setup error. Export preserves list gaps, cell symbols, and table reading order and tries loaded substitutes beyond the font request limit.',
    docsLink: '/docs/2.x/guides/export',
  },
  {
    id: 'export.print',
    name: 'Printing',
    category: 'export',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'none',
    tier: 'premium',
    notes:
      'Print through a configured menu.exporters.pdf handler with the EigenPal Pro License. Choose which tracked changes and comments to print. Missing handlers show a setup error; browsers without a PDF viewer offer an Open PDF link.',
    docsLink: '/docs/2.x/guides/print',
  },
  // --- Text & formatting -----------------------------------------------
  {
    id: 'text.delete-body-selection',
    name: 'Delete the selected document body',
    category: 'text',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/core#edit-the-selection',
    notes:
      'In editing mode, Select All and Delete remove numbered paragraphs across bookmarks and manual breaks. The final paragraph keeps its formatting. Headers and footers remain separate.',
  },
  {
    id: 'text.line-selection',
    name: 'Select to the line end',
    category: 'text',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'In editing mode, Shift+End selects the paragraph mark when another paragraph follows. At a cell end, it selects the cell. Suggesting and viewing modes stop before the mark.',
  },
  {
    id: 'text.basic-formatting',
    name: 'Bold, italic, underline, strikethrough',
    category: 'text',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Apply formatting to selected text or the word at the caret. At a word boundary or in an empty paragraph, formatting applies to the next text you type. Latin runs can retain kerning before punctuation, and spacing after the last character can stop at the margin.',
  },
  {
    id: 'text.input-method',
    name: 'Input-method composition',
    category: 'text',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Compose text in empty paragraphs, over selected paragraphs, beside inline pictures, and in right-to-left text. Committed text supports undo, collaboration, and saving, and lands after deleted text at the caret. Candidate-window placement depends on the browser and operating system.',
  },
  {
    id: 'text.browser-spellcheck',
    name: 'Browser spellcheck and proofing extensions',
    category: 'text',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'premium',
    notes:
      "The browser spellchecker and proofing extensions check the pages, with each run's language and no-proofing setting. You can undo corrections and share them during collaborative editing. Each browser decides whether it uses the run language.",
    docsLink: '/docs/2.x/pro/spellcheck',
  },
  {
    id: 'text.format-painter',
    name: 'Format painter',
    category: 'text',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Copy character formatting, plus paragraph formatting when your selection includes the paragraph mark. The target keeps its paragraph borders and character styles.',
  },
  {
    id: 'text.drag-move',
    name: 'Drag selected text to move or copy it',
    category: 'text',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/navigation#move-or-copy-selected-text-with-the-pointer',
    notes:
      'Drag body text to move or copy it in one step, with single spaces between whole words. Suggesting mode tracks the move. A prohibited cursor marks unsupported targets, including headers, footers, notes, and text boxes.',
  },
  {
    id: 'text.sub-superscript',
    name: 'Subscript & superscript',
    notes:
      'Subscripts and superscripts use the font’s size and offset when available. They keep the original line height. An explicit vertical position can increase automatic and minimum line heights.',
    category: 'text',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
  },
  {
    id: 'text.fonts',
    name: 'Font family & size',
    category: 'text',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'The editor supports parenthesized font labels, intermediate weights, and proportional resizing, and shows font warnings below the workspace. While you type, the editor groups incoming fonts for one layout. Export waits for fonts and preserves checkbox widths, synthesized bold advances, and recorded selection metrics when available.',
    docsLink: '/docs/2.x/guides/fonts',
  },
  {
    id: 'text.embedded-fonts',
    name: 'Embedded fonts',
    category: 'text',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'The editor loads embedded fonts without configuration or network requests and uses them to measure text. Saving preserves the font files, but you cannot embed additional fonts. A style that the file does not embed draws as a synthesized style of the nearest embedded face.',
  },
  {
    id: 'text.color',
    name: 'Text color (RGB + theme colors)',
    category: 'text',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Apply RGB colors or document theme colors to text. Saving preserves theme references so colors can follow the document theme. Automatic text paints white on a dark shading or shape fill and black on a light one.',
  },
  {
    id: 'text.highlight',
    name: 'Highlight & shading',
    category: 'text',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Apply standard highlight colors or custom shading fills. Shading patterns display as solid colors that approximate their average tone. Formatting stops before the spaces at a line end, except on right-to-left lines and lines with pictures.',
  },
  {
    id: 'text.rtl',
    name: 'Right-to-left text: Arabic, Hebrew, Persian, and Urdu',
    category: 'text',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Arabic letters join across formatting changes without kerning, and some characters share a caret position. If the italic face lacks Arabic, fallback tries the matching upright face first. PDF readers can copy mixed-direction text or isolated ligatures in different orders.',
    docsLink: '/docs/2.x/guides/right-to-left',
  },
  {
    id: 'text.cjk',
    name: 'Chinese, Japanese, and Korean text',
    category: 'text',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Use your input method to insert or replace Chinese, Japanese, and Korean text, including on lines with tab leaders. Backspace clears the last letter of a Korean composition before it deletes preceding text. Vertical text displays only in table cells.',
    docsLink: '/docs/2.x/guides/cjk',
  },
  {
    id: 'text.indic-southeast-asian',
    name: 'Indic and Southeast Asian scripts',
    category: 'text',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Devanagari, Bengali, Tamil, Telugu, Thai, Khmer, Myanmar, and other Brahmic scripts shape with their own script rules. Lines wrap at the painted text width. Accurate wrapping needs the font files.',
    docsLink: '/docs/2.x/docx-fidelity#fonts-and-text-direction',
  },
  {
    id: 'text.effects',
    name: 'Text effects (outline, shadow, emboss, emphasis mark)',
    category: 'text',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Solid, opaque RGB text outlines display, and lines keep the height that shadows and glows need. Shadows, glows, other outlines, embossing, and emphasis marks remain saved but do not display. Text borders display, except around only spaces at a paragraph end, and the editor has no text-effect controls.',
  },
  {
    id: 'text.fit-text',
    name: 'Fit text (w:fitText)',
    category: 'text',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Existing fit-text groups expand or compress to their specified width and wrap as one unit. Text typed inside a group joins it. You cannot apply fit text through the editor controls.',
  },
  {
    id: 'text.hidden',
    name: 'Hidden text (vanish)',
    category: 'text',
    editing: 'none',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Hidden text and hidden paragraph marks take no space and remain in the saved document. A style separator can keep the first paragraph’s indent across lines. The editor has no option to show hidden text.',
  },
  {
    id: 'text.math',
    name: 'Math equations (OMML)',
    category: 'text',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'View inline and display equations, including matrices, arrays, limits, accents, and group characters. Edit fractions, radicals, scripts, operators, and default matrices in the equation popover, and other structures through the expression API. Unsupported equations show text, and the popover disables edits that cannot keep their properties.',
    docsLink: '/docs/2.x/guides/equations',
  },
  {
    id: 'text.symbols',
    name: 'Symbol characters (w:sym)',
    category: 'text',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Insert and delete symbols as single characters. Fallback symbols keep their original width when known, and unmapped symbols can require the original font. You cannot find symbols or edit their formatting.',
  },

  // --- Paragraphs & styles ---------------------------------------------
  {
    id: 'paragraphs.alignment',
    name: 'Alignment & justification',
    category: 'paragraphs',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Center mixed text sizes vertically, including in exact-height lines or beside a taller inline picture, or distribute spaces and characters. Justification considers tabs, breaks, punctuation, nonbreaking spaces across runs, hyphenated numbers, decimals, leader dots, final blank fields, and final-line spacing. Latin text can wrap after a zero-width non-joiner or, in mode 15, after a hyphen that follows a space.',
  },
  {
    id: 'paragraphs.east-asian-typography',
    name: 'East Asian typography',
    category: 'paragraphs',
    editing: 'preserved',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Languages, settings, font hints, and grids control wrapping, punctuation compression, spacing, and gaps between scripts or beside page numbers. Cell punctuation can wrap with the preceding Latin word in older files or after a nonbreaking space. The editor has no typography controls or vertical Japanese composition.',
    docsLink: '/docs/2.x/guides/cjk',
  },
  {
    id: 'paragraphs.complex-script-line-breaks',
    name: 'Thai, Lao, Khmer, and Myanmar line breaking',
    category: 'paragraphs',
    editing: 'preserved',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Thai, Lao, Khmer, and Myanmar text wraps at character clusters, without dictionary-based word breaks. Insert a zero-width space (U+200B) to mark a word boundary. Table AutoFit keeps unspaced text together.',
    docsLink: '/docs/2.x/docx-fidelity',
  },
  {
    id: 'paragraphs.spacing',
    name: 'Line & paragraph spacing',
    category: 'paragraphs',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Set single, multiple, minimum, or exact spacing with either decimal separator; an explicit zero multiple shows almost no height. Contextual spacing suppresses matching style gaps, even across section breaks, and preserves independent fixed gaps. Automatic spacing follows whitespace fonts on wrapped blank lines and, in mode 14, before inline pictures; drawing-only lines follow minimums.',
  },
  {
    id: 'paragraphs.pagination',
    name: 'Keep with next, keep lines, widow/orphan control',
    category: 'paragraphs',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Set keep-with-next, keep-lines, widow control, and page-break-before options in the Paragraph dialog. Continuous sections honor widow and keep-lines settings, and kept groups clear floating tables and footnotes. Explicit page breaks and section boundaries end keep-with-next groups.',
  },
  {
    id: 'paragraphs.indentation',
    name: 'Indentation (incl. hanging indents)',
    category: 'paragraphs',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Set left, right, first-line, and hanging indents; plain first lines with hanging indents stay inside narrow cells. Indent controls change the level of list items. Tab and Shift+Tab adjust paragraph indents, but move between cells inside tables.',
  },
  {
    id: 'paragraphs.styles',
    name: 'Paragraph styles (Heading 1, Quote, custom styles)',
    category: 'paragraphs',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Apply existing styles with numbering and indents, and press Enter for the following style. You cannot define styles through the editor controls. Template updates support the built-in Normal style when the file names no template.',
  },
  {
    id: 'paragraphs.borders',
    name: 'Paragraph borders & fills',
    category: 'paragraphs',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Edit shading in the editor and borders through the editing API. Layout and PDF export join paragraphs with matching outer borders and include border gaps, even for `none` borders. Wave borders display as approximations.',
  },
  {
    id: 'paragraphs.tabs',
    name: 'Tab stops & leaders',
    category: 'paragraphs',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Set tab stops, alignment, and leaders in the Paragraph dialog; right-aligned positional tabs end text beside floating objects. Imported stops can position text or list items inside the margin and keep left tabs with wrapped words. Out-of-order stops can have no effect, and the editor preserves bar tabs but cannot display or edit them.',
  },
  {
    id: 'paragraphs.frames',
    name: 'Drop caps & text frames (framePr)',
    category: 'paragraphs',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Single columns support indented tables and some pictures in body and header frames, and single-line left-to-right drop caps. Fixed-width frames support columns, moving anchors, stacked content, and some footer frames, and body text skips narrow gaps between frames. Frames are read-only, exact heights can clip content, unsupported frames use paragraph flow, and empty section marks can overlap frames.',
  },
  {
    id: 'paragraphs.hyphenation',
    name: 'Automatic hyphenation',
    category: 'paragraphs',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'premium',
    notes:
      'The hyphenation module uses document settings and your patterns for each language or region. Latin words can hyphenate across runs that differ only in color or underline, including in footnotes and endnotes. Optional hyphens still work without patterns.',
    docsLink: '/docs/2.x/pro/hyphenation',
  },

  // --- Lists & numbering -------------------------------------------------
  {
    id: 'lists.bullets',
    name: 'Bullet lists (multi-level)',
    category: 'lists',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/toolbar#create-and-continue-lists',
    notes:
      'Create and continue lists, change levels, and switch list types with tracked changes. Bullets take bold and italic formatting from the list level. Known symbol bullets copy as Unicode in PDF exports.',
  },
  {
    id: 'lists.numbered',
    name: 'Numbered lists (decimal, roman, letters)',
    category: 'lists',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/toolbar#create-and-continue-lists',
    notes:
      'Create numbered lists in decimal, Roman, letter, East Asian, Thai, Hindi, Russian, Vietnamese, and enclosed-digit formats. Custom formats such as 001, 002, 003 show zero-padded numbers, and other custom formats show decimal numbers. Document settings control marker spacing and indents, and the marker language selects English, German, French, or Polish ordinals.',
  },
  {
    id: 'lists.custom-numbering',
    name: 'Custom numbering definitions & style-linked numbering',
    category: 'lists',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Apply styles with custom numbering definitions. PDF export positions list numbers from the paragraph margin. It preserves gaps after left-to-right list markers when you copy text.',
  },
  {
    id: 'lists.continuation',
    name: 'List continuation & restart',
    category: 'lists',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      "Lists share a count by numbering definition, with separate counts for headers and footers. Use the context menu to restart or continue a list or set an item's number. All Markup shows the old and new numbers when tracked edits renumber body items.",
  },
  {
    id: 'lists.picture-bullets',
    name: 'Picture bullets (numPicBullet)',
    category: 'lists',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'Picture bullets display in the editor and PDF export, and unsupported images use the bullet text instead. A single picture definition can reserve space on the first body line, even an empty one. Saving preserves definitions, but you cannot choose or change them through the editor.',
  },

  // --- Tables -------------------------------------------------------------
  {
    id: 'tables.editing',
    name: 'Table insertion & cell editing',
    docsLink: '/docs/2.x/guides/navigation#move-the-caret-with-the-keyboard',
    category: 'tables',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'AutoFit handles percentages, negative indents, shared borders (also in centered tables), empty columns, empty final paragraphs, and overlapping merged cells. Fixed tables can mix percentage and automatic widths, with limits for skipped columns, spans, and absolute widths. A table that ends the document keeps an empty paragraph below it for the caret.',
  },
  {
    id: 'tables.rtl',
    name: 'Visually right-to-left tables',
    category: 'tables',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Existing right-to-left tables display and support cell editing, including merged cells and repeated headers. Selection and column controls follow the displayed cell order, and pasted rows take the table direction. You cannot change table direction or resize the outer right edge.',
  },
  {
    id: 'tables.rows-columns',
    name: 'Row/column insert, delete, move, resize',
    category: 'tables',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/customization/table-menus',
    notes:
      'After zooming, point again and drag thick borders or dividers between merged cells when the resize cursor appears. Split rows have no height handle, and merges or repeating headers can limit moves and cell shifts. Suggesting mode refuses cell shifts, column moves, column changes inside merged cells, and whole-table moves.',
  },
  {
    id: 'tables.borders-shading',
    name: 'Table and cell borders & shading',
    category: 'tables',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Edit cell borders and fill; zero-width single borders display as quarter-point lines, and explicit zero spacing keeps borders separate. Cell resets keep table borders, spaced cells shade separately, and centered tables and PDF exports align text across unequal borders. Diagonal borders display, but you cannot edit or copy them through HTML.',
  },
  {
    id: 'tables.merge',
    name: 'Merged cells (horizontal & vertical)',
    category: 'tables',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Merge or split cells, or suggest either inside your own pending table insertion; merged cells align in fixed spaced tables. Redo needs both cells for moved text and protects typing received in a paragraph that the merge omitted. Concurrent edits that arrive after the merge or redo can still disappear.',
  },
  {
    id: 'tables.page-break',
    name: 'Tables split across pages',
    category: 'tables',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Use the table context menu to split rows across pages and repeat header rows. Collapsed borders reserve space beside vertical merges, including repeated bottom borders, and below the last row. Overlapping merges can continue across pages and share a taller last row unless its height is fixed.',
  },
  {
    id: 'tables.nested',
    name: 'Nested tables',
    category: 'tables',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Edit nested tables and resize their dividers independently of adjacent outer dividers. Columns can share edges across different side borders, and exact rows reserve space for closing grid borders. Leading header rows stay whole without repeating, rows need room for their minimum height, and merges can move page breaks.',
  },
  {
    id: 'tables.conditional-formatting',
    name: 'Table styles & conditional formatting (header row, banding)',
    category: 'tables',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Table styles control borders, cell shading, cell margins, vertical alignment, and text formatting, including header rows and banding. Whole-table conditional shading does not apply. The editor has no table-style picker.',
  },
  {
    id: 'tables.floating',
    name: 'Floating tables (tblpPr anchored position)',
    category: 'tables',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Text-anchored tables keep anchor offset, bottom border room, legacy cell insets and centering, and cell widths beside earlier square-wrapped drawings. Blocked lines move below tables; mode 15 keeps space before, moves covered lines, overlaps line spacing, and clears right borders. Text fills space above tables, including merged rows; row minimums and bottom alignment guide breaks; you cannot edit table positions.',
    docsLink: '/docs/2.x/docx-fidelity#floating-tables',
  },
  {
    id: 'tables.text-direction',
    name: 'Vertical cell text (textDirection)',
    category: 'tables',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Top-to-bottom and bottom-to-top text follows the row height in the editor and PDF export. The cell clips text that exceeds its width. You cannot change cell text direction from the interface.',
  },

  // --- Images & drawings ---------------------------------------------------
  {
    id: 'images.inline',
    name: 'Inline images (paste, drag-drop, resize)',
    category: 'images',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'Both adapters insert, paste, move, and resize inline PNG, JPEG, GIF, and TIFF images within the active editing region. Arrow keys leave a selected image, typing shows no text, pasting replaces it, and trailing spaces stay beside wide images. Drops show a destination caret, explain blocked positions, scroll near viewport edges, and accept image bytes from custom handlers.',
  },
  {
    id: 'images.anchored',
    name: 'Floating images & wrap modes (square, topAndBottom...)',
    category: 'images',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'Both adapters support nine wrap modes, dragging, keyboard movement, and resizing; new tight or through wraps fit the frame. Paragraph-relative images that wrap text keep their anchors when you move them down or into gaps between paragraphs. Cell margins, larger words, wrap polygons, spacing, and earlier images affect rows, marks, and text; raised images can move tables.',
  },
  {
    id: 'images.bmp-webp',
    name: 'BMP and WebP images',
    category: 'images',
    editing: 'none',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'Existing BMP and WebP images display at their saved size. You cannot insert these formats through the image controls.',
  },
  {
    id: 'images.svg',
    name: 'SVG images',
    category: 'images',
    editing: 'none',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'Embedded SVG images display at their saved size. Scripts and external references inside the SVG stay inactive. You cannot insert SVG images through the image controls.',
  },
  {
    id: 'images.wmf',
    name: 'WMF / EMF legacy vector images',
    category: 'images',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'WMF and EMF images display as editor raster images up to 2,048 pixels per side and as PDF vectors. Failed conversions show a placeholder in the editor; PDF export omits them and reports a diagnostic. Saving preserves the original image bytes.',
  },
  {
    id: 'images.tiff',
    name: 'TIFF images',
    category: 'images',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'Supported TIFF images display in the editor and PDF export; multi-page files show only their first page. The image controls insert a TIFF as a PNG of its first page. Unsupported TIFF formats show a placeholder.',
  },
  {
    id: 'images.tracked',
    name: 'Tracked image changes',
    category: 'images',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'premium',
    notes:
      'Suggesting mode tracks image insertion, deletion, and replacement; review actions require the EigenPal Pro License. Property edits apply directly, and existing image revisions open and save without a review module.',
  },
  {
    id: 'images.textboxes',
    name: 'Text boxes',
    category: 'images',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'Edit text, tables, size, and wrapping in upright boxes. Anchored boxes use whole twips for horizontal layout, and a height change disables automatic sizing. Rotated text is read-only, and nested boxes, linked boxes, and text shrinking can clip.',
  },
  {
    id: 'images.shapes',
    name: 'Drawing shapes & geometry',
    category: 'images',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'Canvases display embedded pictures, shapes, and text when the editor can preserve their effects and stacking order. PDF export preserves curves, and you can restyle, move, resize, wrap, and delete upright shapes, lines, and groups. Rotation, shape text, gradients, and patterns are read-only, and groups without visible supported members show a placeholder.',
  },
  {
    id: 'images.legacy-vml',
    name: 'Legacy VML pictures & annotation groups',
    category: 'images',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'Legacy VML pictures, simple shapes, and annotation groups preserve their source, including alignment for fixed-width picture rules. Text below horizontal lines with top and bottom wrapping clears part of the stroke, except thin lines before mode 14. Unsupported rotation, clipping, or group members prevent the whole group from displaying.',
  },
  {
    id: 'images.crop',
    name: 'Picture cropping (srcRect)',
    category: 'images',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images',
    notes:
      'Both adapters let you edit picture cropping as percentages. Existing crop settings display and survive saving.',
  },
  {
    id: 'images.adjustments',
    name: 'Picture adjustments (brightness, contrast, recolor)',
    category: 'images',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'The editor displays brightness, contrast, grayscale, and black-and-white adjustments. PDF export applies fixed image opacity but reports unsupported color adjustments. Saving preserves the original adjustment settings.',
  },
  {
    id: 'images.effects',
    name: 'Picture frames and outer shadows',
    category: 'images',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'Pictures display supported outlines, outer shadows, and preset shapes in the editor and PDF export. Rotated pictures omit outlines and shadows; additional effects require the drawing module. You cannot edit effects, but saving preserves their settings.',
  },
  {
    id: 'images.drawing-effects',
    name: 'Shape and picture effects (glow, inner shadow, reflection, soft edge, bevel rim)',
    category: 'images',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'premium',
    notes:
      'The drawing module displays glow, inner shadows, soft edges, supported reflections, and dark bevel rims. It requires the EigenPal Pro License; PDF export includes the module. Effects remain read-only, and unsupported reflections and 3-D materials do not display.',
  },
  {
    id: 'images.wordart',
    name: 'VML text paths',
    category: 'images',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'premium',
    docsLink: '/docs/2.x/pro/drawing',
    notes:
      'The drawing module displays supported VML text paths with fills, outlines, shadows, and rotation. It requires the EigenPal Pro License; PDF export includes the module. Unsupported gradients, perspective extrusion, and missing shape definitions do not display.',
  },
  {
    id: 'images.charts',
    name: 'Charts (DrawingML)',
    category: 'images',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'premium',
    docsLink: '/docs/2.x/guides/charts',
    notes:
      'Insert charts and edit their data, format, size, position, and wrapping through commands or the Chart pane. The drawing module paints charts and requires the EigenPal Pro License. Content locks and data bindings prevent chart edits.',
  },
  {
    id: 'images.newer-charts',
    name: 'Waterfall, funnel, histogram, Pareto, and box and whisker charts',
    category: 'images',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'premium',
    docsLink: '/docs/2.x/pro/drawing',
    notes:
      'The drawing module displays waterfall, funnel, histogram, Pareto, and box and whisker charts read-only from saved values. It requires the EigenPal Pro License; some labels and layouts can differ. Treemap, sunburst, and map charts use saved fallbacks or show a placeholder.',
  },
  {
    id: 'images.smartart',
    name: 'DrawingML diagrams',
    category: 'images',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    docsLink: '/docs/2.x/guides/images#resize-and-move-a-drawingml-diagram',
    notes:
      'DrawingML diagrams display from their saved drawing and can be resized, moved, wrapped, and deleted. A resize scales the saved shapes; the diagram is not laid out again from its data. Diagram content is read-only, and diagrams without a saved drawing require the drawing module.',
  },
  {
    id: 'images.ink',
    name: 'Ink annotations (w:ink)',
    category: 'images',
    editing: 'none',
    rendering: 'none',
    roundTrip: 'preserved',
    tier: 'community',
    notes: 'Ink annotations do not display and cannot be edited. Saving preserves their markup.',
  },

  // --- Page layout, headers & footers --------------------------------------
  {
    id: 'layout.pagination',
    name: 'True pagination (font-metric pages)',
    category: 'layout',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Insert manual page breaks in separate paragraphs and show their marks, with normal spacing below any line after a break. The paragraph mark sets a lone break’s line height unless a legacy setting moves the mark to the next page. Inserted breaks split tables before the current row, while existing cell breaks start no page.',
  },
  {
    id: 'layout.sections',
    name: 'Sections (margins, size, orientation, per-section headers)',
    category: 'layout',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Set page size, orientation, and margins, and edit next-page or continuous section breaks. In mode 15 or later, a continuous section break keeps the space above its empty paragraph after an inline table. You can display odd-page and even-page breaks but cannot insert them.',
  },
  {
    id: 'layout.headers-footers',
    name: 'Headers and footers (edit in place)',
    category: 'layout',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Both adapters let you edit headers and footers, including tables, pictures, page numbers, and tracked changes. Short labels can align beside centered page numbers, and sections can link headers or footers. Selection and comment highlights display only in the body.',
    docsLink: '/docs/2.x/guides/headers-footers',
  },
  {
    id: 'layout.watermarks',
    name: 'Watermarks (text & image)',
    category: 'layout',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Insert text or picture watermarks across the whole document. Watermarks display in the editor and PDF export. Separate watermarks for individual sections are unavailable.',
    docsLink: '/docs/2.x/guides/headers-footers',
  },
  {
    id: 'layout.footnotes',
    name: 'Footnotes and endnotes',
    category: 'layout',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Insert, edit, delete, or convert notes, and select across notes of one kind. Text after the number keeps its own formatting, and notes can continue across pages. Automation cannot create notes, and notes in headers and footers are unsupported.',
    docsLink: '/docs/2.x/guides/footnotes-and-endnotes',
  },
  {
    id: 'layout.columns',
    name: 'Multi-column layout',
    category: 'layout',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Sections display equal or unequal columns, gaps, and separators, and spacing can collapse across columns when paragraphs move whole. Columns balance by width before a continuous section, unless older settings disable balancing. After a leading column break, mode 15 omits the page-top gap, and the editor has no column editing controls.',
  },
  {
    id: 'layout.page-borders',
    name: 'Page borders',
    category: 'layout',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Existing page borders display with their saved offsets and first-page settings. Art borders do not display. You cannot edit page borders from the interface.',
  },
  {
    id: 'layout.line-numbers',
    name: 'Line numbers (lnNumType)',
    category: 'layout',
    editing: 'none',
    rendering: 'none',
    roundTrip: 'full',
    tier: 'community',
    notes: 'Line number settings survive saving. Line numbers do not display in the margin.',
  },
  {
    id: 'layout.even-odd-headers',
    name: 'Different even & odd headers',
    category: 'layout',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Both adapters let you edit separate first-page, even-page, and default headers and footers. Displayed page numbers determine which even or default variant appears. Opening an even variant enables different even and odd pages.',
  },
  {
    id: 'layout.vertical-align',
    name: 'Section vertical alignment (vAlign)',
    category: 'layout',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Sections can center text, align it to the bottom, or distribute paragraphs vertically on pages without tables. Centering ignores a leading page break when the paragraph continues. Pages with multiple sections, columns, notes, or floating content stay top-aligned.',
  },
  {
    id: 'layout.background',
    name: 'Page background color/image (w:background)',
    category: 'layout',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'Pages show a solid background color when the document turns on background display. Background images, gradients, and patterns do not display, and printing and PDF export keep white paper. Saving preserves the markup, which you cannot edit.',
  },
  {
    id: 'layout.page-num-format',
    name: 'Page number format (pgNumType)',
    category: 'layout',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Page fields use the section numbering start and format. You can set the start and five common formats per section. Other formats and chapter numbering are kept but cannot be edited.',
  },

  // --- Review ---------------------------------------------------------------
  {
    id: 'review.tracked-changes',
    name: 'Tracked changes (insert, delete, format)',
    category: 'review',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'premium',
    notes:
      'With the EigenPal Pro License, review text, formatting, and supported table suggestions in light or dark mode. Unsupported edits and some collaborative replacements are refused. Compare documents records differences as tracked changes outside collaboration and can keep existing ones.',
    docsLink: '/docs/2.x/pro/tracked-changes',
  },
  {
    id: 'review.accept-reject',
    name: 'Accept / reject changes (UI + API)',
    category: 'review',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'premium',
    notes:
      'Accept or reject each change or filtered groups through the interface or API with the EigenPal Pro License. A pasted table and its text are one change. Hidden authors and unsupported changes remain pending.',
    docsLink: '/docs/2.x/pro/tracked-changes',
  },
  {
    id: 'review.comments',
    name: 'Comments (create, edit, reply, resolve)',
    category: 'review',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'premium',
    notes:
      'The EigenPal Pro License supports comments, replies, and resolutions in body text, headers, footers, and supported text boxes. Edit your own supported body comments and replies as plain text through the interface or API. Cards appear beside their text as pages load and can switch sides to keep the caret visible.',
    docsLink: '/docs/2.x/pro/comments',
  },
  {
    id: 'review.ai-redlining',
    name: 'Programmatic redlining (code-proposed tracked changes)',
    category: 'review',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'premium',
    notes:
      'Propose native tracked changes through the document API on a server or in an open editor. Read accepted or rejected text and target word ranges for edits. The automation object model requires the EigenPal Pro License.',
    docsLink: '/docs/2.x/editor-api',
  },
  {
    id: 'review.moves',
    name: 'Tracked moves (move from/to)',
    category: 'review',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Tracked moves survive save and reopen, and suggesting mode records a table row move as a move. Review lists a row move as two changes, and either one decides it. Review controls need the review module and the EigenPal Pro License.',
  },

  {
    id: 'review.cell-revisions',
    name: 'Tracked table cell shading',
    category: 'review',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'premium',
    notes:
      'Set colors for inserted, deleted, merged, and split cells through viewer preferences. Existing cell revisions and tracked rows determine the shading. Creating arbitrary cell merge and split revisions is unsupported.',
    docsLink: '/docs/2.x/pro/review-styling',
  },

  // --- Fields, links & TOC ---------------------------------------------------
  {
    id: 'fields.hyperlinks',
    name: 'Hyperlinks (external)',
    category: 'fields',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Typing over link text keeps it linked; text typed at a caret placed after a link stays unlinked. Unlinking keeps other styles and formatting, and field-based links stay read-only in the link panel. Links open only after user action and permit http, https, mailto, tel, and ftp targets. The editor rejects vertical tabs and form feeds.',
  },
  {
    id: 'fields.bookmarks',
    name: 'Bookmarks & internal links',
    category: 'fields',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/bookmarks',
    notes:
      'Add, find, navigate to, and delete bookmarks through the interface or document API. Internal links skip leading page or column breaks, even during opening, and marks follow joined header, footer, and note paragraphs. Protected bookmarks and bookmarks inside data-bound controls refuse changes.',
  },
  {
    id: 'fields.page-numbers',
    name: 'PAGE / NUMPAGES / SECTIONPAGES fields',
    category: 'fields',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Page fields calculate numbers and totals in body text, headers, and footers. Updated complex fields use instruction formatting unless MERGEFORMAT preserves the saved result style. Locked fields, unsupported switches, and unsupported formula terms keep saved results.',
  },
  {
    id: 'fields.toc',
    name: 'Table of contents',
    category: 'fields',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/fields#refresh-a-table-of-contents',
    notes:
      'Insert a table of contents and customize one or all levels. Page number updates preserve formatting, while full updates rebuild read-only entries with level styles and recalculate page numbers. Unsupported source switches and suggesting mode prevent updates.',
  },
  {
    id: 'fields.cross-references',
    name: 'REF, PAGEREF, and NOTEREF cross-references',
    category: 'fields',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'REF supports text case and numbering, PAGEREF tracks formatted page numbers during edits, and NOTEREF reads note numbers. Position labels use the field language. Unsupported switches and header and footer references keep saved results.',
    docsLink: '/docs/2.x/guides/fields',
  },
  {
    id: 'fields.autonum',
    name: 'AUTONUM field numbers',
    category: 'fields',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'AUTONUM, AUTONUMLGL, and AUTONUMOUT generate separate numbering sequences with supported number formats. They do not restart at headings, and unsupported switches produce no generated value. Saving preserves the source fields without adding results.',
    docsLink: '/docs/2.x/guides/fields',
  },
  {
    id: 'fields.listnum',
    name: 'LISTNUM field numbers',
    category: 'fields',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'LISTNUM fields calculate numbers from document lists in the main text. Level and start switches control the number. Fields in headers, footers, notes, and text boxes keep saved results.',
    docsLink: '/docs/2.x/guides/fields',
  },
  {
    id: 'fields.styleref',
    name: 'Style references in headers and body text',
    category: 'fields',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'Running headers show matching text or heading numbers on each page. Press F9 to update body references. Footers, missing styles, and unsupported switches keep their saved results.',
    docsLink: '/docs/2.x/guides/fields',
  },
  {
    id: 'fields.advance',
    name: 'ADVANCE text offsets',
    category: 'fields',
    editing: 'none',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'ADVANCE fields move the text after them down, up, left, right, or to a column position on the same line. Vertical fields before the text also set the line height. Moves past the line end, values above 1,584 points, and vertical page positions do not apply.',
    docsLink: '/docs/2.x/guides/fields',
  },
  {
    id: 'fields.other-codes',
    name: 'Other field codes (DATE, SEQ, MERGEFIELD...)',
    category: 'fields',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'Press F9 to update nested fields, table formulas, conditions, properties, variables, counts, dates, and chapter captions in the body. MERGEFIELD keeps its saved result. External instructions and macros stay inactive.',
    docsLink: '/docs/2.x/guides/fields',
  },
  {
    id: 'fields.citations',
    name: 'Citations & bibliography',
    category: 'fields',
    editing: 'none',
    rendering: 'none',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'The editor preserves citation fields, bibliography fields, and their source data. It does not calculate or edit citations.',
  },
  {
    id: 'fields.legacy-forms',
    name: 'Legacy form fields (FORMTEXT, FORMCHECKBOX, FORMDROPDOWN)',
    category: 'fields',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'Fill supported text, number, and date fields, toggle checkboxes, and select dropdown entries, including under forms protection. Tabs align blank fields, checkboxes use balanced spacing and size their table rows, and blank dropdown choices keep their size. Unsupported formats, complex results, disabled fields, viewing mode, and suggesting mode can restrict changes.',
  },

  // --- Document structure & content controls ---------------------------------
  {
    id: 'structure.content-controls',
    name: 'Content controls (SDT): block, inline',
    category: 'structure',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Find, create, fill, and remove controls through the interface or API; a tracked paragraph deletion removes them too. Clearing an unlocked inline text control restores its prompt when tracking is off. Locks, rich text data bindings, tracked deletions, temporary controls, and multi-paragraph block controls restrict edits.',
    docsLink: '/docs/2.x/guides/content-controls',
  },
  {
    id: 'structure.repeating-sections',
    name: 'Repeating section controls',
    category: 'structure',
    editing: 'none',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'The editor displays and preserves repeating sections. Adding or removing items and changing section settings are unsupported.',
    docsLink: '/docs/2.x/guides/content-controls',
  },
  {
    id: 'structure.typed-controls',
    name: 'Dropdown, checkbox, date, picture & gallery controls',
    category: 'structure',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Fill dropdown, checkbox, date, picture, and gallery controls through controls that validate each value. Gallery choices support self-contained document blocks, but external templates and blocks with external dependencies are unsupported. Tracked text and date control creation works outside collaboration.',
    docsLink: '/docs/2.x/guides/content-controls',
  },
  {
    id: 'structure.custom-xml',
    name: 'Custom XML parts & data binding',
    category: 'structure',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Bound controls show their custom XML values, and edits to text, date, list, and checkbox controls update those values. Bound rich text controls stay read-only. XPath supports child and descendant steps with positions, not predicates or functions.',
    docsLink: '/docs/2.x/guides/content-controls#data-bound-controls',
  },
  {
    id: 'structure.strict-conformance',
    name: 'Strict conformance documents',
    category: 'structure',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'The editor, PDF export, and document comparison open documents saved in the Strict conformance class. A saved document or a comparison redline uses the Transitional class with the same content. A comparison with no changes returns the original document.',
  },
  {
    id: 'structure.missing-parts',
    name: 'References to missing parts',
    category: 'structure',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'You can edit text when the document refers to a missing part. Saving preserves unresolved references but cannot recover missing content.',
    docsLink: '/docs/2.x/guides/loading-and-saving#missing-parts',
  },
  {
    id: 'structure.misplaced-breaks',
    name: 'Breaks outside runs (w:br, w:cr)',
    category: 'structure',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'The editor preserves breaks placed outside text runs without starting a line or page. Surrounding text remains visible and editable. Deleting text across these breaks keeps them.',
  },
  {
    id: 'structure.out-of-order-markup',
    name: 'Out-of-order and repeated markup',
    category: 'structure',
    editing: 'full',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'The editor recovers editable text from supported repeated or misplaced markup. Run properties directly inside a paragraph stay in place without formatting the text. Unsupported structures remain hidden and unchanged.',
  },
  {
    id: 'structure.macros',
    name: 'VBA macros',
    category: 'structure',
    editing: 'none',
    rendering: 'none',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'The editor never executes macros. It preserves the vbaProject part when you open and save the document.',
  },
  {
    id: 'structure.ole',
    name: 'OLE & embedded objects',
    category: 'structure',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    notes:
      'The editor displays supported previews without running object content. You can resize inline VML object previews in editing mode and list, read, or replace objects through the API. Linked objects stay read-only, and an object pasted in another browser tab becomes its preview picture.',
  },
  {
    id: 'structure.protection',
    name: 'Document protection & editing restrictions',
    category: 'structure',
    editing: 'partial',
    rendering: 'none',
    roundTrip: 'preserved',
    tier: 'community',
    docsLink: '/docs/2.x/guides/document-protection',
    notes:
      'Protection settings restrict editing, comments, or form filling according to the document mode. The editor cannot set or verify passwords, and permission exception ranges do not grant access. Remote collaboration updates bypass local protection checks.',
  },

  // --- Collaboration, i18n & editing UX ---------------------------------------
  {
    id: 'collab.room-storage',
    name: 'Pending collaboration updates',
    category: 'collaboration',
    editing: 'partial',
    rendering: 'none',
    roundTrip: 'preserved',
    tier: 'premium',
    docsLink: '/docs/2.x/pro/collaboration-server',
    notes:
      'The Hocuspocus server checks each save and retains pending updates when a room closes. The last complete DOCX stays available until the missing edits arrive. A restart after a failed save can lose unsaved edits.',
  },
  {
    id: 'collab.realtime',
    name: 'Real-time collaboration',
    category: 'collaboration',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'premium',
    docsLink: '/docs/2.x/pro/collaboration',
    notes:
      'Yjs shares edits, cursors, and selections, supports grouped server edits, saves listener edits after splits, and can refuse early edits. Undo stops at incomplete steps and can preserve peer typing after queued joins or when another writer undoes a word. Upgrades pause editing and exclude incomplete rooms, file selection stays disabled, and joins during reconnection can lose text or formatting.',
  },
  {
    id: 'collab.find-replace',
    name: 'Find & replace',
    category: 'collaboration',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/guides/navigation#search-and-replace-text',
    notes:
      'Find searches the body, tables, headers, footers, notes, text boxes, and saved field results. Replace writes plain text, tracked in suggesting mode, and skips text boxes, field results, deleted text, and locked content. Selecting a match scrolls to the paragraph start, and search highlights stay local and out of saved files.',
  },
  {
    id: 'collab.anchor-navigation',
    name: 'Scroll to and highlight paragraph references',
    category: 'collaboration',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'preserved',
    tier: 'community',
    docsLink: '/docs/2.x/guides/navigation#scroll-to-a-paragraph-reference',
    notes:
      'Scroll to paragraphs by ID without changing selection, focus, or undo history. Highlight body paragraphs, table cells, and block content controls. Text boxes and invalid or ambiguous references are unsupported, and a saved selection that names a removed paragraph is refused.',
  },
  {
    id: 'text.cut-word-spacing',
    name: 'Spacing when moving words with the clipboard',
    category: 'text',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Cut and paste whole words with automatic spacing in ordinary body text and table cells. Paste at a caret in the same editor.',
  },
  {
    id: 'collab.clipboard',
    name: 'Rich copy/paste (HTML clipboard)',
    category: 'collaboration',
    editing: 'partial',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Copy and paste keep formatting, tables, drawings, charts, diagrams, equations, fields, and body comments. You can cut individual group shapes and paste formatted text and pictures into editable text boxes. Body selections exclude page settings, and large transfers between tabs can lose pictures or formatting.',
  },
  {
    id: 'collab.undo-redo',
    name: 'Undo / redo',
    category: 'collaboration',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Undo and redo restore edits and selections, preserve independent paragraph and section changes, and refresh restored text after combined updates. Redo protects received text and equations in restored text boxes, notes, and whole header and footer parts. Typing and consecutive character deletions group separately by direction, up to 2 seconds or a 1-second pause.',
  },
  {
    id: 'collab.mount-modes',
    name: 'Detached editors, pop-out windows, and iframes',
    category: 'collaboration',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    docsLink: '/docs/2.x/core/mount-modes',
    notes:
      'Move an editor between same-origin windows without losing its document, selection, undo history, or collaboration session. Detached editors still save, run commands, and receive remote edits. Cross-origin windows are unsupported.',
  },
  {
    id: 'collab.i18n',
    name: 'Editor UI in 15 languages',
    category: 'collaboration',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Use @docx-editor.dev/i18n to translate editor controls into 15 languages, including Italian. Arabic and Hebrew interfaces use right-to-left layouts. LocaleProvider also accepts an explicit direction for other languages.',
    docsLink: '/docs/2.x/i18n',
  },
  {
    id: 'collab.zoom-fit',
    name: 'Automatic fit / responsive zoom',
    category: 'collaboration',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Automatic zoom fits pages between 50% and 100%, preserving document font sizes at each zoom despite browser minimums. Hosts can choose fixed zoom, multiply the fitted page zoom, or scale controls independently. Navigation and review panels adjust the available width, and the navigation pane covers pages that cannot fit beside it.',
  },
  {
    id: 'collab.document-refresh',
    name: 'Refresh from server updates',
    category: 'collaboration',
    editing: 'partial',
    rendering: 'partial',
    roundTrip: 'full',
    tier: 'community',
    notes:
      'Load server-generated DOCX updates without replacing the editor instance, with optional change highlights. An update can apply as one undoable edit that keeps selection and works in collaborative sessions. A reload resets selection and undo history.',
    docsLink: '/docs/2.x/guides/document-refresh',
  },
  {
    id: 'collab.agent-tools',
    name: 'Document automation object model',
    category: 'collaboration',
    editing: 'full',
    rendering: 'full',
    roundTrip: 'full',
    tier: 'premium',
    notes:
      'Automate documents on a server or in an open editor with a documented subset of the Office.js document API. The automation object model requires the EigenPal Pro License. It includes no model integration, tool catalog, or MCP transport.',
    docsLink: '/docs/2.x/editor-api',
  },
];

/** Lookup by stable id; used by <FeatureBadge id="..."/>. */
export const wordFeatureById: Record<string, WordFeature> = Object.fromEntries(
  wordFeatures.map((f) => [f.id, f])
);
